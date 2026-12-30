"""Shipping service boundary supporting idempotent cancellation, timeout lookup, and LIFO reinstatement.

Incorporates carrier-cancellation timeout lookup (`lookup_cancel_by_key`) so an ambiguous carrier
response (`UNKNOWN`) halts before PaymentGateway settlement and holds the reservation for Ops review.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from sqlalchemy import insert, select, update
from sqlalchemy.engine import Connection
from sqlalchemy.orm import Session

from app.config import format_utc_iso
from app.db.models import CarrierLedger, Shipment
from app.execution.resilience import FaultSchedule


class ShipmentStateError(RuntimeError):
    """Raised when a shipment transition violates lifecycle invariants."""


class CarrierCancelTimeoutError(RuntimeError):
    """Raised when carrier cancellation times out with ambiguous UNKNOWN status."""

    def __init__(self, message: str, *, cancel_key: str) -> None:
        super().__init__(message)
        self.cancel_key = cancel_key


class ShippingService:
    """Deterministic shipment coordinator with idempotent cancel, timeout lookup & LIFO reinstate."""

    @staticmethod
    def lookup_cancel_by_key(conn: Connection | Session, cancel_key: str) -> dict[str, Any]:
        """Query the external carrier ledger for a cancellation key (`CANCELLED | REINSTATED | UNKNOWN | NOT_FOUND`)."""
        row = conn.execute(
            select(CarrierLedger).where(CarrierLedger.cancel_key == cancel_key)
        ).mappings().first()
        if row is None:
            return {
                "status": "NOT_FOUND",
                "cancel_key": cancel_key,
                "order_id": None,
                "shipment_id": None,
            }
        return {
            "status": str(row["status"]),
            "cancel_key": cancel_key,
            "order_id": str(row["order_id"]),
            "shipment_id": str(row["shipment_id"]),
            "prior_status": row["prior_status"],
        }

    @staticmethod
    def cancel_shipment(
        conn: Connection | Session,
        order_id: str,
        *,
        cancel_key: str | None = None,
        fault_schedule: FaultSchedule | None = None,
    ) -> dict[str, Any]:
        """Cancel an in-transit or label-created shipment; stores prior_status for LIFO rollback."""
        row = conn.execute(
            select(Shipment).where(Shipment.order_id == order_id).limit(1)
        ).mappings().first()
        if row is None:
            raise ShipmentStateError(f"No shipment found for order {order_id}")

        effective_key = cancel_key or f"cancel:{order_id}:{row['shipment_id']}"
        now = format_utc_iso(datetime.now(timezone.utc))

        # Injectable carrier timeout leaving ambiguous UNKNOWN state (must hold before payment!)
        if fault_schedule is not None and fault_schedule.carrier_cancel_timeout_unknown:
            existing_cl = conn.execute(
                select(CarrierLedger).where(CarrierLedger.cancel_key == effective_key)
            ).mappings().first()
            if existing_cl is None:
                conn.execute(
                    insert(CarrierLedger).values(
                        cancel_key=effective_key,
                        order_id=order_id,
                        shipment_id=str(row["shipment_id"]),
                        status="UNKNOWN",
                        prior_status=str(row["status"]),
                        created_at=now,
                        updated_at=now,
                    )
                )
            raise CarrierCancelTimeoutError(
                f"Carrier cancellation timed out for {order_id} (status=UNKNOWN; hold reservation before payment).",
                cancel_key=effective_key,
            )

        current_status = str(row["status"])
        if current_status == "cancelled":
            return {
                "shipment_id": row["shipment_id"],
                "order_id": order_id,
                "status": "cancelled",
                "prior_status": row["prior_status"] or "in_transit",
                "cancel_key": effective_key,
                "already_cancelled": True,
            }

        if current_status == "delivered":
            raise ShipmentStateError(
                f"Shipment {row['shipment_id']} for order {order_id} is already delivered and cannot be cancelled."
            )

        conn.execute(
            update(Shipment)
            .where(Shipment.shipment_id == row["shipment_id"])
            .values(status="cancelled", prior_status=current_status, updated_at=now)
        )
        existing_cl = conn.execute(
            select(CarrierLedger).where(CarrierLedger.cancel_key == effective_key)
        ).first()
        if existing_cl is None:
            conn.execute(
                insert(CarrierLedger).values(
                    cancel_key=effective_key,
                    order_id=order_id,
                    shipment_id=str(row["shipment_id"]),
                    status="CANCELLED",
                    prior_status=current_status,
                    created_at=now,
                    updated_at=now,
                )
            )
        else:
            conn.execute(
                update(CarrierLedger)
                .where(CarrierLedger.cancel_key == effective_key)
                .values(status="CANCELLED", updated_at=now)
            )
        return {
            "shipment_id": row["shipment_id"],
            "order_id": order_id,
            "status": "cancelled",
            "prior_status": current_status,
            "cancel_key": effective_key,
            "already_cancelled": False,
        }

    @staticmethod
    def reinstate_shipment(
        conn: Connection | Session,
        order_id: str,
        *,
        cancel_key: str | None = None,
        fault_schedule: FaultSchedule | None = None,
    ) -> dict[str, Any]:
        """Compensating LIFO action: restore a cancelled shipment back to its prior active status."""
        if fault_schedule is not None and fault_schedule.carrier_reinstate_error:
            raise ShipmentStateError(
                f"Carrier reinstate failed for {order_id}; manual P1 ops intervention required."
            )

        row = conn.execute(
            select(Shipment).where(Shipment.order_id == order_id).limit(1)
        ).mappings().first()
        if row is None:
            raise ShipmentStateError(f"No shipment found for order {order_id}")

        current_status = str(row["status"])
        if current_status != "cancelled":
            return {
                "shipment_id": row["shipment_id"],
                "order_id": order_id,
                "status": current_status,
                "reinstated": False,
            }

        restored_status = str(row["prior_status"] or "in_transit")
        now = format_utc_iso(datetime.now(timezone.utc))
        conn.execute(
            update(Shipment)
            .where(Shipment.shipment_id == row["shipment_id"])
            .values(status=restored_status, prior_status=None, updated_at=now)
        )
        effective_key = cancel_key or f"cancel:{order_id}:{row['shipment_id']}"
        conn.execute(
            update(CarrierLedger)
            .where(CarrierLedger.cancel_key == effective_key)
            .values(status="REINSTATED", updated_at=now)
        )
        return {
            "shipment_id": row["shipment_id"],
            "order_id": order_id,
            "status": restored_status,
            "reinstated": True,
        }
