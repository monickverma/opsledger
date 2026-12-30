"""AWS Builders' Library resilience primitives & injectable FaultSchedule for Chaos/DST.

Provides:
- `FaultSchedule`: deterministic, seed-reproducible fault injection across PaymentGateway,
  ShippingService, and Saga crash failpoints (zero hardcoded order IDs needed for DST).
- `compute_backoff_ms`: exponential backoff with optional AWS Full Jitter.
- `TokenBucketRetryBudget`: prevents retry-storm amplification during downstream outages.
- `CircuitBreaker`: closed -> open -> half_open guard for external gateway calls.
"""

from __future__ import annotations

import random
import threading
import time
from dataclasses import dataclass, field


@dataclass(frozen=True)
class FaultSchedule:
    """Injectable fault specification for both Chaos Mode demos and 200-seed VOPR DST."""

    gateway_503_attempts: int = 0
    gateway_timeout_uncommitted: bool = False
    gateway_timeout_committed: bool = False
    gateway_reconcile_errors: int = 0
    gateway_void_race_settled: bool = False
    carrier_cancel_timeout_unknown: bool = False
    carrier_reinstate_error: bool = False
    crash_failpoint: str | None = None
    enable_jitter: bool = False
    jitter_seed: int | None = None


def compute_backoff_ms(
    base_ms: int,
    attempt_num: int,
    *,
    cap_ms: int = 5000,
    enable_jitter: bool = False,
    rng: random.Random | None = None,
) -> int:
    """Compute bounded exponential backoff with optional AWS Full Jitter."""
    if base_ms <= 0:
        return 0
    exp_ms = min(cap_ms, int(base_ms * (2 ** max(0, attempt_num - 1))))
    if not enable_jitter:
        return exp_ms
    generator = rng or random.Random()
    return int(generator.uniform(0, exp_ms))


class TokenBucketRetryBudget:
    """Token-bucket retry budget preventing retry-storm amplification under outage."""

    def __init__(
        self,
        *,
        capacity: float = 20.0,
        refill_per_sec: float = 5.0,
        retry_cost: float = 1.0,
        success_credit: float = 0.2,
    ) -> None:
        self._capacity = float(capacity)
        self._tokens = float(capacity)
        self._refill_per_sec = float(refill_per_sec)
        self._retry_cost = float(retry_cost)
        self._success_credit = float(success_credit)
        self._last_refill = time.monotonic()
        self._lock = threading.Lock()

    def _refill_locked(self) -> None:
        now = time.monotonic()
        elapsed = max(0.0, now - self._last_refill)
        self._tokens = min(self._capacity, self._tokens + elapsed * self._refill_per_sec)
        self._last_refill = now

    def try_consume_retry(self) -> bool:
        with self._lock:
            self._refill_locked()
            if self._tokens >= self._retry_cost:
                self._tokens -= self._retry_cost
                return True
            return False

    def record_success(self) -> None:
        with self._lock:
            self._refill_locked()
            self._tokens = min(self._capacity, self._tokens + self._success_credit)

    @property
    def tokens_available(self) -> float:
        with self._lock:
            self._refill_locked()
            return round(self._tokens, 2)


@dataclass
class CircuitBreaker:
    """Lightweight closed / open / half_open circuit breaker for PaymentGateway."""

    failure_threshold: int = 8
    recovery_timeout_sec: float = 10.0
    state: str = "closed"
    consecutive_failures: int = 0
    opened_at: float | None = None
    _lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    def allow_request(self) -> bool:
        with self._lock:
            if self.state == "closed":
                return True
            if self.state == "open":
                assert self.opened_at is not None
                if (time.monotonic() - self.opened_at) >= self.recovery_timeout_sec:
                    self.state = "half_open"
                    return True
                return False
            return True

    def record_success(self) -> None:
        with self._lock:
            self.consecutive_failures = 0
            self.state = "closed"
            self.opened_at = None

    def record_failure(self) -> None:
        with self._lock:
            self.consecutive_failures += 1
            if self.consecutive_failures >= self.failure_threshold:
                self.state = "open"
                self.opened_at = time.monotonic()

    def reset(self) -> None:
        with self._lock:
            self.state = "closed"
            self.consecutive_failures = 0
            self.opened_at = None
