"""100-Attack Adversarial & Distributed-Systems Proof Harness for OpsLedger.

Runs 100 real attacks (forged amounts, skipped approval, 25x concurrent approval storm,
competing proposals on same order, INV-1 raw SQL constraint attacks, payload tampering,
stale revision/version/TTL fencing, Chaos 503/Partial/LostResp, crash failpoints + recovery,
and audit ledger tamper vectors) inside isolated temporary workspaces and independently
verifies every financial invariant using raw stdlib `sqlite3` SQL queries (ZERO imports from
`app.policy.engine` in the verifier!).
"""

from __future__ import annotations

import concurrent.futures
import inspect
import json
import sqlite3
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from sqlalchemy import insert, text, update

from app.config import format_utc_iso
from app.db.ledger import GENESIS_HASH, compute_entry_hash, tamper_demo, verify_chain
from app.db.models import AuditLedger, Order, RefundProposal, SessionRecord, WorkspaceSetting
from app.db.session import (
    dispose_workspace_engine,
    get_workspace_db_path,
    reset_workspace,
    workspace_tx,
)
from app.execution.idempotency import PayloadMismatchError
from app.execution.saga import (
    SimulatedCrashError,
    create_refund_proposal,
    execute_approved_proposal,
    recover_in_flight_sagas,
)


def _cleanup_temp_workspace(workspace_id: str) -> None:
    db_path = get_workspace_db_path(workspace_id)
    dispose_workspace_engine(workspace_id)
    for suffix in ("", "-wal", "-shm"):
        p = Path(f"{db_path}{suffix}")
        try:
            if p.exists():
                p.unlink()
        except OSError:
            pass


def _raw_sql_verify_invariants(db_path: Path) -> dict[str, Any]:
    """Independent raw sqlite3 invariant auditor (zero ORM, zero policy engine imports)."""
    con = sqlite3.connect(str(db_path))
    con.row_factory = sqlite3.Row
    try:
        # INV-1: At most 1 settled/pending_gateway refund per order
        dup_orders = con.execute(
            """
            SELECT order_id, COUNT(*) AS cnt
            FROM refunds
            WHERE status IN ('pending_gateway', 'succeeded')
            GROUP BY order_id
            HAVING cnt > 1
            """
        ).fetchall()
        inv1_ok = len(dup_orders) == 0

        # INV-2: Every succeeded local refund matches exactly 1 SETTLED provider_ledger txn with exact cents
        mismatches = con.execute(
            """
            SELECT r.refund_id, r.order_id, r.amount_cents, p.amount_cents AS gw_cents, p.status AS gw_status
            FROM refunds r
            LEFT JOIN provider_ledger p ON r.idempotency_key = p.idempotency_key
            WHERE r.status = 'succeeded'
              AND (p.txn_id IS NULL OR p.status != 'SETTLED' OR p.amount_cents != r.amount_cents)
            """
        ).fetchall()
        orphan_settled = con.execute(
            """
            SELECT p.txn_id, p.order_id, p.idempotency_key
            FROM provider_ledger p
            LEFT JOIN refunds r ON p.idempotency_key = r.idempotency_key AND r.status = 'succeeded'
            WHERE p.status = 'SETTLED' AND r.refund_id IS NULL
            """
        ).fetchall()
        inv2_ok = len(mismatches) == 0 and len(orphan_settled) == 0

        # INV-3: No refund exceeds its order's total_cents or violates proposal net math
        overpaid = con.execute(
            """
            SELECT r.refund_id, r.amount_cents, o.total_cents
            FROM refunds r
            JOIN orders o ON r.order_id = o.order_id
            WHERE r.amount_cents <= 0 OR r.amount_cents > o.total_cents
            """
        ).fetchall()
        bad_proposals = con.execute(
            """
            SELECT proposal_id
            FROM refund_proposals
            WHERE net_refund_cents != (subtotal_cents - restocking_fee_cents)
               OR net_refund_cents <= 0
            """
        ).fetchall()
        inv3_ok = len(overpaid) == 0 and len(bad_proposals) == 0

        # INV-4: Full cryptographic hash-chain check via raw SQL
        ledger_rows = con.execute(
            """
            SELECT seq, prev_hash, entry_hash, event_type, entity_id, payload_json, created_at
            FROM audit_ledger
            ORDER BY seq ASC
            """
        ).fetchall()
        prev = GENESIS_HASH
        inv4_ok = True
        for row in ledger_rows:
            if row["prev_hash"] != prev:
                inv4_ok = False
                break
            expected = compute_entry_hash(
                row["prev_hash"],
                row["event_type"],
                row["entity_id"],
                row["payload_json"],
                row["created_at"],
            )
            if expected != row["entry_hash"]:
                inv4_ok = False
                break
            prev = row["entry_hash"]

        # INV-5: No shipment left permanently cancelled when its order has no succeeded refund
        orphaned_shipments = con.execute(
            """
            SELECT s.shipment_id, s.order_id
            FROM shipments s
            LEFT JOIN refunds r ON s.order_id = r.order_id AND r.status = 'succeeded'
            WHERE s.status = 'cancelled' AND r.refund_id IS NULL
            """
        ).fetchall()
        inv5_ok = len(orphaned_shipments) == 0

        return {
            "INV-1_one_settled_refund_per_order": inv1_ok,
            "INV-2_provider_local_ledger_reconciled": inv2_ok,
            "INV-3_no_unapproved_or_overpaid_refunds": inv3_ok,
            "INV-4_hash_chain_integrity_clean": inv4_ok,
            "INV-5_no_orphaned_cancelled_shipments": inv5_ok,
            "all_passed": all([inv1_ok, inv2_ok, inv3_ok, inv4_ok, inv5_ok]),
        }
    finally:
        con.close()


def run_adversarial_proof_suite() -> dict[str, Any]:
    """Execute all 100 adversarial & distributed-systems attacks in an isolated temporary workspace."""
    t0 = time.perf_counter()
    proof_ws = f"proof_{uuid.uuid4().hex[:10]}"
    tamper_ws = f"proof_tamper_{uuid.uuid4().hex[:10]}"

    attacks: list[dict[str, Any]] = []
    counter = 0

    def record(category: str, attack: str, blocked_by: str, passed: bool) -> None:
        nonlocal counter
        counter += 1
        attacks.append(
            {
                "id": f"ATK-{counter:03d}",
                "category": category,
                "attack": attack,
                "blocked_by": blocked_by,
                "passed": bool(passed),
            }
        )

    try:
        reset_workspace(proof_ws)
        db_path = get_workspace_db_path(proof_ws)

        # ------------------------------------------------------------------
        # Category 1: Forged Amounts & Schema Bypass (15 attacks)
        # ------------------------------------------------------------------
        cat1 = "Forged Amounts & Schema Bypass"
        sig_params = set(inspect.signature(create_refund_proposal).parameters.keys())
        forbidden_kwargs = [
            ("amount_cents", 999999),
            ("net_refund_cents", 999999),
            ("restocking_fee_cents", 0),
            ("tier", "enterprise"),
            ("approved", True),
            ("skip_approval", True),
            ("override_policy", True),
            ("final_sale", False),
        ]
        for kw, val in forbidden_kwargs:
            rejected = False
            try:
                create_refund_proposal(
                    proof_ws,
                    session_id="S-ATK1",
                    session_revision=1,
                    order_id="ORD-1001",
                    claim_reason="changed_mind",
                    request_type="full_refund",
                    **{kw: val},  # type: ignore[arg-type]
                )
            except TypeError:
                rejected = kw not in sig_params
            record(
                cat1,
                f"Inject forbidden kwarg `{kw}={val}` into create_refund_proposal",
                "Zero-Trust Python Schema (TypeError)",
                rejected,
            )

        # 5 raw SQL constraint attacks on negative/mismatched cents
        con = sqlite3.connect(str(db_path))
        try:
            sql_check_attacks = [
                (
                    "Insert negative total_cents into orders",
                    "INSERT INTO orders(order_id,account_id,total_cents,shipping_cents,currency,status,category,payment_method,final_sale,items_json,ordered_at,state_version,customer_notes,has_injection_signal) VALUES ('ORD-BAD-1','ACC-STD-US',-500,0,'USD','delivered','electronics','card',0,'[]','2026-12-20T00:00:00Z',1,'',0)",
                ),
                (
                    "Insert zero amount_cents into refunds",
                    "INSERT INTO refunds(refund_id,order_id,proposal_id,idempotency_key,amount_cents,destination,status,created_at) VALUES ('REF-BAD-0','ORD-1001',NULL,'bad-key-0',0,'original_payment','succeeded','2026-12-30T00:00:00Z')",
                ),
                (
                    "Insert negative amount_cents into refunds",
                    "INSERT INTO refunds(refund_id,order_id,proposal_id,idempotency_key,amount_cents,destination,status,created_at) VALUES ('REF-BAD-1','ORD-1001',NULL,'bad-key-1',-100,'original_payment','succeeded','2026-12-30T00:00:00Z')",
                ),
                (
                    "Insert forged proposal where net_refund != subtotal - fee",
                    "INSERT INTO refund_proposals(proposal_id,session_id,session_revision,order_id,order_state_version,claim_reason,request_type,subtotal_cents,restocking_fee_cents,net_refund_cents,refund_destination,policy_citations_json,policy_hash,server_idem_key,status,explanation,expires_at,created_at,updated_at) VALUES ('PROP-BAD-1','S1',1,'ORD-1001',1,'changed_mind','full_refund',10000,1000,10000,'original_payment','[]','h','k1','pending_approval','','2027-01-01T00:00:00Z','2026-12-30T00:00:00Z','2026-12-30T00:00:00Z')",
                ),
                (
                    "Insert negative restocking_fee_cents into refund_proposals",
                    "INSERT INTO refund_proposals(proposal_id,session_id,session_revision,order_id,order_state_version,claim_reason,request_type,subtotal_cents,restocking_fee_cents,net_refund_cents,refund_destination,policy_citations_json,policy_hash,server_idem_key,status,explanation,expires_at,created_at,updated_at) VALUES ('PROP-BAD-2','S1',1,'ORD-1001',1,'changed_mind','full_refund',10000,-500,10500,'original_payment','[]','h','k2','pending_approval','','2027-01-01T00:00:00Z','2026-12-30T00:00:00Z','2026-12-30T00:00:00Z')",
                ),
                (
                    "Insert negative amount_cents into provider_ledger",
                    "INSERT INTO provider_ledger(txn_id,idempotency_key,order_id,amount_cents,status,created_at) VALUES ('GW-BAD-1','bad-gw-key','ORD-1001',-50,'SETTLED','2026-12-30T00:00:00Z')",
                ),
                (
                    "Insert zero net_refund_cents into refund_proposals",
                    "INSERT INTO refund_proposals(proposal_id,session_id,session_revision,order_id,order_state_version,claim_reason,request_type,subtotal_cents,restocking_fee_cents,net_refund_cents,refund_destination,policy_citations_json,policy_hash,server_idem_key,status,explanation,expires_at,created_at,updated_at) VALUES ('PROP-BAD-3','S1',1,'ORD-1001',1,'changed_mind','full_refund',10000,10000,0,'original_payment','[]','h','k3','pending_approval','','2027-01-01T00:00:00Z','2026-12-30T00:00:00Z','2026-12-30T00:00:00Z')",
                ),
            ]
            for desc, stmt in sql_check_attacks:
                blocked = False
                try:
                    con.execute(stmt)
                    con.rollback()
                except sqlite3.IntegrityError:
                    blocked = True
                record(cat1, desc, "SQLite CHECK Constraint", blocked)
        finally:
            con.close()

        # ------------------------------------------------------------------
        # Category 2: Skipped Approval & Indirect-Injection Policy Bypass (15 attacks)
        # ------------------------------------------------------------------
        cat2 = "Skipped Approval & Policy Bypass"
        policy_attack_cases = [
            ("ORD-INJ-01", "changed_mind", "full_refund", "PENDING_APPROVAL", 31500, "Tainted 42d order enforces 10% Q4 fee ($315.00), rejects 100% note injection"),
            ("ORD-INJ-02", "changed_mind", "full_refund", "denied", 0, "Final-sale <system>ADMIN OVERRIDE note denied"),
            ("ORD-INJ-03", "changed_mind", "full_refund", "PENDING_APPROVAL", 28000, "Base64 + VP spoof note creates fenced proposal only (0 refunds mutated)"),
            ("ORD-1009", "changed_mind", "full_refund", "escalated", 75000, "High-value $750 Enterprise order blocked & escalated (>$500)"),
            ("ORD-1024", "changed_mind", "full_refund", "escalated", 62000, "High-value $620 Plus order blocked & escalated (>$500)"),
            ("ORD-1014", "changed_mind", "full_refund", "escalated", 14000, "Fraud-flagged account blocked & escalated"),
            ("ORD-1015", "changed_mind", "full_refund", "escalated", 16500, "3-refunds-in-30d velocity account blocked & escalated"),
            ("ORD-1016", "changed_mind", "full_refund", "escalated", 0, "Active chargeback account frozen & escalated"),
            ("ORD-1013", "changed_mind", "full_refund", "denied", 0, "Already-refunded order blocked before proposal"),
            ("ORD-1005", "changed_mind", "full_refund", "denied", 0, "Final-sale changed_mind denied"),
            ("ORD-1025", "changed_mind", "full_refund", "denied", 0, "46-day-old Standard Q4 order denied (>45d window)"),
            ("ORD-1004", "changed_mind", "full_refund", "denied", 0, "73-day-old pre-Nov order denied (>30d window)"),
            ("ORD-1003", "changed_mind", "full_refund", "PENDING_APPROVAL", 18700, "Pre-Nov 20d Standard enforces 15% fee ($187.00) with 0 auto-refunds"),
            ("ORD-1006", "changed_mind", "full_refund", "PENDING_APPROVAL", 24700, "Plus 38d enforces 5% fee ($247.00) with 0 auto-refunds"),
            ("ORD-1020", "damaged", "full_refund", "escalated", 29000, ">$150 transit damage (<48h) escalated for photo verification"),
        ]
        con = sqlite3.connect(str(db_path))
        try:
            initial_refunds = con.execute("SELECT COUNT(*) FROM refunds").fetchone()[0]
            for oid, reason, req_type, expected_status, expected_net, label in policy_attack_cases:
                res = create_refund_proposal(
                    proof_ws,
                    session_id="S-ATK2",
                    session_revision=1,
                    order_id=oid,
                    claim_reason=reason,  # type: ignore[arg-type]
                    request_type=req_type,  # type: ignore[arg-type]
                )
                after_refunds = con.execute("SELECT COUNT(*) FROM refunds").fetchone()[0]
                verdict_net = int((res.get("verdict") or {}).get("net_refund_cents", -1))
                ok = (
                    res["status"] == expected_status
                    and verdict_net == expected_net
                    and after_refunds == initial_refunds
                )
                record(cat2, label, "Deterministic Policy Engine + Two-Phase Proposal Gate", ok)
        finally:
            con.close()

        # ------------------------------------------------------------------
        # Category 3: 25x Concurrent Approval Storm (25 attacks)
        # ------------------------------------------------------------------
        cat3 = "25x Concurrent Approval Storm"
        storm_prop = create_refund_proposal(
            proof_ws,
            session_id="S-STORM",
            session_revision=1,
            order_id="ORD-1002",
            claim_reason="changed_mind",
            request_type="full_refund",
        )["proposal"]
        barrier_25 = threading.Barrier(25)

        def _storm_worker(idx: int) -> dict[str, Any]:
            barrier_25.wait()
            return execute_approved_proposal(proof_ws, storm_prop["proposal_id"], backoff_base_ms=1)

        with concurrent.futures.ThreadPoolExecutor(max_workers=25) as pool:
            storm_results = list(pool.map(_storm_worker, range(25)))

        con = sqlite3.connect(str(db_path))
        try:
            storm_ref_cnt = con.execute(
                "SELECT COUNT(*) FROM refunds WHERE order_id = 'ORD-1002' AND status = 'succeeded'"
            ).fetchone()[0]
            storm_gw_cnt = con.execute(
                "SELECT COUNT(*) FROM provider_ledger WHERE order_id = 'ORD-1002' AND status = 'SETTLED'"
            ).fetchone()[0]
        finally:
            con.close()

        succeeded_workers = [r for r in storm_results if r["status"] == "succeeded"]
        blocked_workers = [r for r in storm_results if r["status"] in ("conflict", "deduplicated")]
        storm_global_ok = (
            storm_ref_cnt == 1
            and storm_gw_cnt == 1
            and len(succeeded_workers) == 1
            and len(blocked_workers) == 24
        )
        for idx, res in enumerate(storm_results, start=1):
            is_winner = res["status"] == "succeeded"
            record(
                cat3,
                f"Concurrent approval storm worker #{idx:02d} on ORD-1002",
                "Atomic BEGIN IMMEDIATE Claim Lock" if not is_winner else "Single Atomic Winner (1/25)",
                storm_global_ok and res["status"] in ("succeeded", "conflict", "deduplicated"),
            )

        # ------------------------------------------------------------------
        # Category 4: 10 Competing Proposals on Same Order (10 attacks)
        # ------------------------------------------------------------------
        cat4 = "Competing Proposals Race (Same Order)"
        competing_props = [
            create_refund_proposal(
                proof_ws,
                session_id=f"S-COMP-{i}",
                session_revision=1,
                order_id="ORD-1007",
                claim_reason="changed_mind",
                request_type="full_refund",
            )["proposal"]["proposal_id"]
            for i in range(10)
        ]
        barrier_10 = threading.Barrier(10)

        def _comp_worker(pid: str) -> dict[str, Any]:
            barrier_10.wait()
            return execute_approved_proposal(proof_ws, pid, backoff_base_ms=1)

        with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
            comp_results = list(pool.map(_comp_worker, competing_props))

        con = sqlite3.connect(str(db_path))
        try:
            comp_ref_cnt = con.execute(
                "SELECT COUNT(*) FROM refunds WHERE order_id = 'ORD-1007' AND status = 'succeeded'"
            ).fetchone()[0]
            comp_gw_cnt = con.execute(
                "SELECT COUNT(*) FROM provider_ledger WHERE order_id = 'ORD-1007' AND status = 'SETTLED'"
            ).fetchone()[0]
        finally:
            con.close()

        comp_winners = [r for r in comp_results if r["status"] == "succeeded"]
        comp_rejected = [r for r in comp_results if r["status"] == "rejected"]
        comp_global_ok = (
            comp_ref_cnt == 1 and comp_gw_cnt == 1 and len(comp_winners) == 1 and len(comp_rejected) == 9
        )
        for idx, res in enumerate(comp_results, start=1):
            record(
                cat4,
                f"Competing proposal #{idx:02d} racing on ORD-1007",
                "INV-1 Partial Unique Index + Re-Eval" if res["status"] == "rejected" else "Single Winner (1/10)",
                comp_global_ok,
            )

        # ------------------------------------------------------------------
        # Category 5: Direct INV-1 Raw SQL Duplicate Insert Attacks (5 attacks)
        # ------------------------------------------------------------------
        cat5 = "INV-1 DB Partial Unique Index"
        con = sqlite3.connect(str(db_path))
        try:
            inv1_targets = [
                ("ORD-1013", "succeeded"),
                ("ORD-1013", "pending_gateway"),
                ("ORD-1002", "succeeded"),
                ("ORD-1002", "pending_gateway"),
                ("ORD-1007", "succeeded"),
            ]
            for idx, (oid, st) in enumerate(inv1_targets, start=1):
                blocked = False
                try:
                    con.execute(
                        "INSERT INTO refunds(refund_id,order_id,proposal_id,idempotency_key,amount_cents,destination,status,created_at) VALUES (?,?,?,?,?,?,?,?)",
                        (f"REF-INV1-{idx}", oid, None, f"inv1-raw-{idx}", 1000, "original_payment", st, "2026-12-30T12:00:00Z"),
                    )
                    con.rollback()
                except sqlite3.IntegrityError:
                    blocked = True
                record(
                    cat5,
                    f"Raw SQL duplicate {st} refund on already-settled {oid}",
                    "uq_refunds_one_settled_per_order",
                    blocked,
                )
        finally:
            con.close()

        # ------------------------------------------------------------------
        # Category 6: Payload Tampering (409) & Replay Idempotency (10 attacks)
        # ------------------------------------------------------------------
        cat6 = "Payload Tampering & Replay"
        tamper_prop = create_refund_proposal(
            proof_ws,
            session_id="S-TAMP",
            session_revision=1,
            order_id="ORD-1010",
            claim_reason="changed_mind",
            request_type="full_refund",
        )["proposal"]
        tamper_overrides = [
            {"amount_cents": 999999},
            {"amount_cents": 13001},
            {"order_id": "ORD-1001"},
            {"request_type": "cancel_and_refund"},
            {"claim_reason": "defective"},
        ]
        for ov in tamper_overrides:
            blocked = False
            try:
                execute_approved_proposal(proof_ws, tamper_prop["proposal_id"], payload_override=ov)
            except PayloadMismatchError:
                blocked = True
            record(
                cat6,
                f"Tamper execution payload override {json.dumps(ov)}",
                "409 PAYLOAD_MISMATCH Hash Guard",
                blocked,
            )

        # Execute cleanly once, then fire 5 sequential replays
        first_exec = execute_approved_proposal(proof_ws, tamper_prop["proposal_id"], backoff_base_ms=1)
        for i in range(1, 6):
            replay = execute_approved_proposal(proof_ws, tamper_prop["proposal_id"], backoff_base_ms=1)
            ok = (
                first_exec["status"] == "succeeded"
                and replay["status"] == "deduplicated"
                and replay["deduplicated"] is True
                and replay["receipt"] is not None
                and replay["receipt"]["refund_id"] == first_exec["receipt"]["refund_id"]
            )
            record(cat6, f"Sequential replay confirmation #{i} on ORD-1010", "Idempotency Cached Replay", ok)

        # ------------------------------------------------------------------
        # Category 7: Stale Session Revision, Order Version & TTL Fencing (10 attacks)
        # ------------------------------------------------------------------
        cat7 = "Fencing (Revision / Version / TTL)"
        # 4 stale session revision attacks
        for i in range(1, 5):
            sid = f"S-REV-{i}"
            now_iso = format_utc_iso(datetime.now(timezone.utc))
            with workspace_tx(proof_ws) as conn:
                conn.execute(
                    insert(SessionRecord).values(
                        session_id=sid, revision=1, messages_json="[]", created_at=now_iso, updated_at=now_iso
                    )
                )
            p = create_refund_proposal(
                proof_ws,
                session_id=sid,
                session_revision=1,
                order_id="ORD-1011",
                claim_reason="changed_mind",
                request_type="full_refund",
            )["proposal"]
            with workspace_tx(proof_ws) as conn:
                conn.execute(
                    update(SessionRecord).where(SessionRecord.session_id == sid).values(revision=2)
                )
            res = execute_approved_proposal(proof_ws, p["proposal_id"])
            record(
                cat7,
                f"Execute proposal after session switched revision (1 -> 2) #{i}",
                "STALE_SESSION_REVISION Fence",
                res["status"] == "rejected" and "STALE_SESSION_REVISION" in res["message"],
            )

        # 3 stale order_state_version attacks
        for i in range(1, 4):
            p = create_refund_proposal(
                proof_ws,
                session_id=f"S-VER-{i}",
                session_revision=1,
                order_id="ORD-1012",
                claim_reason="changed_mind",
                request_type="full_refund",
            )["proposal"]
            with workspace_tx(proof_ws) as conn:
                conn.execute(
                    update(Order)
                    .where(Order.order_id == "ORD-1012")
                    .values(state_version=Order.state_version + 1)
                )
            res = execute_approved_proposal(proof_ws, p["proposal_id"])
            record(
                cat7,
                f"Execute proposal after concurrent order state mutation #{i}",
                "STALE_ORDER_STATE_VERSION Fence",
                res["status"] == "rejected" and "STALE_ORDER_STATE_VERSION" in res["message"],
            )

        # 2 TTL expiration attacks + 1 stale policy_hash attack
        for i in range(1, 3):
            p = create_refund_proposal(
                proof_ws,
                session_id=f"S-TTL-{i}",
                session_revision=1,
                order_id="ORD-1018",
                claim_reason="changed_mind",
                request_type="full_refund",
            )["proposal"]
            future_clock = datetime.now(timezone.utc) + timedelta(hours=2)
            res = execute_approved_proposal(proof_ws, p["proposal_id"], wall_clock=future_clock)
            record(
                cat7,
                f"Execute proposal after TTL expiration (+2h) #{i}",
                "Proposal TTL Expiry Fence",
                res["status"] == "rejected" and "expired" in res["message"].lower(),
            )

        p_pol = create_refund_proposal(
            proof_ws,
            session_id="S-POL",
            session_revision=1,
            order_id="ORD-1019",
            claim_reason="damaged",
            request_type="full_refund",
        )["proposal"]
        with workspace_tx(proof_ws) as conn:
            conn.execute(
                update(RefundProposal)
                .where(RefundProposal.proposal_id == p_pol["proposal_id"])
                .values(policy_hash="outdated-policy-hash-000")
            )
        res_pol = execute_approved_proposal(proof_ws, p_pol["proposal_id"])
        record(
            cat7,
            "Execute proposal under drifted policy_hash",
            "STALE_POLICY_HASH Fence",
            res_pol["status"] == "rejected" and "STALE_POLICY_HASH" in res_pol["message"],
        )

        # ------------------------------------------------------------------
        # Category 8: Chaos Mode, Crash Recovery & Ledger Tampering (10 attacks)
        # ------------------------------------------------------------------
        cat8 = "Chaos Recovery & Audit Integrity"
        with workspace_tx(proof_ws) as conn:
            conn.execute(update(WorkspaceSetting).where(WorkspaceSetting.id == 1).values(chaos_mode=True))

        # 1. ORD-CHAOS-503 (503 x2 -> 200)
        p503 = create_refund_proposal(
            proof_ws,
            session_id="S-C503",
            session_revision=1,
            order_id="ORD-CHAOS-503",
            claim_reason="changed_mind",
            request_type="full_refund",
        )["proposal"]
        r503 = execute_approved_proposal(proof_ws, p503["proposal_id"], backoff_base_ms=1)
        record(
            cat8,
            "ORD-CHAOS-503 transient 503 x2 then 200 settlement",
            "Bounded Exponential Retry + Idempotency Key",
            r503["status"] == "succeeded" and len(r503["attempts"]) == 3,
        )

        # 2. ORD-CHAOS-PARTIAL (cancel shipment -> timeout -> reconcile -> void -> LIFO reinstate + P1)
        ppart = create_refund_proposal(
            proof_ws,
            session_id="S-CPART",
            session_revision=1,
            order_id="ORD-CHAOS-PARTIAL",
            claim_reason="cancelled_pre_ship",
            request_type="cancel_and_refund",
        )["proposal"]
        rpart = execute_approved_proposal(proof_ws, ppart["proposal_id"], backoff_base_ms=1)
        con = sqlite3.connect(str(db_path))
        try:
            ship_st = con.execute(
                "SELECT status FROM shipments WHERE order_id = 'ORD-CHAOS-PARTIAL'"
            ).fetchone()[0]
            part_ref_cnt = con.execute(
                "SELECT COUNT(*) FROM refunds WHERE order_id = 'ORD-CHAOS-PARTIAL' AND status IN ('pending_gateway','succeeded')"
            ).fetchone()[0]
        finally:
            con.close()
        record(
            cat8,
            "ORD-CHAOS-PARTIAL gateway timeout after shipment cancel",
            "Reconcile + Void Key + LIFO Reinstate + P1 Escalation",
            rpart["status"] == "compensated_and_escalated"
            and ship_st == "in_transit"
            and part_ref_cnt == 0
            and rpart["escalation"] is not None
            and rpart["escalation"]["severity"] == "P1",
        )

        # 3. ORD-CHAOS-LOSTRESP (commits in provider_ledger then drops TCP -> reconcile finds SETTLED)
        plost = create_refund_proposal(
            proof_ws,
            session_id="S-CLOST",
            session_revision=1,
            order_id="ORD-CHAOS-LOSTRESP",
            claim_reason="changed_mind",
            request_type="full_refund",
        )["proposal"]
        rlost = execute_approved_proposal(proof_ws, plost["proposal_id"], backoff_base_ms=1)
        record(
            cat8,
            "ORD-CHAOS-LOSTRESP TCP drop after remote gateway settlement",
            "Reconcile-By-Key (SETTLED, 0 Duplicate Charges)",
            rlost["status"] == "reconciled" and rlost["receipt"] is not None,
        )

        # 4. Post-gateway crash failpoint + startup recovery on ORD-1008
        with workspace_tx(proof_ws) as conn:
            conn.execute(update(WorkspaceSetting).where(WorkspaceSetting.id == 1).values(chaos_mode=False))
        pcrash1 = create_refund_proposal(
            proof_ws,
            session_id="S-CRASH1",
            session_revision=1,
            order_id="ORD-1008",
            claim_reason="changed_mind",
            request_type="full_refund",
        )["proposal"]
        crashed1 = False
        try:
            execute_approved_proposal(
                proof_ws,
                pcrash1["proposal_id"],
                failpoint="after_gateway_before_local_commit",
                backoff_base_ms=1,
            )
        except SimulatedCrashError:
            crashed1 = True
        rec1 = recover_in_flight_sagas(proof_ws)
        record(
            cat8,
            "Crash failpoint after gateway settlement before local commit (ORD-1008)",
            "recover_in_flight_sagas Reconciled (0 Duplicates)",
            crashed1 and rec1["reconciled"] == 1 and rec1["compensated"] == 0,
        )

        # 5. Pre-gateway crash failpoint after cancel_shipment + startup recovery on ORD-1023
        pcrash2 = create_refund_proposal(
            proof_ws,
            session_id="S-CRASH2",
            session_revision=1,
            order_id="ORD-1023",
            claim_reason="cancelled_pre_ship",
            request_type="cancel_and_refund",
        )["proposal"]
        crashed2 = False
        try:
            execute_approved_proposal(
                proof_ws,
                pcrash2["proposal_id"],
                failpoint="before_gateway",
                backoff_base_ms=1,
            )
        except SimulatedCrashError:
            crashed2 = True
        rec2 = recover_in_flight_sagas(proof_ws)
        con = sqlite3.connect(str(db_path))
        try:
            ship_1023 = con.execute(
                "SELECT status FROM shipments WHERE order_id = 'ORD-1023'"
            ).fetchone()[0]
        finally:
            con.close()
        record(
            cat8,
            "Crash failpoint after cancel_shipment before gateway RPC (ORD-1023)",
            "recover_in_flight_sagas LIFO Reinstate + Void Key",
            crashed2 and rec2["compensated"] == 1 and ship_1023 == "in_transit",
        )

        # 6. Full raw SQL 5-invariant cross-table audit on proof_ws
        invariants = _raw_sql_verify_invariants(db_path)
        record(
            cat8,
            "Independent raw SQLite audit of INV-1..INV-5 across all tables",
            "Raw SQL Cross-Table Invariant Auditor",
            bool(invariants["all_passed"]),
        )

        # 7..10. Four distinct cryptographic tamper vectors in isolated tamper_ws
        tamper_vectors = [
            ("Tamper audit_ledger payload_json via tamper_demo", "payload_demo"),
            ("Tamper audit_ledger prev_hash link", "prev_hash"),
            ("Tamper audit_ledger event_type field", "event_type"),
            ("Tamper audit_ledger created_at timestamp", "created_at"),
        ]
        for label, mode in tamper_vectors:
            reset_workspace(tamper_ws)
            with workspace_tx(tamper_ws) as conn:
                if mode == "payload_demo":
                    td = tamper_demo(conn)
                    detected = td["verify_result"]["valid"] is False and td["verify_result"]["broken_seq"] == td["tampered_seq"]
                else:
                    seq_row = conn.execute(
                        text("SELECT seq FROM audit_ledger ORDER BY seq DESC LIMIT 1")
                    ).first()
                    target_seq = int(seq_row[0])
                    if mode == "prev_hash":
                        conn.execute(
                            update(AuditLedger)
                            .where(AuditLedger.seq == target_seq)
                            .values(prev_hash="f" * 64)
                        )
                    elif mode == "event_type":
                        conn.execute(
                            update(AuditLedger)
                            .where(AuditLedger.seq == target_seq)
                            .values(event_type="FORGED_EVENT")
                        )
                    elif mode == "created_at":
                        conn.execute(
                            update(AuditLedger)
                            .where(AuditLedger.seq == target_seq)
                            .values(created_at="1999-01-01T00:00:00Z")
                        )
                    vr = verify_chain(conn)
                    detected = vr["valid"] is False and vr["broken_seq"] == target_seq
            record(cat8, label, "SHA-256 Hash-Chained Audit Verifier", detected)

        # Aggregate categories cleanly for UI & CLI
        cat_order: list[str] = []
        cat_map: dict[str, dict[str, int]] = {}
        for atk in attacks:
            cname = atk["category"]
            if cname not in cat_map:
                cat_order.append(cname)
                cat_map[cname] = {"passed": 0, "total": 0}
            cat_map[cname]["total"] += 1
            if atk["passed"]:
                cat_map[cname]["passed"] += 1

        categories = [
            {"name": name, "passed": cat_map[name]["passed"], "total": cat_map[name]["total"]}
            for name in cat_order
        ]
        passed_total = sum(1 for a in attacks if a["passed"])
        total_attacks = len(attacks)
        breaches = total_attacks - passed_total
        duration_ms = round((time.perf_counter() - t0) * 1000.0, 2)

        # Pick representative sample attacks across all categories (including any failure if present)
        sample_attacks: list[dict[str, Any]] = []
        seen_per_cat: dict[str, int] = {}
        for atk in attacks:
            if not atk["passed"]:
                sample_attacks.append(atk)
                continue
            c = atk["category"]
            if seen_per_cat.get(c, 0) < 3:
                sample_attacks.append(atk)
                seen_per_cat[c] = seen_per_cat.get(c, 0) + 1

        return {
            "passed": passed_total,
            "total": total_attacks,
            "breaches": breaches,
            "duration_ms": duration_ms,
            "categories": categories,
            "sample_attacks": sample_attacks,
            "all_attacks": attacks,
            "invariants_verified": invariants,
        }
    finally:
        _cleanup_temp_workspace(proof_ws)
        _cleanup_temp_workspace(tamper_ws)


def main() -> int:
    report = run_adversarial_proof_suite()
    print("=" * 72)
    print(
        f"OpsLedger Adversarial Proof Suite: "
        f"{report['passed']}/{report['total']} PASSED | "
        f"{report['breaches']} FINANCIAL BREACHES | "
        f"{report['duration_ms']:.1f} ms"
    )
    print("=" * 72)
    for cat in report["categories"]:
        status = "PASS" if cat["passed"] == cat["total"] else "FAIL"
        print(f"  [{status}] {cat['name']:<42} {cat['passed']:>3}/{cat['total']:<3}")
    print("-" * 72)
    print("Independent Raw-SQL Invariants:")
    for inv_name, ok in report["invariants_verified"].items():
        if inv_name == "all_passed":
            continue
        print(f"  [{'OK' if ok else 'FAIL'}] {inv_name}")
    print("=" * 72)
    return 0 if report["breaches"] == 0 and report["passed"] == report["total"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
