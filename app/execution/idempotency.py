"""Server-owned idempotency key derivation, payload-hash verification, lease management & Kleppmann fencing."""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Literal

from sqlalchemy import insert, select, update
from sqlalchemy.engine import Connection
from sqlalchemy.orm import Session

from app.config import format_utc_iso, get_settings, parse_utc_iso
from app.db.models import IdempotencyRecord


class PayloadMismatchError(RuntimeError):
    """Raised (HTTP 409 PAYLOAD_MISMATCH) when an idempotency key is reused with altered payload."""

    status_code = 409
    code = "PAYLOAD_MISMATCH"


class IdempotencyConflictError(RuntimeError):
    """Raised (HTTP 409 IN_FLIGHT_DUPLICATE) when an idempotency key is currently locked in-flight."""

    status_code = 409
    code = "IN_FLIGHT_DUPLICATE"


class StaleFenceTokenError(RuntimeError):
    """Raised when a resurrected zombie worker attempts to write with a superseded Kleppmann fence token."""

    status_code = 409
    code = "STALE_FENCE_TOKEN"


@dataclass(frozen=True)
class IdempotencyClaimResult:
    """Result of atomically claiming a server-owned idempotency key."""

    action: Literal["acquired", "reacquired_expired_lease", "replay", "in_flight", "failed_replay"]
    key: str
    request_hash: str
    fence_token: int = 1
    cached_response: dict[str, Any] | None = None


def compute_server_idem_key(order_id: str, proposal_id: str, request_type: str) -> str:
    """Deterministic server-owned idempotency key (never supplied by LLM or client)."""
    raw = f"refund:{order_id}:{proposal_id}:{request_type}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def compute_request_hash(payload: dict[str, Any]) -> str:
    """Canonical SHA-256 fingerprint of execution parameters to detect 409 PAYLOAD_MISMATCH."""
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def claim_idempotency_key(
    conn: Connection | Session,
    key: str,
    request_hash: str,
    *,
    lease_seconds: int | None = None,
    now: datetime | None = None,
) -> IdempotencyClaimResult:
    """Atomically claim or inspect an idempotency record inside an active BEGIN IMMEDIATE tx."""
    clock = now if now is not None else datetime.now(timezone.utc)
    ttl = lease_seconds if lease_seconds is not None else get_settings().IDEMPOTENCY_LEASE_SECONDS
    now_iso = format_utc_iso(clock)
    lease_iso = format_utc_iso(clock + timedelta(seconds=ttl))

    existing = conn.execute(
        select(IdempotencyRecord).where(IdempotencyRecord.key == key)
    ).mappings().first()

    if existing is None:
        conn.execute(
            insert(IdempotencyRecord).values(
                key=key,
                request_hash=request_hash,
                status="in_progress",
                fence_token=1,
                response_json=None,
                lease_expires_at=lease_iso,
                created_at=now_iso,
                updated_at=now_iso,
            )
        )
        return IdempotencyClaimResult(
            action="acquired",
            key=key,
            request_hash=request_hash,
            fence_token=1,
        )

    # Strict payload hash equality check (409 PAYLOAD_MISMATCH)
    if str(existing["request_hash"]) != request_hash:
        raise PayloadMismatchError(
            f"PAYLOAD_MISMATCH: Idempotency key {key[:16]}... reused with a different request payload."
        )

    status = str(existing["status"])
    current_token = int(existing.get("fence_token") or 1)
    cached = json.loads(existing["response_json"]) if existing["response_json"] else None

    if status == "completed":
        return IdempotencyClaimResult(
            action="replay",
            key=key,
            request_hash=request_hash,
            fence_token=current_token,
            cached_response=cached,
        )

    if status == "failed":
        return IdempotencyClaimResult(
            action="failed_replay",
            key=key,
            request_hash=request_hash,
            fence_token=current_token,
            cached_response=cached,
        )

    # status == "in_progress": verify whether the lease has expired (crash takeover with monotonic fence_token)
    lease_str = existing["lease_expires_at"]
    if lease_str and clock > parse_utc_iso(str(lease_str)):
        new_token = current_token + 1
        upd = conn.execute(
            update(IdempotencyRecord)
            .where(
                IdempotencyRecord.key == key,
                IdempotencyRecord.status == "in_progress",
                IdempotencyRecord.fence_token == current_token,
            )
            .values(
                fence_token=new_token,
                lease_expires_at=lease_iso,
                updated_at=now_iso,
            )
        )
        if upd.rowcount == 1:
            return IdempotencyClaimResult(
                action="reacquired_expired_lease",
                key=key,
                request_hash=request_hash,
                fence_token=new_token,
            )

    return IdempotencyClaimResult(
        action="in_flight",
        key=key,
        request_hash=request_hash,
        fence_token=current_token,
        cached_response=cached,
    )


def force_increment_fence_token(
    conn: Connection | Session,
    key: str,
    *,
    lease_seconds: int | None = None,
    now: datetime | None = None,
) -> int:
    """Atomically increment fence_token for crash-recovery takeover (cold startup or expired lease)."""
    clock = now if now is not None else datetime.now(timezone.utc)
    ttl = lease_seconds if lease_seconds is not None else get_settings().IDEMPOTENCY_LEASE_SECONDS
    now_iso = format_utc_iso(clock)
    lease_iso = format_utc_iso(clock + timedelta(seconds=ttl))

    existing = conn.execute(
        select(IdempotencyRecord).where(IdempotencyRecord.key == key)
    ).mappings().first()
    if existing is None:
        return 1

    new_token = int(existing.get("fence_token") or 1) + 1
    conn.execute(
        update(IdempotencyRecord)
        .where(IdempotencyRecord.key == key)
        .values(
            fence_token=new_token,
            lease_expires_at=lease_iso,
            updated_at=now_iso,
        )
    )
    return new_token


def complete_idempotency_key(
    conn: Connection | Session,
    key: str,
    response: dict[str, Any],
    *,
    status: Literal["completed", "failed"] = "completed",
    expected_fence_token: int | None = None,
    now: datetime | None = None,
) -> None:
    """Persist terminal idempotency outcome and cached receipt JSON (guarded by Kleppmann fence_token)."""
    clock = now if now is not None else datetime.now(timezone.utc)
    now_iso = format_utc_iso(clock)
    stmt = update(IdempotencyRecord).where(IdempotencyRecord.key == key)
    if expected_fence_token is not None:
        stmt = stmt.where(IdempotencyRecord.fence_token == expected_fence_token)

    res = conn.execute(
        stmt.values(
            status=status,
            response_json=json.dumps(response, sort_keys=True, default=str),
            lease_expires_at=None,
            updated_at=now_iso,
        )
    )
    if expected_fence_token is not None and res.rowcount != 1:
        raise StaleFenceTokenError(
            f"STALE_FENCE_TOKEN: Idempotency key {key[:16]}... fence_token={expected_fence_token} "
            "was superseded by a newer worker."
        )
