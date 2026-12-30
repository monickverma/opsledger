"""Zero-dependency valid PDF 1.4 generator for OpsLedger Cryptographic Audit & Settlement Reports.

Generates a real, standards-compliant PDF document (`%PDF-1.4` with exact byte-offset xref table)
summarizing workspace order status, settled refunds, TigerBeetle double-entry conservation proof,
open escalations, and SHA-256 audit hash-chain verification—usable with zero external libraries.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from app.policy.engine import format_cents


def _pdf_escape(text: str) -> str:
    """Escape PDF literal string delimiters and coerce to printable ASCII."""
    ascii_safe = text.encode("ascii", errors="replace").decode("ascii")
    return (
        ascii_safe.replace("\\", "\\\\")
        .replace("(", "\\(")
        .replace(")", "\\)")
        .replace("\r", " ")
        .replace("\n", " ")
    )


def _wrap_line(text: str, max_chars: int = 86) -> list[str]:
    clean = " ".join(text.split())
    if len(clean) <= max_chars:
        return [clean]
    words = clean.split(" ")
    out: list[str] = []
    cur = ""
    for w in words:
        candidate = f"{cur} {w}".strip()
        if len(candidate) <= max_chars:
            cur = candidate
        else:
            if cur:
                out.append(cur)
            cur = w[:max_chars]
    if cur:
        out.append(cur)
    return out


def _build_pdf_document(pages_ops: list[str]) -> bytes:
    """Assemble a valid multi-page PDF 1.4 binary with Type1 Helvetica + Courier fonts."""
    objects: list[bytes] = []

    # 1: Catalog, 2: Pages, 3: Helvetica Regular, 4: Helvetica Bold, 5: Courier
    objects.append(b"<< /Type /Catalog /Pages 2 0 R >>")
    objects.append(b"")  # placeholder for Pages
    objects.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
    objects.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>")
    objects.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>")

    page_obj_nums: list[int] = []
    for ops in pages_ops:
        stream_bytes = ops.encode("ascii", errors="replace")
        content_num = len(objects) + 1
        objects.append(
            f"<< /Length {len(stream_bytes)} >>\nstream\n".encode("ascii")
            + stream_bytes
            + b"\nendstream"
        )
        page_num = len(objects) + 1
        page_obj_nums.append(page_num)
        objects.append(
            (
                f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
                f"/Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> >> "
                f"/Contents {content_num} 0 R >>"
            ).encode("ascii")
        )

    kids = " ".join(f"{n} 0 R" for n in page_obj_nums)
    objects[1] = f"<< /Type /Pages /Kids [ {kids} ] /Count {len(page_obj_nums)} >>".encode("ascii")

    buf = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets: list[int] = [0]
    for idx, body in enumerate(objects, start=1):
        offsets.append(len(buf))
        buf.extend(f"{idx} 0 obj\n".encode("ascii"))
        buf.extend(body)
        buf.extend(b"\nendobj\n")

    xref_pos = len(buf)
    buf.extend(f"xref\n0 {len(objects) + 1}\n".encode("ascii"))
    buf.extend(b"0000000000 65535 f \n")
    for off in offsets[1:]:
        buf.extend(f"{off:010d} 00000 n \n".encode("ascii"))

    buf.extend(
        (
            f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\n"
            f"startxref\n{xref_pos}\n%%EOF\n"
        ).encode("ascii")
    )
    return bytes(buf)


def build_workspace_audit_pdf(
    snapshot: dict[str, Any],
    double_entry_report: dict[str, Any],
) -> bytes:
    """Build a crisp, multi-section Cryptographic Settlement & Audit Report PDF for a workspace."""
    generated_at = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
    ws_id = str(snapshot.get("workspace_id", "default"))
    orders = snapshot.get("orders") or []
    refunds = snapshot.get("refunds") or []
    escalations = snapshot.get("escalations") or []
    audit_rows = snapshot.get("audit_ledger") or []
    ledger_valid = bool(snapshot.get("ledger_valid", False))
    ledger_count = int(snapshot.get("ledger_count", len(audit_rows)))
    de_valid = bool(double_entry_report.get("valid", True))
    accounts = double_entry_report.get("accounts") or []

    settled_refunds = [r for r in refunds if r.get("status") == "succeeded"]
    total_refunded_cents = sum(int(r.get("amount_cents", 0)) for r in settled_refunds)
    open_escalations = [e for e in escalations if e.get("status") == "open"]

    pages: list[list[str]] = []
    cur: list[str] = []
    y = 752

    def new_page() -> None:
        nonlocal cur, y
        if cur:
            pages.append(cur)
        cur = []
        y = 752

    def ensure_space(needed: int) -> None:
        if y - needed < 56:
            new_page()

    def draw_text(
        text: str,
        *,
        x: int = 44,
        font: str = "F1",
        size: int = 9,
        rgb: tuple[float, float, float] = (0.08, 0.09, 0.11),
        leading: int = 13,
    ) -> None:
        nonlocal y
        ensure_space(leading)
        r, g, b = rgb
        cur.append(f"{r:.3f} {g:.3f} {b:.3f} rg BT /{font} {size} Tf {x} {y} Td ({_pdf_escape(text)}) Tj ET")
        y -= leading

    def draw_rule(rgb: tuple[float, float, float] = (0.85, 0.87, 0.90), pad_after: int = 10) -> None:
        nonlocal y
        ensure_space(pad_after + 4)
        r, g, b = rgb
        cur.append(f"{r:.3f} {g:.3f} {b:.3f} RG 0.6 w 44 {y + 4} m 568 {y + 4} l S")
        y -= pad_after

    def draw_section(title: str) -> None:
        nonlocal y
        ensure_space(30)
        y -= 6
        draw_text(title.upper(), font="F2", size=9, rgb=(0.10, 0.10, 0.12), leading=13)
        draw_rule(pad_after=8)

    # Header Block
    draw_text("OPSLEDGER", font="F2", size=16, rgb=(0.07, 0.07, 0.08), leading=20)
    draw_text(
        "Zero-Trust Financial Operations — Cryptographic Settlement & Audit Receipt",
        font="F1",
        size=10,
        rgb=(0.35, 0.38, 0.44),
        leading=16,
    )
    draw_text(
        f"Workspace: {ws_id}   |   Generated: {generated_at}   |   Chaos Mode: {'ARMED' if snapshot.get('chaos_mode') else 'OFF'}",
        font="F3",
        size=8,
        rgb=(0.30, 0.33, 0.38),
        leading=14,
    )
    draw_rule(rgb=(0.07, 0.07, 0.08), pad_after=12)

    # Executive Integrity Summary
    draw_section("1. Cryptographic Integrity & Conservation Summary")
    draw_text(
        f"SHA-256 Hash Chain : {'VERIFIED INTACT' if ledger_valid else 'TAMPER DETECTED'} ({ledger_count} entries)",
        font="F3",
        size=9,
        rgb=(0.05, 0.42, 0.32) if ledger_valid else (0.72, 0.12, 0.12),
    )
    draw_text(
        f"Double-Entry Proof : {'BALANCED (Debits == Credits)' if de_valid else 'IMBALANCE DETECTED'} "
        f"| Posted Dr={format_cents(int(double_entry_report.get('total_debits_posted', 0)))} "
        f"Cr={format_cents(int(double_entry_report.get('total_credits_posted', 0)))}",
        font="F3",
        size=9,
        rgb=(0.05, 0.42, 0.32) if de_valid else (0.72, 0.12, 0.12),
    )
    draw_text(
        f"Workspace Totals   : {len(orders)} orders | {len(settled_refunds)} settled refunds "
        f"({format_cents(total_refunded_cents)}) | {len(open_escalations)} open escalations",
        font="F3",
        size=9,
    )

    # Double-Entry Accounts Table
    draw_section("2. TigerBeetle-Style Double-Entry Ledger Accounts")
    draw_text(
        f"{'ACCOUNT CODE':<28} {'TYPE':<11} {'DR PENDING':>11} {'DR POSTED':>11} {'CR POSTED':>11}",
        font="F3",
        size=8,
        rgb=(0.35, 0.38, 0.44),
        leading=12,
    )
    for acct in accounts[:12]:
        draw_text(
            f"{str(acct.get('account_code', '')):<28} "
            f"{str(acct.get('account_type', '')):<11} "
            f"{format_cents(int(acct.get('debits_pending', 0))):>11} "
            f"{format_cents(int(acct.get('debits_posted', 0))):>11} "
            f"{format_cents(int(acct.get('credits_posted', 0))):>11}",
            font="F3",
            size=8,
            leading=11,
        )

    # Settled Refunds
    draw_section("3. Settled Refunds (INV-1 Enforced: <= 1 Per Order)")
    if not settled_refunds:
        draw_text("No settled refunds recorded in this workspace.", font="F1", size=9, rgb=(0.40, 0.43, 0.48))
    else:
        draw_text(
            f"{'REFUND ID':<18} {'ORDER ID':<18} {'AMOUNT':>10}  {'GATEWAY TXN':<18} {'STATUS':<10}",
            font="F3",
            size=8,
            rgb=(0.35, 0.38, 0.44),
            leading=12,
        )
        for r in settled_refunds[:25]:
            draw_text(
                f"{str(r.get('refund_id', ''))[:17]:<18} "
                f"{str(r.get('order_id', ''))[:17]:<18} "
                f"{format_cents(int(r.get('amount_cents', 0))):>10}  "
                f"{str(r.get('gateway_txn_id') or '-')[:17]:<18} "
                f"{str(r.get('status', '')):<10}",
                font="F3",
                size=8,
                leading=11,
            )

    # Open Escalations
    draw_section("4. Operational Escalations")
    if not escalations:
        draw_text("No escalations recorded.", font="F1", size=9, rgb=(0.40, 0.43, 0.48))
    else:
        for e in escalations[:15]:
            line = f"[{e.get('severity')}] {e.get('escalation_id')} | {e.get('order_id') or '-'} | {e.get('status')} | {e.get('reason')}"
            for wrapped in _wrap_line(line, max_chars=88):
                draw_text(wrapped, font="F3", size=8, leading=11)

    # Recent Audit Hash-Chain Entries
    draw_section("5. Recent SHA-256 Hash-Chained Audit Entries (Newest First)")
    for entry in audit_rows[:20]:
        ehash = str(entry.get("entry_hash", ""))[:16]
        phash = str(entry.get("prev_hash", ""))[:12]
        draw_text(
            f"#{int(entry.get('seq', 0)):03d}  {str(entry.get('event_type', ''))[:26]:<27} "
            f"{str(entry.get('entity_id', ''))[:18]:<19} hash={ehash} prev={phash}",
            font="F3",
            size=7.5,
            leading=10,
        )

    if cur:
        pages.append(cur)

    page_streams = ["\n".join(ops) for ops in pages]
    return _build_pdf_document(page_streams)
