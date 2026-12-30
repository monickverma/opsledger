"""Isolated PaymentGateway backed by `provider_ledger` with Chaos Mode, FaultSchedule & Kleppmann fencing.

Models an independent external payment processor:
- Writes strictly to `provider_ledger` keyed by `idempotency_key` (UNIQUE).
- Enforces Kleppmann monotonic `fence_token` on settlement/void calls so resurrected zombie workers
  cannot overwrite or void a newer worker's settled transaction.
- Supports both seeded Chaos Mode demo orders (`ORD-CHAOS-503`, `ORD-CHAOS-PARTIAL`,
  `ORD-CHAOS-LOSTRESP`) and general injectable `FaultSchedule` for 200-seed VOPR DST.
- Provides explicit `reconcile_by_key(...)` and `void_key(...)`.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import insert, select, update
from sqlalchemy.engine import Connection
from sqlalchemy.orm import Session

from app.config import format_utc_iso
from app.db.models import GatewayAttemptCounter, ProviderLedger
from app.db.session import workspace_tx
from app.execution.resilience import FaultSchedule


class GatewayError(RuntimeError):
    """Base error raised by PaymentGateway."""

    def __init__(self, message: str, *, status_code: int = 500) -> None:
        super().__init__(message)
        self.status_code = status_code


class GatewayTransientError(GatewayError):
    """Retryable HTTP 503 transient outage from PaymentGateway."""

    def __init__(self, message: str, *, status_code: int = 503, attempt: int = 1) -> None:
        super().__init__(message, status_code=status_code)
        self.attempt = attempt


class GatewayTimeoutError(GatewayError):
    """Uncertain-outcome gateway timeout (settlement status MUST be reconciled before retry/rollback)."""

    def __init__(
        self,
        message: str,
        *,
        status_code: int = 504,
        committed_before_drop: bool = False,
    ) -> None:
        super().__init__(message, status_code=status_code)
        self.committed_before_drop = committed_before_drop


class GatewayKeyVoidedError(GatewayError):
    """Raised when attempting to settle an idempotency key previously voided by reconciliation."""

    def __init__(self, message: str) -> None:
        super().__init__(message, status_code=409)


class GatewayPayloadMismatchError(GatewayError):
    """Raised when an existing provider idempotency key is reused with different order/amount."""

    def __init__(self, message: str) -> None:
        super().__init__(message, status_code=409)


class GatewayStaleFenceError(GatewayError):
    """Raised when a stale zombie worker attempts a gateway write with a superseded fence_token."""

    def __init__(self, message: str) -> None:
        super().__init__(message, status_code=409)


@dataclass(frozen=True)
class GatewayReceipt:
    """Immutable external gateway settlement receipt."""

    txn_id: str
    idempotency_key: str
    order_id: str
    amount_cents: int
    status: str
    status_code: int = 200
    deduplicated: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {
            "txn_id": self.txn_id,
            "idempotency_key": self.idempotency_key,
            "order_id": self.order_id,
            "amount_cents": self.amount_cents,
            "status": self.status,
            "status_code": self.status_code,
            "deduplicated": self.deduplicated,
        }


class PaymentGateway:
    """External PaymentGateway simulator backed by isolated `provider_ledger` table."""

    @staticmethod
    def _increment_attempt(conn: Connection | Session, counter_key: str) -> int:
        row = conn.execute(
            select(GatewayAttemptCounter.attempts).where(
                GatewayAttemptCounter.idempotency_key == counter_key
            )
        ).first()
        if row is None:
            conn.execute(
                insert(GatewayAttemptCounter).values(idempotency_key=counter_key, attempts=1)
            )
            return 1
        new_count = int(row.attempts) + 1
        conn.execute(
            update(GatewayAttemptCounter)
            .where(GatewayAttemptCounter.idempotency_key == counter_key)
            .values(attempts=new_count)
        )
        return new_count

    @classmethod
    def _execute_charge_in_tx(
        cls,
        conn: Connection | Session,
        *,
        order_id: str,
        amount_cents: int,
        idempotency_key: str,
        chaos_mode: bool = False,
        fence_token: int = 0,
        fault_schedule: FaultSchedule | None = None,
    ) -> dict[str, Any]:
        if amount_cents <= 0:
            raise ValueError("Gateway refund amount_cents must be positive integer cents")

        # 1. Provider-side idempotency & Kleppmann fence lookup in isolated provider_ledger
        existing = conn.execute(
            select(ProviderLedger).where(ProviderLedger.idempotency_key == idempotency_key)
        ).mappings().first()
        if existing is not None:
            existing_fence = int(existing.get("fence_token") or 0)
            if fence_token > 0 and existing_fence > fence_token:
                return {
                    "action": "stale_fence",
                    "message": (
                        f"Stale fence_token={fence_token} rejected by gateway "
                        f"(authoritative fence_token={existing_fence})."
                    ),
                }
            if existing["status"] == "VOIDED":
                return {
                    "action": "voided",
                    "message": f"Idempotency key {idempotency_key[:16]}... was previously VOIDED at gateway.",
                }
            if existing["order_id"] != order_id or int(existing["amount_cents"]) != amount_cents:
                return {
                    "action": "mismatch",
                    "message": (
                        f"Provider key {idempotency_key[:16]}... payload mismatch "
                        f"(existing order={existing['order_id']}, amount={existing['amount_cents']})."
                    ),
                }
            return {
                "action": "ok",
                "receipt": GatewayReceipt(
                    txn_id=str(existing["txn_id"]),
                    idempotency_key=idempotency_key,
                    order_id=order_id,
                    amount_cents=amount_cents,
                    status=str(existing["status"]),
                    status_code=200,
                    deduplicated=True,
                ),
            }

        attempt = cls._increment_attempt(conn, idempotency_key)

        # 2. General injectable FaultSchedule (takes priority over demo order IDs when set)
        if fault_schedule is not None:
            if fault_schedule.gateway_503_attempts > 0 and attempt <= fault_schedule.gateway_503_attempts:
                return {
                    "action": "503",
                    "attempt": attempt,
                    "message": f"PaymentGateway 503 Service Unavailable for {order_id} (attempt {attempt}).",
                }
            if fault_schedule.gateway_timeout_uncommitted:
                return {
                    "action": "timeout",
                    "committed": False,
                    "message": f"PaymentGateway 504 timeout on {order_id}; settlement did NOT commit.",
                }
            if fault_schedule.gateway_timeout_committed:
                txn_id = f"GW-{uuid.uuid4().hex[:12].upper()}"
                now = format_utc_iso(datetime.now(timezone.utc))
                conn.execute(
                    insert(ProviderLedger).values(
                        txn_id=txn_id,
                        idempotency_key=idempotency_key,
                        order_id=order_id,
                        amount_cents=amount_cents,
                        status="SETTLED",
                        fence_token=max(0, fence_token),
                        created_at=now,
                    )
                )
                return {
                    "action": "timeout",
                    "committed": True,
                    "txn_id": txn_id,
                    "message": (
                        f"PaymentGateway TCP connection dropped after settling {txn_id} for {order_id} "
                        "(lost response — requires reconciliation)."
                    ),
                }

        # 3. Deterministic Chaos Fault Injection for seeded showcase orders
        if chaos_mode and fault_schedule is None:
            if order_id == "ORD-CHAOS-503" and attempt <= 2:
                return {
                    "action": "503",
                    "attempt": attempt,
                    "message": f"PaymentGateway 503 Service Unavailable for {order_id} (attempt {attempt}/3).",
                }
            if order_id == "ORD-CHAOS-PARTIAL":
                return {
                    "action": "timeout",
                    "committed": False,
                    "message": f"PaymentGateway 504 timeout on {order_id}; settlement did NOT commit.",
                }
            if order_id == "ORD-CHAOS-LOSTRESP":
                txn_id = f"GW-{uuid.uuid4().hex[:12].upper()}"
                now = format_utc_iso(datetime.now(timezone.utc))
                conn.execute(
                    insert(ProviderLedger).values(
                        txn_id=txn_id,
                        idempotency_key=idempotency_key,
                        order_id=order_id,
                        amount_cents=amount_cents,
                        status="SETTLED",
                        fence_token=max(0, fence_token),
                        created_at=now,
                    )
                )
                return {
                    "action": "timeout",
                    "committed": True,
                    "txn_id": txn_id,
                    "message": (
                        f"PaymentGateway TCP connection dropped after settling {txn_id} for {order_id} "
                        "(lost response — requires reconciliation)."
                    ),
                }

        # 4. Normal Settlement
        txn_id = f"GW-{uuid.uuid4().hex[:12].upper()}"
        now = format_utc_iso(datetime.now(timezone.utc))
        conn.execute(
            insert(ProviderLedger).values(
                txn_id=txn_id,
                idempotency_key=idempotency_key,
                order_id=order_id,
                amount_cents=amount_cents,
                status="SETTLED",
                fence_token=max(0, fence_token),
                created_at=now,
            )
        )
        return {
            "action": "ok",
            "receipt": GatewayReceipt(
                txn_id=txn_id,
                idempotency_key=idempotency_key,
                order_id=order_id,
                amount_cents=amount_cents,
                status="SETTLED",
                status_code=200,
                deduplicated=False,
            ),
        }

    @staticmethod
    def _raise_or_return(outcome: dict[str, Any]) -> GatewayReceipt:
        action = outcome["action"]
        if action == "ok":
            return outcome["receipt"]
        if action == "503":
            raise GatewayTransientError(outcome["message"], status_code=503, attempt=int(outcome["attempt"]))
        if action == "timeout":
            raise GatewayTimeoutError(
                outcome["message"],
                status_code=504,
                committed_before_drop=bool(outcome["committed"]),
            )
        if action == "voided":
            raise GatewayKeyVoidedError(outcome["message"])
        if action == "mismatch":
            raise GatewayPayloadMismatchError(outcome["message"])
        if action == "stale_fence":
            raise GatewayStaleFenceError(outcome["message"])
        raise GatewayError(f"Unexpected gateway outcome: {action}")

    @classmethod
    def charge(
        cls,
        conn: Connection | Session,
        *,
        order_id: str,
        amount_cents: int,
        idempotency_key: str,
        chaos_mode: bool = False,
        fence_token: int = 0,
        fault_schedule: FaultSchedule | None = None,
    ) -> GatewayReceipt:
        """Execute a gateway refund using an existing connection (for unit tests / direct calls)."""
        outcome = cls._execute_charge_in_tx(
            conn,
            order_id=order_id,
            amount_cents=amount_cents,
            idempotency_key=idempotency_key,
            chaos_mode=chaos_mode,
            fence_token=fence_token,
            fault_schedule=fault_schedule,
        )
        return cls._raise_or_return(outcome)

    @classmethod
    def charge_autonomous(
        cls,
        workspace_id: str,
        *,
        order_id: str,
        amount_cents: int,
        idempotency_key: str,
        chaos_mode: bool = False,
        fence_token: int = 0,
        fault_schedule: FaultSchedule | None = None,
    ) -> GatewayReceipt:
        """Execute a gateway refund in its own committed provider transaction before raising faults."""
        with workspace_tx(workspace_id) as conn:
            outcome = cls._execute_charge_in_tx(
                conn,
                order_id=order_id,
                amount_cents=amount_cents,
                idempotency_key=idempotency_key,
                chaos_mode=chaos_mode,
                fence_token=fence_token,
                fault_schedule=fault_schedule,
            )
        return cls._raise_or_return(outcome)

    @classmethod
    def reconcile_by_key(
        cls,
        conn: Connection | Session,
        idempotency_key: str,
        *,
        fault_schedule: FaultSchedule | None = None,
    ) -> dict[str, Any]:
        """Query the external `provider_ledger` to resolve uncertain gateway outcomes."""
        if fault_schedule is not None and fault_schedule.gateway_reconcile_errors > 0:
            attempt = cls._increment_attempt(conn, f"reconcile:{idempotency_key}")
            if attempt <= fault_schedule.gateway_reconcile_errors:
                raise GatewayTransientError(
                    f"PaymentGateway reconcile endpoint 503 outage (probe {attempt}).",
                    status_code=503,
                    attempt=attempt,
                )

        row = conn.execute(
            select(ProviderLedger).where(ProviderLedger.idempotency_key == idempotency_key)
        ).mappings().first()
        if row is None:
            return {
                "status": "NOT_FOUND",
                "idempotency_key": idempotency_key,
                "txn_id": None,
                "order_id": None,
                "amount_cents": None,
            }
        return {
            "status": str(row["status"]),
            "idempotency_key": idempotency_key,
            "txn_id": str(row["txn_id"]),
            "order_id": str(row["order_id"]),
            "amount_cents": int(row["amount_cents"]),
        }

    @classmethod
    def reconcile_by_key_autonomous(
        cls,
        workspace_id: str,
        idempotency_key: str,
        *,
        fault_schedule: FaultSchedule | None = None,
    ) -> dict[str, Any]:
        """Reconcile against `provider_ledger` using an autonomous connection."""
        with workspace_tx(workspace_id) as conn:
            return cls.reconcile_by_key(conn, idempotency_key, fault_schedule=fault_schedule)

    @staticmethod
    def void_key(
        conn: Connection | Session,
        idempotency_key: str,
        *,
        order_id: str = "UNKNOWN",
        amount_cents: int = 0,
        fence_token: int = 0,
        fault_schedule: FaultSchedule | None = None,
    ) -> dict[str, Any]:
        """Insert a VOIDED tombstone for an unsettled key; if already SETTLED, return SETTLED (voided=False)!"""
        existing = conn.execute(
            select(ProviderLedger).where(ProviderLedger.idempotency_key == idempotency_key)
        ).mappings().first()
        if existing is not None:
            existing_fence = int(existing.get("fence_token") or 0)
            if fence_token > 0 and existing_fence > fence_token:
                raise GatewayStaleFenceError(
                    f"Stale fence_token={fence_token} cannot void key owned by fence_token={existing_fence}."
                )
            if existing["status"] == "SETTLED":
                return {
                    "status": "SETTLED",
                    "voided": False,
                    "txn_id": str(existing["txn_id"]),
                    "idempotency_key": idempotency_key,
                }
            return {
                "status": "VOIDED",
                "voided": True,
                "txn_id": str(existing["txn_id"]),
                "idempotency_key": idempotency_key,
            }

        # Fault injection: simulate late remote settlement beating our void_key request!
        if fault_schedule is not None and fault_schedule.gateway_void_race_settled:
            txn_id = f"GW-RACE-{uuid.uuid4().hex[:10].upper()}"
            now = format_utc_iso(datetime.now(timezone.utc))
            conn.execute(
                insert(ProviderLedger).values(
                    txn_id=txn_id,
                    idempotency_key=idempotency_key,
                    order_id=order_id,
                    amount_cents=max(0, amount_cents),
                    status="SETTLED",
                    fence_token=max(0, fence_token),
                    created_at=now,
                )
            )
            return {
                "status": "SETTLED",
                "voided": False,
                "txn_id": txn_id,
                "idempotency_key": idempotency_key,
            }

        txn_id = f"GW-VOID-{uuid.uuid4().hex[:10].upper()}"
        now = format_utc_iso(datetime.now(timezone.utc))
        conn.execute(
            insert(ProviderLedger).values(
                txn_id=txn_id,
                idempotency_key=idempotency_key,
                order_id=order_id,
                amount_cents=max(0, amount_cents),
                status="VOIDED",
                fence_token=max(0, fence_token),
                created_at=now,
            )
        )
        return {
            "status": "VOIDED",
            "voided": True,
            "txn_id": txn_id,
            "idempotency_key": idempotency_key,
        }

    @classmethod
    def void_key_autonomous(
        cls,
        workspace_id: str,
        idempotency_key: str,
        *,
        order_id: str = "UNKNOWN",
        amount_cents: int = 0,
        fence_token: int = 0,
        fault_schedule: FaultSchedule | None = None,
    ) -> dict[str, Any]:
        """Persist a VOIDED tombstone in the provider's own committed transaction."""
        with workspace_tx(workspace_id) as conn:
            return cls.void_key(
                conn,
                idempotency_key,
                order_id=order_id,
                amount_cents=amount_cents,
                fence_token=fence_token,
                fault_schedule=fault_schedule,
            )
