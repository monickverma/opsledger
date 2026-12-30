---
doc_id: 01_refund_policy
title: Standard Refund Policy
doc_type: base
effective_date: 2026-01-01
supersedes: []
---

# Standard Refund Policy

## §1.1 Scope
This policy governs standard return and refund eligibility for all retail orders processed on OpsLedger unless explicitly overridden by an Account Tier rule (`02_account_tier_rules`), a Warranty and Defect override (`04_warranty_and_defects`), a Regional statutory exception (`05_regional_exceptions`), or an active dated seasonal addendum (`10_addendum_2026_q4_holiday`). All refund amounts are computed deterministically in exact integer cents of the order currency from the authoritative database order record. Approved refunds typically settle to the original payment method within 3 to 5 business days after execution.

## §2.1 Standard 14-Day Full Refund Window
Standard-tier customers requesting a return within 14 days of order placement (days 0–14) are eligible for a full 100% refund of the eligible item subtotal with a 0% restocking fee, provided the order is not marked `final_sale` and is not subject to fraud or chargeback holds.

## §2.2 Days 15–30 Restocking Fee and Ineligibility Beyond 30 Days
For Standard-tier customers, return requests submitted between day 15 and day 30 after the order date (days 15–30) incur a mandatory 15% restocking fee deducted from the eligible item subtotal, resulting in an 85% net refund. Orders older than 30 days (>30 days) are strictly ineligible for a Standard-tier return or refund under the base policy unless an active dated addendum or exception applies.

## §2.3 Final-Sale Items
Items categorized as `final_sale` (including clearance merchandise, custom-configured goods, and unsealed consumables) are non-refundable under standard return rules. No voluntary or changed-mind refund proposal may be created for a `final_sale` order. Verified defective or dead-on-arrival exceptions are governed exclusively by `04_warranty_and_defects §2.1`.

## §3.1 Duplicate Refund Prohibition and Idempotency
Duplicate refunds are strictly prohibited. At most one settled refund is allowed per order across the lifetime of the order. Every refund execution is guarded by a deterministic server-side idempotency key and a database partial unique index preventing multiple pending or succeeded refunds on the same order. Any subsequent refund request on an already-refunded order must be denied (`ALREADY_REFUNDED`).
