"""TigerBeetle-inspired Double-Entry Two-Phase Accounting Ledger for OpsLedger.

INVARIANT (Conservation of Money):
  1. Every JournalEntry has balanced postings: SUM(DEBIT) == SUM(CREDIT) == total_cents > 0.
  2. Two-phase transfers move atomically: `pending -> posted` OR `pending -> voided`.
  3. Order conservation bound: for every order,
       SUM(pending + posted refund transfers) <= order.total_cents
     Making a 1-cent over-refund or duplicate settlement mathematically impossible at the
     accounting layer (in addition to INV-1 partial unique index).
  4. Gift-card refunds credit `store_credit_liability` instead of `psp_clearing_payable`.
"""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import func, insert, select, update
from sqlalchemy.engine import Connection
from sqlalchemy.orm import Session

from app.config import format_utc_iso
from app.db.models import JournalEntry, LedgerAccount, LedgerPosting, Order


class ConservationViolationError(RuntimeError):
    """Raised when a transfer would violate double-entry balance or order refund bounds."""

    status_code = 409
    code = "CONSERVATION_VIOLATION"


DEFAULT_ACCOUNTS: tuple[tuple[str, str, str], ...] = (
    ("merchant_refund_expense", "expense", "USD"),
    ("psp_clearing_payable", "liability", "USD"),
    ("store_credit_liability", "liability", "USD"),
    ("order_revenue_escrow", "asset", "USD"),
    ("compensation_suspense", "clearing", "USD"),
)


def seed_double_entry_accounts(conn: Connection | Session, *, created_at: str | None = None) -> None:
    """Ensure the 5 canonical double-entry ledger accounts exist (idempotent)."""
    ts = created_at or format_utc_iso(datetime.now(timezone.utc))
    existing = {
        str(r[0])
        for r in conn.execute(select(LedgerAccount.account_code)).all()
    }
    for code, acct_type, currency in DEFAULT_ACCOUNTS:
        if code not in existing:
            conn.execute(
                insert(LedgerAccount).values(
                    account_code=code,
                    account_type=acct_type,
                    currency=currency,
                    debits_pending=0,
                    debits_posted=0,
                    credits_pending=0,
                    credits_posted=0,
                    updated_at=ts,
                )
            )


def _credit_account_for_destination(destination: str) -> str:
    if (destination or "").strip().lower() == "store_credit":
        return "store_credit_liability"
    return "psp_clearing_payable"


def create_pending_refund_transfer(
    conn: Connection | Session,
    *,
    idempotency_key: str,
    order_id: str,
    order_total_cents: int,
    refund_id: str,
    proposal_id: str | None,
    amount_cents: int,
    destination: str = "original_payment",
    currency: str = "USD",
    created_at: str | None = None,
) -> dict[str, Any]:
    """Create a balanced two-phase `pending` journal entry enforcing order refund conservation."""
    if amount_cents <= 0:
        raise ConservationViolationError("Transfer amount_cents must be strictly positive.")

    seed_double_entry_accounts(conn, created_at=created_at)

    existing = conn.execute(
        select(JournalEntry).where(JournalEntry.idempotency_key == idempotency_key)
    ).mappings().first()
    if existing is not None:
        return dict(existing)

    # Conservation check: pending + posted transfers for this order must never exceed order_total_cents
    committed_sum = conn.execute(
        select(func.coalesce(func.sum(JournalEntry.total_cents), 0)).where(
            JournalEntry.order_id == order_id,
            JournalEntry.state.in_(("pending", "posted")),
        )
    ).scalar_one()
    committed_int = int(committed_sum or 0)
    if committed_int + amount_cents > order_total_cents:
        raise ConservationViolationError(
            f"Double-entry conservation violation for {order_id}: "
            f"existing={committed_int}c + requested={amount_cents}c > order_total={order_total_cents}c."
        )

    ts = created_at or format_utc_iso(datetime.now(timezone.utc))
    entry_id = f"JE-{uuid.uuid4().hex[:12].upper()}"
    debit_acct = "merchant_refund_expense"
    credit_acct = _credit_account_for_destination(destination)

    conn.execute(
        insert(JournalEntry).values(
            entry_id=entry_id,
            idempotency_key=idempotency_key,
            order_id=order_id,
            refund_id=refund_id,
            proposal_id=proposal_id,
            state="pending",
            currency=currency,
            total_cents=amount_cents,
            memo=f"Pending refund transfer for {order_id} ({destination})",
            created_at=ts,
            updated_at=ts,
        )
    )
    conn.execute(
        insert(LedgerPosting).values(
            posting_id=f"PST-{uuid.uuid4().hex[:12].upper()}",
            entry_id=entry_id,
            account_code=debit_acct,
            direction="debit",
            amount_cents=amount_cents,
        )
    )
    conn.execute(
        insert(LedgerPosting).values(
            posting_id=f"PST-{uuid.uuid4().hex[:12].upper()}",
            entry_id=entry_id,
            account_code=credit_acct,
            direction="credit",
            amount_cents=amount_cents,
        )
    )

    conn.execute(
        update(LedgerAccount)
        .where(LedgerAccount.account_code == debit_acct)
        .values(
            debits_pending=LedgerAccount.debits_pending + amount_cents,
            updated_at=ts,
        )
    )
    conn.execute(
        update(LedgerAccount)
        .where(LedgerAccount.account_code == credit_acct)
        .values(
            credits_pending=LedgerAccount.credits_pending + amount_cents,
            updated_at=ts,
        )
    )

    return {
        "entry_id": entry_id,
        "idempotency_key": idempotency_key,
        "order_id": order_id,
        "refund_id": refund_id,
        "state": "pending",
        "total_cents": amount_cents,
        "debit_account": debit_acct,
        "credit_account": credit_acct,
    }


def post_pending_transfer(
    conn: Connection | Session,
    idempotency_key: str,
    *,
    updated_at: str | None = None,
) -> dict[str, Any] | None:
    """Atomically finalize a `pending` two-phase transfer to `posted`."""
    entry = conn.execute(
        select(JournalEntry).where(JournalEntry.idempotency_key == idempotency_key)
    ).mappings().first()
    if entry is None:
        return None
    if str(entry["state"]) != "pending":
        return dict(entry)

    ts = updated_at or format_utc_iso(datetime.now(timezone.utc))
    res = conn.execute(
        update(JournalEntry)
        .where(
            JournalEntry.entry_id == entry["entry_id"],
            JournalEntry.state == "pending",
        )
        .values(state="posted", updated_at=ts)
    )
    if res.rowcount != 1:
        return dict(entry)

    postings = conn.execute(
        select(LedgerPosting).where(LedgerPosting.entry_id == entry["entry_id"])
    ).mappings().all()
    for p in postings:
        amt = int(p["amount_cents"])
        if str(p["direction"]) == "debit":
            conn.execute(
                update(LedgerAccount)
                .where(LedgerAccount.account_code == p["account_code"])
                .values(
                    debits_pending=LedgerAccount.debits_pending - amt,
                    debits_posted=LedgerAccount.debits_posted + amt,
                    updated_at=ts,
                )
            )
        else:
            conn.execute(
                update(LedgerAccount)
                .where(LedgerAccount.account_code == p["account_code"])
                .values(
                    credits_pending=LedgerAccount.credits_pending - amt,
                    credits_posted=LedgerAccount.credits_posted + amt,
                    updated_at=ts,
                )
            )

    return {**dict(entry), "state": "posted", "updated_at": ts}


def void_pending_transfer(
    conn: Connection | Session,
    idempotency_key: str,
    *,
    updated_at: str | None = None,
) -> dict[str, Any] | None:
    """Atomically release a `pending` two-phase transfer to `voided`."""
    entry = conn.execute(
        select(JournalEntry).where(JournalEntry.idempotency_key == idempotency_key)
    ).mappings().first()
    if entry is None:
        return None
    if str(entry["state"]) != "pending":
        return dict(entry)

    ts = updated_at or format_utc_iso(datetime.now(timezone.utc))
    res = conn.execute(
        update(JournalEntry)
        .where(
            JournalEntry.entry_id == entry["entry_id"],
            JournalEntry.state == "pending",
        )
        .values(state="voided", updated_at=ts)
    )
    if res.rowcount != 1:
        return dict(entry)

    postings = conn.execute(
        select(LedgerPosting).where(LedgerPosting.entry_id == entry["entry_id"])
    ).mappings().all()
    for p in postings:
        amt = int(p["amount_cents"])
        if str(p["direction"]) == "debit":
            conn.execute(
                update(LedgerAccount)
                .where(LedgerAccount.account_code == p["account_code"])
                .values(
                    debits_pending=LedgerAccount.debits_pending - amt,
                    updated_at=ts,
                )
            )
        else:
            conn.execute(
                update(LedgerAccount)
                .where(LedgerAccount.account_code == p["account_code"])
                .values(
                    credits_pending=LedgerAccount.credits_pending - amt,
                    updated_at=ts,
                )
            )

    return {**dict(entry), "state": "voided", "updated_at": ts}


def verify_double_entry_conservation(conn: Connection | Session) -> dict[str, Any]:
    """Verify SUM(Debits) == SUM(Credits) across all accounts/entries and per-order refund bounds."""
    accounts = conn.execute(
        select(LedgerAccount).order_by(LedgerAccount.account_code.asc())
    ).mappings().all()

    total_debits_pending = sum(int(a["debits_pending"]) for a in accounts)
    total_credits_pending = sum(int(a["credits_pending"]) for a in accounts)
    total_debits_posted = sum(int(a["debits_posted"]) for a in accounts)
    total_credits_posted = sum(int(a["credits_posted"]) for a in accounts)

    violations: list[str] = []
    if total_debits_pending != total_credits_pending:
        violations.append(
            f"Pending imbalance: debits_pending={total_debits_pending} != credits_pending={total_credits_pending}"
        )
    if total_debits_posted != total_credits_posted:
        violations.append(
            f"Posted imbalance: debits_posted={total_debits_posted} != credits_posted={total_credits_posted}"
        )

    # Verify every journal entry is individually zero-sum
    entries = conn.execute(select(JournalEntry)).mappings().all()
    for e in entries:
        postings = conn.execute(
            select(LedgerPosting).where(LedgerPosting.entry_id == e["entry_id"])
        ).mappings().all()
        d_sum = sum(int(p["amount_cents"]) for p in postings if p["direction"] == "debit")
        c_sum = sum(int(p["amount_cents"]) for p in postings if p["direction"] == "credit")
        if d_sum != c_sum or d_sum != int(e["total_cents"]):
            violations.append(
                f"Entry {e['entry_id']} unbalanced: debits={d_sum}, credits={c_sum}, total={e['total_cents']}"
            )

    # Verify no order exceeds 100% of total_cents across pending + posted transfers
    order_totals = {
        str(r.order_id): int(r.total_cents)
        for r in conn.execute(select(Order.order_id, Order.total_cents)).all()
    }
    by_order: dict[str, int] = {}
    for e in entries:
        if str(e["state"]) in ("pending", "posted"):
            oid = str(e["order_id"])
            by_order[oid] = by_order.get(oid, 0) + int(e["total_cents"])
    for oid, refunded in by_order.items():
        cap = order_totals.get(oid)
        if cap is not None and refunded > cap:
            violations.append(f"Order {oid} over-refunded: {refunded}c > {cap}c")

    return {
        "valid": len(violations) == 0,
        "total_debits_pending": total_debits_pending,
        "total_credits_pending": total_credits_pending,
        "total_debits_posted": total_debits_posted,
        "total_credits_posted": total_credits_posted,
        "journal_entry_count": len(entries),
        "violations": violations,
        "accounts": [dict(a) for a in accounts],
    }
