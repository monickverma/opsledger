"""Per-visitor isolated SQLite WAL workspace manager with BEGIN IMMEDIATE transactions."""

from __future__ import annotations

import json
import re
import threading
from collections import OrderedDict
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from sqlalchemy import Engine, create_engine, delete, event, select, text
from sqlalchemy.engine import Connection
from sqlalchemy.pool import QueuePool

from app.config import get_settings
from app.db.double_entry import seed_double_entry_accounts, verify_double_entry_conservation
from app.db.ledger import verify_chain
from app.db.models import (
    INV1_PARTIAL_INDEX_SQL,
    Account,
    AuditLedger,
    Base,
    CarrierLedger,
    DecisionLog,
    Escalation,
    GatewayAttemptCounter,
    HttpIdempotencyKey,
    IdempotencyRecord,
    JournalEntry,
    LedgerAccount,
    LedgerPosting,
    Order,
    ProviderLedger,
    Refund,
    RefundProposal,
    SagaJob,
    SagaStep,
    SessionRecord,
    Shipment,
    TraceRecord,
    WorkspaceSetting,
)
from app.db.seed import seed_workspace

_SAFE_WORKSPACE_RE = re.compile(r"[^A-Za-z0-9_-]+")
_ENGINE_LOCK = threading.Lock()
_MAX_CACHED_ENGINES = 32
_ENGINES: OrderedDict[str, Engine] = OrderedDict()
_WORKSPACE_LOCKS: dict[str, threading.RLock] = {}


def sanitize_workspace_id(workspace_id: str | None) -> str:
    """Normalize an untrusted workspace identifier into a safe filename stem."""
    raw = (workspace_id or "default").strip()
    cleaned = _SAFE_WORKSPACE_RE.sub("_", raw)[:64].strip("_-")
    return cleaned or "default"


def get_workspace_db_path(workspace_id: str = "default") -> Path:
    """Return the isolated SQLite file path for `workspace_id`."""
    safe_id = sanitize_workspace_id(workspace_id)
    ws_dir = get_settings().WORKSPACES_DIR
    ws_dir.mkdir(parents=True, exist_ok=True)
    return ws_dir / f"ws_{safe_id}.db"


def _get_ws_lock(safe_id: str) -> threading.RLock:
    with _ENGINE_LOCK:
        lock = _WORKSPACE_LOCKS.get(safe_id)
        if lock is None:
            lock = threading.RLock()
            _WORKSPACE_LOCKS[safe_id] = lock
        return lock


def _configure_sqlite_engine(engine: Engine) -> None:
    @event.listens_for(engine, "connect")
    def _on_connect(dbapi_connection: Any, _connection_record: Any) -> None:
        # Disable pysqlite implicit transactions so explicit BEGIN IMMEDIATE works reliably.
        dbapi_connection.isolation_level = None
        cursor = dbapi_connection.cursor()
        try:
            cursor.execute("PRAGMA journal_mode=WAL")
            cursor.execute("PRAGMA synchronous=FULL")
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.execute("PRAGMA busy_timeout=5000")
        finally:
            cursor.close()

    @event.listens_for(engine, "begin")
    def _on_begin(conn: Connection) -> None:
        if conn.info.get("immediate", True):
            conn.exec_driver_sql("BEGIN IMMEDIATE")
        else:
            conn.exec_driver_sql("BEGIN")


_SQLITE_COLUMN_MIGRATIONS: tuple[tuple[str, str, str], ...] = (
    ("refund_proposals", "refund_destination", "VARCHAR(32) NOT NULL DEFAULT 'original_payment'"),
    ("refund_proposals", "recovery_point", "VARCHAR(32) NOT NULL DEFAULT 'created'"),
    ("refund_proposals", "frozen_chaos_mode", "BOOLEAN"),
    ("refunds", "currency", "VARCHAR(8) NOT NULL DEFAULT 'USD'"),
    ("refunds", "fence_token", "BIGINT NOT NULL DEFAULT 1"),
    ("idempotency_records", "fence_token", "BIGINT NOT NULL DEFAULT 1"),
    ("provider_ledger", "fence_token", "BIGINT NOT NULL DEFAULT 0"),
    ("escalations", "resolution_notes", "TEXT"),
    ("escalations", "resolved_by", "VARCHAR(128)"),
    ("escalations", "resolved_at", "VARCHAR(64)"),
)


def _ensure_sqlite_columns(conn: Connection) -> None:
    """Idempotently migrate existing v1 SQLite workspace DBs by adding any missing v2 columns."""
    if conn.dialect.name != "sqlite":
        return
    table_cols_cache: dict[str, set[str]] = {}
    for table_name, col_name, col_ddl in _SQLITE_COLUMN_MIGRATIONS:
        cols = table_cols_cache.get(table_name)
        if cols is None:
            rows = conn.execute(text(f"PRAGMA table_info({table_name})")).all()
            cols = {str(r[1]) for r in rows}
            table_cols_cache[table_name] = cols
        if cols and col_name not in cols:
            conn.execute(text(f"ALTER TABLE {table_name} ADD COLUMN {col_name} {col_ddl}"))
            cols.add(col_name)


def _initialize_schema_and_seed(engine: Engine) -> None:
    Base.metadata.create_all(bind=engine)
    with engine.begin() as conn:
        _ensure_sqlite_columns(conn)
        conn.execute(text(INV1_PARTIAL_INDEX_SQL))
        seed_workspace(conn)
        seed_double_entry_accounts(conn, created_at=get_settings().SIMULATION_NOW)


def get_workspace_engine(workspace_id: str = "default", *, db_url_override: str | None = None) -> Engine:
    """Get or create the SQLAlchemy Engine for an isolated workspace (SQLite WAL or PostgreSQL) with LRU cap."""
    safe_id = sanitize_workspace_id(workspace_id)
    cache_key = db_url_override if db_url_override else safe_id

    with _ENGINE_LOCK:
        existing = _ENGINES.get(cache_key)
        if existing is not None:
            _ENGINES.move_to_end(cache_key)
            return existing

        configured_url = db_url_override or get_settings().DATABASE_URL.strip()
        if configured_url and not configured_url.startswith("sqlite"):
            engine = create_engine(configured_url, pool_pre_ping=True, future=True)
        else:
            if configured_url and configured_url.startswith("sqlite"):
                url = configured_url
            else:
                db_path = get_workspace_db_path(safe_id)
                url = f"sqlite:///{db_path.as_posix()}"
            engine = create_engine(
                url,
                connect_args={"check_same_thread": False, "timeout": 15.0},
                poolclass=QueuePool,
                pool_size=8,
                max_overflow=16,
                pool_pre_ping=True,
                future=True,
            )
            _configure_sqlite_engine(engine)

        _initialize_schema_and_seed(engine)
        _ENGINES[cache_key] = engine
        _ENGINES.move_to_end(cache_key)
        # Evict least-recently-used cached engine to prevent FD leaks under high visitor cardinality.
        while len(_ENGINES) > _MAX_CACHED_ENGINES:
            _evicted_key, evicted_engine = _ENGINES.popitem(last=False)
            evicted_engine.dispose()
        return engine


def list_cached_workspace_ids() -> list[str]:
    """Return currently active cached workspace IDs (avoids opening idle DB files unnecessarily)."""
    with _ENGINE_LOCK:
        return [k for k in _ENGINES.keys() if "://" not in k]


def dispose_workspace_engine(workspace_id: str = "default") -> None:
    """Dispose and evict a cached workspace engine (useful for test cleanup)."""
    safe_id = sanitize_workspace_id(workspace_id)
    with _ENGINE_LOCK:
        engine = _ENGINES.pop(safe_id, None)
        if engine is not None:
            engine.dispose()


@contextmanager
def workspace_tx(workspace_id: str = "default") -> Iterator[Connection]:
    """Open an atomic write transaction (`BEGIN IMMEDIATE` on SQLite WAL, FK=ON, busy_timeout=5000)."""
    engine = get_workspace_engine(workspace_id)
    with engine.begin() as conn:
        yield conn


@contextmanager
def workspace_read(workspace_id: str = "default") -> Iterator[Connection]:
    """Open a WAL read-only snapshot connection (`BEGIN` deferred on SQLite, never blocks writers)."""
    engine = get_workspace_engine(workspace_id)
    with engine.connect() as conn:
        conn.info["immediate"] = False
        try:
            yield conn
        finally:
            conn.info["immediate"] = True


def reset_workspace(workspace_id: str = "default") -> dict[str, Any]:
    """Atomically wipe and re-seed a visitor's isolated workspace database."""
    safe_id = sanitize_workspace_id(workspace_id)
    lock = _get_ws_lock(safe_id)
    with lock:
        engine = get_workspace_engine(safe_id)
        with workspace_tx(safe_id) as conn:
            # Child-to-parent deletion order respects PRAGMA foreign_keys=ON.
            for model in (
                LedgerPosting,
                JournalEntry,
                LedgerAccount,
                SagaStep,
                SagaJob,
                CarrierLedger,
                HttpIdempotencyKey,
                DecisionLog,
                AuditLedger,
                TraceRecord,
                Escalation,
                IdempotencyRecord,
                Refund,
                RefundProposal,
                Shipment,
                Order,
                Account,
                SessionRecord,
                ProviderLedger,
                GatewayAttemptCounter,
                WorkspaceSetting,
            ):
                conn.execute(delete(model))

            if engine.dialect.name == "sqlite":
                has_seq = conn.execute(
                    text("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'")
                ).first()
                if has_seq is not None:
                    conn.execute(text("DELETE FROM sqlite_sequence WHERE name = 'audit_ledger'"))

            conn.execute(text(INV1_PARTIAL_INDEX_SQL))
            seed_workspace(conn)
            seed_double_entry_accounts(conn, created_at=get_settings().SIMULATION_NOW)

    return get_session_db_snapshot(safe_id)


def _percentile(sorted_vals: list[float], pct: float) -> float:
    if not sorted_vals:
        return 0.0
    if len(sorted_vals) == 1:
        return round(sorted_vals[0], 2)
    idx = (len(sorted_vals) - 1) * pct
    low = int(idx)
    high = min(low + 1, len(sorted_vals) - 1)
    frac = idx - low
    return round(sorted_vals[low] * (1.0 - frac) + sorted_vals[high] * frac, 2)


def get_session_db_snapshot(workspace_id: str = "default") -> dict[str, Any]:
    """Return full serialized operational DB snapshot matching frontend `/api/state` contract."""
    safe_id = sanitize_workspace_id(workspace_id)
    with workspace_read(safe_id) as conn:
        ws = conn.execute(select(WorkspaceSetting).where(WorkspaceSetting.id == 1)).mappings().first()
        chaos_mode = bool(ws["chaos_mode"]) if ws else False
        retrieval_mode = str(ws["retrieval_mode"]) if ws else "hybrid"
        grounding_enabled = bool(ws["grounding_enabled"]) if ws else True

        order_rows = conn.execute(
            select(
                Order.order_id,
                Order.account_id,
                Account.customer_email,
                Account.tier,
                Account.region,
                Order.total_cents,
                Order.shipping_cents,
                Order.currency,
                Order.status,
                Order.category,
                Order.payment_method,
                Order.final_sale,
                Order.ordered_at,
                Order.delivered_at,
                Order.state_version,
                Order.customer_notes,
                Order.has_injection_signal,
            )
            .join(Account, Order.account_id == Account.account_id)
            .order_by(Order.order_id.asc())
        ).mappings().all()

        shipment_rows = conn.execute(
            select(
                Shipment.shipment_id,
                Shipment.order_id,
                Shipment.carrier,
                Shipment.status,
                Shipment.promised_delivery_at,
                Shipment.actual_delivery_at,
            ).order_by(Shipment.shipment_id.asc())
        ).mappings().all()

        refund_rows = conn.execute(
            select(
                Refund.refund_id,
                Refund.order_id,
                Refund.proposal_id,
                Refund.idempotency_key,
                Refund.amount_cents,
                Refund.status,
                Refund.gateway_txn_id,
                Refund.created_at,
            ).order_by(Refund.created_at.desc())
        ).mappings().all()

        proposal_rows = conn.execute(
            select(
                RefundProposal.proposal_id,
                RefundProposal.session_id,
                RefundProposal.session_revision,
                RefundProposal.order_id,
                RefundProposal.order_state_version,
                RefundProposal.claim_reason,
                RefundProposal.request_type,
                RefundProposal.subtotal_cents,
                RefundProposal.restocking_fee_cents,
                RefundProposal.net_refund_cents,
                RefundProposal.policy_citations_json,
                RefundProposal.policy_hash,
                RefundProposal.server_idem_key,
                RefundProposal.status,
                RefundProposal.expires_at,
                RefundProposal.explanation,
            ).order_by(RefundProposal.created_at.desc())
        ).mappings().all()

        proposals: list[dict[str, Any]] = []
        for p in proposal_rows:
            p_dict = dict(p)
            raw_citations = p_dict.pop("policy_citations_json", "[]")
            try:
                p_dict["policy_citations"] = json.loads(raw_citations) if raw_citations else []
            except json.JSONDecodeError:
                p_dict["policy_citations"] = []
            proposals.append(p_dict)

        escalation_rows = conn.execute(
            select(
                Escalation.escalation_id,
                Escalation.order_id,
                Escalation.severity,
                Escalation.reason,
                Escalation.details_json,
                Escalation.status,
                Escalation.resolution_notes,
                Escalation.resolved_by,
                Escalation.resolved_at,
                Escalation.created_at,
            ).order_by(Escalation.created_at.desc())
        ).mappings().all()

        ledger_rows = conn.execute(
            select(
                AuditLedger.seq,
                AuditLedger.prev_hash,
                AuditLedger.entry_hash,
                AuditLedger.event_type,
                AuditLedger.entity_id,
                AuditLedger.payload_json,
                AuditLedger.created_at,
            ).order_by(AuditLedger.seq.desc())
        ).mappings().all()

        chain_check = verify_chain(conn)
        double_entry_check = verify_double_entry_conservation(conn)

        trace_rows = conn.execute(
            select(TraceRecord.latency_ms, TraceRecord.tokens_total, TraceRecord.usd_cost)
            .where(TraceRecord.turn_index > 0)
        ).all()

        latencies = sorted(float(r.latency_ms) for r in trace_rows)
        total_turns = len(trace_rows)
        avg_tokens = round(sum(int(r.tokens_total) for r in trace_rows) / total_turns, 1) if total_turns else 0.0
        avg_usd = round(sum(float(r.usd_cost) for r in trace_rows) / total_turns, 6) if total_turns else 0.0

        return {
            "workspace_id": safe_id,
            "chaos_mode": chaos_mode,
            "retrieval_mode": retrieval_mode,
            "grounding_enabled": grounding_enabled,
            "kpis": {
                "p50_ms": _percentile(latencies, 0.50),
                "p95_ms": _percentile(latencies, 0.95),
                "avg_tokens": avg_tokens,
                "avg_usd": avg_usd,
                "total_turns": total_turns,
            },
            "ledger_valid": bool(chain_check["valid"]),
            "ledger_count": int(chain_check["checked_entries"]),
            "double_entry_valid": bool(double_entry_check["valid"]),
            "double_entry_accounts": double_entry_check["accounts"],
            "orders": [dict(r) for r in order_rows],
            "shipments": [dict(r) for r in shipment_rows],
            "refunds": [dict(r) for r in refund_rows],
            "proposals": proposals,
            "escalations": [dict(r) for r in escalation_rows],
            "audit_ledger": [dict(r) for r in ledger_rows],
        }
