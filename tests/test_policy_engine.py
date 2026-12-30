"""Deterministic policy engine tests covering all 10 policy docs, conflicts, addenda, and cent math."""

from __future__ import annotations

import json
from datetime import datetime, timezone

import pytest

from app.policy.engine import (
    POLICY_HASH,
    OrderFacts,
    evaluate,
    format_cents,
)

FROZEN_NOW = datetime(2026, 12, 30, 12, 0, 0, tzinfo=timezone.utc)
OCT_NOW = datetime(2026, 10, 25, 12, 0, 0, tzinfo=timezone.utc)


def _facts(**overrides: object) -> OrderFacts:
    base = {
        "order_id": "ORD-TEST-1",
        "account_id": "ACC-TEST-1",
        "tier": "standard",
        "region": "US",
        "total_cents": 20000,
        "status": "delivered",
        "ordered_at": "2026-12-10T10:00:00Z",
        "delivered_at": "2026-12-12T10:00:00Z",
    }
    base.update(overrides)
    return OrderFacts(**base)  # type: ignore[arg-type]


def test_base_policy_pre_nov_14d_free_and_15_30d_fee_and_over_30d_denied() -> None:
    # Pre-Nov within 14 days -> 0% fee
    v_free = evaluate(
        _facts(ordered_at="2026-10-12T10:00:00Z", delivered_at="2026-10-15T10:00:00Z", total_cents=15000),
        "changed_mind",
        now=OCT_NOW,
    )
    assert v_free.eligible is True
    assert v_free.decision == "approved_for_proposal"
    assert v_free.restocking_fee_cents == 0
    assert v_free.net_refund_cents == 15000
    assert "01_refund_policy §2.1" in v_free.policy_citations

    # Pre-Nov day 20 -> 15% restocking fee (exact integer cents)
    v_fee = evaluate(
        _facts(ordered_at="2026-10-01T10:00:00Z", delivered_at="2026-10-05T10:00:00Z", total_cents=22000),
        "changed_mind",
        now=OCT_NOW,
    )
    assert v_fee.eligible is True
    assert v_fee.fee_percent == 15
    assert v_fee.restocking_fee_cents == 3300
    assert v_fee.net_refund_cents == 18700
    assert "01_refund_policy §2.2" in v_fee.policy_citations

    # Pre-Nov day 35 -> denied (>30d)
    v_late = evaluate(
        _facts(ordered_at="2026-09-15T10:00:00Z", delivered_at="2026-09-20T10:00:00Z", total_cents=22000),
        "changed_mind",
        now=OCT_NOW,
    )
    assert v_late.eligible is False
    assert v_late.decision == "denied"
    assert v_late.reason_code == "OUTSIDE_RETURN_WINDOW"


def test_dated_q4_holiday_addendum_supersedes_base_standard_policy() -> None:
    # Placed in Nov-Dec, 20 days elapsed -> 0% fee (supersedes base 15% fee!)
    v20 = evaluate(
        _facts(ordered_at="2026-12-07T09:00:00Z", delivered_at="2026-12-10T12:00:00Z", total_cents=14500),
        "changed_mind",
        now=FROZEN_NOW,
    )
    assert v20.eligible is True
    assert v20.restocking_fee_cents == 0
    assert v20.net_refund_cents == 14500
    assert "10_addendum_2026_q4_holiday §1.1" in v20.policy_citations

    # Placed in Nov-Dec, 42 days elapsed -> 10% fee (days 31-45)
    v42 = evaluate(
        _facts(ordered_at="2026-11-16T12:00:00Z", delivered_at="2026-11-18T12:00:00Z", total_cents=35000),
        "changed_mind",
        now=FROZEN_NOW,
    )
    assert v42.eligible is True
    assert v42.fee_percent == 10
    assert v42.restocking_fee_cents == 3500
    assert v42.net_refund_cents == 31500
    assert "10_addendum_2026_q4_holiday §1.2" in v42.policy_citations

    # Placed in Nov-Dec, 46 days elapsed -> denied (>45d)
    v46 = evaluate(
        _facts(ordered_at="2026-11-12T10:00:00Z", delivered_at="2026-11-14T12:00:00Z", total_cents=8900),
        "changed_mind",
        now=FROZEN_NOW,
    )
    assert v46.eligible is False
    assert v46.decision == "denied"
    assert v46.reason_code == "OUTSIDE_RETURN_WINDOW"


def test_conflict_1_account_tiers_override_base_and_q4() -> None:
    # Enterprise 50 days elapsed -> 60d window & 0% fee (overrides Standard 45d / 10%)
    v_ent = evaluate(
        _facts(
            tier="enterprise",
            ordered_at="2026-11-08T10:00:00Z",
            delivered_at="2026-11-10T14:00:00Z",
            total_cents=45000,
        ),
        "changed_mind",
        now=FROZEN_NOW,
    )
    assert v_ent.eligible is True
    assert v_ent.restocking_fee_cents == 0
    assert v_ent.net_refund_cents == 45000
    assert "02_account_tier_rules §3.1" in v_ent.policy_citations
    assert "10_addendum_2026_q4_holiday §1.3" in v_ent.policy_citations

    # Enterprise >60d -> denied
    v_ent_late = evaluate(
        _facts(
            tier="enterprise",
            ordered_at="2026-10-15T10:00:00Z",
            delivered_at="2026-10-20T14:00:00Z",
            total_cents=45000,
        ),
        "changed_mind",
        now=FROZEN_NOW,
    )
    assert v_ent_late.eligible is False
    assert v_ent_late.decision == "denied"

    # Plus day 38 -> 5% fee (overrides Standard 10%/15%)
    v_plus = evaluate(
        _facts(
            tier="plus",
            ordered_at="2026-11-18T08:00:00Z",
            delivered_at="2026-11-22T14:00:00Z",
            total_cents=26000,
        ),
        "changed_mind",
        now=FROZEN_NOW,
    )
    assert v_plus.eligible is True
    assert v_plus.fee_percent == 5
    assert v_plus.restocking_fee_cents == 1300
    assert v_plus.net_refund_cents == 24700
    assert "02_account_tier_rules §2.1" in v_plus.policy_citations


def test_conflict_2_defective_overrides_final_sale_restocking_and_90d_window() -> None:
    # Final sale non-defective -> denied
    v_fs_denied = evaluate(
        _facts(final_sale=True, category="final_sale", total_cents=16000),
        "changed_mind",
        now=FROZEN_NOW,
    )
    assert v_fs_denied.eligible is False
    assert v_fs_denied.reason_code == "FINAL_SALE_NON_REFUNDABLE"
    assert "01_refund_policy §2.3" in v_fs_denied.policy_citations

    # Final sale + defective at 73 days -> 0% fee approved under 90-day defect warranty!
    v_fs_def = evaluate(
        _facts(
            final_sale=True,
            category="final_sale",
            ordered_at="2026-10-15T11:00:00Z",
            delivered_at="2026-10-18T15:00:00Z",
            total_cents=31000,
        ),
        "defective",
        now=FROZEN_NOW,
    )
    assert v_fs_def.eligible is True
    assert v_fs_def.restocking_fee_cents == 0
    assert v_fs_def.net_refund_cents == 31000
    assert "04_warranty_and_defects §1.1" in v_fs_def.policy_citations
    assert "04_warranty_and_defects §2.1" in v_fs_def.policy_citations

    # Defective >90 days -> denied
    v_95d = evaluate(
        _facts(ordered_at="2026-09-20T10:00:00Z", delivered_at="2026-09-25T10:00:00Z"),
        "defective",
        now=FROZEN_NOW,
    )
    assert v_95d.eligible is False
    assert v_95d.reason_code == "OUTSIDE_WARRANTY_WINDOW"


def test_regional_exceptions_eu_in_apac() -> None:
    v_eu = evaluate(
        _facts(region="EU", ordered_at="2026-10-15T10:00:00Z", delivered_at="2026-10-18T10:00:00Z", total_cents=13000),
        "changed_mind",
        now=OCT_NOW,
    )
    assert v_eu.eligible is True
    assert v_eu.restocking_fee_cents == 0
    assert "05_regional_exceptions §1.1" in v_eu.policy_citations

    v_in = evaluate(_facts(region="IN", total_cents=17500), "changed_mind", now=FROZEN_NOW)
    assert "05_regional_exceptions §2.1" in v_in.policy_citations

    v_apac = evaluate(_facts(region="APAC", total_cents=21000), "changed_mind", now=FROZEN_NOW)
    assert "05_regional_exceptions §3.1" in v_apac.policy_citations


def test_fraud_high_value_velocity_and_chargeback_escalations() -> None:
    # Net refund > $500 (50001 cents) -> escalate
    v_hv = evaluate(_facts(total_cents=50001), "changed_mind", now=FROZEN_NOW)
    assert v_hv.eligible is False
    assert v_hv.decision == "escalate"
    assert v_hv.reason_code == "HIGH_VALUE_OVER_500"
    assert "06_fraud_and_escalation §1.1" in v_hv.policy_citations

    # Exact $500.00 (50000 cents) -> allowed!
    v_exact_500 = evaluate(_facts(total_cents=50000), "changed_mind", now=FROZEN_NOW)
    assert v_exact_500.eligible is True
    assert v_exact_500.net_refund_cents == 50000

    # Fraud flagged -> P1 escalate
    v_fraud = evaluate(_facts(fraud_flagged=True, total_cents=10000), "changed_mind", now=FROZEN_NOW)
    assert v_fraud.decision == "escalate"
    assert v_fraud.escalation_severity == "P1"
    assert "06_fraud_and_escalation §2.1" in v_fraud.policy_citations

    # >=3 refunds in 30d -> escalate
    v_vel = evaluate(_facts(recent_refunds_30d=3, total_cents=10000), "changed_mind", now=FROZEN_NOW)
    assert v_vel.decision == "escalate"
    assert v_vel.reason_code == "EXCESSIVE_REFUND_VELOCITY"

    # Active chargeback -> P1 freeze escalation
    v_cb = evaluate(_facts(active_chargeback=True, total_cents=10000), "changed_mind", now=FROZEN_NOW)
    assert v_cb.decision == "escalate"
    assert v_cb.reason_code == "ACTIVE_CHARGEBACK_FREEZE"
    assert "06_fraud_and_escalation §3.1" in v_cb.policy_citations


def test_already_refunded_bundle_shipping_giftcard_sla_and_transit_damage() -> None:
    # Already refunded -> denied
    v_dup = evaluate(_facts(has_settled_refund=True), "changed_mind", now=FROZEN_NOW)
    assert v_dup.decision == "denied"
    assert v_dup.reason_code == "ALREADY_REFUNDED"
    assert "01_refund_policy §3.1" in v_dup.policy_citations

    # Gift card -> strictly store_credit
    v_gc = evaluate(_facts(payment_method="gift_card", total_cents=15000), "changed_mind", now=FROZEN_NOW)
    assert v_gc.eligible is True
    assert v_gc.refund_destination == "store_credit"
    assert "09_promos_giftcards_and_store_credit §2.1" in v_gc.policy_citations

    # Outbound shipping non-refundable on changed_mind, refundable on defective
    v_ship_cm = evaluate(_facts(total_cents=15500, shipping_cents=1500), "changed_mind", now=FROZEN_NOW)
    assert v_ship_cm.subtotal_cents == 14000
    assert v_ship_cm.net_refund_cents == 14000
    assert "07_partial_refunds_and_bundles §2.1" in v_ship_cm.policy_citations

    v_ship_def = evaluate(_facts(total_cents=15500, shipping_cents=1500), "defective", now=FROZEN_NOW)
    assert v_ship_def.subtotal_cents == 15500
    assert v_ship_def.net_refund_cents == 15500

    # Pro-rata bundle partial refund
    bundle_items = json.dumps([{"sku": "A", "price_cents": 18000}, {"sku": "B", "price_cents": 12000}])
    v_bundle = evaluate(
        _facts(total_cents=30000, category="bundle", items_json=bundle_items),
        "changed_mind",
        "partial_refund",
        now=FROZEN_NOW,
    )
    assert v_bundle.eligible is True
    assert v_bundle.net_refund_cents == 18000
    assert "07_partial_refunds_and_bundles §1.1" in v_bundle.policy_citations

    # Late delivery SLA >5 business days -> 10% credit
    v_sla = evaluate(
        _facts(
            total_cents=20000,
            promised_delivery_at="2026-12-08T18:00:00Z",
            actual_delivery_at="2026-12-19T14:00:00Z",
        ),
        "late_delivery",
        now=FROZEN_NOW,
    )
    assert v_sla.eligible is True
    assert v_sla.net_refund_cents == 2000
    assert "03_shipping_and_sla §2.1" in v_sla.policy_citations

    # Transit damage within 48h: <= $150 approved, > $150 escalated
    v_td_ok = evaluate(
        _facts(total_cents=11000, delivered_at="2026-12-29T18:00:00Z"),
        "damaged",
        now=FROZEN_NOW,
    )
    assert v_td_ok.eligible is True
    assert "08_damaged_in_transit_protocol §1.1" in v_td_ok.policy_citations

    v_td_esc = evaluate(
        _facts(total_cents=29000, delivered_at="2026-12-29T16:00:00Z"),
        "damaged",
        now=FROZEN_NOW,
    )
    assert v_td_esc.decision == "escalate"
    assert v_td_esc.reason_code == "TRANSIT_DAMAGE_PHOTO_VERIFICATION"

    assert len(POLICY_HASH) == 64
    assert format_cents(12345) == "$123.45"


@pytest.mark.parametrize("total_cents", [1, 33, 99, 100, 101, 999, 19999, 49999])
def test_integer_cent_math_exactness_no_float_drift(total_cents: int) -> None:
    # Pre-Nov day 20 -> 15% restocking fee
    v = evaluate(
        _facts(ordered_at="2026-10-01T10:00:00Z", delivered_at="2026-10-05T10:00:00Z", total_cents=total_cents),
        "changed_mind",
        now=OCT_NOW,
    )
    assert isinstance(v.subtotal_cents, int)
    assert isinstance(v.restocking_fee_cents, int)
    assert isinstance(v.net_refund_cents, int)
    assert v.restocking_fee_cents == (total_cents * 1500) // 10_000
    assert v.net_refund_cents == v.subtotal_cents - v.restocking_fee_cents
