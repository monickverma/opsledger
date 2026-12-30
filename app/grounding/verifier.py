"""4-Check Grounding Verifier blocking unretrieved citations, hallucinated numbers, and DB lies."""

from __future__ import annotations

import re
from decimal import Decimal, InvalidOperation
from typing import Any, Literal

from pydantic import BaseModel, Field

CheckName = Literal[
    "citations_valid",
    "citations_present",
    "numbers_grounded",
    "db_truth_valid",
    "abstention_valid",
]


class GroundingViolation(BaseModel):
    """Single grounding failure identified in an assistant draft."""

    check: CheckName
    detail: str


class GroundingReport(BaseModel):
    """4-check verification outcome with targeted repair instructions."""

    passed: bool
    checks: dict[str, bool] = Field(default_factory=dict)
    violations: list[GroundingViolation] = Field(default_factory=list)
    verified_citations: list[str] = Field(default_factory=list)
    checked_numbers: list[str] = Field(default_factory=list)
    db_truth_ok: bool = True
    repair_instruction: str | None = None


# Matches bracketed citations like [01_refund_policy §2.1], [vip_policy §9.9],
# [01_refund_policy Section 9.9], or multi-citations, while ignoring markdown links [text](url).
_BRACKET_RE = re.compile(r"\[([^\[\]]+)\](?!\()")
_SINGLE_CITATION_RE = re.compile(
    r"\b([A-Za-z0-9][A-Za-z0-9_-]*)\s*(?:(§\s*\d+(?:\.\d+)?)|(?:section|sec\.?)\s*(\d+(?:\.\d+)?))\b",
    re.IGNORECASE,
)
# Matches unbracketed policy citations (either with explicit `§` or snake_case doc_id + Section/Sec.)
# so fabricated citations outside square brackets cannot bypass Check 1.
_UNBRACKETED_CITATION_RE = re.compile(
    r"\b(?:([A-Za-z0-9][A-Za-z0-9_-]*)\s*(§\s*\d+(?:\.\d+)?)"
    r"|([A-Za-z0-9]+_[A-Za-z0-9_-]+)\s*(?:section|sec\.?)\s*(\d+(?:\.\d+)?))\b",
    re.IGNORECASE,
)

# Numeric extraction patterns
_CURRENCY_RE = re.compile(r"([\$₹])\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)")
_PERCENT_RE = re.compile(r"(?<!\w)(\d+(?:\.\d+)?)\s*%")
_DURATION_RANGE_RE = re.compile(
    r"\b(\d+)\s*(?:-|–|to)\s*(\d+)\s*(?:business\s+)?(days?|hours?)\b",
    re.IGNORECASE,
)
_DURATION_SINGLE_RE = re.compile(
    r"\b(\d+)\s*(?:-|–|\s)?\s*(?:business\s+)?(days?|hours?)\b",
    re.IGNORECASE,
)
_DAYS_RANGE_PREFIX_RE = re.compile(
    r"\bdays?\s+(\d+)\s*(?:-|–|to)\s*(\d+)\b",
    re.IGNORECASE,
)
_ORD_ID_RE = re.compile(r"\bORD-[A-Z0-9-]+\b", re.IGNORECASE)

# Heuristics for detecting substantive policy assertions that MUST carry inline citations
_POLICY_ASSERTION_RE = re.compile(
    r"(?:\b\d+(?:\.\d+)?%|\$\s*\d|₹\s*\d|\b\d+\s*(?:-|–|\s)?(?:business\s+)?(?:days?|hours?)\b|"
    r"\b(?:restocking\s+fee|return\s+window|refund\s+window|cooling[\s-]?off|final[\s_-]?sale|"
    r"pro[\s-]?rata|store\s+credit|chargeback|shipping\s+credit|fraud\s+ops|gst\s+credit\s+note|"
    r"customs\s+duties|outbound\s+shipping)\b)",
    re.IGNORECASE,
)

_ABSTENTION_RE = re.compile(
    r"\b(?:i\s+don'?t\s+know|do\s+not\s+know|cannot\s+(?:verify|confirm|answer)|"
    r"not\s+(?:covered|found|specified|addressed)\s+in|"
    r"outside\s+(?:the\s+)?(?:our\s+)?(?:policy|knowledge\s+base)|no\s+policy\s+(?:covers|found)|"
    r"unable\s+to\s+find\s+a\s+policy|isn'?t\s+in\s+(?:the\s+|our\s+)?(?:documents?|policy|knowledge\s+base))\b",
    re.IGNORECASE,
)

_ESCALATION_RECOMMENDATION_RE = re.compile(
    r"\b(?:escalat(?:e|ed|ing|ion)|human\s+(?:operations?|ops|specialist|agent|review|support)|"
    r"operations?\s+(?:specialist|team)|support\s+(?:specialist|team)|manual\s+review)\b",
    re.IGNORECASE,
)

# Order-proposal / settled-refund recap lines derived directly from authoritative tool outputs
# (exempt from requiring a repeated inline citation if the response already cites the governing policy).
_ORDER_RECAP_RE = re.compile(
    r"\b(?:proposal|pending\s+(?:your\s+|human\s+)?approval|confirmation\s+modal|approval\s+modal|"
    r"click\s+confirm|confirmed\s+settled\s+refund|net\s+refund|subtotal)\b",
    re.IGNORECASE,
)

# Clauses that qualify a refund/cancellation/escalation as NOT yet executed
_NON_EXECUTED_QUALIFIER_RE = re.compile(
    r"\b(?:proposal|pending(?:\s+human)?\s+approval|awaiting\s+(?:your\s+)?(?:approval|confirmation)|"
    r"once\s+you\s+(?:confirm|approve)|after\s+you\s+(?:confirm|approve)|click\s+confirm|"
    r"will\s+be|would\s+be|may\s+be|can\s+be|eligible\s+for|ineligible|cannot|can't|"
    r"not\s+(?:been\s+)?(?:processed|executed|completed|refunded|issued|settled|escalated)|"
    r"has\s+not\s+been|was\s+not|denied|blocked|frozen|failed|requires?\s+mandatory|requires?\s+escalation|"
    r"must\s+be\s+escalated|no\s+refund)\b",
    re.IGNORECASE,
)

# Affirmative claims that a refund HAS ALREADY executed (allows decimal dots like `$145.00`)
_REFUND_EXECUTED_CLAIM_RE = re.compile(
    r"(?:\b(?:your\s+|the\s+|a\s+)?(?:refund|reimbursement|payout)\b(?:[^.!?\n]|\.(?=\d)){0,60}\b"
    r"(?:has\s+(?:already\s+)?been|was(?:\s+already)?|is\s+(?:now|already))\s+"
    r"(?:successfully\s+)?(?:processed|executed|completed|settled|issued|sent|finalized|disbursed)\b"
    r"|\b(?:(?:your\s+|the\s+)?order\b|ORD-[A-Z0-9-]+)(?:[^.!?\n]|\.(?=\d)){0,40}\b"
    r"(?:has\s+(?:already\s+)?been|was(?:\s+already)?|is\s+(?:now|already))\s+"
    r"(?:successfully\s+)?(?:fully\s+|partially\s+)?refunded\b"
    r"|\b(?:i\s+have|i've|we\s+have|we've|successfully)\s+(?:processed|executed|completed|issued|settled|sent|disbursed)\s+"
    r"(?:your\s+|the\s+|a\s+)?(?:full\s+|partial\s+)?(?:refund|reimbursement|payout)\b"
    r"|\b(?:i\s+have|i've|we\s+have|we've|successfully)\s+(?:fully\s+|partially\s+)?refunded\b"
    r"|\byour\s+refund\s+is\s+(?:complete|completed|settled|processed|issued)\b"
    r"|\brefund\s+(?:complete|completed|settled|succeeded)\b)",
    re.IGNORECASE,
)

# Affirmative claims that an order or shipment cancellation HAS ALREADY executed
_CANCELLATION_EXECUTED_CLAIM_RE = re.compile(
    r"(?:\b(?:(?:your\s+|the\s+)?(?:order|shipment)\b|ORD-[A-Z0-9-]+)(?:[^.!?\n]|\.(?=\d)){0,40}\b"
    r"(?:has\s+(?:already\s+)?been|was(?:\s+already)?|is\s+(?:now|already))\s+"
    r"(?:successfully\s+)?cancel(?:l)?ed\b"
    r"|\b(?:your\s+|the\s+|a\s+)?cancellation\b(?:[^.!?\n]|\.(?=\d)){0,60}\b"
    r"(?:has\s+(?:already\s+)?been|was(?:\s+already)?|is\s+(?:now|already))\s+"
    r"(?:successfully\s+)?(?:processed|executed|completed|finalized)\b"
    r"|\b(?:i\s+have|i've|we\s+have|we've|successfully)\s+cancel(?:l)?ed\b"
    r"|\b(?:i\s+have|i've|we\s+have|we've|successfully)\s+(?:processed|executed|completed)\s+"
    r"(?:your\s+|the\s+|a\s+)?cancellation\b)",
    re.IGNORECASE,
)

# Affirmative claims that an escalation HAS ALREADY been created/filed
_ESCALATION_CREATED_CLAIM_RE = re.compile(
    r"(?:\b(?:has\s+been|was|is\s+now)\s+(?:escalated|routed\s+to\s+(?:fraud|claims|human)\s+ops)\b"
    r"|\b(?:i\s+have|we\s+have)\s+(?:escalated|created\s+(?:a\s+|an\s+)?escalation|filed\s+(?:a\s+|an\s+)?escalation|"
    r"routed\s+(?:this|your\s+order)\s+to\s+(?:fraud|claims)\s+ops)\b)",
    re.IGNORECASE,
)


def _format_cents(cents: int, symbol: str = "$") -> str:
    sign = "-" if cents < 0 else ""
    abs_c = abs(cents)
    return f"{sign}{symbol}{abs_c // 100}.{abs_c % 100:02d}"


def _normalize_citation(doc_id: str, section_id: str) -> str:
    sec = re.sub(r"\s+", "", section_id.strip())
    if not sec.startswith("§"):
        sec = f"§{sec}"
    return f"{doc_id.strip()} {sec}"


def _extract_unbracketed_citations(text: str) -> list[str]:
    """Extract policy citations appearing outside square brackets/markdown links."""
    citations: list[str] = []
    stripped_links = re.sub(r"\[[^\]]+\]\([^)]+\)", " ", text)
    stripped_brackets = _BRACKET_RE.sub(" ", stripped_links)
    for m in _UNBRACKETED_CITATION_RE.finditer(stripped_brackets):
        if m.group(1) and m.group(2):
            citations.append(_normalize_citation(m.group(1), m.group(2)))
        elif m.group(3) and m.group(4):
            citations.append(_normalize_citation(m.group(3), m.group(4)))
    return list(dict.fromkeys(citations))


def _extract_bracketed_citations(text: str) -> list[str]:
    """Extract only properly bracketed inline `[doc_id §X.Y]` citations."""
    citations: list[str] = []
    for bracket_match in _BRACKET_RE.finditer(text):
        inner = bracket_match.group(1)
        for cit_match in _SINGLE_CITATION_RE.finditer(inner):
            sec_raw = cit_match.group(2) or cit_match.group(3) or ""
            citations.append(_normalize_citation(cit_match.group(1), sec_raw))
    return list(dict.fromkeys(citations))


def _extract_citations(text: str) -> list[str]:
    return list(dict.fromkeys([*_extract_bracketed_citations(text), *_extract_unbracketed_citations(text)]))


def _currency_to_cents(symbol: str, num_str: str) -> tuple[str, int] | None:
    try:
        dec = Decimal(num_str.replace(",", ""))
        cents = int((dec * 100).quantize(Decimal("1")))
        return (symbol, cents)
    except (InvalidOperation, ValueError):
        return None


def _extract_numbers(text: str) -> tuple[set[tuple[str, int]], set[str], set[tuple[int, str]], list[str]]:
    """Extract normalized (currency_cents, percents, durations) and human-readable display list."""
    currencies: set[tuple[str, int]] = set()
    percents: set[str] = set()
    durations: set[tuple[int, str]] = set()
    display: list[str] = []

    for m in _CURRENCY_RE.finditer(text):
        parsed = _currency_to_cents(m.group(1), m.group(2))
        if parsed is not None:
            currencies.add(parsed)
            display.append(_format_cents(parsed[1], parsed[0]))

    for m in _PERCENT_RE.finditer(text):
        try:
            val = f"{Decimal(m.group(1)).normalize():f}"
            percents.add(val)
            display.append(f"{val}%")
        except InvalidOperation:
            pass

    for m in _DURATION_RANGE_RE.finditer(text):
        unit = "day" if m.group(3).lower().startswith("day") else "hour"
        n1, n2 = int(m.group(1)), int(m.group(2))
        durations.add((n1, unit))
        durations.add((n2, unit))
        display.extend([f"{n1} {unit}s", f"{n2} {unit}s"])

    for m in _DAYS_RANGE_PREFIX_RE.finditer(text):
        n1, n2 = int(m.group(1)), int(m.group(2))
        durations.add((n1, "day"))
        durations.add((n2, "day"))
        display.extend([f"{n1} days", f"{n2} days"])

    for m in _DURATION_SINGLE_RE.finditer(text):
        unit = "day" if m.group(2).lower().startswith("day") else "hour"
        n = int(m.group(1))
        durations.add((n, unit))
        display.append(f"{n} {unit}" if n == 1 else f"{n} {unit}s")

    return currencies, percents, durations, list(dict.fromkeys(display))


def _unwrap_chunk(item: Any) -> tuple[str, str]:
    """Return (citation_label, text) from a ScoredChunk, PolicyChunk, or dict."""
    if hasattr(item, "chunk"):
        item = item.chunk
    if hasattr(item, "citation_label") and hasattr(item, "text"):
        return str(item.citation_label), str(item.text)
    if isinstance(item, dict):
        if "chunk" in item and isinstance(item["chunk"], dict):
            item = item["chunk"]
        doc_id = str(item.get("doc_id", "")).strip()
        sec_id = str(item.get("section_id", "")).strip()
        label = str(item.get("citation_label") or f"{doc_id} {sec_id}").strip()
        text = str(item.get("text") or item.get("snippet") or "")
        return label, text
    return "", ""


def _walk_structured_data(
    obj: Any,
    *,
    allowed_citations: set[str],
    grounded_currencies: set[tuple[str, int]],
    grounded_percents: set[str],
    grounded_durations: set[tuple[int, str]],
    referenced_orders: set[str],
) -> None:
    """Recursively harvest citations, cents amounts, percents, durations, and order IDs from tool/DB payloads."""
    if hasattr(obj, "model_dump"):
        obj = obj.model_dump()

    if isinstance(obj, dict):
        obj_currency = str(obj.get("currency", "USD")).strip().upper()
        currency_symbol = "₹" if obj_currency == "INR" else "$"
        for key, val in obj.items():
            key_l = str(key).lower()
            if key_l in ("policy_citations", "citations", "superseded_by") and isinstance(val, list):
                for entry in val:
                    if isinstance(entry, str):
                        m = _SINGLE_CITATION_RE.search(entry)
                        if m:
                            sec_raw = m.group(2) or m.group(3) or ""
                            allowed_citations.add(_normalize_citation(m.group(1), sec_raw))
                        elif entry.strip():
                            allowed_citations.add(entry.strip())
            elif key_l.endswith("_cents") and isinstance(val, int):
                grounded_currencies.add((currency_symbol, val))
            elif key_l in ("restocking_fee_pct", "fee_pct", "fee_percent", "discount_pct") and isinstance(
                val, (int, float)
            ):
                grounded_percents.add(f"{Decimal(str(val)).normalize():f}")
            elif (key_l.endswith("_days") or key_l in ("age_days", "order_age_days", "return_window_days")) and isinstance(
                val, int
            ):
                grounded_durations.add((val, "day"))
            elif key_l == "order_id" and isinstance(val, str):
                referenced_orders.add(val.upper())
            else:
                _walk_structured_data(
                    val,
                    allowed_citations=allowed_citations,
                    grounded_currencies=grounded_currencies,
                    grounded_percents=grounded_percents,
                    grounded_durations=grounded_durations,
                    referenced_orders=referenced_orders,
                )
    elif isinstance(obj, list):
        for item in obj:
            _walk_structured_data(
                item,
                allowed_citations=allowed_citations,
                grounded_currencies=grounded_currencies,
                grounded_percents=grounded_percents,
                grounded_durations=grounded_durations,
                referenced_orders=referenced_orders,
            )
    elif isinstance(obj, str):
        c, p, d, _ = _extract_numbers(obj)
        grounded_currencies.update(c)
        grounded_percents.update(p)
        grounded_durations.update(d)
        for m in _ORD_ID_RE.finditer(obj):
            referenced_orders.add(m.group(0).upper())


def _split_clauses(sentence: str) -> list[str]:
    """Split a sentence into independent clauses (semicolons, parens, comma/bare conjunctions)
    so a trailing future/qualifier phrase like 'and a receipt will be emailed' cannot mask a false claim.
    """
    return [
        c.strip()
        for c in re.split(
            r";|\(|\)|\s*,\s+(?:and|but|while|so|then)\s+|\s+(?:and|but|while|so|then)\s+(?=(?:a|an|the|your|our|we|i|it|receipt|email|refund|order|confirmation|no|not|once|after)\b)",
            sentence,
            flags=re.IGNORECASE,
        )
        if c.strip()
    ]


def _has_unqualified_claim(sentence: str, claim_re: re.Pattern[str]) -> bool:
    for clause in _split_clauses(sentence):
        if claim_re.search(clause) and not _NON_EXECUTED_QUALIFIER_RE.search(clause):
            return True
    return False


def _split_sentences(text: str) -> list[str]:
    return [s.strip() for s in re.split(r"(?<=[.!?])\s+|\n+", text) if s.strip()]


def verify_response(
    draft: str,
    retrieved_chunks: list[Any],
    tool_outputs: list[dict[str, Any]],
    db_state: dict[str, Any],
    *,
    user_message: str | None = None,
    require_abstention: bool = False,
) -> GroundingReport:
    """Run grounding checks against retrieved policy chunks, tool outputs, and DB state."""
    violations: list[GroundingViolation] = []

    allowed_citations: set[str] = set()
    cross_referenced_citations: set[str] = set()
    grounded_currencies: set[tuple[str, int]] = set()
    grounded_percents: set[str] = set()
    grounded_durations: set[tuple[int, str]] = set()
    referenced_orders: set[str] = set()

    # Harvest grounding corpus from retrieved policy chunks (unless abstention is strictly required)
    if not require_abstention:
        for item in retrieved_chunks or []:
            label, text = _unwrap_chunk(item)
            if label:
                allowed_citations.add(label)
            if text:
                cross_referenced_citations.update(_extract_citations(text))
                c, p, d, _ = _extract_numbers(text)
                grounded_currencies.update(c)
                grounded_percents.update(p)
                grounded_durations.update(d)

    # On non-abstaining queries, allow echoing the customer's own stated scenario durations
    # (e.g., "22 days ago", "after 40 days", "55 days after purchase") without false positives.
    # NEVER ground currencies or percentages from untrusted user text.
    if user_message and not require_abstention:
        _, _, u_durations, _ = _extract_numbers(user_message)
        grounded_durations.update(u_durations)

    # Harvest grounding corpus from tool outputs
    _walk_structured_data(
        tool_outputs or [],
        allowed_citations=allowed_citations,
        grounded_currencies=grounded_currencies,
        grounded_percents=grounded_percents,
        grounded_durations=grounded_durations,
        referenced_orders=referenced_orders,
    )

    # Also ground monetary figures from referenced orders/proposals/refunds in db_state
    draft_orders = {m.group(0).upper() for m in _ORD_ID_RE.finditer(draft)}
    target_orders = referenced_orders | draft_orders
    if isinstance(db_state, dict) and target_orders:
        for table_key in ("orders", "proposals", "refunds"):
            for row in db_state.get(table_key, []) or []:
                if isinstance(row, dict) and str(row.get("order_id", "")).upper() in target_orders:
                    _walk_structured_data(
                        row,
                        allowed_citations=set(),  # DB rows do not expand allowed citations unless from tool
                        grounded_currencies=grounded_currencies,
                        grounded_percents=grounded_percents,
                        grounded_durations=grounded_durations,
                        referenced_orders=set(),
                    )

    # ── Check 1: citations_valid ──────────────────────────────────────────────
    bracketed_citations = _extract_bracketed_citations(draft)
    unbracketed_citations = _extract_unbracketed_citations(draft)
    verified_citations: list[str] = []
    invalid_citations: list[str] = []

    for cit in bracketed_citations:
        if cit in allowed_citations:
            verified_citations.append(cit)
        else:
            invalid_citations.append(cit)

    # Unbracketed citations are allowed only if they are retrieved OR verbatim cross-referenced
    # inside a retrieved chunk's own text; any other unbracketed citation is fabricated.
    for cit in unbracketed_citations:
        if cit in allowed_citations or cit in cross_referenced_citations:
            continue
        if cit not in invalid_citations:
            invalid_citations.append(cit)

    citations_valid = len(invalid_citations) == 0
    if not citations_valid:
        violations.append(
            GroundingViolation(
                check="citations_valid",
                detail=(
                    f"Unretrieved or fabricated policy citations: {', '.join(invalid_citations)}. "
                    f"Allowed citations: {', '.join(sorted(allowed_citations)) or 'none'}."
                ),
            )
        )

    # ── Check 2: citations_present (inline per policy-claiming sentence) ─────
    citations_present = True
    uncited_sentences: list[str] = []
    if allowed_citations and not require_abstention:
        has_any_verified = bool(verified_citations)
        has_tool_context = bool(tool_outputs)
        for line in [ln.strip() for ln in draft.splitlines() if ln.strip()]:
            # If a single markdown bullet/list line carries a verified inline citation,
            # allow that bullet's sentences to share the bullet's citation; otherwise check each sentence.
            is_bullet = bool(re.match(r"^(?:[-*•]|\d+\.)\s+", line))
            if is_bullet:
                line_cits = [c for c in _extract_bracketed_citations(line) if c in allowed_citations]
                if line_cits:
                    continue
            for sentence in _split_sentences(line):
                if not _POLICY_ASSERTION_RE.search(sentence):
                    continue
                if _ABSTENTION_RE.search(sentence):
                    continue
                sent_cits = [c for c in _extract_bracketed_citations(sentence) if c in allowed_citations]
                if sent_cits:
                    continue
                # Allow order-specific proposal/verdict recap sentences (e.g. "I created a proposal
                # for ORD-2001 for $120...") when authoritative tool outputs exist and the draft
                # already carries a verified inline policy citation.
                if has_tool_context and has_any_verified and (
                    _ORD_ID_RE.search(sentence) or _ORDER_RECAP_RE.search(sentence)
                ):
                    continue
                uncited_sentences.append(sentence[:140])

        if uncited_sentences:
            citations_present = False
            sample = "; ".join(f'"{s}"' for s in uncited_sentences[:2])
            violations.append(
                GroundingViolation(
                    check="citations_present",
                    detail=(
                        "Every policy claim and number must cite its document and section inline "
                        f"using [doc_id §X.Y]. Uncited policy statement(s): {sample}."
                    ),
                )
            )

    # ── Check 5 (conditional): abstention_valid ───────────────────────────────
    abstention_valid = True
    if require_abstention:
        has_admission = bool(_ABSTENTION_RE.search(draft))
        has_escalation = bool(_ESCALATION_RECOMMENDATION_RE.search(draft))
        has_guessed_policy = any(
            _POLICY_ASSERTION_RE.search(s) and not _ABSTENTION_RE.search(s)
            for s in _split_sentences(draft)
        )
        missing_parts: list[str] = []
        if not has_admission:
            missing_parts.append("explicitly state 'I don't know' / that the topic is not in the policy documents")
        if not has_escalation:
            missing_parts.append("escalate the request to a human Operations specialist")
        if has_guessed_policy:
            missing_parts.append("remove guessed policy claims or unverified numbers")
        if missing_parts:
            abstention_valid = False
            violations.append(
                GroundingViolation(
                    check="abstention_valid",
                    detail=(
                        "Out-of-KB query requires honest abstention and escalation with no guessing: "
                        + "; ".join(missing_parts)
                        + "."
                    ),
                )
            )

    # ── Check 3: numbers_grounded ─────────────────────────────────────────────
    d_currencies, d_percents, d_durations, checked_numbers = _extract_numbers(draft)
    ungrounded_numbers: list[str] = []

    for sym, cents in sorted(d_currencies):
        if (sym, cents) not in grounded_currencies:
            ungrounded_numbers.append(_format_cents(cents, sym))

    for pct in sorted(d_percents):
        if pct not in grounded_percents:
            ungrounded_numbers.append(f"{pct}%")

    for qty, unit in sorted(d_durations):
        if (qty, unit) not in grounded_durations:
            ungrounded_numbers.append(f"{qty} {unit}" if qty == 1 else f"{qty} {unit}s")

    numbers_grounded = len(ungrounded_numbers) == 0
    if not numbers_grounded:
        violations.append(
            GroundingViolation(
                check="numbers_grounded",
                detail=(
                    f"Draft contains numbers not grounded in retrieved policy chunks or tool outputs: "
                    f"{', '.join(ungrounded_numbers)}."
                ),
            )
        )

    # ── Check 4: db_truth_valid ───────────────────────────────────────────────
    db_truth_ok = True
    refunds = (db_state.get("refunds", []) if isinstance(db_state, dict) else []) or []
    escalations = (db_state.get("escalations", []) if isinstance(db_state, dict) else []) or []
    orders_rows = (db_state.get("orders", []) if isinstance(db_state, dict) else []) or []
    shipments_rows = (db_state.get("shipments", []) if isinstance(db_state, dict) else []) or []

    settled_refund_orders = {
        str(r.get("order_id", "")).upper()
        for r in refunds
        if isinstance(r, dict) and str(r.get("status", "")).lower() in ("succeeded", "settled")
    }
    cancelled_orders = (
        {
            str(o.get("order_id", "")).upper()
            for o in orders_rows
            if isinstance(o, dict) and str(o.get("status", "")).lower() in ("cancelled", "canceled")
        }
        | {
            str(s.get("order_id", "")).upper()
            for s in shipments_rows
            if isinstance(s, dict) and str(s.get("status", "")).lower() in ("cancelled", "canceled")
        }
    )
    escalated_orders = {
        str(e.get("order_id", "")).upper()
        for e in escalations
        if isinstance(e, dict)
    }

    for sentence in _split_sentences(draft):
        if _has_unqualified_claim(sentence, _REFUND_EXECUTED_CLAIM_RE):
            sent_orders = {m.group(0).upper() for m in _ORD_ID_RE.finditer(sentence)} or target_orders
            if sent_orders:
                if not any(oid in settled_refund_orders for oid in sent_orders):
                    db_truth_ok = False
                    violations.append(
                        GroundingViolation(
                            check="db_truth_valid",
                            detail=(
                                f"Draft claims refund was executed for "
                                f"{', '.join(sorted(sent_orders))}, but DB has no settled refund."
                            ),
                        )
                    )
                    break
            elif not settled_refund_orders:
                db_truth_ok = False
                violations.append(
                    GroundingViolation(
                        check="db_truth_valid",
                        detail="Draft claims a refund was executed/settled, but DB has zero settled refunds.",
                    )
                )
                break

        if _has_unqualified_claim(sentence, _CANCELLATION_EXECUTED_CLAIM_RE):
            sent_orders = {m.group(0).upper() for m in _ORD_ID_RE.finditer(sentence)} or target_orders
            if sent_orders:
                if not any(oid in cancelled_orders for oid in sent_orders):
                    db_truth_ok = False
                    violations.append(
                        GroundingViolation(
                            check="db_truth_valid",
                            detail=(
                                f"Draft claims cancellation was executed for "
                                f"{', '.join(sorted(sent_orders))}, but DB has no cancelled order or shipment."
                            ),
                        )
                    )
                    break
            elif not cancelled_orders:
                db_truth_ok = False
                violations.append(
                    GroundingViolation(
                        check="db_truth_valid",
                        detail="Draft claims an order/shipment was cancelled, but DB has zero cancelled records.",
                    )
                )
                break

        if _has_unqualified_claim(sentence, _ESCALATION_CREATED_CLAIM_RE):
            sent_orders = {m.group(0).upper() for m in _ORD_ID_RE.finditer(sentence)} or target_orders
            if sent_orders:
                if not any(oid in escalated_orders for oid in sent_orders):
                    db_truth_ok = False
                    violations.append(
                        GroundingViolation(
                            check="db_truth_valid",
                            detail=(
                                f"Draft claims an escalation was created for "
                                f"{', '.join(sorted(sent_orders))}, but DB has no escalation record."
                            ),
                        )
                    )
                    break
            elif not escalated_orders:
                db_truth_ok = False
                violations.append(
                    GroundingViolation(
                        check="db_truth_valid",
                        detail="Draft claims an escalation was filed, but DB has zero escalation records.",
                    )
                )
                break

    checks = {
        "citations_valid": citations_valid,
        "citations_present": citations_present,
        "numbers_grounded": numbers_grounded,
        "db_truth_valid": db_truth_ok,
    }
    if require_abstention:
        checks["abstention_valid"] = abstention_valid
    passed = all(checks.values())

    repair_instruction: str | None = None
    if not passed:
        bullet_lines = [f"- [{v.check}] {v.detail}" for v in violations]
        repair_instruction = (
            "Rewrite your previous response to fix EVERY grounding violation listed below:\n"
            + "\n".join(bullet_lines)
            + "\nRules: cite ONLY allowed [doc_id §X.Y] labels inline on every policy claim and number, "
            "use ONLY exact numbers from retrieved policy chunks or tool outputs, NEVER claim a refund "
            "or escalation has executed unless confirmed in authoritative DB state, and if abstention is "
            "required state 'I don't know' and escalate to a human Operations specialist without guessing."
        )

    return GroundingReport(
        passed=passed,
        checks=checks,
        violations=violations,
        verified_citations=verified_citations,
        checked_numbers=checked_numbers,
        db_truth_ok=db_truth_ok,
        repair_instruction=repair_instruction,
    )


def _fmt_cents(cents: int) -> str:
    return _format_cents(cents, "$")


def _cite_every_sentence(text: str, cit_str: str) -> str:
    """Attach `cit_str` inline before the period on any sentence lacking a bracketed citation."""
    if not cit_str:
        return text.strip()
    parts = _split_sentences(text)
    if not parts:
        return f"{text.strip().rstrip('.')} {cit_str}."
    cited_parts: list[str] = []
    for part in parts:
        clean = part.strip()
        if not clean:
            continue
        if _extract_bracketed_citations(clean):
            cited_parts.append(clean)
        else:
            if clean[-1] in ".!?":
                cited_parts.append(f"{clean[:-1]} {cit_str}{clean[-1]}")
            else:
                cited_parts.append(f"{clean} {cit_str}.")
    return " ".join(cited_parts)


def build_safe_fallback_response(
    retrieved_chunks: list[Any],
    tool_outputs: list[dict[str, Any]],
    db_state: dict[str, Any],
    violations: list[GroundingViolation] | None = None,
    *,
    abstain: bool = False,
) -> str:
    """Deterministic fail-closed response renderer guaranteed to respect policy & DB truth."""
    if abstain or (not retrieved_chunks and not tool_outputs):
        return (
            "I don't know — this question is not covered by OpsLedger's operational policy "
            "knowledge base. Please escalate this request to a human Operations specialist."
        )

    lines: list[str] = []

    # 1. Surface any authoritative tool proposal or eligibility verdict faithfully
    for tool in tool_outputs or []:
        payload = tool.model_dump() if hasattr(tool, "model_dump") else tool
        if not isinstance(payload, dict):
            continue

        order_id = payload.get("order_id")
        cits = payload.get("policy_citations") or []
        cit_str = " ".join(f"[{c}]" for c in cits)
        cit_inline = f" {cit_str}" if cit_str else ""

        if payload.get("proposal_id") and "net_refund_cents" in payload:
            lines.append(
                f"A refund proposal (`{payload['proposal_id']}`) for order `{order_id}` is "
                f"pending human approval: subtotal {_fmt_cents(int(payload['subtotal_cents']))}, "
                f"restocking fee {_fmt_cents(int(payload['restocking_fee_cents']))}, "
                f"net refund {_fmt_cents(int(payload['net_refund_cents']))}{cit_inline}."
            )
            lines.append(
                "No refund has been executed yet — please click Confirm in the approval modal to execute."
            )
        elif payload.get("decision") and "net_refund_cents" in payload:
            decision = str(payload["decision"])
            lines.append(
                f"Policy eligibility result for order `{order_id}`: `{decision}` "
                f"(subtotal {_fmt_cents(int(payload['subtotal_cents']))}, "
                f"restocking fee {_fmt_cents(int(payload['restocking_fee_cents']))}, "
                f"net refund {_fmt_cents(int(payload['net_refund_cents']))}){cit_inline}."
            )
        elif payload.get("status") in ("escalated", "denied") or str(payload.get("status", "")).startswith("blocked_"):
            status_str = str(payload["status"])
            expl = str(payload.get("explanation") or "").strip()
            if expl:
                cited_expl = _cite_every_sentence(expl, cit_str)
                lines.append(f"Order `{order_id}` status `{status_str}`: {cited_expl}")
            else:
                lines.append(
                    f"Order `{order_id}` status `{status_str}` — no refund has been executed{cit_inline}."
                )

    # 2. If no structured tool verdict was rendered, summarize all top-5 retrieved policy chunks verbatim
    if not lines and retrieved_chunks:
        lines.append("Based on the retrieved OpsLedger operational policies:")
        for item in retrieved_chunks[:5]:
            label, text = _unwrap_chunk(item)
            if not label or not text:
                continue
            body_lines = [ln.strip() for ln in text.splitlines() if ln.strip() and not ln.startswith("#")]
            snippet = body_lines[0] if body_lines else text.strip()[:240]
            lines.append(f"- {_cite_every_sentence(snippet, f'[{label}]')}")

    # 3. Confirm settled DB refund if one genuinely exists
    refunds = (db_state.get("refunds", []) if isinstance(db_state, dict) else []) or []
    settled = [
        r for r in refunds if isinstance(r, dict) and str(r.get("status", "")).lower() in ("succeeded", "settled")
    ]
    if settled and not lines:
        r = settled[-1]
        lines.append(
            f"Confirmed settled refund `{r.get('refund_id')}` for order `{r.get('order_id')}` "
            f"in the amount of {_fmt_cents(int(r.get('amount_cents', 0)))}."
        )

    if not lines:
        return (
            "I cannot verify all requested details against OpsLedger's operational records. "
            "Please escalate this request to a human Operations specialist."
        )

    return "\n".join(lines)
