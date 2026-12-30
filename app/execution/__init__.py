"""Zero-trust financial execution layer: server-owned idempotency, fenced proposals, and LIFO Sagas."""

from app.execution.idempotency import (
    IdempotencyClaimResult,
    IdempotencyConflictError,
    PayloadMismatchError,
    claim_idempotency_key,
    complete_idempotency_key,
    compute_request_hash,
    compute_server_idem_key,
)
from app.execution.saga import (
    SimulatedCrashError,
    create_escalation,
    create_refund_proposal,
    execute_approved_proposal,
    load_order_facts,
    recover_in_flight_sagas,
    reject_proposal,
)

__all__ = [
    "IdempotencyClaimResult",
    "IdempotencyConflictError",
    "PayloadMismatchError",
    "SimulatedCrashError",
    "claim_idempotency_key",
    "complete_idempotency_key",
    "compute_request_hash",
    "compute_server_idem_key",
    "create_escalation",
    "create_refund_proposal",
    "execute_approved_proposal",
    "load_order_facts",
    "recover_in_flight_sagas",
    "reject_proposal",
]
