"""10+ chaos, failpoint, concurrency race, fencing, idempotency, and audit-ledger tamper tests."""

from __future__ import annotations

import concurrent.futures
import threading
import uuid
from collections.abc import Iterator
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from sqlalchemy import insert, select, update
from sqlalchemy.exc import IntegrityError

from app.config import format_utc_iso
from app.db.ledger import tamper_demo, verify_chain
from app.db.models import (
    Escalation,
    Order,
    ProviderLedger,
    Refund,
    SessionRecord,
    Shipment,
    WorkspaceSetting,
)
from app.db.session import (
    dispose_workspace_engine,
    get_session_db_snapshot,
    get_workspace_db_path,
    reset_workspace,
    workspace_read,
    workspace_tx,
)
from app.execution.idempotency import PayloadMismatchError
from app.execution.saga import (
    SimulatedCrashError,
    create_refund_proposal,
    execute_approved_proposal,
    recover_in_flight_sagas,
    reject_proposal,
)


@pytest.fixture
def temp_ws() -> Iterator[str]:
    ws_id = f"test_chaos_{uuid.uuid4().hex[:10]}"
    reset_workspace(ws_id)
    yield ws_id
    db_path = get_workspace_db_path(ws_id)
    dispose_workspace_engine(ws_id)
    for suffix in ("", "-wal", "-shm"):
        p = Path(f"{db_path}{suffix}")
        if p.exists():
            try:
                p.unlink()
            except OSError:
                pass


def _enable_chaos(ws_id: str) -> None:
    with workspace_tx(ws_id) as conn:
        conn.execute(update(WorkspaceSetting).where(WorkspaceSetting.id == 1).values(chaos_mode=True))


def test_01_chaos_503_retries_twice_and_settles_on_attempt_3(temp_ws: str) -> None:
    _enable_chaos(temp_ws)
    prop = create_refund_proposal(
        temp_ws,
        session_id="S-503",
        session_revision=1,
        order_id="ORD-CHAOS-503",
        claim_reason="changed_mind",
        request_type="full_refund",
    )["proposal"]
    assert prop is not None

    res = execute_approved_proposal(temp_ws, prop["proposal_id"], backoff_base_ms=10)
    assert res["status"] == "succeeded"
    assert len(res["attempts"]) == 3
    assert res["attempts"][0]["status_code"] == 503
    assert res["attempts"][0]["backoff_ms"] == 10
    assert res["attempts"][1]["status_code"] == 503
    assert res["attempts"][1]["backoff_ms"] == 20
    assert res["attempts"][2]["status_code"] == 200
    assert res["receipt"]["amount_cents"] == 12000

    with workspace_read(temp_ws) as conn:
        refs = conn.execute(select(Refund).where(Refund.order_id == "ORD-CHAOS-503")).all()
        p_rows = conn.execute(select(ProviderLedger).where(ProviderLedger.order_id == "ORD-CHAOS-503")).all()
        assert len(refs) == 1
        assert len(p_rows) == 1
        assert verify_chain(conn)["valid"] is True


def test_02_chaos_partial_timeout_reconciles_voids_reinstates_shipment_and_escalates_p1(temp_ws: str) -> None:
    _enable_chaos(temp_ws)
    prop = create_refund_proposal(
        temp_ws,
        session_id="S-PART",
        session_revision=1,
        order_id="ORD-CHAOS-PARTIAL",
        claim_reason="cancelled_pre_ship",
        request_type="cancel_and_refund",
    )["proposal"]
    assert prop is not None

    res = execute_approved_proposal(temp_ws, prop["proposal_id"], backoff_base_ms=10)
    assert res["status"] == "compensated_and_escalated"
    assert res["receipt"] is None
    assert res["escalation"] is not None
    assert res["escalation"]["severity"] == "P1"

    with workspace_read(temp_ws) as conn:
        ship = conn.execute(
            select(Shipment).where(Shipment.order_id == "ORD-CHAOS-PARTIAL")
        ).mappings().first()
        assert ship is not None and ship["status"] == "in_transit"

        settled = conn.execute(
            select(Refund).where(
                Refund.order_id == "ORD-CHAOS-PARTIAL",
                Refund.status.in_(("pending_gateway", "succeeded")),
            )
        ).all()
        assert len(settled) == 0

        gw = conn.execute(
            select(ProviderLedger).where(ProviderLedger.order_id == "ORD-CHAOS-PARTIAL")
        ).mappings().first()
        assert gw is not None and gw["status"] == "VOIDED"

        escs = conn.execute(select(Escalation).where(Escalation.order_id == "ORD-CHAOS-PARTIAL")).all()
        assert len(escs) == 1
        assert verify_chain(conn)["valid"] is True


def test_03_chaos_lost_response_reconciles_settled_with_zero_duplicates(temp_ws: str) -> None:
    _enable_chaos(temp_ws)
    prop = create_refund_proposal(
        temp_ws,
        session_id="S-LOST",
        session_revision=1,
        order_id="ORD-CHAOS-LOSTRESP",
        claim_reason="changed_mind",
        request_type="full_refund",
    )["proposal"]
    assert prop is not None

    res = execute_approved_proposal(temp_ws, prop["proposal_id"], backoff_base_ms=10)
    assert res["status"] == "reconciled"
    assert res["receipt"] is not None
    assert res["receipt"]["reconciled"] is True
    assert res["receipt"]["amount_cents"] == 18500

    with workspace_read(temp_ws) as conn:
        refs = conn.execute(
            select(Refund).where(Refund.order_id == "ORD-CHAOS-LOSTRESP", Refund.status == "succeeded")
        ).all()
        gw = conn.execute(
            select(ProviderLedger).where(
                ProviderLedger.order_id == "ORD-CHAOS-LOSTRESP", ProviderLedger.status == "SETTLED"
            )
        ).all()
        assert len(refs) == 1
        assert len(gw) == 1


def test_04_25_concurrent_confirmations_same_proposal_exact_once(temp_ws: str) -> None:
    prop = create_refund_proposal(
        temp_ws,
        session_id="S-CONC25",
        session_revision=1,
        order_id="ORD-1002",
        claim_reason="changed_mind",
        request_type="full_refund",
    )["proposal"]
    barrier = threading.Barrier(25)

    def _run(_: int) -> dict[str, object]:
        barrier.wait()
        return execute_approved_proposal(temp_ws, prop["proposal_id"], backoff_base_ms=5)

    with concurrent.futures.ThreadPoolExecutor(max_workers=25) as pool:
        results = list(pool.map(_run, range(25)))

    winners = [r for r in results if r["status"] == "succeeded"]
    dedup_or_conflict = [r for r in results if r["status"] in ("conflict", "deduplicated")]
    assert len(winners) == 1
    assert len(dedup_or_conflict) == 24

    with workspace_read(temp_ws) as conn:
        refs = conn.execute(
            select(Refund).where(Refund.order_id == "ORD-1002", Refund.status == "succeeded")
        ).all()
        gw = conn.execute(
            select(ProviderLedger).where(ProviderLedger.order_id == "ORD-1002", ProviderLedger.status == "SETTLED")
        ).all()
        assert len(refs) == 1
        assert len(gw) == 1


def test_05_competing_proposals_on_same_order_blocked_by_inv1(temp_ws: str) -> None:
    pids = [
        create_refund_proposal(
            temp_ws,
            session_id=f"S-COMP-{i}",
            session_revision=1,
            order_id="ORD-1007",
            claim_reason="changed_mind",
            request_type="full_refund",
        )["proposal"]["proposal_id"]
        for i in range(8)
    ]
    barrier = threading.Barrier(len(pids))

    def _run(pid: str) -> dict[str, object]:
        barrier.wait()
        return execute_approved_proposal(temp_ws, pid, backoff_base_ms=5)

    with concurrent.futures.ThreadPoolExecutor(max_workers=len(pids)) as pool:
        results = list(pool.map(_run, pids))

    assert sum(1 for r in results if r["status"] == "succeeded") == 1
    assert sum(1 for r in results if r["status"] == "rejected") == len(pids) - 1

    with workspace_read(temp_ws) as conn:
        refs = conn.execute(
            select(Refund).where(Refund.order_id == "ORD-1007", Refund.status == "succeeded")
        ).all()
        assert len(refs) == 1


def test_06_payload_mismatch_raises_409_and_replay_returns_cached_receipt(temp_ws: str) -> None:
    prop = create_refund_proposal(
        temp_ws,
        session_id="S-PM",
        session_revision=1,
        order_id="ORD-1010",
        claim_reason="changed_mind",
        request_type="full_refund",
    )["proposal"]

    with pytest.raises(PayloadMismatchError) as exc_info:
        execute_approved_proposal(
            temp_ws, prop["proposal_id"], payload_override={"amount_cents": 99999}
        )
    assert exc_info.value.status_code == 409
    assert exc_info.value.code == "PAYLOAD_MISMATCH"

    first = execute_approved_proposal(temp_ws, prop["proposal_id"])
    assert first["status"] == "succeeded"

    replay = execute_approved_proposal(temp_ws, prop["proposal_id"])
    assert replay["status"] == "deduplicated"
    assert replay["deduplicated"] is True
    assert replay["receipt"]["refund_id"] == first["receipt"]["refund_id"]

    # Tampered replay on completed key still raises 409 PAYLOAD_MISMATCH!
    with pytest.raises(PayloadMismatchError):
        execute_approved_proposal(
            temp_ws, prop["proposal_id"], payload_override={"order_id": "ORD-1001"}
        )


def test_07_crash_failpoint_after_gateway_recovered_without_duplicates(temp_ws: str) -> None:
    prop = create_refund_proposal(
        temp_ws,
        session_id="S-CR1",
        session_revision=1,
        order_id="ORD-1008",
        claim_reason="changed_mind",
        request_type="full_refund",
    )["proposal"]

    with pytest.raises(SimulatedCrashError):
        execute_approved_proposal(
            temp_ws, prop["proposal_id"], failpoint="after_gateway_before_local_commit"
        )

    # Local refund is still pending_gateway while provider_ledger already has SETTLED
    with workspace_read(temp_ws) as conn:
        pending = conn.execute(
            select(Refund).where(Refund.order_id == "ORD-1008", Refund.status == "pending_gateway")
        ).all()
        assert len(pending) == 1

    recovery = recover_in_flight_sagas(temp_ws)
    assert recovery["reconciled"] == 1
    assert recovery["compensated"] == 0

    with workspace_read(temp_ws) as conn:
        settled = conn.execute(
            select(Refund).where(Refund.order_id == "ORD-1008", Refund.status == "succeeded")
        ).all()
        gw = conn.execute(
            select(ProviderLedger).where(ProviderLedger.order_id == "ORD-1008", ProviderLedger.status == "SETTLED")
        ).all()
        assert len(settled) == 1
        assert len(gw) == 1
        assert verify_chain(conn)["valid"] is True


def test_08_crash_failpoint_before_gateway_compensated_on_recovery(temp_ws: str) -> None:
    prop = create_refund_proposal(
        temp_ws,
        session_id="S-CR2",
        session_revision=1,
        order_id="ORD-1023",
        claim_reason="cancelled_pre_ship",
        request_type="cancel_and_refund",
    )["proposal"]

    with pytest.raises(SimulatedCrashError):
        execute_approved_proposal(temp_ws, prop["proposal_id"], failpoint="before_gateway")

    with workspace_read(temp_ws) as conn:
        ship = conn.execute(select(Shipment).where(Shipment.order_id == "ORD-1023")).mappings().first()
        assert ship is not None and ship["status"] == "cancelled"

    recovery = recover_in_flight_sagas(temp_ws)
    assert recovery["compensated"] == 1
    assert recovery["reconciled"] == 0

    with workspace_read(temp_ws) as conn:
        ship = conn.execute(select(Shipment).where(Shipment.order_id == "ORD-1023")).mappings().first()
        assert ship is not None and ship["status"] == "in_transit"
        assert verify_chain(conn)["valid"] is True


def test_09_fencing_blocks_stale_session_revision_order_version_ttl_and_rejection(temp_ws: str) -> None:
    now_iso = format_utc_iso(datetime.now(timezone.utc))
    with workspace_tx(temp_ws) as conn:
        conn.execute(
            insert(SessionRecord).values(
                session_id="S-FENCE", revision=1, messages_json="[]", created_at=now_iso, updated_at=now_iso
            )
        )

    # Stale session revision
    p_rev = create_refund_proposal(
        temp_ws, session_id="S-FENCE", session_revision=1, order_id="ORD-1011", claim_reason="changed_mind"
    )["proposal"]
    with workspace_tx(temp_ws) as conn:
        conn.execute(update(SessionRecord).where(SessionRecord.session_id == "S-FENCE").values(revision=2))
    r_rev = execute_approved_proposal(temp_ws, p_rev["proposal_id"])
    assert r_rev["status"] == "rejected"
    assert "STALE_SESSION_REVISION" in r_rev["message"]

    # Stale order state_version
    p_ver = create_refund_proposal(
        temp_ws, session_id="S-FENCE", session_revision=2, order_id="ORD-1012", claim_reason="changed_mind"
    )["proposal"]
    with workspace_tx(temp_ws) as conn:
        conn.execute(
            update(Order).where(Order.order_id == "ORD-1012").values(state_version=Order.state_version + 1)
        )
    r_ver = execute_approved_proposal(temp_ws, p_ver["proposal_id"])
    assert r_ver["status"] == "rejected"
    assert "STALE_ORDER_STATE_VERSION" in r_ver["message"]

    # Expired TTL
    p_ttl = create_refund_proposal(
        temp_ws, session_id="S-FENCE", session_revision=2, order_id="ORD-1018", claim_reason="changed_mind"
    )["proposal"]
    r_ttl = execute_approved_proposal(
        temp_ws, p_ttl["proposal_id"], wall_clock=datetime.now(timezone.utc) + timedelta(hours=3)
    )
    assert r_ttl["status"] == "rejected"

    # Explicitly rejected proposal cannot be executed
    p_rej = create_refund_proposal(
        temp_ws, session_id="S-FENCE", session_revision=2, order_id="ORD-1018", claim_reason="changed_mind"
    )["proposal"]
    reject_proposal(temp_ws, p_rej["proposal_id"], reason="Operator declined")
    r_rej = execute_approved_proposal(temp_ws, p_rej["proposal_id"])
    assert r_rej["status"] == "rejected"


def test_10_inv1_db_index_and_audit_ledger_tamper_detection(temp_ws: str) -> None:
    # Direct SQL insert duplicating ORD-1013 (already settled) MUST fail with IntegrityError
    with pytest.raises(IntegrityError):
        with workspace_tx(temp_ws) as conn:
            conn.execute(
                insert(Refund).values(
                    refund_id="REF-FORCED-DUP",
                    order_id="ORD-1013",
                    proposal_id=None,
                    idempotency_key="forced-dup-key",
                    amount_cents=9500,
                    destination="original_payment",
                    status="succeeded",
                    gateway_txn_id="GW-FAKE",
                    created_at="2026-12-30T12:00:00Z",
                )
            )

    # Audit ledger starts valid, tamper_demo breaks it at exact seq, reset restores valid state
    snap_before = get_session_db_snapshot(temp_ws)
    assert snap_before["ledger_valid"] is True
    assert len(snap_before["orders"]) >= 28

    with workspace_tx(temp_ws) as conn:
        td = tamper_demo(conn)
    assert td["verify_result"]["valid"] is False
    assert td["verify_result"]["broken_seq"] == td["tampered_seq"]

    snap_after = reset_workspace(temp_ws)
    assert snap_after["ledger_valid"] is True
