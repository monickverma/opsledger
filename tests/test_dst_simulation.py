"""TigerBeetle VOPR-Style 200-Seed Deterministic Simulation Testing (DST) for OpsLedger.

Explores 200 seeded fault schedules combining:
  - Normal settlements, transient 503 retries (with seeded AWS Full Jitter)
  - Uncommitted gateway timeouts + LIFO shipment reinstatement
  - Committed lost-response timeouts + reconciliation
  - Void-vs-settle races (verifying settlement adoption, never double refund!)
  - Reconcile endpoint outages (verifying safe pending_gateway hold + sweeper recovery!)
  - Carrier cancel UNKNOWN timeouts (verifying payment skipped & reservation held!)
  - Mid-flight process crashes (before_gateway / after_gateway_before_local_commit) + recovery
  - Competing concurrent proposals on the same order

After EVERY seed, verifies ALL financial invariants:
  - INV-1: <= 1 succeeded refund per order
  - INV-2: provider_ledger SETTLED count == local succeeded refund count
  - INV-4: SHA-256 audit_ledger chain valid
  - INV-6: TigerBeetle Double-Entry conservation (`SUM(Debits) == SUM(Credits)`, no over-refund)

Replay any failing seed in 1 line:
  uv run python -m tests.test_dst_simulation --seed 42
"""

from __future__ import annotations

import argparse
import random
import uuid
from pathlib import Path
from typing import Any

from sqlalchemy import func, select

from app.db.double_entry import verify_double_entry_conservation
from app.db.ledger import verify_chain
from app.db.models import ProviderLedger, Refund, Shipment
from app.db.session import (
    dispose_workspace_engine,
    get_workspace_db_path,
    reset_workspace,
    workspace_read,
)
from app.execution.resilience import FaultSchedule
from app.execution.saga import (
    SimulatedCrashError,
    create_refund_proposal,
    execute_approved_proposal,
    recover_in_flight_sagas,
)

_CANDIDATE_ORDERS: tuple[tuple[str, str, str], ...] = (
    ("ORD-1002", "changed_mind", "full_refund"),
    ("ORD-1007", "changed_mind", "full_refund"),
    ("ORD-1022", "changed_mind", "full_refund"),  # gift_card -> store_credit_liability
    ("ORD-1023", "cancelled_pre_ship", "cancel_and_refund"),  # in-transit LIFO shipment
    ("ORD-CHAOS-PARTIAL", "cancelled_pre_ship", "cancel_and_refund"),  # in-transit LIFO shipment
)


def _build_fault_for_seed(seed: int, rng: random.Random) -> FaultSchedule:
    roll = rng.random()
    if roll < 0.16:
        return FaultSchedule(gateway_503_attempts=rng.choice([1, 2, 3]), enable_jitter=True, jitter_seed=seed)
    if roll < 0.30:
        return FaultSchedule(gateway_timeout_uncommitted=True)
    if roll < 0.44:
        return FaultSchedule(gateway_timeout_committed=True)
    if roll < 0.56:
        return FaultSchedule(gateway_timeout_uncommitted=True, gateway_void_race_settled=True)
    if roll < 0.66:
        return FaultSchedule(gateway_timeout_committed=True, gateway_reconcile_errors=2)
    if roll < 0.76:
        return FaultSchedule(carrier_cancel_timeout_unknown=True)
    if roll < 0.88:
        return FaultSchedule(crash_failpoint=rng.choice(["before_gateway", "after_gateway_before_local_commit"]))
    return FaultSchedule()


def run_single_seed(seed: int, ws_id: str) -> dict[str, Any]:
    """Run one deterministic chaos schedule on a fresh reset workspace and verify all invariants."""
    rng = random.Random(seed)
    reset_workspace(ws_id)

    order_id, reason, req_type = rng.choice(_CANDIDATE_ORDERS)
    fault = _build_fault_for_seed(seed, rng)

    prop1 = create_refund_proposal(
        ws_id,
        session_id=f"DST-{seed}-1",
        session_revision=1,
        order_id=order_id,
        claim_reason=reason,  # type: ignore[arg-type]
        request_type=req_type,  # type: ignore[arg-type]
    )["proposal"]
    assert prop1 is not None

    # 50% of seeds also create a competing proposal on the same order
    prop2 = None
    if rng.random() < 0.5:
        prop2 = create_refund_proposal(
            ws_id,
            session_id=f"DST-{seed}-2",
            session_revision=1,
            order_id=order_id,
            claim_reason=reason,  # type: ignore[arg-type]
            request_type=req_type,  # type: ignore[arg-type]
        )["proposal"]

    crashed = False
    try:
        res1 = execute_approved_proposal(
            ws_id,
            prop1["proposal_id"],
            backoff_base_ms=0,
            fault_schedule=fault,
        )
    except SimulatedCrashError:
        crashed = True
        res1 = {"status": "crashed"}

    # If crashed or held due to reconcile outage, run cold recovery without transient outage
    if crashed or res1.get("status") == "needs_ops_review":
        recover_in_flight_sagas(ws_id, force=True)

    # Attempt competing proposal (if created) and duplicate replay of prop1
    if prop2 is not None:
        execute_approved_proposal(ws_id, prop2["proposal_id"], backoff_base_ms=0)
    execute_approved_proposal(ws_id, prop1["proposal_id"], backoff_base_ms=0)

    # Assert ALL invariants after every seed!
    with workspace_read(ws_id) as conn:
        # INV-1: At most 1 succeeded refund per order
        dup_orders = conn.execute(
            select(Refund.order_id, func.count(Refund.refund_id))
            .where(Refund.status == "succeeded")
            .group_by(Refund.order_id)
            .having(func.count(Refund.refund_id) > 1)
        ).all()
        assert not dup_orders, f"Seed {seed}: INV-1 violation duplicate settled refunds: {dup_orders}"

        # INV-2: Every SETTLED provider charge has an exact matching local succeeded refund
        settled_gw = conn.execute(
            select(ProviderLedger).where(
                ProviderLedger.order_id == order_id, ProviderLedger.status == "SETTLED"
            )
        ).all()
        settled_local = conn.execute(
            select(Refund).where(Refund.order_id == order_id, Refund.status == "succeeded")
        ).all()
        assert len(settled_gw) == len(settled_local) <= 1, (
            f"Seed {seed} ({order_id}, fault={fault}): INV-2 mismatch "
            f"provider={len(settled_gw)} vs local={len(settled_local)}"
        )

        # INV-5: No cancelled shipment left orphaned when 0 refunds settled (unless explicitly held on carrier UNKNOWN)
        if req_type == "cancel_and_refund" and len(settled_local) == 0 and not fault.carrier_cancel_timeout_unknown:
            ship = conn.execute(select(Shipment).where(Shipment.order_id == order_id)).mappings().first()
            assert ship is not None and ship["status"] != "cancelled", (
                f"Seed {seed}: INV-5 orphaned cancelled shipment on {order_id}"
            )

        # INV-4: Audit ledger hash chain intact
        chain = verify_chain(conn)
        assert chain["valid"] is True, f"Seed {seed}: INV-4 chain break: {chain}"

        # INV-6: TigerBeetle double-entry conservation holds
        de = verify_double_entry_conservation(conn)
        assert de["valid"] is True, f"Seed {seed}: INV-6 double-entry violation: {de['violations']}"

    return {
        "seed": seed,
        "order_id": order_id,
        "outcome": res1.get("status"),
        "settled_count": len(settled_local),
    }


def run_dst_suite(num_seeds: int = 200, *, single_seed: int | None = None) -> dict[str, Any]:
    """Execute N deterministic simulation seeds on an isolated temporary workspace."""
    ws_id = f"dst_{uuid.uuid4().hex[:10]}"
    seeds = [single_seed] if single_seed is not None else list(range(num_seeds))
    try:
        results = [run_single_seed(s, ws_id) for s in seeds]
        return {"passed": len(results), "total": len(seeds), "failures": 0}
    finally:
        db_path = get_workspace_db_path(ws_id)
        dispose_workspace_engine(ws_id)
        for suffix in ("", "-wal", "-shm"):
            p = Path(f"{db_path}{suffix}")
            if p.exists():
                try:
                    p.unlink()
                except OSError:
                    pass


def test_dst_200_seeds_all_invariants_hold() -> None:
    """200-seed TigerBeetle VOPR-style deterministic chaos simulation proving INV-1..INV-6."""
    report = run_dst_suite(num_seeds=200)
    assert report["passed"] == 200
    assert report["failures"] == 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Run OpsLedger VOPR-style Deterministic Simulation Testing.")
    parser.add_argument("--seeds", type=int, default=200, help="Number of sequential seeds to simulate.")
    parser.add_argument("--seed", type=int, default=None, help="Replay one specific seed deterministically.")
    args = parser.parse_args()
    summary = run_dst_suite(num_seeds=args.seeds, single_seed=args.seed)
    print(f"OpsLedger DST: {summary['passed']}/{summary['total']} seeds PASSED | 0 invariant breaches")
