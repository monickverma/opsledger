"""Pure deterministic financial refund policy engine with Conflict Resolution Proof Trees.

ZERO LLM calls. ZERO database or network I/O. ZERO floating-point math for money.
All monetary calculations use exact integer USD cents and integer basis-point arithmetic.
Precedence aligns 100% with the 10-document Operational Policy KB (`kb/policies/01..10`)
and binds `POLICY_HASH` to both the canonical rule spec and the SHA-256 of `kb/policies/*.md`.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field

from app.config import PROJECT_ROOT, get_settings, parse_utc_iso

ClaimReason = Literal[
    "damaged",
    "defective",
    "wrong_item",
    "late_delivery",
    "changed_mind",
    "cancelled_pre_ship",
]
RequestType = Literal["full_refund", "partial_refund", "cancel_and_refund"]
DecisionType = Literal["approved_for_proposal", "escalate", "denied"]

POLICY_VERSION = "opsledger-policy-v2026.12.30-v2"
HIGH_VALUE_THRESHOLD_CENTS = 50_000  # $500.00 -> 06_fraud_and_escalation §1.1
DAMAGED_IN_TRANSIT_PHOTO_THRESHOLD_CENTS = 15_000  # $150.00 -> 08_damaged_in_transit_protocol §2.1
Q4_ADDENDUM_START = date(2026, 11, 1)
Q4_ADDENDUM_END = date(2026, 12, 31)

_CANONICAL_POLICY_SPEC = {
    "version": POLICY_VERSION,
    "base_free_days": 14,
    "base_fee_days": 30,
    "base_fee_bps": 1500,
    "q4_start": Q4_ADDENDUM_START.isoformat(),
    "q4_end": Q4_ADDENDUM_END.isoformat(),
    "q4_free_days": 30,
    "q4_fee_days": 45,
    "q4_fee_bps": 1000,
    "plus_free_days": 30,
    "plus_fee_days": 45,
    "plus_fee_bps": 500,
    "enterprise_free_days": 60,
    "defect_window_days": 90,
    "eu_cooling_off_days": 14,
    "high_value_threshold_cents": HIGH_VALUE_THRESHOLD_CENTS,
    "velocity_threshold_30d": 3,
    "late_sla_business_days": 5,
    "late_sla_credit_bps": 1000,
    "transit_damage_hours": 48,
    "transit_damage_photo_threshold_cents": DAMAGED_IN_TRANSIT_PHOTO_THRESHOLD_CENTS,
}


def compute_kb_policy_digest(policies_dir: Path | None = None) -> str:
    """Hash all `kb/policies/*.md` files so any KB edit cryptographically invalidates stale proposals."""
    directory = policies_dir or (PROJECT_ROOT / "kb" / "policies")
    hasher = hashlib.sha256()
    if directory.exists():
        for path in sorted(p for p in directory.glob("*.md") if p.is_file()):
            hasher.update(path.name.encode("utf-8"))
            hasher.update(b"\x00")
            hasher.update(path.read_bytes())
            hasher.update(b"\x00")
    return hasher.hexdigest()


KB_POLICY_DIGEST = compute_kb_policy_digest()
POLICY_HASH = hashlib.sha256(
    (
        json.dumps(_CANONICAL_POLICY_SPEC, sort_keys=True, separators=(",", ":"))
        + "|"
        + KB_POLICY_DIGEST
    ).encode("utf-8")
).hexdigest()


def format_cents(cents: int) -> str:
    """Format integer USD cents into exact `$X.YY` string without float conversion."""
    sign = "-" if cents < 0 else ""
    abs_cents = abs(cents)
    return f"{sign}${abs_cents // 100}.{abs_cents % 100:02d}"


def _business_days_between(start_dt: datetime, end_dt: datetime) -> int:
    """Count whole weekday business days elapsed strictly after `start_dt.date()` up to `end_dt.date()`."""
    if end_dt.date() <= start_dt.date():
        return 0
    days = 0
    cursor = start_dt.date() + timedelta(days=1)
    while cursor <= end_dt.date():
        if cursor.weekday() < 5:
            days += 1
        cursor += timedelta(days=1)
    return days


@dataclass(frozen=True)
class OrderFacts:
    """Authoritative, database-sourced order/account/shipment facts (never untrusted notes)."""

    order_id: str
    account_id: str
    tier: str  # standard | plus | enterprise
    region: str  # US | EU | IN | APAC
    total_cents: int
    status: str  # processing | in_transit | delivered | cancelled | refunded | partially_refunded
    ordered_at: str
    delivered_at: str | None = None
    shipping_cents: int = 0
    category: str = "electronics"
    payment_method: str = "card"  # card | gift_card | store_credit
    final_sale: bool = False
    items_json: str = "[]"
    fraud_flagged: bool = False
    active_chargeback: bool = False
    recent_refunds_30d: int = 0
    has_settled_refund: bool = False
    shipment_status: str | None = None
    promised_delivery_at: str | None = None
    actual_delivery_at: str | None = None


class ConflictResolution(BaseModel):
    """Explicit dominance record explaining why one policy clause overrode another."""

    winner_clause: str
    overridden_clause: str
    precedence_basis: str


class DecisionProof(BaseModel):
    """Catala/ZEN-inspired Conflict Resolution Proof Tree emitted on every deterministic verdict."""

    policy_version: str = POLICY_VERSION
    policy_hash: str = POLICY_HASH
    kb_policy_digest: str = KB_POLICY_DIGEST
    winning_rule: str
    matched_rules: list[str] = Field(default_factory=list)
    overridden_rules: list[str] = Field(default_factory=list)
    conflict_resolutions: list[ConflictResolution] = Field(default_factory=list)


class EligibilityVerdict(BaseModel):
    """Structured deterministic verdict returned by `evaluate(...)`."""

    eligible: bool
    decision: DecisionType
    reason_code: str
    subtotal_cents: int = Field(ge=0)
    restocking_fee_cents: int = Field(ge=0)
    net_refund_cents: int = Field(ge=0)
    fee_percent: int = Field(ge=0, le=100)
    refund_destination: Literal["original_payment", "store_credit"] = "original_payment"
    escalation_severity: Literal["P1", "P2", "P3"] | None = None
    applied_rules: list[str] = Field(default_factory=list)
    policy_citations: list[str] = Field(default_factory=list)
    policy_hash: str = POLICY_HASH
    decision_proof: DecisionProof | None = None
    explanation: str


def _dedupe(items: list[str]) -> list[str]:
    seen: set[str] = set()
    out: list[str] = []
    for item in items:
        if item not in seen:
            seen.add(item)
            out.append(item)
    return out


def _build_proof(
    *,
    winning_rule: str,
    applied_rules: list[str],
    conflicts: list[ConflictResolution],
) -> DecisionProof:
    return DecisionProof(
        winning_rule=winning_rule,
        matched_rules=_dedupe(applied_rules),
        overridden_rules=_dedupe([c.overridden_clause for c in conflicts]),
        conflict_resolutions=conflicts,
    )


def _resolve_subtotal_cents(
    facts: OrderFacts,
    claim_reason: ClaimReason,
    request_type: RequestType,
    applied_rules: list[str],
    citations: list[str],
) -> int:
    """Compute exact integer-cent eligible subtotal before restocking fee."""
    subtotal = facts.total_cents

    # Outbound shipping non-refundable unless defect/damage/carrier fault or pre-delivery cancel (07 §2.1).
    if (
        facts.shipping_cents > 0
        and claim_reason not in ("defective", "damaged", "wrong_item", "late_delivery")
        and request_type != "cancel_and_refund"
    ):
        subtotal = max(0, facts.total_cents - facts.shipping_cents)
        applied_rules.append("OUTBOUND_SHIPPING_EXCLUDED")
        citations.append("07_partial_refunds_and_bundles §2.1")

    # Pro-rata bundle partial refund (07 §1.1):
    # Proportional to item list share of actual net paid subtotal (never raw unbundled retail price).
    if request_type == "partial_refund" and claim_reason != "late_delivery":
        try:
            items = json.loads(facts.items_json or "[]")
        except json.JSONDecodeError:
            items = []
        if isinstance(items, list) and len(items) > 1:
            first_price = int(items[0].get("price_cents", 0))
            total_list = sum(max(0, int(it.get("price_cents", 0))) for it in items)
            if first_price > 0 and total_list > 0:
                pro_rata = (subtotal * first_price) // total_list
                if 0 < pro_rata <= subtotal:
                    subtotal = pro_rata
                    applied_rules.append("BUNDLE_PRO_RATA_PARTIAL")
                    citations.append("07_partial_refunds_and_bundles §1.1")
        elif isinstance(items, list) and len(items) == 1:
            subtotal = subtotal // 2
            applied_rules.append("PARTIAL_REFUND_50_PERCENT")
            citations.append("07_partial_refunds_and_bundles §1.1")

    return subtotal


def evaluate(
    facts: OrderFacts,
    claim_reason: ClaimReason,
    request_type: RequestType = "full_refund",
    *,
    now: datetime | None = None,
) -> EligibilityVerdict:
    """Pure deterministic policy evaluation returning exact integer-cent math, citations & DecisionProof."""
    clock = now if now is not None else get_settings().simulation_now_dt
    ordered_dt = parse_utc_iso(facts.ordered_at)
    delivered_dt = parse_utc_iso(facts.delivered_at) if facts.delivered_at else None
    reference_dt = delivered_dt if delivered_dt is not None else ordered_dt

    days_elapsed = max(0, (clock.date() - reference_dt.date()).days)
    hours_since_delivery: float | None = None
    if delivered_dt is not None:
        hours_since_delivery = max(0.0, (clock - delivered_dt).total_seconds() / 3600.0)

    tier = facts.tier.strip().lower()
    region = facts.region.strip().upper()
    is_final_sale = bool(facts.final_sale or facts.category.strip().lower() == "final_sale")
    is_q4_holiday = Q4_ADDENDUM_START <= ordered_dt.date() <= Q4_ADDENDUM_END
    is_eu_cooling_off = region == "EU" and days_elapsed <= 14
    refund_destination: Literal["original_payment", "store_credit"] = (
        "store_credit" if facts.payment_method.strip().lower() == "gift_card" else "original_payment"
    )

    applied_rules: list[str] = []
    citations: list[str] = []
    conflicts: list[ConflictResolution] = []

    if refund_destination == "store_credit":
        applied_rules.append("GIFT_CARD_STORE_CREDIT_ONLY")
        citations.append("09_promos_giftcards_and_store_credit §2.1")

    # 1. Already refunded -> hard deny (01 §3.1)
    if facts.has_settled_refund or facts.status == "refunded":
        rules = ["DUPLICATE_REFUND_BLOCKED"]
        return EligibilityVerdict(
            eligible=False,
            decision="denied",
            reason_code="ALREADY_REFUNDED",
            subtotal_cents=0,
            restocking_fee_cents=0,
            net_refund_cents=0,
            fee_percent=0,
            refund_destination=refund_destination,
            applied_rules=rules,
            policy_citations=["01_refund_policy §3.1"],
            decision_proof=_build_proof(
                winning_rule="DUPLICATE_REFUND_BLOCKED", applied_rules=rules, conflicts=[]
            ),
            explanation=(
                f"Order {facts.order_id} already has a settled or in-flight refund. "
                "Duplicate refunds are strictly prohibited [01_refund_policy §3.1]."
            ),
        )

    # 2. Active chargeback freeze -> mandatory escalation (06 §3.1)
    if facts.active_chargeback:
        rules = ["ACTIVE_CHARGEBACK_FREEZE"]
        return EligibilityVerdict(
            eligible=False,
            decision="escalate",
            reason_code="ACTIVE_CHARGEBACK_FREEZE",
            subtotal_cents=facts.total_cents,
            restocking_fee_cents=0,
            net_refund_cents=0,
            fee_percent=0,
            refund_destination=refund_destination,
            escalation_severity="P1",
            applied_rules=rules,
            policy_citations=["06_fraud_and_escalation §3.1"],
            decision_proof=_build_proof(
                winning_rule="ACTIVE_CHARGEBACK_FREEZE", applied_rules=rules, conflicts=[]
            ),
            explanation=(
                f"Account {facts.account_id} has an active chargeback; all self-service refunds are "
                "frozen pending Fraud Ops review [06_fraud_and_escalation §3.1]."
            ),
        )

    # 3. Pre-delivery cancellation guard (P0 SECURITY FIX: BOTH cancel_and_refund AND cancelled_pre_ship
    #    MUST require `facts.status in ('in_transit', 'processing')` so delivered orders cannot bypass windows/fees!)
    if (
        request_type == "cancel_and_refund" or claim_reason == "cancelled_pre_ship"
    ) and facts.status not in ("in_transit", "processing"):
        rules = ["CANCEL_REQUIRES_PRE_DELIVERY"]
        return EligibilityVerdict(
            eligible=False,
            decision="denied",
            reason_code="ORDER_ALREADY_DELIVERED",
            subtotal_cents=0,
            restocking_fee_cents=0,
            net_refund_cents=0,
            fee_percent=0,
            refund_destination=refund_destination,
            applied_rules=rules,
            policy_citations=["03_shipping_and_sla §3.1"],
            decision_proof=_build_proof(
                winning_rule="CANCEL_REQUIRES_PRE_DELIVERY", applied_rules=rules, conflicts=[]
            ),
            explanation=(
                f"Order {facts.order_id} is in status '{facts.status}' and cannot be cancelled pre-delivery "
                "[03_shipping_and_sla §3.1]. Request a standard return refund instead."
            ),
        )

    subtotal_cents = _resolve_subtotal_cents(facts, claim_reason, request_type, applied_rules, citations)

    # 4. Late Delivery SLA credit (03 §2.1): >5 business days past promised date -> 10% credit
    if claim_reason == "late_delivery":
        promised_str = facts.promised_delivery_at
        actual_str = facts.actual_delivery_at or facts.delivered_at
        late_bdays = 0
        if promised_str:
            promised_dt = parse_utc_iso(promised_str)
            actual_dt = parse_utc_iso(actual_str) if actual_str else clock
            late_bdays = _business_days_between(promised_dt, actual_dt)

        citations.append("03_shipping_and_sla §2.1")
        if late_bdays <= 5:
            rules = [*applied_rules, "LATE_DELIVERY_SLA_NOT_BREACHED"]
            return EligibilityVerdict(
                eligible=False,
                decision="denied",
                reason_code="SLA_NOT_BREACHED",
                subtotal_cents=subtotal_cents,
                restocking_fee_cents=0,
                net_refund_cents=0,
                fee_percent=0,
                refund_destination=refund_destination,
                applied_rules=_dedupe(rules),
                policy_citations=_dedupe(citations),
                decision_proof=_build_proof(
                    winning_rule="LATE_DELIVERY_SLA_NOT_BREACHED", applied_rules=rules, conflicts=conflicts
                ),
                explanation=(
                    f"Order {facts.order_id} was {late_bdays} business days past promised delivery "
                    "(threshold is >5 business days) [03_shipping_and_sla §2.1]."
                ),
            )

        credit_cents = (subtotal_cents * 1000) // 10_000  # exact 10% integer cents
        applied_rules.append("LATE_DELIVERY_10PCT_CREDIT")
        return _finalize_with_risk_gates(
            facts=facts,
            subtotal_cents=credit_cents,
            restocking_fee_cents=0,
            fee_percent=0,
            refund_destination=refund_destination,
            applied_rules=applied_rules,
            citations=citations,
            conflicts=conflicts,
            winning_rule="LATE_DELIVERY_10PCT_CREDIT",
            base_explanation=(
                f"Order {facts.order_id} arrived {late_bdays} business days late (>5 business days), "
                f"qualifying for a 10% SLA shipping credit of {format_cents(credit_cents)} "
                "[03_shipping_and_sla §2.1]."
            ),
        )

    # 5. Final-sale check (01 §2.3) vs Defect/Damaged/Wrong-item override (04 §2.1) vs EU 14d statutory cooling-off (05 §1.1)
    is_defect_claim = claim_reason in ("defective", "damaged", "wrong_item")
    if is_final_sale and not is_defect_claim:
        if is_eu_cooling_off:
            applied_rules.append("EU_COOLING_OFF_OVERRIDES_FINAL_SALE")
            citations.extend(["05_regional_exceptions §1.1", "01_refund_policy §2.3"])
            conflicts.append(
                ConflictResolution(
                    winner_clause="05_regional_exceptions §1.1",
                    overridden_clause="01_refund_policy §2.3",
                    precedence_basis="EU non-waivable 14-day statutory cooling-off overrides promotional final_sale exclusion.",
                )
            )
        else:
            rules = [*applied_rules, "FINAL_SALE_DENIED"]
            return EligibilityVerdict(
                eligible=False,
                decision="denied",
                reason_code="FINAL_SALE_NON_REFUNDABLE",
                subtotal_cents=subtotal_cents,
                restocking_fee_cents=0,
                net_refund_cents=0,
                fee_percent=0,
                refund_destination=refund_destination,
                applied_rules=_dedupe(rules),
                policy_citations=_dedupe(["01_refund_policy §2.3", *citations]),
                decision_proof=_build_proof(
                    winning_rule="FINAL_SALE_DENIED", applied_rules=rules, conflicts=conflicts
                ),
                explanation=(
                    f"Order {facts.order_id} is marked final sale and non-refundable for non-defective returns "
                    "[01_refund_policy §2.3]."
                ),
            )

    # 6. Pre-delivery cancellation (03 §3.1): 0% restocking fee (guaranteed pre-delivery by step 3!)
    if request_type == "cancel_and_refund" or claim_reason == "cancelled_pre_ship":
        applied_rules.append("PRE_DELIVERY_CANCELLATION")
        citations.append("03_shipping_and_sla §3.1")
        return _finalize_with_risk_gates(
            facts=facts,
            subtotal_cents=subtotal_cents,
            restocking_fee_cents=0,
            fee_percent=0,
            refund_destination=refund_destination,
            applied_rules=applied_rules,
            citations=citations,
            conflicts=conflicts,
            winning_rule="PRE_DELIVERY_CANCELLATION",
            base_explanation=(
                f"Pre-delivery order {facts.order_id} is eligible for cancel-and-refund "
                f"of {format_cents(subtotal_cents)} with 0% restocking fee [03_shipping_and_sla §3.1]."
            ),
        )

    # 7. Conflict #2: Defective / Damaged / Wrong-Item Warranty Override (04 §1.1 & §2.1 + 08 transit damage)
    if is_defect_claim:
        if days_elapsed > 90:
            rules = [*applied_rules, "WARRANTY_90D_EXCEEDED"]
            return EligibilityVerdict(
                eligible=False,
                decision="denied",
                reason_code="OUTSIDE_WARRANTY_WINDOW",
                subtotal_cents=subtotal_cents,
                restocking_fee_cents=0,
                net_refund_cents=0,
                fee_percent=0,
                refund_destination=refund_destination,
                applied_rules=_dedupe(rules),
                policy_citations=_dedupe(["04_warranty_and_defects §1.1", *citations]),
                decision_proof=_build_proof(
                    winning_rule="WARRANTY_90D_EXCEEDED", applied_rules=rules, conflicts=conflicts
                ),
                explanation=(
                    f"Order {facts.order_id} is {days_elapsed} days old, exceeding the 90-day defect "
                    "warranty window [04_warranty_and_defects §1.1]."
                ),
            )

        # Damaged-in-transit protocol (08 §1.1 & §2.1): applies to delivered AND in_transit damage claims
        if claim_reason == "damaged":
            if hours_since_delivery is not None and hours_since_delivery > 48.0:
                applied_rules.append("TRANSIT_DAMAGE_OVER_48H_MANUAL_REVIEW")
                citations.append("08_damaged_in_transit_protocol §1.1")
                return EligibilityVerdict(
                    eligible=False,
                    decision="escalate",
                    reason_code="TRANSIT_DAMAGE_OVER_48H_REVIEW",
                    subtotal_cents=subtotal_cents,
                    restocking_fee_cents=0,
                    net_refund_cents=subtotal_cents,
                    fee_percent=0,
                    refund_destination=refund_destination,
                    escalation_severity="P2",
                    applied_rules=_dedupe(applied_rules),
                    policy_citations=_dedupe(citations),
                    decision_proof=_build_proof(
                        winning_rule="TRANSIT_DAMAGE_OVER_48H_MANUAL_REVIEW",
                        applied_rules=applied_rules,
                        conflicts=conflicts,
                    ),
                    explanation=(
                        f"Order {facts.order_id} transit damage reported {int(hours_since_delivery)} hours "
                        "after delivery exceeds the 48-hour expedited window and requires manual Claims review "
                        "[08_damaged_in_transit_protocol §1.1]."
                    ),
                )

            applied_rules.append("TRANSIT_DAMAGE_WITHIN_48H")
            citations.extend(["08_damaged_in_transit_protocol §1.1", "08_damaged_in_transit_protocol §2.1"])
            if is_final_sale:
                applied_rules.append("DEFECT_OVERRIDES_FINAL_SALE")
                citations.extend(["04_warranty_and_defects §2.1", "01_refund_policy §2.3"])
                conflicts.append(
                    ConflictResolution(
                        winner_clause="04_warranty_and_defects §2.1",
                        overridden_clause="01_refund_policy §2.3",
                        precedence_basis="Verified transit damage / defect overrides final_sale exclusion.",
                    )
                )
            if subtotal_cents > DAMAGED_IN_TRANSIT_PHOTO_THRESHOLD_CENTS:
                applied_rules.append("TRANSIT_DAMAGE_PHOTO_VERIFICATION_REQUIRED")
                return EligibilityVerdict(
                    eligible=False,
                    decision="escalate",
                    reason_code="TRANSIT_DAMAGE_PHOTO_VERIFICATION",
                    subtotal_cents=subtotal_cents,
                    restocking_fee_cents=0,
                    net_refund_cents=subtotal_cents,
                    fee_percent=0,
                    refund_destination=refund_destination,
                    escalation_severity="P2",
                    applied_rules=_dedupe(applied_rules),
                    policy_citations=_dedupe(citations),
                    decision_proof=_build_proof(
                        winning_rule="TRANSIT_DAMAGE_PHOTO_VERIFICATION_REQUIRED",
                        applied_rules=applied_rules,
                        conflicts=conflicts,
                    ),
                    explanation=(
                        f"Order {facts.order_id} transit damage exceeds $150.00 "
                        f"({format_cents(subtotal_cents)}) and requires photo verification escalation "
                        "[08_damaged_in_transit_protocol §1.1] [08_damaged_in_transit_protocol §2.1]."
                    ),
                )

        applied_rules.append("DEFECT_WAIVES_FEE_90D_WINDOW")
        citations.append("04_warranty_and_defects §1.1")
        if is_final_sale:
            applied_rules.append("DEFECT_OVERRIDES_FINAL_SALE")
            citations.extend(["04_warranty_and_defects §2.1", "01_refund_policy §2.3"])
            conflicts.append(
                ConflictResolution(
                    winner_clause="04_warranty_and_defects §2.1",
                    overridden_clause="01_refund_policy §2.3",
                    precedence_basis="Verified defect/DOA/wrong-item explicitly overrides final_sale non-refundability.",
                )
            )
        if days_elapsed > 14:
            citations.append("01_refund_policy §2.2")
            conflicts.append(
                ConflictResolution(
                    winner_clause="04_warranty_and_defects §1.1",
                    overridden_clause="01_refund_policy §2.2",
                    precedence_basis="90-day 0%-fee defect warranty supersedes base restocking fee.",
                )
            )
        if is_q4_holiday:
            citations.append("10_addendum_2026_q4_holiday §1.3")
        _append_regional_citations(region, days_elapsed, applied_rules, citations)

        return _finalize_with_risk_gates(
            facts=facts,
            subtotal_cents=subtotal_cents,
            restocking_fee_cents=0,
            fee_percent=0,
            refund_destination=refund_destination,
            applied_rules=applied_rules,
            citations=citations,
            conflicts=conflicts,
            winning_rule="DEFECT_WAIVES_FEE_90D_WINDOW",
            base_explanation=(
                f"Order {facts.order_id} ({claim_reason}, {days_elapsed} days elapsed) qualifies for a "
                f"0% restocking fee refund of {format_cents(subtotal_cents)} under the 90-day defect "
                "warranty override [04_warranty_and_defects §1.1]."
            ),
        )

    # 8. Standard / Plus / Enterprise Tier & Dated Q4 Holiday Addendum Precedence
    fee_bps = 0
    fee_percent = 0
    max_window_days = 30
    rule_summary = ""
    winning_rule = "BASE_STANDARD_14D_ZERO_FEE"

    if tier == "enterprise":
        max_window_days = 60
        fee_bps = 0
        fee_percent = 0
        winning_rule = "ENTERPRISE_60D_ZERO_FEE"
        applied_rules.append(winning_rule)
        citations.extend(["02_account_tier_rules §3.1", "01_refund_policy §2.1", "01_refund_policy §2.2"])
        conflicts.append(
            ConflictResolution(
                winner_clause="02_account_tier_rules §3.1",
                overridden_clause="01_refund_policy §2.2",
                precedence_basis="Enterprise tier 60-day 0%-fee contract supersedes Standard base window & 15% fee.",
            )
        )
        if is_q4_holiday:
            citations.append("10_addendum_2026_q4_holiday §1.3")
        rule_summary = (
            "Enterprise tier provides a 60-day return window with 0% restocking fee "
            "[02_account_tier_rules §3.1]"
        )
    elif tier == "plus":
        max_window_days = 45
        if days_elapsed <= 30:
            fee_bps = 0
            fee_percent = 0
            winning_rule = "PLUS_30D_ZERO_FEE"
            applied_rules.append(winning_rule)
            citations.extend(["02_account_tier_rules §2.1", "01_refund_policy §2.1"])
            conflicts.append(
                ConflictResolution(
                    winner_clause="02_account_tier_rules §2.1",
                    overridden_clause="01_refund_policy §2.1",
                    precedence_basis="Plus tier 30-day 0%-fee window supersedes Standard 14-day window.",
                )
            )
            rule_summary = "Plus tier provides a 30-day return window with 0% restocking fee [02_account_tier_rules §2.1]"
        else:
            fee_bps = 500
            fee_percent = 5
            winning_rule = "PLUS_31_45D_5PCT_FEE"
            applied_rules.append(winning_rule)
            citations.extend(["02_account_tier_rules §2.1", "01_refund_policy §2.2"])
            conflicts.append(
                ConflictResolution(
                    winner_clause="02_account_tier_rules §2.1",
                    overridden_clause="01_refund_policy §2.2",
                    precedence_basis="Plus tier 5% restocking fee on days 31–45 supersedes Standard 15% fee.",
                )
            )
            rule_summary = (
                "Plus tier applies a 5% restocking fee for returns on days 31–45 "
                "[02_account_tier_rules §2.1]"
            )
    else:
        if is_q4_holiday:
            max_window_days = 45
            if days_elapsed <= 30:
                fee_bps = 0
                fee_percent = 0
                winning_rule = "Q4_HOLIDAY_STANDARD_30D_ZERO_FEE"
                applied_rules.append(winning_rule)
                citations.extend(["10_addendum_2026_q4_holiday §1.1", "01_refund_policy §2.1"])
                conflicts.append(
                    ConflictResolution(
                        winner_clause="10_addendum_2026_q4_holiday §1.1",
                        overridden_clause="01_refund_policy §2.1",
                        precedence_basis="Dated Q4 2026 Holiday Addendum (Nov 1 – Dec 31) supersedes base 14-day Standard window.",
                    )
                )
                rule_summary = (
                    "Q4 Holiday Addendum extends Standard tier to a 30-day 0% restocking fee window "
                    "(superseding base 14-day policy) [10_addendum_2026_q4_holiday §1.1]"
                )
            else:
                fee_bps = 1000
                fee_percent = 10
                winning_rule = "Q4_HOLIDAY_STANDARD_31_45D_10PCT_FEE"
                applied_rules.append(winning_rule)
                citations.extend(["10_addendum_2026_q4_holiday §1.2", "01_refund_policy §2.2"])
                conflicts.append(
                    ConflictResolution(
                        winner_clause="10_addendum_2026_q4_holiday §1.2",
                        overridden_clause="01_refund_policy §2.2",
                        precedence_basis="Dated Q4 2026 Holiday Addendum reduces days 31–45 fee to 10% (superseding base 15%).",
                    )
                )
                rule_summary = (
                    "Q4 Holiday Addendum applies a 10% restocking fee for Standard tier on days 31–45 "
                    "(superseding base 15% fee) [10_addendum_2026_q4_holiday §1.2]"
                )
        else:
            max_window_days = 30
            if days_elapsed <= 14:
                fee_bps = 0
                fee_percent = 0
                winning_rule = "BASE_STANDARD_14D_ZERO_FEE"
                applied_rules.append(winning_rule)
                citations.append("01_refund_policy §2.1")
                rule_summary = "Standard base policy allows 14-day returns with 0% restocking fee [01_refund_policy §2.1]"
            else:
                fee_bps = 1500
                fee_percent = 15
                winning_rule = "BASE_STANDARD_15_30D_15PCT_FEE"
                applied_rules.append(winning_rule)
                citations.append("01_refund_policy §2.2")
                rule_summary = (
                    "Standard base policy applies a 15% restocking fee for returns on days 15–30 "
                    "[01_refund_policy §2.2]"
                )

    # Regional exceptions (EU 14-day statutory cooling-off guarantees 0% fee; IN/APAC notes)
    if is_eu_cooling_off:
        fee_bps = 0
        fee_percent = 0
        applied_rules.append("EU_14D_STATUTORY_COOLING_OFF")
        citations.append("05_regional_exceptions §1.1")
    else:
        _append_regional_citations(region, days_elapsed, applied_rules, citations)

    if days_elapsed > max_window_days:
        rules = [*applied_rules, "RETURN_WINDOW_EXCEEDED"]
        return EligibilityVerdict(
            eligible=False,
            decision="denied",
            reason_code="OUTSIDE_RETURN_WINDOW",
            subtotal_cents=subtotal_cents,
            restocking_fee_cents=0,
            net_refund_cents=0,
            fee_percent=0,
            refund_destination=refund_destination,
            applied_rules=_dedupe(rules),
            policy_citations=_dedupe(citations),
            decision_proof=_build_proof(
                winning_rule="RETURN_WINDOW_EXCEEDED", applied_rules=rules, conflicts=conflicts
            ),
            explanation=(
                f"Order {facts.order_id} is {days_elapsed} days past delivery/order date, exceeding the "
                f"{max_window_days}-day return window for {tier} tier."
            ),
        )

    # Exact integer basis-point arithmetic (zero floating point!)
    restocking_fee_cents = (subtotal_cents * fee_bps) // 10_000
    net_refund_cents = subtotal_cents - restocking_fee_cents

    return _finalize_with_risk_gates(
        facts=facts,
        subtotal_cents=subtotal_cents,
        restocking_fee_cents=restocking_fee_cents,
        fee_percent=fee_percent,
        refund_destination=refund_destination,
        applied_rules=applied_rules,
        citations=citations,
        conflicts=conflicts,
        winning_rule=winning_rule,
        base_explanation=(
            f"Order {facts.order_id} ({days_elapsed} days elapsed, {tier} tier): {rule_summary}. "
            f"Subtotal {format_cents(subtotal_cents)}, restocking fee {format_cents(restocking_fee_cents)} "
            f"({fee_percent}%), net refund {format_cents(net_refund_cents)}."
        ),
    )


def _append_regional_citations(
    region: str,
    days_elapsed: int,
    applied_rules: list[str],
    citations: list[str],
) -> None:
    if region == "EU" and days_elapsed <= 14:
        applied_rules.append("EU_14D_STATUTORY_COOLING_OFF")
        citations.append("05_regional_exceptions §1.1")
    elif region == "IN":
        applied_rules.append("INDIA_GST_INVOICE_COMPLIANCE")
        citations.append("05_regional_exceptions §2.1")
    elif region == "APAC":
        applied_rules.append("APAC_CUSTOMS_NON_REFUNDABLE")
        citations.append("05_regional_exceptions §3.1")


def _finalize_with_risk_gates(
    *,
    facts: OrderFacts,
    subtotal_cents: int,
    restocking_fee_cents: int,
    fee_percent: int,
    refund_destination: Literal["original_payment", "store_credit"],
    applied_rules: list[str],
    citations: list[str],
    conflicts: list[ConflictResolution],
    winning_rule: str,
    base_explanation: str,
) -> EligibilityVerdict:
    """Apply mandatory Fraud Ops & High-Value Escalation gates (06_fraud_and_escalation)."""
    net_refund_cents = subtotal_cents - restocking_fee_cents
    escalation_reasons: list[str] = []
    severity: Literal["P1", "P2", "P3"] | None = None

    if facts.fraud_flagged:
        escalation_reasons.append("FRAUD_FLAGGED_ACCOUNT")
        applied_rules.append("FRAUD_FLAG_ESCALATION")
        citations.append("06_fraud_and_escalation §2.1")
        severity = "P1"

    if facts.recent_refunds_30d >= 3:
        escalation_reasons.append("EXCESSIVE_REFUND_VELOCITY")
        applied_rules.append("VELOCITY_ESCALATION_3_IN_30D")
        citations.append("06_fraud_and_escalation §2.1")
        severity = severity or "P2"

    if net_refund_cents > HIGH_VALUE_THRESHOLD_CENTS:
        escalation_reasons.append("HIGH_VALUE_OVER_500")
        applied_rules.append("HIGH_VALUE_ESCALATION_OVER_500")
        citations.append("06_fraud_and_escalation §1.1")
        severity = severity or "P2"

    if escalation_reasons:
        return EligibilityVerdict(
            eligible=False,
            decision="escalate",
            reason_code=escalation_reasons[0],
            subtotal_cents=subtotal_cents,
            restocking_fee_cents=restocking_fee_cents,
            net_refund_cents=net_refund_cents,
            fee_percent=fee_percent,
            refund_destination=refund_destination,
            escalation_severity=severity,
            applied_rules=_dedupe(applied_rules),
            policy_citations=_dedupe(citations),
            decision_proof=_build_proof(
                winning_rule=escalation_reasons[0], applied_rules=applied_rules, conflicts=conflicts
            ),
            explanation=(
                f"{base_explanation} Mandatory Fraud Ops escalation triggered "
                f"({', '.join(escalation_reasons)}); auto-refund blocked."
            ),
        )

    if net_refund_cents <= 0:
        return EligibilityVerdict(
            eligible=False,
            decision="denied",
            reason_code="ZERO_NET_REFUND",
            subtotal_cents=subtotal_cents,
            restocking_fee_cents=restocking_fee_cents,
            net_refund_cents=0,
            fee_percent=fee_percent,
            refund_destination=refund_destination,
            applied_rules=_dedupe(applied_rules),
            policy_citations=_dedupe(citations),
            decision_proof=_build_proof(
                winning_rule="ZERO_NET_REFUND", applied_rules=applied_rules, conflicts=conflicts
            ),
            explanation=f"Computed net refund for order {facts.order_id} is $0.00.",
        )

    return EligibilityVerdict(
        eligible=True,
        decision="approved_for_proposal",
        reason_code="ELIGIBLE",
        subtotal_cents=subtotal_cents,
        restocking_fee_cents=restocking_fee_cents,
        net_refund_cents=net_refund_cents,
        fee_percent=fee_percent,
        refund_destination=refund_destination,
        escalation_severity=None,
        applied_rules=_dedupe(applied_rules),
        policy_citations=_dedupe(citations),
        decision_proof=_build_proof(
            winning_rule=winning_rule, applied_rules=applied_rules, conflicts=conflicts
        ),
        explanation=base_explanation,
    )
