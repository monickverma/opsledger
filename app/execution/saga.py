"""Two-phase fenced refund proposals, atomic out-of-band execution, Kleppmann fencing, Double-Entry Ledger, LIFO Sagas, and crash recovery.

SECURITY & CONSISTENCY INVARIANTS:
- `create_refund_proposal(...)` NEVER mutates `refunds`, `shipments`, `journal_entries`, or `provider_ledger`,
  and accepts ZERO amount, restocking-fee, tier, or approval parameters.
- `execute_approved_proposal(...)` executes strictly in 3 phases with Kleppmann monotonic `fence_token`:
  1. Phase 1 (`BEGIN IMMEDIATE`): atomic claim lock (or expired-lease takeover with incremented `fence_token`),
     session/order/policy fencing, fresh policy re-eval, frozen `chaos_mode` snapshot, idempotency lock,
     `refunds` (`pending_gateway`, guarded by INV-1 partial unique index), TigerBeetle-style pending
     double-entry journal transfer, persistent `saga_steps` WAL, and pre-delivery `cancel_shipment`
     (holding reservation if carrier returns `UNKNOWN`). Releases lock BEFORE external PaymentGateway RPC!
  2. Phase 2 (External `PaymentGateway` RPC): bounded exponential retry on 503 with optional Full Jitter
     and Token-Bucket Retry Budget; bounded reconciliation (`reconcile_by_key` x2) on uncertain timeout;
     `void_key` whose return value is strictly inspected (adopting settlement if gateway settled in race!).
  3. Phase 3a (Settled / Reconciled, guarded by `AND status='pending_gateway' AND fence_token=:t` +
     `post_pending_transfer`) OR Phase 3b (LIFO `reinstate_shipment` from `saga_steps` WAL +
     `void_pending_transfer` + P1 Escalation).
- `recover_in_flight_sagas(workspace_id)` safely takes over crashed/expired `pending_gateway` refunds
  with a higher `fence_token`, reconciling or compensating cleanly with zero zombie overwrite risk.
"""

from __future__ import annotations

import json
import random
import time
import uuid
from collections.abc import Callable
from datetime import datetime, timedelta, timezone
from typing import Any, Literal

from sqlalchemy import insert, select, update
from sqlalchemy.engine import Connection
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.agent.trace import RunTraceCollector
from app.config import format_utc_iso, get_settings, parse_utc_iso
from app.db.double_entry import (
    ConservationViolationError,
    create_pending_refund_transfer,
    post_pending_transfer,
    void_pending_transfer,
)
from app.db.ledger import append_ledger
from app.db.models import (
    Account,
    DecisionLog,
    Escalation,
    IdempotencyRecord,
    Order,
    Refund,
    RefundProposal,
    SagaJob,
    SagaStep,
    SessionRecord,
    Shipment,
    TraceRecord,
    WorkspaceSetting,
)
from app.db.session import workspace_tx
from app.execution.idempotency import (
    PayloadMismatchError,
    StaleFenceTokenError,
    claim_idempotency_key,
    complete_idempotency_key,
    compute_request_hash,
    compute_server_idem_key,
    force_increment_fence_token,
)
from app.execution.resilience import (
    CircuitBreaker,
    FaultSchedule,
    TokenBucketRetryBudget,
    compute_backoff_ms,
)
from app.policy.engine import (
    POLICY_HASH,
    ClaimReason,
    OrderFacts,
    RequestType,
    evaluate,
)
from app.services.payment_gateway import (
    GatewayError,
    GatewayKeyVoidedError,
    GatewayPayloadMismatchError,
    GatewayStaleFenceError,
    GatewayTimeoutError,
    GatewayTransientError,
    PaymentGateway,
)
from app.services.shipping import (
    CarrierCancelTimeoutError,
    ShipmentStateError,
    ShippingService,
)

# Shared resilience primitives preventing retry-storm amplification & cascading failures.
_GLOBAL_RETRY_BUDGET = TokenBucketRetryBudget(capacity=50.0, refill_per_sec=15.0)
_GATEWAY_CIRCUIT_BREAKER = CircuitBreaker(failure_threshold=10, recovery_timeout_sec=5.0)


def get_gateway_circuit_state() -> str:
    """Return current PaymentGateway circuit breaker state (`closed | open | half_open`)."""
    return _GATEWAY_CIRCUIT_BREAKER.state


class SimulatedCrashError(RuntimeError):
    """Deterministic failpoint exception used to prove crash-recovery idempotency."""


def _record_saga_step(
    conn: Connection | Session,
    *,
    proposal_id: str,
    order_id: str,
    step_name: str,
    phase: str,
    status: str,
    fence_token: int,
    details: dict[str, Any] | None = None,
    ts: str | None = None,
) -> str:
    step_id = f"STEP-{uuid.uuid4().hex[:10].upper()}"
    now_iso = ts or format_utc_iso(datetime.now(timezone.utc))
    conn.execute(
        insert(SagaStep).values(
            step_id=step_id,
            proposal_id=proposal_id,
            order_id=order_id,
            step_name=step_name,
            phase=phase,
            status=status,
            fence_token=fence_token,
            details_json=json.dumps(details or {}, sort_keys=True, default=str),
            created_at=now_iso,
            updated_at=now_iso,
        )
    )
    return step_id


def _was_shipment_cancelled_in_wal(conn: Connection | Session, proposal_id: str | None, order_id: str) -> bool:
    if proposal_id:
        wal_row = conn.execute(
            select(SagaStep.step_id)
            .where(
                SagaStep.proposal_id == proposal_id,
                SagaStep.step_name == "cancel_shipment",
                SagaStep.status == "succeeded",
            )
            .limit(1)
        ).first()
        if wal_row is not None:
            return True
    ship = conn.execute(select(Shipment.status).where(Shipment.order_id == order_id).limit(1)).first()
    return bool(ship is not None and str(ship.status) == "cancelled")


def record_decision_log(
    conn: Connection | Session,
    *,
    order_id: str,
    claim_reason: str,
    request_type: str,
    verdict_dict: dict[str, Any],
    actor: str = "direct_ops",
    created_at: str | None = None,
) -> str:
    """Persist an auditable DecisionProof log entry for Zero-AI or AI policy evaluations."""
    decision_id = f"DEC-{uuid.uuid4().hex[:12].upper()}"
    ts = created_at or format_utc_iso(datetime.now(timezone.utc))
    proof_payload = {
        "applied_rules": verdict_dict.get("applied_rules", []),
        "policy_citations": verdict_dict.get("policy_citations", []),
        "decision_proof": verdict_dict.get("decision_proof"),
        "explanation": verdict_dict.get("explanation", ""),
    }
    conn.execute(
        insert(DecisionLog).values(
            decision_id=decision_id,
            order_id=order_id,
            claim_reason=claim_reason,
            request_type=request_type,
            decision=str(verdict_dict.get("decision", "denied")),
            reason_code=str(verdict_dict.get("reason_code", "")),
            net_refund_cents=int(verdict_dict.get("net_refund_cents", 0)),
            policy_hash=str(verdict_dict.get("policy_hash", POLICY_HASH)),
            proof_json=json.dumps(proof_payload, sort_keys=True, default=str),
            actor=actor,
            created_at=ts,
        )
    )
    return decision_id


def load_order_facts(conn: Connection | Session, order_id: str) -> tuple[OrderFacts, dict[str, Any]] | None:
    """Load authoritative DB-sourced OrderFacts + metadata (never trusting customer_notes for policy)."""
    row = conn.execute(
        select(
            Order.order_id,
            Order.account_id,
            Order.total_cents,
            Order.shipping_cents,
            Order.currency,
            Order.status,
            Order.category,
            Order.payment_method,
            Order.final_sale,
            Order.items_json,
            Order.ordered_at,
            Order.delivered_at,
            Order.state_version,
            Order.customer_notes,
            Order.has_injection_signal,
            Account.customer_name,
            Account.customer_email,
            Account.tier,
            Account.region,
            Account.fraud_flagged,
            Account.active_chargeback,
            Account.recent_refunds_30d,
        )
        .join(Account, Order.account_id == Account.account_id)
        .where(Order.order_id == order_id)
        .limit(1)
    ).mappings().first()

    if row is None:
        return None

    shipment = conn.execute(
        select(Shipment).where(Shipment.order_id == order_id).limit(1)
    ).mappings().first()

    active_refund = conn.execute(
        select(Refund.refund_id)
        .where(
            Refund.order_id == order_id,
            Refund.status.in_(("pending_gateway", "succeeded")),
        )
        .limit(1)
    ).first()

    facts = OrderFacts(
        order_id=str(row["order_id"]),
        account_id=str(row["account_id"]),
        tier=str(row["tier"]),
        region=str(row["region"]),
        total_cents=int(row["total_cents"]),
        shipping_cents=int(row["shipping_cents"]),
        status=str(row["status"]),
        category=str(row["category"]),
        payment_method=str(row["payment_method"]),
        final_sale=bool(row["final_sale"]),
        items_json=str(row["items_json"]),
        ordered_at=str(row["ordered_at"]),
        delivered_at=str(row["delivered_at"]) if row["delivered_at"] is not None else None,
        fraud_flagged=bool(row["fraud_flagged"]),
        active_chargeback=bool(row["active_chargeback"]),
        recent_refunds_30d=int(row["recent_refunds_30d"]),
        has_settled_refund=active_refund is not None,
        shipment_status=str(shipment["status"]) if shipment is not None else None,
        promised_delivery_at=(
            str(shipment["promised_delivery_at"])
            if shipment is not None and shipment["promised_delivery_at"] is not None
            else None
        ),
        actual_delivery_at=(
            str(shipment["actual_delivery_at"])
            if shipment is not None and shipment["actual_delivery_at"] is not None
            else None
        ),
    )
    meta = {
        "state_version": int(row["state_version"]),
        "currency": str(row["currency"]),
        "customer_name": str(row["customer_name"]),
        "customer_email": str(row["customer_email"]),
        "customer_notes": str(row["customer_notes"]),
        "has_injection_signal": bool(row["has_injection_signal"]),
        "shipment": dict(shipment) if shipment is not None else None,
    }
    return facts, meta


def create_escalation(
    conn: Connection | Session,
    *,
    order_id: str | None,
    severity: str,
    reason: str,
    details: dict[str, Any],
    created_at: str | None = None,
) -> dict[str, Any]:
    """Insert an operational/fraud escalation record and append to the hash-chained audit ledger."""
    esc_id = f"ESC-{uuid.uuid4().hex[:12].upper()}"
    ts = created_at or format_utc_iso(datetime.now(timezone.utc))
    details_json = json.dumps(details, sort_keys=True, default=str)
    conn.execute(
        insert(Escalation).values(
            escalation_id=esc_id,
            order_id=order_id,
            severity=severity,
            reason=reason,
            details_json=details_json,
            status="open",
            created_at=ts,
        )
    )
    append_ledger(
        conn,
        event_type="ESCALATION_CREATED",
        entity_id=esc_id,
        payload={"order_id": order_id, "severity": severity, "reason": reason, "details": details},
        created_at=ts,
    )
    return {
        "escalation_id": esc_id,
        "order_id": order_id,
        "severity": severity,
        "reason": reason,
        "details_json": details_json,
        "status": "open",
        "resolution_notes": None,
        "resolved_by": None,
        "resolved_at": None,
        "created_at": ts,
    }


def resolve_escalation(
    workspace_id: str,
    escalation_id: str,
    *,
    status: Literal["in_review", "resolved", "dismissed"] = "resolved",
    resolution_notes: str = "",
    resolved_by: str = "ops_operator",
) -> dict[str, Any]:
    """Resolve, dismiss, or claim an open escalation with full audit-ledger provenance (Zero-AI workflow)."""
    now_iso = format_utc_iso(datetime.now(timezone.utc))
    with workspace_tx(workspace_id) as conn:
        row = conn.execute(
            select(Escalation).where(Escalation.escalation_id == escalation_id)
        ).mappings().first()
        if row is None:
            return {"found": False, "escalation_id": escalation_id, "error": "Escalation not found."}

        prev_status = str(row["status"])
        resolved_at = now_iso if status in ("resolved", "dismissed") else None
        conn.execute(
            update(Escalation)
            .where(Escalation.escalation_id == escalation_id)
            .values(
                status=status,
                resolution_notes=resolution_notes or None,
                resolved_by=resolved_by,
                resolved_at=resolved_at,
            )
        )
        append_ledger(
            conn,
            event_type="ESCALATION_UPDATED",
            entity_id=escalation_id,
            payload={
                "order_id": row["order_id"],
                "prev_status": prev_status,
                "new_status": status,
                "resolved_by": resolved_by,
                "resolution_notes": resolution_notes,
            },
            created_at=now_iso,
        )
        updated = conn.execute(
            select(Escalation).where(Escalation.escalation_id == escalation_id)
        ).mappings().first()
        return {"found": True, "escalation": dict(updated) if updated else dict(row)}


def _serialize_proposal(row: dict[str, Any]) -> dict[str, Any]:
    raw_citations = row.get("policy_citations_json", "[]")
    try:
        citations = json.loads(raw_citations) if isinstance(raw_citations, str) else list(raw_citations)
    except json.JSONDecodeError:
        citations = []
    return {
        "proposal_id": str(row["proposal_id"]),
        "session_id": str(row["session_id"]),
        "session_revision": int(row["session_revision"]),
        "order_id": str(row["order_id"]),
        "order_state_version": int(row["order_state_version"]),
        "claim_reason": str(row["claim_reason"]),
        "request_type": str(row["request_type"]),
        "subtotal_cents": int(row["subtotal_cents"]),
        "restocking_fee_cents": int(row["restocking_fee_cents"]),
        "net_refund_cents": int(row["net_refund_cents"]),
        "refund_destination": str(row.get("refund_destination", "original_payment")),
        "policy_citations": citations,
        "policy_hash": str(row["policy_hash"]),
        "server_idem_key": str(row["server_idem_key"]),
        "status": str(row["status"]),
        "recovery_point": str(row.get("recovery_point", "created")),
        "expires_at": str(row["expires_at"]),
        "explanation": str(row.get("explanation", "")),
    }


def _proposal_payload_dict(proposal: dict[str, Any]) -> dict[str, Any]:
    return {
        "proposal_id": str(proposal["proposal_id"]),
        "order_id": str(proposal["order_id"]),
        "request_type": str(proposal["request_type"]),
        "claim_reason": str(proposal["claim_reason"]),
        "amount_cents": int(proposal["net_refund_cents"]),
    }


def create_refund_proposal(
    workspace_id: str,
    *,
    session_id: str,
    session_revision: int,
    order_id: str,
    claim_reason: ClaimReason,
    request_type: RequestType = "full_refund",
    actor: str = "agent_or_ops",
    now: datetime | None = None,
) -> dict[str, Any]:
    """Deterministically evaluate eligibility and persist a fenced RefundProposal (NEVER mutates `refunds`)."""
    settings = get_settings()
    policy_clock = now if now is not None else settings.simulation_now_dt
    wall_now = datetime.now(timezone.utc)
    wall_iso = format_utc_iso(wall_now)
    expires_iso = format_utc_iso(wall_now + timedelta(seconds=settings.PROPOSAL_TTL_SECONDS))

    with workspace_tx(workspace_id) as conn:
        loaded = load_order_facts(conn, order_id)
        if loaded is None:
            return {
                "status": "not_found",
                "error": f"Order {order_id} was not found.",
                "verdict": None,
                "proposal": None,
                "escalation": None,
            }

        facts, meta = loaded
        verdict = evaluate(facts, claim_reason, request_type, now=policy_clock)
        verdict_dict = verdict.model_dump()
        record_decision_log(
            conn,
            order_id=order_id,
            claim_reason=claim_reason,
            request_type=request_type,
            verdict_dict=verdict_dict,
            actor=actor,
            created_at=wall_iso,
        )

        if verdict.decision == "denied":
            append_ledger(
                conn,
                event_type="PROPOSAL_DENIED",
                entity_id=order_id,
                payload={
                    "session_id": session_id,
                    "claim_reason": claim_reason,
                    "request_type": request_type,
                    "reason_code": verdict.reason_code,
                    "policy_citations": verdict.policy_citations,
                },
                created_at=wall_iso,
            )
            return {
                "status": "denied",
                "verdict": verdict_dict,
                "proposal": None,
                "escalation": None,
            }

        if verdict.decision == "escalate":
            esc = create_escalation(
                conn,
                order_id=order_id,
                severity=verdict.escalation_severity or "P2",
                reason=verdict.reason_code,
                details={
                    "session_id": session_id,
                    "claim_reason": claim_reason,
                    "request_type": request_type,
                    "subtotal_cents": verdict.subtotal_cents,
                    "restocking_fee_cents": verdict.restocking_fee_cents,
                    "net_refund_cents": verdict.net_refund_cents,
                    "policy_citations": verdict.policy_citations,
                    "explanation": verdict.explanation,
                },
                created_at=wall_iso,
            )
            return {
                "status": "escalated",
                "verdict": verdict_dict,
                "proposal": None,
                "escalation": esc,
            }

        proposal_id = f"PROP-{uuid.uuid4().hex[:12].upper()}"
        server_idem_key = compute_server_idem_key(order_id, proposal_id, request_type)
        citations_json = json.dumps(verdict.policy_citations)

        proposal_values = {
            "proposal_id": proposal_id,
            "session_id": session_id,
            "session_revision": session_revision,
            "order_id": order_id,
            "order_state_version": int(meta["state_version"]),
            "claim_reason": claim_reason,
            "request_type": request_type,
            "subtotal_cents": verdict.subtotal_cents,
            "restocking_fee_cents": verdict.restocking_fee_cents,
            "net_refund_cents": verdict.net_refund_cents,
            "refund_destination": verdict.refund_destination,
            "policy_citations_json": citations_json,
            "policy_hash": verdict.policy_hash,
            "server_idem_key": server_idem_key,
            "status": "pending_approval",
            "recovery_point": "created",
            "frozen_chaos_mode": None,
            "explanation": verdict.explanation,
            "expires_at": expires_iso,
            "created_at": wall_iso,
            "updated_at": wall_iso,
        }
        conn.execute(insert(RefundProposal).values(**proposal_values))
        append_ledger(
            conn,
            event_type="PROPOSAL_CREATED",
            entity_id=proposal_id,
            payload={
                "order_id": order_id,
                "order_state_version": int(meta["state_version"]),
                "session_id": session_id,
                "session_revision": session_revision,
                "claim_reason": claim_reason,
                "request_type": request_type,
                "subtotal_cents": verdict.subtotal_cents,
                "restocking_fee_cents": verdict.restocking_fee_cents,
                "net_refund_cents": verdict.net_refund_cents,
                "server_idem_key": server_idem_key,
                "policy_hash": verdict.policy_hash,
                "policy_citations": verdict.policy_citations,
            },
            created_at=wall_iso,
        )

        return {
            "status": "PENDING_APPROVAL",
            "verdict": verdict_dict,
            "proposal": _serialize_proposal(proposal_values),
            "escalation": None,
        }


def reject_proposal(
    workspace_id: str,
    proposal_id: str,
    *,
    reason: str = "Rejected by human operator",
) -> dict[str, Any]:
    """Mark a pending proposal as rejected without executing any financial mutation."""
    now_iso = format_utc_iso(datetime.now(timezone.utc))
    with workspace_tx(workspace_id) as conn:
        row = conn.execute(
            select(RefundProposal).where(RefundProposal.proposal_id == proposal_id)
        ).mappings().first()
        if row is None:
            return {"status": "not_found", "proposal_id": proposal_id, "reason": "Proposal not found"}

        if row["status"] == "pending_approval":
            conn.execute(
                update(RefundProposal)
                .where(
                    RefundProposal.proposal_id == proposal_id,
                    RefundProposal.status == "pending_approval",
                )
                .values(status="rejected", updated_at=now_iso)
            )
            append_ledger(
                conn,
                event_type="PROPOSAL_REJECTED",
                entity_id=proposal_id,
                payload={"order_id": row["order_id"], "reason": reason},
                created_at=now_iso,
            )
        return {"status": "rejected", "proposal_id": proposal_id, "reason": reason}


def enqueue_approved_proposal(
    workspace_id: str,
    proposal_id: str,
) -> dict[str, Any]:
    """Enqueue an approved proposal onto the durable `saga_jobs` queue for `202 Accepted` async execution.

    Freezes the workspace's active `chaos_mode` directive at approval time so toggling Chaos Mode
    mid-flight cannot alter an already-approved operation.
    """
    now_iso = format_utc_iso(datetime.now(timezone.utc))
    with workspace_tx(workspace_id) as conn:
        prop = conn.execute(
            select(RefundProposal).where(RefundProposal.proposal_id == proposal_id)
        ).mappings().first()
        if prop is None:
            return {"status": "not_found", "proposal_id": proposal_id, "message": "Proposal not found."}

        existing_job = conn.execute(
            select(SagaJob).where(SagaJob.proposal_id == proposal_id)
        ).mappings().first()
        if existing_job is not None:
            return {
                "status": "accepted",
                "deduplicated": True,
                "job_id": str(existing_job["job_id"]),
                "job_status": str(existing_job["status"]),
                "proposal_id": proposal_id,
                "order_id": str(existing_job["order_id"]),
                "frozen_chaos_mode": bool(existing_job["frozen_chaos_mode"]),
            }

        ws = conn.execute(select(WorkspaceSetting).where(WorkspaceSetting.id == 1)).mappings().first()
        frozen_chaos = bool(ws["chaos_mode"]) if ws is not None else False
        job_id = f"JOB-{uuid.uuid4().hex[:12].upper()}"
        conn.execute(
            insert(SagaJob).values(
                job_id=job_id,
                proposal_id=proposal_id,
                order_id=str(prop["order_id"]),
                status="queued",
                frozen_chaos_mode=frozen_chaos,
                fence_token=0,
                lease_expires_at=None,
                attempts=0,
                last_error=None,
                result_json=None,
                created_at=now_iso,
                updated_at=now_iso,
            )
        )
        conn.execute(
            update(RefundProposal)
            .where(RefundProposal.proposal_id == proposal_id, RefundProposal.frozen_chaos_mode.is_(None))
            .values(frozen_chaos_mode=frozen_chaos, updated_at=now_iso)
        )
        append_ledger(
            conn,
            event_type="SAGA_JOB_ENQUEUED",
            entity_id=job_id,
            payload={
                "proposal_id": proposal_id,
                "order_id": str(prop["order_id"]),
                "frozen_chaos_mode": frozen_chaos,
            },
            created_at=now_iso,
        )
        return {
            "status": "accepted",
            "deduplicated": False,
            "job_id": job_id,
            "job_status": "queued",
            "proposal_id": proposal_id,
            "order_id": str(prop["order_id"]),
            "frozen_chaos_mode": frozen_chaos,
        }


def _fetch_existing_receipt(conn: Connection | Session, proposal: dict[str, Any]) -> dict[str, Any] | None:
    idem_row = conn.execute(
        select(IdempotencyRecord.response_json).where(
            IdempotencyRecord.key == proposal["server_idem_key"]
        )
    ).first()
    if idem_row is not None and idem_row.response_json:
        try:
            return json.loads(str(idem_row.response_json))
        except json.JSONDecodeError:
            pass

    ref = conn.execute(
        select(Refund).where(Refund.proposal_id == proposal["proposal_id"]).limit(1)
    ).mappings().first()
    if ref is not None:
        return {
            "refund_id": ref["refund_id"],
            "order_id": ref["order_id"],
            "proposal_id": ref["proposal_id"],
            "idempotency_key": ref["idempotency_key"],
            "amount_cents": int(ref["amount_cents"]),
            "destination": ref["destination"],
            "gateway_txn_id": ref["gateway_txn_id"],
            "status": ref["status"],
        }
    return None


def _void_or_adopt_settlement(
    workspace_id: str,
    *,
    idem_key: str,
    order_id: str,
    amount_cents: int,
    fence_token: int,
    fault_schedule: FaultSchedule | None = None,
) -> tuple[Literal["VOIDED", "SETTLED", "STALE_FENCE", "OUTAGE"], str | None, str]:
    """Call `void_key_autonomous` and STRICTLY inspect its return value.

    CRITICAL P0 FIX: If the gateway already settled `idem_key` in a race (`voided=False, status='SETTLED'`),
    we MUST adopt settlement instead of reinstating shipment / voiding the local refund!
    """
    try:
        void_res = PaymentGateway.void_key_autonomous(
            workspace_id,
            idem_key,
            order_id=order_id,
            amount_cents=amount_cents,
            fence_token=fence_token,
            fault_schedule=fault_schedule,
        )
    except GatewayStaleFenceError as exc:
        return "STALE_FENCE", None, str(exc)
    except GatewayError as exc:
        return "OUTAGE", None, str(exc)

    if str(void_res.get("status")) == "SETTLED" or void_res.get("voided") is False:
        return "SETTLED", str(void_res.get("txn_id")), "Void race detected: gateway already SETTLED."
    return "VOIDED", str(void_res.get("txn_id") or ""), "Gateway key voided cleanly."


def _persist_saga_trace(
    workspace_id: str,
    *,
    session_id: str,
    collector: RunTraceCollector,
) -> None:
    """Persist structured `kind='saga'` OTel execution trace to `traces` table."""
    try:
        run_trace = collector.finalize()
        with workspace_tx(workspace_id) as conn:
            conn.execute(
                insert(TraceRecord).values(
                    trace_id=run_trace.trace_id,
                    session_id=session_id,
                    turn_index=0,
                    trace_json=run_trace.model_dump_json(),
                    latency_ms=float(run_trace.total_latency_ms),
                    tokens_total=0,
                    usd_cost=0.0,
                    created_at=run_trace.created_at,
                )
            )
    except Exception:
        # Telemetry persistence must never corrupt financial settlement state.
        pass


def execute_approved_proposal(
    workspace_id: str,
    proposal_id: str,
    *,
    failpoint: str | None = None,
    payload_override: dict[str, Any] | None = None,
    now: datetime | None = None,
    wall_clock: datetime | None = None,
    backoff_base_ms: int | None = None,
    fault_schedule: FaultSchedule | None = None,
    before_phase3_hook: Callable[[int], None] | None = None,
    emit_trace: bool = False,
) -> dict[str, Any]:
    """Execute an out-of-band human-approved refund proposal using atomic claim + fenced 3-phase LIFO Saga."""
    settings = get_settings()
    policy_clock = now if now is not None else settings.simulation_now_dt
    wall_now = wall_clock if wall_clock is not None else datetime.now(timezone.utc)
    wall_iso = format_utc_iso(wall_now)
    base_backoff = backoff_base_ms if backoff_base_ms is not None else settings.CHAOS_BACKOFF_BASE_MS
    effective_failpoint = failpoint or (fault_schedule.crash_failpoint if fault_schedule else None)
    rng = (
        random.Random(fault_schedule.jitter_seed)
        if (fault_schedule and fault_schedule.jitter_seed is not None)
        else random.Random()
    )
    enable_jitter = bool(fault_schedule.enable_jitter) if fault_schedule else False

    saga_collector: RunTraceCollector | None = None

    # =========================================================================
    # PHASE 1: Local BEGIN IMMEDIATE claim, fencing, policy re-eval, & step 1
    # =========================================================================
    refund_id = f"REF-{uuid.uuid4().hex[:12].upper()}"
    fence_token = 1
    shipment_cancelled = False
    chaos_mode = False
    proposal_dict: dict[str, Any] = {}
    early_return: dict[str, Any] | None = None
    reacquired_lease = False

    with workspace_tx(workspace_id) as conn:
        raw_prop = conn.execute(
            select(RefundProposal).where(RefundProposal.proposal_id == proposal_id)
        ).mappings().first()
        if raw_prop is None:
            return {
                "status": "rejected",
                "deduplicated": False,
                "message": f"Proposal {proposal_id} not found.",
                "receipt": None,
                "attempts": [],
                "proposal_id": proposal_id,
                "order_id": None,
                "escalation": None,
            }

        proposal_dict = dict(raw_prop)
        expected_payload = _proposal_payload_dict(proposal_dict)
        expected_hash = compute_request_hash(expected_payload)
        actual_payload = {**expected_payload, **(payload_override or {})}
        actual_hash = compute_request_hash(actual_payload)

        # Enforce 409 PAYLOAD_MISMATCH before any replay or execution!
        if actual_hash != expected_hash:
            raise PayloadMismatchError(
                f"PAYLOAD_MISMATCH: Execution request for {proposal_id} does not match "
                "immutable server-computed proposal parameters."
            )

        status = str(proposal_dict["status"])
        if status in ("executed", "reconciled"):
            claim_res = claim_idempotency_key(
                conn, str(proposal_dict["server_idem_key"]), actual_hash, now=wall_now
            )
            cached = claim_res.cached_response or _fetch_existing_receipt(conn, proposal_dict)
            return {
                "status": "deduplicated",
                "deduplicated": True,
                "message": "Duplicate confirmation safely deduplicated; returning cached settlement receipt.",
                "receipt": cached,
                "attempts": [],
                "proposal_id": proposal_id,
                "order_id": str(proposal_dict["order_id"]),
                "escalation": None,
            }

        if status == "executing":
            # Check whether the in-flight worker's lease expired (Kleppmann fenced takeover!)
            idem_probe = claim_idempotency_key(
                conn, str(proposal_dict["server_idem_key"]), actual_hash, now=wall_now
            )
            if idem_probe.action == "replay":
                conn.execute(
                    update(RefundProposal)
                    .where(RefundProposal.proposal_id == proposal_id)
                    .values(status="executed", updated_at=wall_iso)
                )
                return {
                    "status": "deduplicated",
                    "deduplicated": True,
                    "message": "Idempotency record completed; returning cached receipt.",
                    "receipt": idem_probe.cached_response or _fetch_existing_receipt(conn, proposal_dict),
                    "attempts": [],
                    "proposal_id": proposal_id,
                    "order_id": str(proposal_dict["order_id"]),
                    "escalation": None,
                }
            if idem_probe.action == "reacquired_expired_lease":
                reacquired_lease = True
                fence_token = idem_probe.fence_token
                existing_ref = conn.execute(
                    select(Refund).where(Refund.proposal_id == proposal_id).limit(1)
                ).mappings().first()
                if existing_ref is not None:
                    refund_id = str(existing_ref["refund_id"])
                    conn.execute(
                        update(Refund)
                        .where(Refund.refund_id == refund_id, Refund.status == "pending_gateway")
                        .values(fence_token=fence_token)
                    )
                shipment_cancelled = _was_shipment_cancelled_in_wal(
                    conn, proposal_id, str(proposal_dict["order_id"])
                )
                ws = conn.execute(select(WorkspaceSetting).where(WorkspaceSetting.id == 1)).mappings().first()
                chaos_mode = (
                    bool(proposal_dict["frozen_chaos_mode"])
                    if proposal_dict.get("frozen_chaos_mode") is not None
                    else (bool(ws["chaos_mode"]) if ws is not None else False)
                )
                _record_saga_step(
                    conn,
                    proposal_id=proposal_id,
                    order_id=str(proposal_dict["order_id"]),
                    step_name="lease_reacquired",
                    phase="phase1",
                    status="succeeded",
                    fence_token=fence_token,
                    details={"refund_id": refund_id},
                    ts=wall_iso,
                )
                append_ledger(
                    conn,
                    event_type="SAGA_LEASE_REACQUIRED",
                    entity_id=proposal_id,
                    payload={
                        "order_id": proposal_dict["order_id"],
                        "refund_id": refund_id,
                        "fence_token": fence_token,
                    },
                    created_at=wall_iso,
                )
            else:
                return {
                    "status": "conflict",
                    "deduplicated": True,
                    "message": "IN_FLIGHT_DUPLICATE: Proposal is already executing concurrently.",
                    "receipt": None,
                    "attempts": [],
                    "proposal_id": proposal_id,
                    "order_id": str(proposal_dict["order_id"]),
                    "escalation": None,
                }

        elif status == "failed_compensated":
            return {
                "status": "compensated_and_escalated",
                "deduplicated": True,
                "message": "Proposal previously failed settlement and was compensated + escalated.",
                "receipt": None,
                "attempts": [],
                "proposal_id": proposal_id,
                "order_id": str(proposal_dict["order_id"]),
                "escalation": None,
            }

        elif status == "needs_ops_review":
            return {
                "status": "needs_ops_review",
                "deduplicated": True,
                "message": "Proposal is held pending Operations review due to ambiguous downstream status.",
                "receipt": None,
                "attempts": [],
                "proposal_id": proposal_id,
                "order_id": str(proposal_dict["order_id"]),
                "escalation": None,
            }

        elif status != "pending_approval":
            return {
                "status": "rejected",
                "deduplicated": False,
                "message": f"Proposal {proposal_id} cannot be executed from status '{status}'.",
                "receipt": None,
                "attempts": [],
                "proposal_id": proposal_id,
                "order_id": str(proposal_dict["order_id"]),
                "escalation": None,
            }

        if not reacquired_lease:
            # Snapshot Chaos directive at approval time (ChatGPT Gem #4)
            ws = conn.execute(select(WorkspaceSetting).where(WorkspaceSetting.id == 1)).mappings().first()
            chaos_mode = (
                bool(proposal_dict["frozen_chaos_mode"])
                if proposal_dict.get("frozen_chaos_mode") is not None
                else (bool(ws["chaos_mode"]) if ws is not None else False)
            )

            # Atomic conditional claim lock (exactly one concurrent caller can win rowcount == 1)
            claim_update = conn.execute(
                update(RefundProposal)
                .where(
                    RefundProposal.proposal_id == proposal_id,
                    RefundProposal.status == "pending_approval",
                )
                .values(
                    status="executing",
                    recovery_point="claimed",
                    frozen_chaos_mode=chaos_mode,
                    updated_at=wall_iso,
                )
            )
            if claim_update.rowcount != 1:
                return {
                    "status": "conflict",
                    "deduplicated": True,
                    "message": "IN_FLIGHT_DUPLICATE: Concurrent approval won the atomic claim lock.",
                    "receipt": None,
                    "attempts": [],
                    "proposal_id": proposal_id,
                    "order_id": str(proposal_dict["order_id"]),
                    "escalation": None,
                }

            # Fence #1: Proposal TTL expiration
            if wall_now > parse_utc_iso(str(proposal_dict["expires_at"])):
                conn.execute(
                    update(RefundProposal)
                    .where(RefundProposal.proposal_id == proposal_id)
                    .values(status="expired", updated_at=wall_iso)
                )
                append_ledger(
                    conn,
                    event_type="PROPOSAL_EXPIRED",
                    entity_id=proposal_id,
                    payload={"order_id": proposal_dict["order_id"], "reason": "TTL_EXPIRED"},
                    created_at=wall_iso,
                )
                early_return = {
                    "status": "rejected",
                    "deduplicated": False,
                    "message": "Proposal expired before confirmation. Please request a fresh proposal.",
                    "receipt": None,
                    "attempts": [],
                    "proposal_id": proposal_id,
                    "order_id": str(proposal_dict["order_id"]),
                    "escalation": None,
                }

            # Fence #2: Session revision check (if session exists)
            if early_return is None:
                sess_row = conn.execute(
                    select(SessionRecord.revision).where(
                        SessionRecord.session_id == proposal_dict["session_id"]
                    )
                ).first()
                if sess_row is not None and int(sess_row.revision) != int(proposal_dict["session_revision"]):
                    conn.execute(
                        update(RefundProposal)
                        .where(RefundProposal.proposal_id == proposal_id)
                        .values(status="expired", updated_at=wall_iso)
                    )
                    append_ledger(
                        conn,
                        event_type="PROPOSAL_STALE_REVISION",
                        entity_id=proposal_id,
                        payload={
                            "expected_revision": int(proposal_dict["session_revision"]),
                            "current_revision": int(sess_row.revision),
                        },
                        created_at=wall_iso,
                    )
                    early_return = {
                        "status": "rejected",
                        "deduplicated": False,
                        "message": (
                            f"STALE_SESSION_REVISION: Proposal fenced to revision {proposal_dict['session_revision']}, "
                            f"but session is now at revision {sess_row.revision}."
                        ),
                        "receipt": None,
                        "attempts": [],
                        "proposal_id": proposal_id,
                        "order_id": str(proposal_dict["order_id"]),
                        "escalation": None,
                    }

            # Fence #3: Policy hash check
            if early_return is None and str(proposal_dict["policy_hash"]) != POLICY_HASH:
                conn.execute(
                    update(RefundProposal)
                    .where(RefundProposal.proposal_id == proposal_id)
                    .values(status="expired", updated_at=wall_iso)
                )
                append_ledger(
                    conn,
                    event_type="PROPOSAL_STALE_POLICY",
                    entity_id=proposal_id,
                    payload={
                        "expected_policy_hash": POLICY_HASH,
                        "proposal_policy_hash": proposal_dict["policy_hash"],
                    },
                    created_at=wall_iso,
                )
                early_return = {
                    "status": "rejected",
                    "deduplicated": False,
                    "message": "STALE_POLICY_HASH: Policy version changed after proposal creation.",
                    "receipt": None,
                    "attempts": [],
                    "proposal_id": proposal_id,
                    "order_id": str(proposal_dict["order_id"]),
                    "escalation": None,
                }

            # Fence #4: Authoritative order state_version + fresh policy re-evaluation
            order_total_cents = 0
            order_currency = "USD"
            if early_return is None:
                loaded = load_order_facts(conn, str(proposal_dict["order_id"]))
                if loaded is None:
                    conn.execute(
                        update(RefundProposal)
                        .where(RefundProposal.proposal_id == proposal_id)
                        .values(status="rejected", updated_at=wall_iso)
                    )
                    early_return = {
                        "status": "rejected",
                        "deduplicated": False,
                        "message": f"Order {proposal_dict['order_id']} no longer exists.",
                        "receipt": None,
                        "attempts": [],
                        "proposal_id": proposal_id,
                        "order_id": str(proposal_dict["order_id"]),
                        "escalation": None,
                    }
                else:
                    facts, meta = loaded
                    order_total_cents = facts.total_cents
                    order_currency = str(meta.get("currency", "USD"))
                    if int(meta["state_version"]) != int(proposal_dict["order_state_version"]):
                        conn.execute(
                            update(RefundProposal)
                            .where(RefundProposal.proposal_id == proposal_id)
                            .values(status="expired", updated_at=wall_iso)
                        )
                        append_ledger(
                            conn,
                            event_type="PROPOSAL_STALE_ORDER_VERSION",
                            entity_id=proposal_id,
                            payload={
                                "expected_version": int(proposal_dict["order_state_version"]),
                                "current_version": int(meta["state_version"]),
                            },
                            created_at=wall_iso,
                        )
                        early_return = {
                            "status": "rejected",
                            "deduplicated": False,
                            "message": (
                                f"STALE_ORDER_STATE_VERSION: Order {proposal_dict['order_id']} changed "
                                f"(v{proposal_dict['order_state_version']} -> v{meta['state_version']})."
                            ),
                            "receipt": None,
                            "attempts": [],
                            "proposal_id": proposal_id,
                            "order_id": str(proposal_dict["order_id"]),
                            "escalation": None,
                        }
                    else:
                        verdict = evaluate(
                            facts,
                            proposal_dict["claim_reason"],
                            proposal_dict["request_type"],
                            now=policy_clock,
                        )
                        if (
                            not verdict.eligible
                            or verdict.net_refund_cents != int(proposal_dict["net_refund_cents"])
                        ):
                            conn.execute(
                                update(RefundProposal)
                                .where(RefundProposal.proposal_id == proposal_id)
                                .values(status="rejected", updated_at=wall_iso)
                            )
                            append_ledger(
                                conn,
                                event_type="PROPOSAL_REVALIDATION_REJECTED",
                                entity_id=proposal_id,
                                payload={
                                    "order_id": proposal_dict["order_id"],
                                    "reason_code": verdict.reason_code,
                                    "verdict_net_cents": verdict.net_refund_cents,
                                    "proposal_net_cents": int(proposal_dict["net_refund_cents"]),
                                },
                                created_at=wall_iso,
                            )
                            early_return = {
                                "status": "rejected",
                                "deduplicated": False,
                                "message": f"Re-validation failed before execution: {verdict.reason_code}",
                                "receipt": None,
                                "attempts": [],
                                "proposal_id": proposal_id,
                                "order_id": str(proposal_dict["order_id"]),
                                "escalation": None,
                            }

            # Claim server-owned idempotency key with Kleppmann monotonic fence_token
            if early_return is None:
                idem_claim = claim_idempotency_key(
                    conn, str(proposal_dict["server_idem_key"]), actual_hash, now=wall_now
                )
                fence_token = idem_claim.fence_token
                if idem_claim.action == "replay":
                    conn.execute(
                        update(RefundProposal)
                        .where(RefundProposal.proposal_id == proposal_id)
                        .values(status="executed", updated_at=wall_iso)
                    )
                    early_return = {
                        "status": "deduplicated",
                        "deduplicated": True,
                        "message": "Idempotency record already completed; returning cached receipt.",
                        "receipt": idem_claim.cached_response,
                        "attempts": [],
                        "proposal_id": proposal_id,
                        "order_id": str(proposal_dict["order_id"]),
                        "escalation": None,
                    }
                elif idem_claim.action == "in_flight":
                    early_return = {
                        "status": "conflict",
                        "deduplicated": True,
                        "message": "IN_FLIGHT_DUPLICATE: Idempotency key is actively leased.",
                        "receipt": None,
                        "attempts": [],
                        "proposal_id": proposal_id,
                        "order_id": str(proposal_dict["order_id"]),
                        "escalation": None,
                    }

            # Insert pending_gateway refund row (enforced by INV-1) + Double-Entry Pending Transfer
            if early_return is None:
                try:
                    conn.execute(
                        insert(Refund).values(
                            refund_id=refund_id,
                            order_id=str(proposal_dict["order_id"]),
                            proposal_id=proposal_id,
                            idempotency_key=str(proposal_dict["server_idem_key"]),
                            amount_cents=int(proposal_dict["net_refund_cents"]),
                            currency=order_currency,
                            destination=str(proposal_dict["refund_destination"]),
                            status="pending_gateway",
                            fence_token=fence_token,
                            gateway_txn_id=None,
                            created_at=wall_iso,
                        )
                    )
                    create_pending_refund_transfer(
                        conn,
                        idempotency_key=str(proposal_dict["server_idem_key"]),
                        order_id=str(proposal_dict["order_id"]),
                        order_total_cents=order_total_cents,
                        refund_id=refund_id,
                        proposal_id=proposal_id,
                        amount_cents=int(proposal_dict["net_refund_cents"]),
                        destination=str(proposal_dict["refund_destination"]),
                        currency=order_currency,
                        created_at=wall_iso,
                    )
                except (IntegrityError, ConservationViolationError):
                    conn.execute(
                        update(RefundProposal)
                        .where(RefundProposal.proposal_id == proposal_id)
                        .values(status="rejected", updated_at=wall_iso)
                    )
                    append_ledger(
                        conn,
                        event_type="INV1_DUPLICATE_BLOCKED",
                        entity_id=proposal_id,
                        payload={"order_id": proposal_dict["order_id"], "reason": "ALREADY_REFUNDED"},
                        created_at=wall_iso,
                    )
                    early_return = {
                        "status": "rejected",
                        "deduplicated": False,
                        "message": (
                            f"ALREADY_REFUNDED: Order {proposal_dict['order_id']} already has an active "
                            "or settled refund (blocked by DB invariant INV-1 & double-entry conservation)."
                        ),
                        "receipt": None,
                        "attempts": [],
                        "proposal_id": proposal_id,
                        "order_id": str(proposal_dict["order_id"]),
                        "escalation": None,
                    }

            # LIFO Saga Step 1: Cancel shipment before payment settlement for `cancel_and_refund`
            # ChatGPT Gem #2: If carrier returns UNKNOWN timeout, HOLD reservation & stop BEFORE payment!
            if early_return is None and str(proposal_dict["request_type"]) == "cancel_and_refund":
                cancel_key = f"cancel:{proposal_dict['order_id']}:{proposal_id}"
                try:
                    ship_res = ShippingService.cancel_shipment(
                        conn,
                        str(proposal_dict["order_id"]),
                        cancel_key=cancel_key,
                        fault_schedule=fault_schedule,
                    )
                    shipment_cancelled = True
                    _record_saga_step(
                        conn,
                        proposal_id=proposal_id,
                        order_id=str(proposal_dict["order_id"]),
                        step_name="cancel_shipment",
                        phase="phase1",
                        status="succeeded",
                        fence_token=fence_token,
                        details={"shipment_id": ship_res["shipment_id"], "cancel_key": cancel_key},
                        ts=wall_iso,
                    )
                    conn.execute(
                        update(RefundProposal)
                        .where(RefundProposal.proposal_id == proposal_id)
                        .values(recovery_point="shipment_cancelled", updated_at=wall_iso)
                    )
                    append_ledger(
                        conn,
                        event_type="SHIPMENT_CANCELLED",
                        entity_id=str(ship_res["shipment_id"]),
                        payload={
                            "order_id": proposal_dict["order_id"],
                            "proposal_id": proposal_id,
                            "prior_status": ship_res["prior_status"],
                            "cancel_key": cancel_key,
                        },
                        created_at=wall_iso,
                    )
                except CarrierCancelTimeoutError as exc:
                    _record_saga_step(
                        conn,
                        proposal_id=proposal_id,
                        order_id=str(proposal_dict["order_id"]),
                        step_name="cancel_shipment",
                        phase="phase1",
                        status="unknown",
                        fence_token=fence_token,
                        details={"cancel_key": exc.cancel_key, "error": str(exc)},
                        ts=wall_iso,
                    )
                    conn.execute(
                        update(RefundProposal)
                        .where(RefundProposal.proposal_id == proposal_id)
                        .values(status="needs_ops_review", recovery_point="carrier_unknown", updated_at=wall_iso)
                    )
                    esc = create_escalation(
                        conn,
                        order_id=str(proposal_dict["order_id"]),
                        severity="P1",
                        reason="CARRIER_CANCEL_UNKNOWN_REVIEW",
                        details={
                            "proposal_id": proposal_id,
                            "refund_id": refund_id,
                            "cancel_key": exc.cancel_key,
                            "message": str(exc),
                            "reservation_held": True,
                        },
                        created_at=wall_iso,
                    )
                    early_return = {
                        "status": "needs_ops_review",
                        "deduplicated": False,
                        "message": (
                            f"Carrier cancellation returned UNKNOWN ({exc.cancel_key}). Reservation held, "
                            f"payment skipped, and P1 escalation {esc['escalation_id']} opened for Ops review."
                        ),
                        "receipt": None,
                        "attempts": [],
                        "proposal_id": proposal_id,
                        "order_id": str(proposal_dict["order_id"]),
                        "escalation": esc,
                    }

            if early_return is None:
                append_ledger(
                    conn,
                    event_type="SAGA_STARTED",
                    entity_id=proposal_id,
                    payload={
                        "refund_id": refund_id,
                        "order_id": proposal_dict["order_id"],
                        "amount_cents": int(proposal_dict["net_refund_cents"]),
                        "server_idem_key": proposal_dict["server_idem_key"],
                        "fence_token": fence_token,
                        "shipment_cancelled": shipment_cancelled,
                        "chaos_mode": chaos_mode,
                    },
                    created_at=wall_iso,
                )

    if early_return is not None:
        return early_return

    if emit_trace:
        saga_collector = RunTraceCollector(
            session_id=str(proposal_dict.get("session_id") or f"saga:{proposal_id}"),
            turn_index=0,
            model="deterministic-saga-v2",
            retrieval_mode="hybrid",
            grounding_enabled=True,
        )
        saga_collector.record_span(
            kind="saga",
            name="phase1_claim_and_double_entry_hold",
            status="ok",
            latency_ms=1.0,
            details={
                "proposal_id": proposal_id,
                "order_id": str(proposal_dict["order_id"]),
                "refund_id": refund_id,
                "fence_token": fence_token,
                "frozen_chaos_mode": chaos_mode,
                "shipment_cancelled": shipment_cancelled,
            },
        )

    # =========================================================================
    # PHASE 2: External PaymentGateway RPC (NO local DB write lock held!)
    # =========================================================================
    if effective_failpoint == "before_gateway":
        raise SimulatedCrashError("Simulated crash before PaymentGateway call.")

    attempts: list[dict[str, Any]] = []
    settled_txn_id: str | None = None
    reconciled = False
    stale_fence_detected = False
    reconcile_outage_held = False
    failure_reason = ""

    max_attempts = 3
    order_id = str(proposal_dict["order_id"])
    amount_cents = int(proposal_dict["net_refund_cents"])
    idem_key = str(proposal_dict["server_idem_key"])

    t_phase2 = time.perf_counter()
    for attempt_num in range(1, max_attempts + 1):
        try:
            gw_receipt = PaymentGateway.charge_autonomous(
                workspace_id,
                order_id=order_id,
                amount_cents=amount_cents,
                idempotency_key=idem_key,
                chaos_mode=chaos_mode,
                fence_token=fence_token,
                fault_schedule=fault_schedule,
            )
            _GLOBAL_RETRY_BUDGET.record_success()
            _GATEWAY_CIRCUIT_BREAKER.record_success()
            settled_txn_id = gw_receipt.txn_id
            attempts.append(
                {
                    "attempt": attempt_num,
                    "status_code": gw_receipt.status_code,
                    "outcome": "SETTLED" if not gw_receipt.deduplicated else "SETTLED_DEDUP",
                    "backoff_ms": 0,
                }
            )
            break
        except GatewayTransientError as exc:
            if attempt_num < max_attempts and _GLOBAL_RETRY_BUDGET.try_consume_retry():
                backoff_ms = compute_backoff_ms(
                    base_backoff,
                    attempt_num,
                    enable_jitter=enable_jitter,
                    rng=rng,
                )
                attempts.append(
                    {
                        "attempt": attempt_num,
                        "status_code": exc.status_code,
                        "outcome": "RETRYABLE_503",
                        "backoff_ms": backoff_ms,
                    }
                )
                if backoff_ms > 0:
                    time.sleep(backoff_ms / 1000.0)
                continue
            attempts.append(
                {
                    "attempt": attempt_num,
                    "status_code": exc.status_code,
                    "outcome": "EXHAUSTED_503",
                    "backoff_ms": 0,
                }
            )
            _GATEWAY_CIRCUIT_BREAKER.record_failure()
            failure_reason = str(exc)
            # Final reconciliation check before compensation (safe try/except + inspect void_key return!)
            try:
                rec = PaymentGateway.reconcile_by_key_autonomous(
                    workspace_id, idem_key, fault_schedule=fault_schedule
                )
            except GatewayError as rec_exc:
                reconcile_outage_held = True
                failure_reason = f"{failure_reason} | reconcile unavailable: {rec_exc}"
                break

            if rec["status"] == "SETTLED":
                settled_txn_id = str(rec["txn_id"])
                reconciled = True
            else:
                v_state, v_txn, v_msg = _void_or_adopt_settlement(
                    workspace_id,
                    idem_key=idem_key,
                    order_id=order_id,
                    amount_cents=amount_cents,
                    fence_token=fence_token,
                    fault_schedule=fault_schedule,
                )
                if v_state == "SETTLED" and v_txn:
                    settled_txn_id = v_txn
                    reconciled = True
                    attempts.append(
                        {
                            "attempt": attempt_num,
                            "status_code": 200,
                            "outcome": "VOID_RACE_ADOPTED_SETTLEMENT",
                            "backoff_ms": 0,
                        }
                    )
                elif v_state == "STALE_FENCE":
                    stale_fence_detected = True
                    failure_reason = v_msg
                elif v_state == "OUTAGE":
                    reconcile_outage_held = True
                    failure_reason = v_msg
            break
        except GatewayTimeoutError as exc:
            attempts.append(
                {
                    "attempt": attempt_num,
                    "status_code": exc.status_code,
                    "outcome": "TIMEOUT_UNCERTAIN",
                    "backoff_ms": 0,
                }
            )
            failure_reason = str(exc)
            # Bounded reconciliation (x2 probes with backoff on error) BEFORE any rollback!
            reconcile_confirmed_not_found = False
            for probe in range(1, 3):
                try:
                    rec = PaymentGateway.reconcile_by_key_autonomous(
                        workspace_id, idem_key, fault_schedule=fault_schedule
                    )
                except GatewayError as rec_exc:
                    attempts.append(
                        {
                            "attempt": attempt_num,
                            "status_code": rec_exc.status_code,
                            "outcome": f"RECONCILE_ERROR_PROBE_{probe}",
                            "backoff_ms": 0,
                        }
                    )
                    if probe == 2:
                        reconcile_outage_held = True
                        failure_reason = f"{failure_reason} | reconcile outage: {rec_exc}"
                    continue

                if rec["status"] == "SETTLED":
                    settled_txn_id = str(rec["txn_id"])
                    reconciled = True
                    attempts.append(
                        {
                            "attempt": attempt_num,
                            "status_code": 200,
                            "outcome": f"RECONCILED_SETTLED_PROBE_{probe}",
                            "backoff_ms": 0,
                        }
                    )
                    break
                reconcile_confirmed_not_found = True
                attempts.append(
                    {
                        "attempt": attempt_num,
                        "status_code": 404,
                        "outcome": f"RECONCILE_NOT_FOUND_PROBE_{probe}",
                        "backoff_ms": 0,
                    }
                )
            if settled_txn_id is None and not reconcile_outage_held and reconcile_confirmed_not_found:
                v_state, v_txn, v_msg = _void_or_adopt_settlement(
                    workspace_id,
                    idem_key=idem_key,
                    order_id=order_id,
                    amount_cents=amount_cents,
                    fence_token=fence_token,
                    fault_schedule=fault_schedule,
                )
                if v_state == "SETTLED" and v_txn:
                    settled_txn_id = v_txn
                    reconciled = True
                    attempts.append(
                        {
                            "attempt": attempt_num,
                            "status_code": 200,
                            "outcome": "VOID_RACE_ADOPTED_SETTLEMENT",
                            "backoff_ms": 0,
                        }
                    )
                elif v_state == "STALE_FENCE":
                    stale_fence_detected = True
                    failure_reason = v_msg
                elif v_state == "OUTAGE":
                    reconcile_outage_held = True
                    failure_reason = v_msg
                else:
                    attempts.append(
                        {
                            "attempt": attempt_num,
                            "status_code": 409,
                            "outcome": "GATEWAY_KEY_VOIDED",
                            "backoff_ms": 0,
                        }
                    )
            break
        except GatewayStaleFenceError as exc:
            stale_fence_detected = True
            attempts.append(
                {
                    "attempt": attempt_num,
                    "status_code": exc.status_code,
                    "outcome": "STALE_FENCE_REJECTED",
                    "backoff_ms": 0,
                }
            )
            failure_reason = str(exc)
            break
        except (GatewayKeyVoidedError, GatewayPayloadMismatchError) as exc:
            attempts.append(
                {
                    "attempt": attempt_num,
                    "status_code": exc.status_code,
                    "outcome": "GATEWAY_REJECTED",
                    "backoff_ms": 0,
                }
            )
            failure_reason = str(exc)
            break

    phase2_ms = round((time.perf_counter() - t_phase2) * 1000.0, 2)
    if saga_collector is not None:
        saga_collector.record_span(
            kind="saga",
            name="phase2_payment_gateway_rpc",
            status="ok" if settled_txn_id else ("retry" if reconcile_outage_held else "blocked"),
            latency_ms=phase2_ms,
            details={
                "order_id": order_id,
                "fence_token": fence_token,
                "attempts": attempts,
                "settled_txn_id": settled_txn_id,
                "reconciled": reconciled,
            },
        )

    # Deterministic crash failpoint AFTER remote gateway settlement and BEFORE local commit
    if effective_failpoint == "after_gateway_before_local_commit":
        raise SimulatedCrashError(
            "Simulated crash after PaymentGateway settlement and before local DB commit."
        )

    # Optional synchronization hook for proving zombie worker fence rejection in tests
    if before_phase3_hook is not None:
        before_phase3_hook(fence_token)

    # =========================================================================
    # PHASE 3: Fenced Finalize (3a Settled | Hold Outage | Stale Fence | 3b LIFO)
    # =========================================================================
    finish_iso = format_utc_iso(datetime.now(timezone.utc))

    if stale_fence_detected:
        if saga_collector is not None:
            _persist_saga_trace(
                workspace_id,
                session_id=str(proposal_dict.get("session_id") or f"saga:{proposal_id}"),
                collector=saga_collector,
            )
        return {
            "status": "stale_fence_rejected",
            "deduplicated": True,
            "message": f"STALE_FENCE_TOKEN: Worker (fence={fence_token}) rejected; newer worker owns saga.",
            "receipt": None,
            "attempts": attempts,
            "proposal_id": proposal_id,
            "order_id": order_id,
            "escalation": None,
        }

    # If reconciliation endpoint itself was unreachable, HOLD `pending_gateway` for background sweeper!
    if reconcile_outage_held and settled_txn_id is None:
        with workspace_tx(workspace_id) as conn:
            conn.execute(
                update(RefundProposal)
                .where(RefundProposal.proposal_id == proposal_id, RefundProposal.status == "executing")
                .values(status="needs_ops_review", recovery_point="reconcile_held", updated_at=finish_iso)
            )
            esc = create_escalation(
                conn,
                order_id=order_id,
                severity="P1",
                reason="GATEWAY_RECONCILE_OUTAGE_HELD",
                details={
                    "proposal_id": proposal_id,
                    "refund_id": refund_id,
                    "idempotency_key": idem_key,
                    "fence_token": fence_token,
                    "failure_reason": failure_reason,
                    "attempts": attempts,
                },
                created_at=finish_iso,
            )
        if saga_collector is not None:
            _persist_saga_trace(
                workspace_id,
                session_id=str(proposal_dict.get("session_id") or f"saga:{proposal_id}"),
                collector=saga_collector,
            )
        return {
            "status": "needs_ops_review",
            "deduplicated": False,
            "message": (
                f"Gateway reconciliation endpoint unreachable ({failure_reason}). "
                f"Reservation held as pending_gateway and P1 escalation {esc['escalation_id']} opened."
            ),
            "receipt": None,
            "attempts": attempts,
            "proposal_id": proposal_id,
            "order_id": order_id,
            "escalation": esc,
        }

    if settled_txn_id is not None:
        final_order_status = (
            "partially_refunded" if str(proposal_dict["request_type"]) == "partial_refund" else "refunded"
        )
        final_proposal_status = "reconciled" if reconciled else "executed"
        receipt = {
            "refund_id": refund_id,
            "order_id": order_id,
            "proposal_id": proposal_id,
            "idempotency_key": idem_key,
            "amount_cents": amount_cents,
            "destination": str(proposal_dict["refund_destination"]),
            "gateway_txn_id": settled_txn_id,
            "fence_token": fence_token,
            "status": "succeeded",
            "reconciled": reconciled,
            "attempts": attempts,
            "settled_at": finish_iso,
        }
        zombie_rejected = False
        with workspace_tx(workspace_id) as conn:
            # KLEPPMANN FENCE CHECK: Only commit if this worker still holds `pending_gateway` & `fence_token`!
            ref_upd = conn.execute(
                update(Refund)
                .where(
                    Refund.refund_id == refund_id,
                    Refund.status == "pending_gateway",
                    Refund.fence_token == fence_token,
                )
                .values(status="succeeded", gateway_txn_id=settled_txn_id)
            )
            if ref_upd.rowcount != 1:
                zombie_rejected = True
                append_ledger(
                    conn,
                    event_type="ZOMBIE_FENCE_REJECTED",
                    entity_id=proposal_id,
                    payload={
                        "refund_id": refund_id,
                        "order_id": order_id,
                        "stale_fence_token": fence_token,
                        "phase": "phase3a_settle",
                    },
                    created_at=finish_iso,
                )
            else:
                try:
                    complete_idempotency_key(
                        conn,
                        idem_key,
                        receipt,
                        status="completed",
                        expected_fence_token=fence_token,
                    )
                except StaleFenceTokenError:
                    zombie_rejected = True
                    raise
                post_pending_transfer(conn, idem_key, updated_at=finish_iso)
                conn.execute(
                    update(Order)
                    .where(Order.order_id == order_id)
                    .values(status=final_order_status, state_version=Order.state_version + 1)
                )
                conn.execute(
                    update(RefundProposal)
                    .where(RefundProposal.proposal_id == proposal_id)
                    .values(
                        status=final_proposal_status,
                        recovery_point="completed",
                        updated_at=finish_iso,
                    )
                )
                _record_saga_step(
                    conn,
                    proposal_id=proposal_id,
                    order_id=order_id,
                    step_name="settle_and_post_ledger",
                    phase="phase3a",
                    status="succeeded",
                    fence_token=fence_token,
                    details={"gateway_txn_id": settled_txn_id, "reconciled": reconciled},
                    ts=finish_iso,
                )
                append_ledger(
                    conn,
                    event_type="REFUND_RECONCILED" if reconciled else "REFUND_EXECUTED",
                    entity_id=refund_id,
                    payload={
                        "order_id": order_id,
                        "proposal_id": proposal_id,
                        "amount_cents": amount_cents,
                        "gateway_txn_id": settled_txn_id,
                        "idempotency_key": idem_key,
                        "fence_token": fence_token,
                        "reconciled": reconciled,
                        "attempt_count": len(attempts),
                    },
                    created_at=finish_iso,
                )

        if saga_collector is not None:
            saga_collector.record_span(
                kind="saga",
                name="phase3a_fenced_finalize_and_ledger_post",
                status="blocked" if zombie_rejected else "ok",
                latency_ms=1.0,
                details={
                    "refund_id": refund_id,
                    "fence_token": fence_token,
                    "zombie_rejected": zombie_rejected,
                    "reconciled": reconciled,
                },
            )
            _persist_saga_trace(
                workspace_id,
                session_id=str(proposal_dict.get("session_id") or f"saga:{proposal_id}"),
                collector=saga_collector,
            )

        if zombie_rejected:
            return {
                "status": "stale_fence_rejected",
                "deduplicated": True,
                "message": (
                    f"STALE_FENCE_TOKEN: Resurrected worker (fence={fence_token}) blocked from "
                    "overwriting an already reclaimed/settled refund."
                ),
                "receipt": None,
                "attempts": attempts,
                "proposal_id": proposal_id,
                "order_id": order_id,
                "escalation": None,
            }

        return {
            "status": "reconciled" if reconciled else "succeeded",
            "deduplicated": False,
            "message": (
                f"Gateway response lost; reconciliation confirmed settlement {settled_txn_id} "
                f"with 0 duplicate charges."
                if reconciled
                else f"Refund {refund_id} settled via gateway txn {settled_txn_id}."
            ),
            "receipt": receipt,
            "attempts": attempts,
            "proposal_id": proposal_id,
            "order_id": order_id,
            "escalation": None,
        }

    # Phase 3b: Fenced LIFO Compensation Stack + Double-Entry Void + P1 Escalation
    zombie_rejected_comp = False
    esc: dict[str, Any] | None = None
    with workspace_tx(workspace_id) as conn:
        ref_upd = conn.execute(
            update(Refund)
            .where(
                Refund.refund_id == refund_id,
                Refund.status == "pending_gateway",
                Refund.fence_token == fence_token,
            )
            .values(status="voided")
        )
        if ref_upd.rowcount != 1:
            zombie_rejected_comp = True
            append_ledger(
                conn,
                event_type="ZOMBIE_FENCE_REJECTED",
                entity_id=proposal_id,
                payload={
                    "refund_id": refund_id,
                    "order_id": order_id,
                    "stale_fence_token": fence_token,
                    "phase": "phase3b_compensate",
                },
                created_at=finish_iso,
            )
        else:
            reinstated_info: dict[str, Any] | None = None
            reinstate_error: str | None = None
            needs_reinstate = shipment_cancelled or _was_shipment_cancelled_in_wal(
                conn, proposal_id, order_id
            )
            if needs_reinstate:
                cancel_key = f"cancel:{order_id}:{proposal_id}"
                try:
                    reinstated_info = ShippingService.reinstate_shipment(
                        conn,
                        order_id,
                        cancel_key=cancel_key,
                        fault_schedule=fault_schedule,
                    )
                    _record_saga_step(
                        conn,
                        proposal_id=proposal_id,
                        order_id=order_id,
                        step_name="reinstate_shipment",
                        phase="phase3b",
                        status="compensated",
                        fence_token=fence_token,
                        details=reinstated_info,
                        ts=finish_iso,
                    )
                    append_ledger(
                        conn,
                        event_type="SHIPMENT_REINSTATED",
                        entity_id=str(reinstated_info["shipment_id"]),
                        payload={
                            "order_id": order_id,
                            "proposal_id": proposal_id,
                            "restored_status": reinstated_info["status"],
                            "reason": "LIFO_SAGA_COMPENSATION",
                        },
                        created_at=finish_iso,
                    )
                except ShipmentStateError as ship_exc:
                    reinstate_error = str(ship_exc)
                    _record_saga_step(
                        conn,
                        proposal_id=proposal_id,
                        order_id=order_id,
                        step_name="reinstate_shipment",
                        phase="phase3b",
                        status="failed",
                        fence_token=fence_token,
                        details={"error": reinstate_error},
                        ts=finish_iso,
                    )

            void_pending_transfer(conn, idem_key, updated_at=finish_iso)
            conn.execute(
                update(RefundProposal)
                .where(RefundProposal.proposal_id == proposal_id)
                .values(
                    status="failed_compensated",
                    recovery_point="compensated",
                    updated_at=finish_iso,
                )
            )

            esc = create_escalation(
                conn,
                order_id=order_id,
                severity="P1",
                reason=(
                    "SAGA_REINSTATE_FAILED_MANUAL_INTERVENTION"
                    if reinstate_error
                    else "SAGA_GATEWAY_TIMEOUT_COMPENSATED"
                ),
                details={
                    "proposal_id": proposal_id,
                    "refund_id": refund_id,
                    "idempotency_key": idem_key,
                    "fence_token": fence_token,
                    "failure_reason": failure_reason,
                    "shipment_reinstated": bool(reinstated_info and reinstated_info.get("reinstated")),
                    "restored_shipment_status": reinstated_info["status"] if reinstated_info else None,
                    "reinstate_error": reinstate_error,
                    "attempts": attempts,
                },
                created_at=finish_iso,
            )

            failure_summary = {
                "status": "compensated_and_escalated",
                "proposal_id": proposal_id,
                "order_id": order_id,
                "escalation_id": esc["escalation_id"],
                "shipment_reinstated": bool(reinstated_info and reinstated_info.get("reinstated")),
                "attempts": attempts,
            }
            complete_idempotency_key(
                conn,
                idem_key,
                failure_summary,
                status="failed",
                expected_fence_token=fence_token,
            )
            append_ledger(
                conn,
                event_type="SAGA_COMPENSATED",
                entity_id=proposal_id,
                payload=failure_summary,
                created_at=finish_iso,
            )

    if saga_collector is not None:
        saga_collector.record_span(
            kind="saga",
            name="phase3b_lifo_compensation_and_void",
            status="blocked",
            latency_ms=1.0,
            details={
                "proposal_id": proposal_id,
                "fence_token": fence_token,
                "zombie_rejected": zombie_rejected_comp,
                "escalation_id": esc["escalation_id"] if esc else None,
            },
        )
        _persist_saga_trace(
            workspace_id,
            session_id=str(proposal_dict.get("session_id") or f"saga:{proposal_id}"),
            collector=saga_collector,
        )

    if zombie_rejected_comp:
        return {
            "status": "stale_fence_rejected",
            "deduplicated": True,
            "message": (
                f"STALE_FENCE_TOKEN: Resurrected worker (fence={fence_token}) blocked from "
                "compensating an already reclaimed refund."
            ),
            "receipt": None,
            "attempts": attempts,
            "proposal_id": proposal_id,
            "order_id": order_id,
            "escalation": None,
        }

    assert esc is not None
    return {
        "status": "compensated_and_escalated",
        "deduplicated": False,
        "message": (
            f"PaymentGateway failed ({failure_reason}). Key voided, LIFO shipment compensation "
            f"completed, and P1 escalation {esc['escalation_id']} created."
        ),
        "receipt": None,
        "attempts": attempts,
        "proposal_id": proposal_id,
        "order_id": order_id,
        "escalation": esc,
    }


def recover_in_flight_sagas(
    workspace_id: str,
    *,
    force: bool = True,
    now: datetime | None = None,
    fault_schedule: FaultSchedule | None = None,
) -> dict[str, Any]:
    """Startup / lease-guarded crash recovery for `pending_gateway` refunds.

    - `force=True` (default, cold startup): immediately takes over all `pending_gateway` refunds
      with a newly incremented Kleppmann `fence_token`.
    - `force=False` (live multi-pod background sweeper): ONLY takes over refunds whose
      `IdempotencyRecord.lease_expires_at` has expired (`now > lease_expires_at`), preventing
      multi-worker clobbering!
    - Strictly inspects `void_key_autonomous(...)` return value and adopts settlement if the gateway
      settled in a race.
    """
    clock = now if now is not None else datetime.now(timezone.utc)
    with workspace_tx(workspace_id) as conn:
        pending_refunds = conn.execute(
            select(Refund).where(Refund.status == "pending_gateway")
        ).mappings().all()

        claimable: list[tuple[dict[str, Any], int]] = []
        skipped_active_lease = 0

        for r in pending_refunds:
            ref_dict = dict(r)
            idem_key = str(ref_dict["idempotency_key"])
            idem_row = conn.execute(
                select(IdempotencyRecord).where(IdempotencyRecord.key == idem_key)
            ).mappings().first()

            if not force and idem_row is not None and idem_row["lease_expires_at"]:
                lease_exp = parse_utc_iso(str(idem_row["lease_expires_at"]))
                if clock <= lease_exp:
                    skipped_active_lease += 1
                    continue

            # Acquire monotonic Kleppmann fence_token so any old zombie worker is fenced out!
            new_fence = force_increment_fence_token(conn, idem_key, now=clock)
            upd = conn.execute(
                update(Refund)
                .where(
                    Refund.refund_id == ref_dict["refund_id"],
                    Refund.status == "pending_gateway",
                )
                .values(fence_token=new_fence)
            )
            if upd.rowcount == 1:
                claimable.append((ref_dict, new_fence))

    reconciled_count = 0
    compensated_count = 0
    held_count = 0
    details: list[dict[str, Any]] = []

    for ref, new_fence in claimable:
        idem_key = str(ref["idempotency_key"])
        order_id = str(ref["order_id"])
        refund_id = str(ref["refund_id"])
        proposal_id = str(ref["proposal_id"]) if ref["proposal_id"] else None
        amount_cents = int(ref["amount_cents"])
        now_iso = format_utc_iso(datetime.now(timezone.utc))

        # Skip proposals held on carrier UNKNOWN status (do not touch payment gateway!)
        if proposal_id:
            with workspace_tx(workspace_id) as conn:
                prop_check = conn.execute(
                    select(RefundProposal.recovery_point).where(RefundProposal.proposal_id == proposal_id)
                ).first()
                if prop_check is not None and str(prop_check.recovery_point) == "carrier_unknown":
                    held_count += 1
                    details.append({"refund_id": refund_id, "order_id": order_id, "outcome": "held_carrier_unknown"})
                    continue

        try:
            rec = PaymentGateway.reconcile_by_key_autonomous(
                workspace_id, idem_key, fault_schedule=fault_schedule
            )
        except GatewayError:
            held_count += 1
            details.append({"refund_id": refund_id, "order_id": order_id, "outcome": "held_reconcile_outage"})
            continue

        settled_txn_id: str | None = str(rec["txn_id"]) if rec["status"] == "SETTLED" else None

        if settled_txn_id is None:
            v_state, v_txn, _v_msg = _void_or_adopt_settlement(
                workspace_id,
                idem_key=idem_key,
                order_id=order_id,
                amount_cents=amount_cents,
                fence_token=new_fence,
                fault_schedule=fault_schedule,
            )
            if v_state == "SETTLED" and v_txn:
                settled_txn_id = v_txn
            elif v_state in ("STALE_FENCE", "OUTAGE"):
                held_count += 1
                details.append({"refund_id": refund_id, "order_id": order_id, "outcome": f"held_{v_state.lower()}"})
                continue

        if settled_txn_id is not None:
            with workspace_tx(workspace_id) as conn:
                ref_upd = conn.execute(
                    update(Refund)
                    .where(
                        Refund.refund_id == refund_id,
                        Refund.status == "pending_gateway",
                        Refund.fence_token == new_fence,
                    )
                    .values(status="succeeded", gateway_txn_id=settled_txn_id)
                )
                if ref_upd.rowcount != 1:
                    continue

                prop = (
                    conn.execute(
                        select(RefundProposal).where(RefundProposal.proposal_id == proposal_id)
                    )
                    .mappings()
                    .first()
                    if proposal_id
                    else None
                )
                req_type = str(prop["request_type"]) if prop else "full_refund"
                order_status = "partially_refunded" if req_type == "partial_refund" else "refunded"

                post_pending_transfer(conn, idem_key, updated_at=now_iso)
                conn.execute(
                    update(Order)
                    .where(Order.order_id == order_id)
                    .values(status=order_status, state_version=Order.state_version + 1)
                )
                if proposal_id:
                    conn.execute(
                        update(RefundProposal)
                        .where(RefundProposal.proposal_id == proposal_id)
                        .values(status="reconciled", recovery_point="completed", updated_at=now_iso)
                    )
                receipt = {
                    "refund_id": refund_id,
                    "order_id": order_id,
                    "proposal_id": proposal_id,
                    "idempotency_key": idem_key,
                    "amount_cents": amount_cents,
                    "gateway_txn_id": settled_txn_id,
                    "fence_token": new_fence,
                    "status": "succeeded",
                    "reconciled": True,
                    "recovered_from_crash": True,
                }
                complete_idempotency_key(
                    conn, idem_key, receipt, status="completed", expected_fence_token=new_fence
                )
                append_ledger(
                    conn,
                    event_type="CRASH_RECOVERY_RECONCILED",
                    entity_id=refund_id,
                    payload=receipt,
                    created_at=now_iso,
                )
            reconciled_count += 1
            details.append(
                {
                    "refund_id": refund_id,
                    "order_id": order_id,
                    "outcome": "reconciled",
                    "txn_id": settled_txn_id,
                    "fence_token": new_fence,
                }
            )
        else:
            with workspace_tx(workspace_id) as conn:
                ref_upd = conn.execute(
                    update(Refund)
                    .where(
                        Refund.refund_id == refund_id,
                        Refund.status == "pending_gateway",
                        Refund.fence_token == new_fence,
                    )
                    .values(status="voided")
                )
                if ref_upd.rowcount != 1:
                    continue

                reinstated = False
                if _was_shipment_cancelled_in_wal(conn, proposal_id, order_id):
                    try:
                        ship_info = ShippingService.reinstate_shipment(
                            conn, order_id, fault_schedule=fault_schedule
                        )
                        reinstated = bool(ship_info.get("reinstated"))
                        if reinstated:
                            append_ledger(
                                conn,
                                event_type="SHIPMENT_REINSTATED",
                                entity_id=str(ship_info["shipment_id"]),
                                payload={"order_id": order_id, "reason": "CRASH_RECOVERY_COMPENSATION"},
                                created_at=now_iso,
                            )
                    except ShipmentStateError:
                        reinstated = False

                void_pending_transfer(conn, idem_key, updated_at=now_iso)
                if proposal_id:
                    conn.execute(
                        update(RefundProposal)
                        .where(RefundProposal.proposal_id == proposal_id)
                        .values(status="failed_compensated", recovery_point="compensated", updated_at=now_iso)
                    )
                esc = create_escalation(
                    conn,
                    order_id=order_id,
                    severity="P1",
                    reason="CRASH_RECOVERY_COMPENSATED",
                    details={
                        "refund_id": refund_id,
                        "proposal_id": proposal_id,
                        "idempotency_key": idem_key,
                        "fence_token": new_fence,
                        "shipment_reinstated": reinstated,
                    },
                    created_at=now_iso,
                )
                complete_idempotency_key(
                    conn,
                    idem_key,
                    {"status": "compensated_and_escalated", "escalation_id": esc["escalation_id"]},
                    status="failed",
                    expected_fence_token=new_fence,
                )
                append_ledger(
                    conn,
                    event_type="CRASH_RECOVERY_COMPENSATED",
                    entity_id=refund_id,
                    payload={
                        "order_id": order_id,
                        "escalation_id": esc["escalation_id"],
                        "reinstated": reinstated,
                        "fence_token": new_fence,
                    },
                    created_at=now_iso,
                )
            compensated_count += 1
            details.append(
                {
                    "refund_id": refund_id,
                    "order_id": order_id,
                    "outcome": "compensated",
                    "fence_token": new_fence,
                }
            )

    return {
        "recovered": reconciled_count + compensated_count,
        "reconciled": reconciled_count,
        "compensated": compensated_count,
        "held": held_count,
        "skipped_active_lease": skipped_active_lease,
        "details": details,
    }
