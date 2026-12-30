"""Append-only SHA-256 hash-chained audit ledger with cryptographic verification & tamper demo."""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.engine import Connection
from sqlalchemy.orm import Session

from app.config import format_utc_iso, get_settings
from app.db.models import AuditLedger

GENESIS_HASH = "0" * 64


def _canonical_json(payload: Any) -> str:
    return json.dumps(payload, sort_keys=True, separators=(",", ":"), default=str)


def compute_entry_hash(
    prev_hash: str,
    event_type: str,
    entity_id: str,
    payload_json: str,
    created_at: str,
) -> str:
    """Compute deterministic SHA-256 hash linking an audit ledger entry to `prev_hash`."""
    material = f"{prev_hash}|{event_type}|{entity_id}|{payload_json}|{created_at}"
    return hashlib.sha256(material.encode("utf-8")).hexdigest()


def append_ledger(
    conn: Connection | Session,
    event_type: str,
    entity_id: str,
    payload: dict[str, Any] | list[Any] | str,
    *,
    created_at: str | None = None,
) -> dict[str, Any]:
    """Append a tamper-evident entry to `audit_ledger` chained to the previous entry's hash."""
    stmt = select(AuditLedger.seq, AuditLedger.entry_hash).order_by(AuditLedger.seq.desc()).limit(1)
    # Prevent SHA-256 chain forks under PostgreSQL READ COMMITTED concurrent writes.
    dialect_name = getattr(getattr(conn, "dialect", None), "name", "sqlite")
    if dialect_name != "sqlite":
        stmt = stmt.with_for_update()
    last_row = conn.execute(stmt).first()
    prev_hash = last_row.entry_hash if last_row is not None else GENESIS_HASH

    payload_json = payload if isinstance(payload, str) else _canonical_json(payload)
    ts = created_at or format_utc_iso(datetime.now(timezone.utc))
    entry_hash = compute_entry_hash(prev_hash, event_type, entity_id, payload_json, ts)

    result = conn.execute(
        AuditLedger.__table__.insert().values(
            prev_hash=prev_hash,
            entry_hash=entry_hash,
            event_type=event_type,
            entity_id=entity_id,
            payload_json=payload_json,
            created_at=ts,
        )
    )
    seq = int(result.inserted_primary_key[0]) if result.inserted_primary_key else 0
    return {
        "seq": seq,
        "prev_hash": prev_hash,
        "entry_hash": entry_hash,
        "event_type": event_type,
        "entity_id": entity_id,
        "payload_json": payload_json,
        "created_at": ts,
    }


def verify_chain(conn: Connection | Session) -> dict[str, Any]:
    """Verify full SHA-256 chain continuity and entry integrity across `audit_ledger`."""
    rows = conn.execute(
        select(
            AuditLedger.seq,
            AuditLedger.prev_hash,
            AuditLedger.entry_hash,
            AuditLedger.event_type,
            AuditLedger.entity_id,
            AuditLedger.payload_json,
            AuditLedger.created_at,
        ).order_by(AuditLedger.seq.asc())
    ).all()

    expected_prev = GENESIS_HASH
    for row in rows:
        if row.prev_hash != expected_prev:
            return {
                "valid": False,
                "checked_entries": len(rows),
                "broken_seq": int(row.seq),
                "message": (
                    f"Chain break at seq={row.seq}: expected prev_hash={expected_prev[:12]}..., "
                    f"found {row.prev_hash[:12]}..."
                ),
            }
        recomputed = compute_entry_hash(
            row.prev_hash,
            row.event_type,
            row.entity_id,
            row.payload_json,
            row.created_at,
        )
        if recomputed != row.entry_hash:
            return {
                "valid": False,
                "checked_entries": len(rows),
                "broken_seq": int(row.seq),
                "message": (
                    f"Payload tamper detected at seq={row.seq} ({row.event_type}/{row.entity_id}): "
                    f"entry_hash mismatch."
                ),
            }
        expected_prev = row.entry_hash

    return {
        "valid": True,
        "checked_entries": len(rows),
        "broken_seq": None,
        "message": f"Verified {len(rows)} hash-chained ledger entries with 0 integrity faults.",
    }


def tamper_demo(conn: Connection | Session) -> dict[str, Any]:
    """Deliberately mutate the latest audit payload in-place to prove cryptographic tamper detection."""
    row = conn.execute(
        select(AuditLedger.seq, AuditLedger.payload_json)
        .order_by(AuditLedger.seq.desc())
        .limit(1)
    ).first()

    if row is None:
        settings = get_settings()
        inserted = append_ledger(
            conn,
            event_type="LEDGER_GENESIS",
            entity_id="SYSTEM",
            payload={"note": "Seeded entry prior to tamper demo"},
            created_at=settings.SIMULATION_NOW,
        )
        target_seq = inserted["seq"]
        original_payload = inserted["payload_json"]
    else:
        target_seq = int(row.seq)
        original_payload = str(row.payload_json)

    tampered_payload = _canonical_json(
        {
            "tampered": True,
            "injected_override": "amount_cents=999999",
            "original_excerpt": original_payload[:80],
        }
    )
    conn.execute(
        update(AuditLedger)
        .where(AuditLedger.seq == target_seq)
        .values(payload_json=tampered_payload)
    )
    verify_result = verify_chain(conn)
    return {
        "tampered_seq": target_seq,
        "verify_result": verify_result,
    }
