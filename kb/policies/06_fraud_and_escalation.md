---
doc_id: 06_fraud_and_escalation
title: Fraud Controls, High-Value Thresholds, and Escalation Policy
doc_type: base
effective_date: 2026-01-01
supersedes: []
---

# Fraud Controls, High-Value Thresholds, and Escalation Policy

## §1.1 High-Value Refund Escalation Threshold ($500.00)
Any refund request whose computed net refund exceeds $500.00 (50,000 cents) requires mandatory escalation to the Fraud Operations review queue. Automated self-service refund proposals and automatic gateway execution are strictly prohibited for net refunds strictly greater than $500.00, regardless of account tier (including Enterprise) or defect status.

## §2.1 Fraud-Flagged Accounts and 30-Day Refund Velocity Limit
Any refund request originating from an account marked `fraud_flagged`, or from an account that has already received 3 or more refunds (`>= 3` refunds) within the preceding 30-day rolling window, must be denied automatic execution and immediately routed to Fraud Operations for manual escalation and identity verification.

## §3.1 Active Chargeback Freeze
If an order has an active bank chargeback or payment network dispute open, all self-service refund proposals, cancellations, and manual gateway disbursements are immediately frozen until the acquiring bank resolves the chargeback. Issuing a refund while a chargeback is active risks double recovery loss and violates payment network arbitration rules.
