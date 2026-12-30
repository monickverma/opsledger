"""External service boundaries (ShippingService & isolated PaymentGateway)."""

from app.services.payment_gateway import (
    GatewayError,
    GatewayKeyVoidedError,
    GatewayPayloadMismatchError,
    GatewayReceipt,
    GatewayTimeoutError,
    GatewayTransientError,
    PaymentGateway,
)
from app.services.shipping import ShipmentStateError, ShippingService

__all__ = [
    "GatewayError",
    "GatewayKeyVoidedError",
    "GatewayPayloadMismatchError",
    "GatewayReceipt",
    "GatewayTimeoutError",
    "GatewayTransientError",
    "PaymentGateway",
    "ShipmentStateError",
    "ShippingService",
]
