---
doc_id: 03_shipping_and_sla
title: Shipping SLA and In-Transit Cancellation Policy
doc_type: base
effective_date: 2026-01-01
supersedes: []
---

# Shipping SLA and In-Transit Cancellation Policy

## §1.1 Domestic and International Delivery SLA Windows
Standard domestic shipments carry a delivery service-level agreement (SLA) of 3 to 5 business days from carrier dispatch; expedited domestic shipments carry an SLA of 1 to 2 business days. International shipments carry a delivery SLA of 7 to 14 business days excluding customs clearance holds. Promised delivery timestamps are stored on the authoritative shipment record.

## §2.1 Late Delivery Shipping Credit
When a shipment is delivered more than 5 business days (>5 business days) past its promised delivery date due to carrier or fulfillment delay, the customer is eligible for a 10% shipping credit calculated against the order subtotal or applicable shipping fee credit policy. Delays caused by incorrect customer shipping addresses or unpaid international customs duties do not qualify for late delivery credits.

## §3.1 In-Transit Order Cancellation and Saga Compensation
Orders whose shipment status is currently `in_transit` (or `label_created`) may be cancelled prior to final carrier delivery via a `cancel_and_refund` saga. The saga first requests shipment cancellation from the carrier shipping service and then executes the payment refund through the payment gateway. If the payment gateway fails irrecoverably or times out without settlement, the saga automatically runs a LIFO compensating action to reinstate the shipment and escalates the incident to Operations (`P1`) so the customer is never left with both a cancelled shipment and an unrefunded charge.
