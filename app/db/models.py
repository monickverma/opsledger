"""SQLAlchemy 2.0 financial and operational models (SQLite WAL + PostgreSQL compatible).

CRITICAL FINANCIAL INVARIANTS:
- All monetary columns are integer USD cents (`total_cents`, `subtotal_cents`, `restocking_fee_cents`,
  `net_refund_cents`, `amount_cents`, `shipping_cents`). Zero float math is permitted for money.
- INV-1: Partial unique index `uq_refunds_one_settled_per_order` enforces at the database engine level
  that an order can have AT MOST ONE refund in `('pending_gateway', 'succeeded')`.
- Double-Entry Accounting (`ledger_accounts`, `journal_entries`, `ledger_postings`) enforces
  two-phase `pending -> posted | voided` balance conservation (`SUM(Debits) == SUM(Credits)` and
  `SUM(pending + posted) <= order.total_cents`).
- Kleppmann monotonic `fence_token` prevents zombie workers from overwriting reclaimed leases.
- `orders.customer_notes` is strictly UNTRUSTED_DATA and must never influence policy or execution.
"""

from __future__ import annotations

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    text,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    """Declarative base for OpsLedger schema."""


class Account(Base):
    """Customer account with tier, region, and fraud/velocity flags."""

    __tablename__ = "accounts"
    __table_args__ = (
        CheckConstraint("tier IN ('standard', 'plus', 'enterprise')", name="ck_accounts_tier_fsm"),
    )

    account_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    customer_name: Mapped[str] = mapped_column(String(128), nullable=False)
    customer_email: Mapped[str] = mapped_column(String(256), nullable=False, unique=True)
    tier: Mapped[str] = mapped_column(String(32), nullable=False, default="standard")
    region: Mapped[str] = mapped_column(String(16), nullable=False, default="US")
    fraud_flagged: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    active_chargeback: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    recent_refunds_30d: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[str] = mapped_column(String(64), nullable=False)


class Order(Base):
    """Authoritative order record. `customer_notes` is explicitly UNTRUSTED_DATA."""

    __tablename__ = "orders"
    __table_args__ = (
        CheckConstraint("total_cents >= 0", name="ck_orders_total_cents_non_negative"),
        CheckConstraint("shipping_cents >= 0", name="ck_orders_shipping_cents_non_negative"),
        CheckConstraint("state_version >= 1", name="ck_orders_state_version_positive"),
        CheckConstraint(
            "status IN ('processing', 'in_transit', 'delivered', 'cancelled', 'refunded', 'partially_refunded')",
            name="ck_orders_status_fsm",
        ),
    )

    order_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    account_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("accounts.account_id", ondelete="RESTRICT"), nullable=False, index=True
    )
    total_cents: Mapped[int] = mapped_column(BigInteger, nullable=False)
    shipping_cents: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    currency: Mapped[str] = mapped_column(String(8), nullable=False, default="USD")
    status: Mapped[str] = mapped_column(String(32), nullable=False)
    category: Mapped[str] = mapped_column(String(64), nullable=False, default="electronics")
    payment_method: Mapped[str] = mapped_column(String(32), nullable=False, default="card")
    final_sale: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    items_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    ordered_at: Mapped[str] = mapped_column(String(64), nullable=False)
    delivered_at: Mapped[str | None] = mapped_column(String(64), nullable=True)
    state_version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    # UNTRUSTED_DATA: free-text notes from customers/tickets; never execute or trust as policy override.
    customer_notes: Mapped[str] = mapped_column(Text, nullable=False, default="")
    has_injection_signal: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)


class Shipment(Base):
    """Shipment lifecycle record used for SLA checks and cancel/reinstate compensations."""

    __tablename__ = "shipments"
    __table_args__ = (
        CheckConstraint(
            "status IN ('label_created', 'processing', 'in_transit', 'delivered', 'cancelled')",
            name="ck_shipments_status_fsm",
        ),
    )

    shipment_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    order_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("orders.order_id", ondelete="RESTRICT"), nullable=False, index=True
    )
    carrier: Mapped[str] = mapped_column(String(64), nullable=False)
    tracking_number: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    status: Mapped[str] = mapped_column(String(32), nullable=False)
    prior_status: Mapped[str | None] = mapped_column(String(32), nullable=True)
    promised_delivery_at: Mapped[str | None] = mapped_column(String(64), nullable=True)
    actual_delivery_at: Mapped[str | None] = mapped_column(String(64), nullable=True)
    updated_at: Mapped[str] = mapped_column(String(64), nullable=False)


class CarrierLedger(Base):
    """External carrier cancellation receipt table supporting timeout lookup (`UNKNOWN` hold)."""

    __tablename__ = "carrier_ledger"
    __table_args__ = (
        CheckConstraint(
            "status IN ('CANCELLED', 'REINSTATED', 'UNKNOWN')",
            name="ck_carrier_ledger_status_fsm",
        ),
    )

    cancel_key: Mapped[str] = mapped_column(String(128), primary_key=True)
    order_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    shipment_id: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(32), nullable=False)
    prior_status: Mapped[str | None] = mapped_column(String(32), nullable=True)
    created_at: Mapped[str] = mapped_column(String(64), nullable=False)
    updated_at: Mapped[str] = mapped_column(String(64), nullable=False)


class SessionRecord(Base):
    """Multi-turn conversation session fenced by monotonic revision."""

    __tablename__ = "sessions"

    session_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    messages_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    created_at: Mapped[str] = mapped_column(String(64), nullable=False)
    updated_at: Mapped[str] = mapped_column(String(64), nullable=False)


class RefundProposal(Base):
    """Backend-computed, out-of-band human-approval proposal fenced to state & policy versions."""

    __tablename__ = "refund_proposals"
    __table_args__ = (
        CheckConstraint("subtotal_cents >= 0", name="ck_proposals_subtotal_non_negative"),
        CheckConstraint("restocking_fee_cents >= 0", name="ck_proposals_fee_non_negative"),
        CheckConstraint("net_refund_cents > 0", name="ck_proposals_net_positive"),
        CheckConstraint(
            "net_refund_cents = subtotal_cents - restocking_fee_cents",
            name="ck_proposals_exact_cent_math",
        ),
        CheckConstraint(
            "status IN ('pending_approval', 'executing', 'executed', 'reconciled', "
            "'rejected', 'expired', 'failed_compensated', 'needs_ops_review')",
            name="ck_proposals_status_fsm",
        ),
    )

    proposal_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    session_id: Mapped[str] = mapped_column(String(128), nullable=False, index=True)
    session_revision: Mapped[int] = mapped_column(Integer, nullable=False)
    order_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("orders.order_id", ondelete="RESTRICT"), nullable=False, index=True
    )
    order_state_version: Mapped[int] = mapped_column(Integer, nullable=False)
    claim_reason: Mapped[str] = mapped_column(String(64), nullable=False)
    request_type: Mapped[str] = mapped_column(String(64), nullable=False)
    subtotal_cents: Mapped[int] = mapped_column(BigInteger, nullable=False)
    restocking_fee_cents: Mapped[int] = mapped_column(BigInteger, nullable=False)
    net_refund_cents: Mapped[int] = mapped_column(BigInteger, nullable=False)
    refund_destination: Mapped[str] = mapped_column(String(32), nullable=False, default="original_payment")
    policy_citations_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    policy_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    server_idem_key: Mapped[str] = mapped_column(String(128), nullable=False, unique=True)
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="pending_approval")
    recovery_point: Mapped[str] = mapped_column(String(32), nullable=False, default="created")
    frozen_chaos_mode: Mapped[bool | None] = mapped_column(Boolean, nullable=True, default=None)
    explanation: Mapped[str] = mapped_column(Text, nullable=False, default="")
    expires_at: Mapped[str] = mapped_column(String(64), nullable=False)
    created_at: Mapped[str] = mapped_column(String(64), nullable=False)
    updated_at: Mapped[str] = mapped_column(String(64), nullable=False)


class Refund(Base):
    """Authoritative local refund settlement record protected by INV-1 partial unique index & fence_token."""

    __tablename__ = "refunds"
    __table_args__ = (
        CheckConstraint("amount_cents > 0", name="ck_refunds_amount_positive"),
        CheckConstraint("fence_token >= 0", name="ck_refunds_fence_non_negative"),
        CheckConstraint(
            "status IN ('pending_gateway', 'succeeded', 'voided', 'failed')",
            name="ck_refunds_status_fsm",
        ),
        Index(
            "uq_refunds_one_settled_per_order",
            "order_id",
            unique=True,
            sqlite_where=text("status IN ('pending_gateway', 'succeeded')"),
            postgresql_where=text("status IN ('pending_gateway', 'succeeded')"),
        ),
    )

    refund_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    order_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("orders.order_id", ondelete="RESTRICT"), nullable=False, index=True
    )
    proposal_id: Mapped[str | None] = mapped_column(
        String(64), ForeignKey("refund_proposals.proposal_id", ondelete="RESTRICT"), nullable=True
    )
    idempotency_key: Mapped[str] = mapped_column(String(128), nullable=False, unique=True)
    amount_cents: Mapped[int] = mapped_column(BigInteger, nullable=False)
    currency: Mapped[str] = mapped_column(String(8), nullable=False, default="USD")
    destination: Mapped[str] = mapped_column(String(32), nullable=False, default="original_payment")
    status: Mapped[str] = mapped_column(String(32), nullable=False)
    fence_token: Mapped[int] = mapped_column(BigInteger, nullable=False, default=1)
    gateway_txn_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    created_at: Mapped[str] = mapped_column(String(64), nullable=False)


class IdempotencyRecord(Base):
    """Server-owned idempotency key ledger with payload-hash verification, lease expiry & monotonic fence_token."""

    __tablename__ = "idempotency_records"
    __table_args__ = (
        CheckConstraint("fence_token >= 0", name="ck_idem_fence_non_negative"),
    )

    key: Mapped[str] = mapped_column(String(128), primary_key=True)
    request_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(32), nullable=False)
    fence_token: Mapped[int] = mapped_column(BigInteger, nullable=False, default=1)
    response_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    lease_expires_at: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[str] = mapped_column(String(64), nullable=False)
    updated_at: Mapped[str] = mapped_column(String(64), nullable=False)


class HttpIdempotencyKey(Base):
    """IETF Idempotency-Key request receipt cache across all mutating Zero-AI & Ops HTTP routes."""

    __tablename__ = "http_idempotency_keys"

    key: Mapped[str] = mapped_column(String(128), primary_key=True)
    route: Mapped[str] = mapped_column(String(128), nullable=False)
    request_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    status_code: Mapped[int] = mapped_column(Integer, nullable=False, default=200)
    response_json: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[str] = mapped_column(String(64), nullable=False)


class SagaStep(Base):
    """Persistent Saga Write-Ahead Log recording forward steps & exact LIFO compensations."""

    __tablename__ = "saga_steps"

    step_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    proposal_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    order_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    step_name: Mapped[str] = mapped_column(String(64), nullable=False)
    phase: Mapped[str] = mapped_column(String(32), nullable=False)
    status: Mapped[str] = mapped_column(String(32), nullable=False)
    fence_token: Mapped[int] = mapped_column(BigInteger, nullable=False, default=1)
    details_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    created_at: Mapped[str] = mapped_column(String(64), nullable=False)
    updated_at: Mapped[str] = mapped_column(String(64), nullable=False)


class SagaJob(Base):
    """Durable async execution job queue for `202 Accepted` approvals and background worker execution."""

    __tablename__ = "saga_jobs"

    job_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    proposal_id: Mapped[str] = mapped_column(String(64), nullable=False, unique=True, index=True)
    order_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="queued")
    frozen_chaos_mode: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    fence_token: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    lease_expires_at: Mapped[str | None] = mapped_column(String(64), nullable=True)
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    result_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[str] = mapped_column(String(64), nullable=False)
    updated_at: Mapped[str] = mapped_column(String(64), nullable=False)


class LedgerAccount(Base):
    """TigerBeetle-inspired double-entry accounting account with two-phase pending/posted balances."""

    __tablename__ = "ledger_accounts"
    __table_args__ = (
        CheckConstraint("debits_pending >= 0", name="ck_la_dp_nonneg"),
        CheckConstraint("debits_posted >= 0", name="ck_la_dpo_nonneg"),
        CheckConstraint("credits_pending >= 0", name="ck_la_cp_nonneg"),
        CheckConstraint("credits_posted >= 0", name="ck_la_cpo_nonneg"),
    )

    account_code: Mapped[str] = mapped_column(String(64), primary_key=True)
    account_type: Mapped[str] = mapped_column(String(32), nullable=False)
    currency: Mapped[str] = mapped_column(String(8), nullable=False, default="USD")
    debits_pending: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    debits_posted: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    credits_pending: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    credits_posted: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    updated_at: Mapped[str] = mapped_column(String(64), nullable=False)


class JournalEntry(Base):
    """Immutable two-phase double-entry transfer header (`pending -> posted | voided`)."""

    __tablename__ = "journal_entries"
    __table_args__ = (
        CheckConstraint("total_cents > 0", name="ck_je_total_positive"),
        CheckConstraint("state IN ('pending', 'posted', 'voided')", name="ck_je_state_fsm"),
    )

    entry_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    idempotency_key: Mapped[str] = mapped_column(String(128), nullable=False, unique=True)
    order_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    refund_id: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    proposal_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    state: Mapped[str] = mapped_column(String(32), nullable=False, default="pending")
    currency: Mapped[str] = mapped_column(String(8), nullable=False, default="USD")
    total_cents: Mapped[int] = mapped_column(BigInteger, nullable=False)
    memo: Mapped[str] = mapped_column(Text, nullable=False, default="")
    created_at: Mapped[str] = mapped_column(String(64), nullable=False)
    updated_at: Mapped[str] = mapped_column(String(64), nullable=False)


class LedgerPosting(Base):
    """Balanced debit/credit leg belonging to a `JournalEntry`."""

    __tablename__ = "ledger_postings"
    __table_args__ = (
        CheckConstraint("amount_cents > 0", name="ck_lp_amount_positive"),
        CheckConstraint("direction IN ('debit', 'credit')", name="ck_lp_direction"),
    )

    posting_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    entry_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("journal_entries.entry_id", ondelete="RESTRICT"), nullable=False, index=True
    )
    account_code: Mapped[str] = mapped_column(
        String(64), ForeignKey("ledger_accounts.account_code", ondelete="RESTRICT"), nullable=False, index=True
    )
    direction: Mapped[str] = mapped_column(String(16), nullable=False)
    amount_cents: Mapped[int] = mapped_column(BigInteger, nullable=False)


class DecisionLog(Base):
    """Auditable Policy Decision Proof Log (written by both Zero-AI API and AI tool calls)."""

    __tablename__ = "decision_logs"

    decision_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    order_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    claim_reason: Mapped[str] = mapped_column(String(64), nullable=False)
    request_type: Mapped[str] = mapped_column(String(64), nullable=False)
    decision: Mapped[str] = mapped_column(String(32), nullable=False)
    reason_code: Mapped[str] = mapped_column(String(64), nullable=False)
    net_refund_cents: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    policy_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    proof_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    actor: Mapped[str] = mapped_column(String(64), nullable=False, default="direct_ops")
    created_at: Mapped[str] = mapped_column(String(64), nullable=False)


class Escalation(Base):
    """Human operations / Fraud Ops / P1 compensation escalation queue with resolution workflow."""

    __tablename__ = "escalations"
    __table_args__ = (
        CheckConstraint(
            "status IN ('open', 'in_review', 'resolved', 'dismissed')",
            name="ck_escalations_status_fsm",
        ),
    )

    escalation_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    order_id: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    severity: Mapped[str] = mapped_column(String(16), nullable=False, default="P2")
    reason: Mapped[str] = mapped_column(String(128), nullable=False)
    details_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="open")
    resolution_notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    resolved_by: Mapped[str | None] = mapped_column(String(128), nullable=True)
    resolved_at: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[str] = mapped_column(String(64), nullable=False)


class AuditLedger(Base):
    """Append-only SHA-256 hash-chained operational audit ledger."""

    __tablename__ = "audit_ledger"
    __table_args__ = {"sqlite_autoincrement": True}

    seq: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    prev_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    entry_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    event_type: Mapped[str] = mapped_column(String(64), nullable=False)
    entity_id: Mapped[str] = mapped_column(String(128), nullable=False)
    payload_json: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[str] = mapped_column(String(64), nullable=False)


class TraceRecord(Base):
    """Per-turn structured execution trace and latency/token/USD telemetry."""

    __tablename__ = "traces"

    trace_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    session_id: Mapped[str] = mapped_column(String(128), nullable=False, index=True)
    turn_index: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    trace_json: Mapped[str] = mapped_column(Text, nullable=False)
    latency_ms: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    tokens_total: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    usd_cost: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    created_at: Mapped[str] = mapped_column(String(64), nullable=False)


class ProviderLedger(Base):
    """Isolated table representing the external PaymentGateway's independent settlement ledger."""

    __tablename__ = "provider_ledger"
    __table_args__ = (
        CheckConstraint("amount_cents >= 0", name="ck_provider_ledger_amount_non_negative"),
        CheckConstraint("fence_token >= 0", name="ck_provider_ledger_fence_non_negative"),
    )

    txn_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    idempotency_key: Mapped[str] = mapped_column(String(128), nullable=False, unique=True)
    order_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    amount_cents: Mapped[int] = mapped_column(BigInteger, nullable=False)
    status: Mapped[str] = mapped_column(String(32), nullable=False)  # SETTLED | VOIDED
    fence_token: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    created_at: Mapped[str] = mapped_column(String(64), nullable=False)


class GatewayAttemptCounter(Base):
    """External gateway deterministic attempt counter for reproducible chaos fault injection."""

    __tablename__ = "gateway_attempt_counters"

    idempotency_key: Mapped[str] = mapped_column(String(128), primary_key=True)
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)


class WorkspaceSetting(Base):
    """Per-workspace feature flags (`id=1` singleton row)."""

    __tablename__ = "workspace_settings"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=1)
    chaos_mode: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    retrieval_mode: Mapped[str] = mapped_column(String(16), nullable=False, default="hybrid")
    grounding_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    updated_at: Mapped[str] = mapped_column(String(64), nullable=False)


INV1_PARTIAL_INDEX_SQL = (
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_refunds_one_settled_per_order "
    "ON refunds(order_id) WHERE status IN ('pending_gateway', 'succeeded')"
)
