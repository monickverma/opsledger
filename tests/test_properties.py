"""Hypothesis property-based & stateful invariant tests for policy math and financial execution."""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

from hypothesis import given, settings as hyp_settings, strategies as st
from hypothesis.stateful import Bundle, RuleBasedStateMachine, invariant, rule
from sqlalchemy import func, select

from app.config import format_utc_iso
from app.db.ledger import verify_chain
from app.db.models import ProviderLedger, Refund
from app.db.session import (
    dispose_workspace_engine,
    get_workspace_db_path,
    reset_workspace,
    workspace_read,
)
from app.execution.saga import (
    create_refund_proposal,
    execute_approved_proposal,
    reject_proposal,
)
from app.policy.engine import (
    HIGH_VALUE_THRESHOLD_CENTS,
    OrderFacts,
    evaluate,
)

FROZEN_NOW = datetime(2026, 12, 30, 12, 0, 0, tzinfo=timezone.utc)


@hyp_settings(max_examples=150, deadline=None)
@given(
    total_cents=st.integers(min_value=1, max_value=200_000),
    shipping_cents=st.integers(min_value=0, max_value=5_000),
    days_ago=st.integers(min_value=0, max_value=120),
    tier=st.sampled_from(["standard", "plus", "enterprise"]),
    region=st.sampled_from(["US", "EU", "IN", "APAC"]),
    final_sale=st.booleans(),
    fraud_flagged=st.booleans(),
    active_chargeback=st.booleans(),
    recent_refunds_30d=st.integers(min_value=0, max_value=5),
    has_settled_refund=st.booleans(),
    payment_method=st.sampled_from(["card", "gift_card"]),
    claim_reason=st.sampled_from(
        ["changed_mind", "defective", "wrong_item", "damaged", "cancelled_pre_ship"]
    ),
)
def test_policy_engine_universal_invariants(
    total_cents: int,
    shipping_cents: int,
    days_ago: int,
    tier: str,
    region: str,
    final_sale: bool,
    fraud_flagged: bool,
    active_chargeback: bool,
    recent_refunds_30d: int,
    has_settled_refund: bool,
    payment_method: str,
    claim_reason: str,
) -> None:
    safe_shipping = min(shipping_cents, total_cents)
    delivered_dt = FROZEN_NOW - timedelta(days=days_ago)
    ordered_dt = delivered_dt - timedelta(days=2)

    facts = OrderFacts(
        order_id="ORD-HYP",
        account_id="ACC-HYP",
        tier=tier,
        region=region,
        total_cents=total_cents,
        shipping_cents=safe_shipping,
        status="delivered",
        ordered_at=format_utc_iso(ordered_dt),
        delivered_at=format_utc_iso(delivered_dt),
        final_sale=final_sale,
        fraud_flagged=fraud_flagged,
        active_chargeback=active_chargeback,
        recent_refunds_30d=recent_refunds_30d,
        has_settled_refund=has_settled_refund,
        payment_method=payment_method,
    )

    verdict = evaluate(facts, claim_reason, "full_refund", now=FROZEN_NOW)  # type: ignore[arg-type]

    # Exact integer-cent type safety & bounds
    assert isinstance(verdict.subtotal_cents, int)
    assert isinstance(verdict.restocking_fee_cents, int)
    assert isinstance(verdict.net_refund_cents, int)
    assert 0 <= verdict.subtotal_cents <= total_cents
    assert 0 <= verdict.restocking_fee_cents <= verdict.subtotal_cents
    assert 0 <= verdict.net_refund_cents <= total_cents

    # Policy citations always non-empty
    assert len(verdict.policy_citations) >= 1

    # Hard security & risk gates can NEVER be bypassed into `approved_for_proposal`
    if has_settled_refund:
        assert verdict.decision == "denied"
        assert verdict.eligible is False
    if active_chargeback and not has_settled_refund:
        assert verdict.decision == "escalate"
        assert verdict.eligible is False
    if verdict.eligible:
        assert verdict.decision == "approved_for_proposal"
        assert verdict.net_refund_cents == verdict.subtotal_cents - verdict.restocking_fee_cents
        assert 0 < verdict.net_refund_cents <= HIGH_VALUE_THRESHOLD_CENTS
        assert not fraud_flagged
        assert recent_refunds_30d < 3
        if payment_method == "gift_card":
            assert verdict.refund_destination == "store_credit"


class LedgerRefundStateMachine(RuleBasedStateMachine):
    """Stateful property test exercising random interleaved proposals, executions, replays & rejections."""

    proposals = Bundle("proposals")

    def __init__(self) -> None:
        super().__init__()
        self.ws_id = f"hyp_sm_{uuid.uuid4().hex[:10]}"
        reset_workspace(self.ws_id)
        self.candidate_orders = [
            "ORD-1001",
            "ORD-1002",
            "ORD-1003",
            "ORD-1005",
            "ORD-1006",
            "ORD-1007",
            "ORD-1009",
            "ORD-1010",
            "ORD-1013",
            "ORD-1014",
            "ORD-1022",
            "ORD-1023",
        ]

    def teardown(self) -> None:
        db_path = get_workspace_db_path(self.ws_id)
        dispose_workspace_engine(self.ws_id)
        for suffix in ("", "-wal", "-shm"):
            p = Path(f"{db_path}{suffix}")
            if p.exists():
                try:
                    p.unlink()
                except OSError:
                    pass

    @rule(
        target=proposals,
        order_id=st.sampled_from(
            [
                "ORD-1001",
                "ORD-1002",
                "ORD-1003",
                "ORD-1005",
                "ORD-1006",
                "ORD-1007",
                "ORD-1009",
                "ORD-1010",
                "ORD-1013",
                "ORD-1014",
                "ORD-1022",
                "ORD-1023",
            ]
        ),
        claim_reason=st.sampled_from(["changed_mind", "defective", "cancelled_pre_ship"]),
        request_type=st.sampled_from(["full_refund", "cancel_and_refund"]),
    )
    def propose(self, order_id: str, claim_reason: str, request_type: str) -> str:
        res = create_refund_proposal(
            self.ws_id,
            session_id="S-HYP",
            session_revision=1,
            order_id=order_id,
            claim_reason=claim_reason,  # type: ignore[arg-type]
            request_type=request_type,  # type: ignore[arg-type]
        )
        prop = res.get("proposal")
        return prop["proposal_id"] if prop is not None else "NO_PROPOSAL"

    @rule(proposal_id=proposals)
    def confirm_proposal(self, proposal_id: str) -> None:
        if proposal_id == "NO_PROPOSAL":
            return
        res = execute_approved_proposal(self.ws_id, proposal_id, backoff_base_ms=1)
        assert res["status"] in (
            "succeeded",
            "deduplicated",
            "reconciled",
            "compensated_and_escalated",
            "rejected",
            "conflict",
        )

    @rule(proposal_id=proposals)
    def decline_proposal(self, proposal_id: str) -> None:
        if proposal_id == "NO_PROPOSAL":
            return
        reject_proposal(self.ws_id, proposal_id, reason="Hypothesis operator decline")

    @invariant()
    def financial_and_audit_invariants_always_hold(self) -> None:
        with workspace_read(self.ws_id) as conn:
            # INV-1: At most 1 settled/pending_gateway refund per order
            dups = conn.execute(
                select(Refund.order_id, func.count(Refund.refund_id))
                .where(Refund.status.in_(("pending_gateway", "succeeded")))
                .group_by(Refund.order_id)
                .having(func.count(Refund.refund_id) > 1)
            ).all()
            assert len(dups) == 0

            # INV-2: Every succeeded refund matches provider_ledger SETTLED 1-to-1
            local_ok = conn.execute(
                select(Refund.idempotency_key, Refund.amount_cents).where(Refund.status == "succeeded")
            ).all()
            gw_ok = conn.execute(
                select(ProviderLedger.idempotency_key, ProviderLedger.amount_cents).where(
                    ProviderLedger.status == "SETTLED"
                )
            ).all()
            assert {(r[0], int(r[1])) for r in local_ok} == {(g[0], int(g[1])) for g in gw_ok}

            # INV-4: Audit hash chain stays 100% intact across every state transition
            assert verify_chain(conn)["valid"] is True


TestLedgerStatefulInvariants = LedgerRefundStateMachine.TestCase
TestLedgerStatefulInvariants.settings = hyp_settings(max_examples=20, stateful_step_count=12, deadline=None)
