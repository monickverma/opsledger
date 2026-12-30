"""OpenTelemetry-backed structured execution trace collector for OpsLedger.

Every chat turn creates a `RunTraceCollector` that emits real OpenTelemetry spans
(via `opentelemetry.sdk.trace`) AND collects structured `TraceSpan` records in the
exact JSON schema expected by the Operations Console waterfall UI and persisted
in the `traces` database table.
"""

from __future__ import annotations

import json
import math
import threading
import time
import uuid
from collections import deque
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any, Iterator, Literal

from opentelemetry import trace as otel_trace
from opentelemetry.sdk.trace import ReadableSpan, TracerProvider
from opentelemetry.sdk.trace.export import (
    SimpleSpanProcessor,
    SpanExporter,
    SpanExportResult,
)
from opentelemetry.trace import Status, StatusCode, Tracer
from pydantic import BaseModel, Field

SpanKind = Literal["retrieval", "security", "llm", "tool", "grounding", "saga"]
SpanStatus = Literal["ok", "retry", "blocked", "error"]
RetrievalMode = Literal["hybrid", "bm25"]

# Fallback USD per 1M tokens (input, output) if model pricing is not provided by config.
DEFAULT_MODEL_PRICING_PER_1M: dict[str, tuple[float, float]] = {
    "deepseek-v4.1-flash-1214": (0.15, 0.60),
    "gemini-2.5-flash": (0.15, 0.60),
    "gemini-2.5-pro": (1.25, 10.00),
    "gemini-2.0-flash": (0.10, 0.40),
    "gpt-4.1-mini": (0.40, 1.60),
    "gpt-4.1": (2.00, 8.00),
    "gpt-4o-mini": (0.15, 0.60),
    "gpt-4o": (2.50, 10.00),
    "claude-3-5-haiku": (0.80, 4.00),
    "claude-3-5-sonnet": (3.00, 15.00),
    "claude-sonnet-4": (3.00, 15.00),
}


class TraceSpan(BaseModel):
    """Single structured execution span rendered in the UI waterfall."""

    span_id: str
    kind: SpanKind
    name: str
    status: SpanStatus = "ok"
    latency_ms: float = 0.0
    details: dict[str, Any] = Field(default_factory=dict)


class RunTrace(BaseModel):
    """Complete per-turn execution trace persisted to SQLite/Postgres and returned by API."""

    trace_id: str
    session_id: str
    turn_index: int
    created_at: str
    total_latency_ms: float
    prompt_tokens: int = 0
    completion_tokens: int = 0
    total_tokens: int = 0
    usd_cost: float = 0.0
    model: str = ""
    retrieval_mode: RetrievalMode = "hybrid"
    grounding_enabled: bool = True
    spans: list[TraceSpan] = Field(default_factory=list)


class _RingBufferSpanExporter(SpanExporter):
    """Thread-safe bounded in-memory OTel span exporter (prevents stdout noise & leaks)."""

    def __init__(self, maxlen: int = 2000) -> None:
        self._lock = threading.Lock()
        self._spans: deque[ReadableSpan] = deque(maxlen=maxlen)

    def export(self, spans: Any) -> SpanExportResult:
        with self._lock:
            for sp in spans:
                self._spans.append(sp)
        return SpanExportResult.SUCCESS

    def shutdown(self) -> None:
        return None

    def force_flush(self, timeout_millis: int = 30000) -> bool:
        return True

    def recent_spans(self, limit: int = 100) -> list[ReadableSpan]:
        with self._lock:
            items = list(self._spans)
        return items[-limit:]


_PROVIDER_LOCK = threading.Lock()
_EXPORTER = _RingBufferSpanExporter(maxlen=2000)
_TRACER_PROVIDER: TracerProvider | None = None


def get_otel_tracer() -> Tracer:
    """Return OpsLedger's dedicated OpenTelemetry Tracer."""
    global _TRACER_PROVIDER
    with _PROVIDER_LOCK:
        if _TRACER_PROVIDER is None:
            provider = TracerProvider()
            provider.add_span_processor(SimpleSpanProcessor(_EXPORTER))
            _TRACER_PROVIDER = provider
        return _TRACER_PROVIDER.get_tracer("opsledger.agent", "1.0.0")


def get_recent_otel_spans(limit: int = 100) -> list[ReadableSpan]:
    """Inspect recently exported OpenTelemetry spans (useful for diagnostics & tests)."""
    return _EXPORTER.recent_spans(limit=limit)


def estimate_usd_cost(
    model: str,
    prompt_tokens: int,
    completion_tokens: int,
    pricing_table: dict[str, tuple[float, float]] | None = None,
) -> float:
    """Compute USD cost for token usage using provider-agnostic model suffix matching."""
    if prompt_tokens <= 0 and completion_tokens <= 0:
        return 0.0
    table = pricing_table or DEFAULT_MODEL_PRICING_PER_1M
    normalized = (model or "").lower()
    # Strip provider prefix such as "google-gla:", "openai:", "openrouter:google/"
    if ":" in normalized:
        normalized = normalized.split(":", 1)[1]
    if "/" in normalized:
        normalized = normalized.rsplit("/", 1)[-1]

    in_rate, out_rate = (0.15, 0.60)  # conservative default
    for key, rates in table.items():
        if key.lower() in normalized or normalized in key.lower():
            in_rate, out_rate = rates
            break

    cost = (prompt_tokens / 1_000_000.0) * in_rate + (
        completion_tokens / 1_000_000.0
    ) * out_rate
    return round(cost, 6)


def _safe_otel_attr(value: Any) -> str | int | float | bool:
    """Convert arbitrary detail values to OpenTelemetry-safe attribute primitives."""
    if isinstance(value, (bool, int, float, str)):
        return value
    try:
        serialized = json.dumps(value, default=str)
    except TypeError:
        serialized = str(value)
    return serialized[:2048]


class ActiveSpanHandle:
    """Mutable handle passed into `with collector.span(...) as sp:` blocks."""

    def __init__(
        self,
        span_id: str,
        kind: SpanKind,
        name: str,
        details: dict[str, Any] | None = None,
    ) -> None:
        self.span_id = span_id
        self.kind = kind
        self.name = name
        self.status: SpanStatus = "ok"
        self.details: dict[str, Any] = dict(details or {})

    def set_detail(self, key: str, value: Any) -> None:
        self.details[key] = value


class RunTraceCollector:
    """Collects OpenTelemetry spans and builds a structured `RunTrace` for one turn."""

    def __init__(
        self,
        session_id: str,
        turn_index: int,
        model: str,
        retrieval_mode: RetrievalMode = "hybrid",
        grounding_enabled: bool = True,
        trace_id: str | None = None,
        created_at: str | None = None,
    ) -> None:
        self.trace_id = trace_id or f"tr_{uuid.uuid4().hex[:16]}"
        self.session_id = session_id
        self.turn_index = turn_index
        self.model = model
        self.retrieval_mode: RetrievalMode = retrieval_mode
        self.grounding_enabled = grounding_enabled
        self.created_at = created_at or datetime.now(timezone.utc).isoformat()
        self._started_perf = time.perf_counter()
        self._spans: list[TraceSpan] = []
        self._prompt_tokens = 0
        self._completion_tokens = 0
        self._usd_cost = 0.0
        self._tracer = get_otel_tracer()
        # Unified root OTel span so every child span in this turn shares a single W3C trace_id.
        self._root_span = self._tracer.start_span(
            f"opsledger.turn.{turn_index}",
            attributes={
                "opsledger.trace_id": self.trace_id,
                "opsledger.session_id": self.session_id,
                "gen_ai.system": "opsledger",
                "gen_ai.request.model": self.model,
            },
        )
        self._root_context = otel_trace.set_span_in_context(self._root_span)
        self._root_ended = False

    @contextmanager
    def span(
        self,
        kind: SpanKind,
        name: str,
        details: dict[str, Any] | None = None,
    ) -> Iterator[ActiveSpanHandle]:
        """Measure and emit both an OpenTelemetry span and a UI `TraceSpan`."""
        span_id = f"sp_{uuid.uuid4().hex[:12]}"
        handle = ActiveSpanHandle(span_id=span_id, kind=kind, name=name, details=details)
        t0 = time.perf_counter()

        with self._tracer.start_as_current_span(
            f"{kind}.{name}",
            context=self._root_context,
        ) as otel_span:
            otel_span.set_attribute("opsledger.trace_id", self.trace_id)
            otel_span.set_attribute("opsledger.session_id", self.session_id)
            otel_span.set_attribute("opsledger.span_id", span_id)
            otel_span.set_attribute("opsledger.kind", kind)
            if kind == "llm":
                otel_span.set_attribute("gen_ai.request.model", self.model)
                otel_span.set_attribute("openinference.span.kind", "LLM")
            elif kind == "retrieval":
                otel_span.set_attribute("openinference.span.kind", "RETRIEVER")
            elif kind == "tool":
                otel_span.set_attribute("openinference.span.kind", "TOOL")
            elif kind == "saga":
                otel_span.set_attribute("openinference.span.kind", "CHAIN")
            try:
                yield handle
            except Exception as exc:
                handle.status = "error"
                handle.details.setdefault("error", str(exc))
                otel_span.set_status(Status(StatusCode.ERROR, str(exc)))
                otel_span.record_exception(exc)
                raise
            finally:
                elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
                otel_span.set_attribute("opsledger.status", handle.status)
                otel_span.set_attribute("opsledger.latency_ms", elapsed_ms)
                for k, v in list(handle.details.items())[:16]:
                    otel_span.set_attribute(f"opsledger.detail.{k}", _safe_otel_attr(v))
                if handle.status == "error":
                    otel_span.set_status(Status(StatusCode.ERROR))
                self._spans.append(
                    TraceSpan(
                        span_id=span_id,
                        kind=kind,
                        name=name,
                        status=handle.status,
                        latency_ms=elapsed_ms,
                        details=handle.details,
                    )
                )

    def record_span(
        self,
        kind: SpanKind,
        name: str,
        status: SpanStatus = "ok",
        latency_ms: float = 0.0,
        details: dict[str, Any] | None = None,
    ) -> TraceSpan:
        """Record an already-measured span (e.g., retry attempts, pre-computed checks)."""
        span_id = f"sp_{uuid.uuid4().hex[:12]}"
        safe_details = dict(details or {})
        with self._tracer.start_as_current_span(
            f"{kind}.{name}",
            context=self._root_context,
        ) as otel_span:
            otel_span.set_attribute("opsledger.trace_id", self.trace_id)
            otel_span.set_attribute("opsledger.session_id", self.session_id)
            otel_span.set_attribute("opsledger.span_id", span_id)
            otel_span.set_attribute("opsledger.kind", kind)
            otel_span.set_attribute("opsledger.status", status)
            otel_span.set_attribute("opsledger.latency_ms", round(float(latency_ms), 2))
            for k, v in list(safe_details.items())[:16]:
                otel_span.set_attribute(f"opsledger.detail.{k}", _safe_otel_attr(v))
            if status == "error":
                otel_span.set_status(Status(StatusCode.ERROR))

        ts = TraceSpan(
            span_id=span_id,
            kind=kind,
            name=name,
            status=status,
            latency_ms=round(float(latency_ms), 2),
            details=safe_details,
        )
        self._spans.append(ts)
        return ts

    def add_usage(
        self,
        prompt_tokens: int,
        completion_tokens: int,
        pricing_table: dict[str, tuple[float, float]] | None = None,
    ) -> None:
        """Accumulate LLM token usage and recompute estimated USD cost."""
        self._prompt_tokens += max(0, int(prompt_tokens or 0))
        self._completion_tokens += max(0, int(completion_tokens or 0))
        self._usd_cost = estimate_usd_cost(
            model=self.model,
            prompt_tokens=self._prompt_tokens,
            completion_tokens=self._completion_tokens,
            pricing_table=pricing_table,
        )

    def finalize(self) -> RunTrace:
        """Seal the root OTel span with GenAI token attributes and return the complete `RunTrace`."""
        total_latency_ms = round((time.perf_counter() - self._started_perf) * 1000.0, 2)
        if not self._root_ended:
            self._root_ended = True
            self._root_span.set_attribute("gen_ai.usage.input_tokens", self._prompt_tokens)
            self._root_span.set_attribute("gen_ai.usage.output_tokens", self._completion_tokens)
            self._root_span.set_attribute("opsledger.usd_cost", self._usd_cost)
            self._root_span.set_attribute("opsledger.total_latency_ms", total_latency_ms)
            self._root_span.end()
        return RunTrace(
            trace_id=self.trace_id,
            session_id=self.session_id,
            turn_index=self.turn_index,
            created_at=self.created_at,
            total_latency_ms=total_latency_ms,
            prompt_tokens=self._prompt_tokens,
            completion_tokens=self._completion_tokens,
            total_tokens=self._prompt_tokens + self._completion_tokens,
            usd_cost=self._usd_cost,
            model=self.model,
            retrieval_mode=self.retrieval_mode,
            grounding_enabled=self.grounding_enabled,
            spans=list(self._spans),
        )


def _percentile(sorted_values: list[float], pct: float) -> float:
    """Compute percentile (0..100) using linear interpolation on a non-empty sorted list."""
    if not sorted_values:
        return 0.0
    if len(sorted_values) == 1:
        return float(sorted_values[0])
    rank = (pct / 100.0) * (len(sorted_values) - 1)
    lo = int(math.floor(rank))
    hi = int(math.ceil(rank))
    if lo == hi:
        return float(sorted_values[lo])
    weight = rank - lo
    return float(sorted_values[lo] * (1.0 - weight) + sorted_values[hi] * weight)


def compute_kpis(traces: list[dict[str, Any] | RunTrace]) -> dict[str, Any]:
    """Compute live KPI metrics (p50/p95 latency, avg tokens, avg USD, total turns)."""
    if not traces:
        return {
            "p50_ms": 0.0,
            "p95_ms": 0.0,
            "avg_tokens": 0.0,
            "avg_usd": 0.0,
            "total_turns": 0,
        }

    latencies: list[float] = []
    tokens: list[int] = []
    costs: list[float] = []

    for item in traces:
        if isinstance(item, RunTrace):
            if item.turn_index <= 0 and item.model == "deterministic-saga-v2":
                continue
            latencies.append(float(item.total_latency_ms))
            tokens.append(int(item.total_tokens))
            costs.append(float(item.usd_cost))
        else:
            if item.get("turn_index") == 0 and item.get("model") == "deterministic-saga-v2":
                continue
            lat = item.get("total_latency_ms", item.get("latency_ms", 0.0))
            tok = item.get("total_tokens", item.get("tokens_total", 0))
            usd = item.get("usd_cost", 0.0)
            latencies.append(float(lat or 0.0))
            tokens.append(int(tok or 0))
            costs.append(float(usd or 0.0))

    if not latencies:
        return {
            "p50_ms": 0.0,
            "p95_ms": 0.0,
            "avg_tokens": 0.0,
            "avg_usd": 0.0,
            "total_turns": 0,
        }

    latencies.sort()
    count = len(latencies)
    return {
        "p50_ms": round(_percentile(latencies, 50.0), 1),
        "p95_ms": round(_percentile(latencies, 95.0), 1),
        "avg_tokens": round(sum(tokens) / count, 1),
        "avg_usd": round(sum(costs) / count, 6),
        "total_turns": count,
    }
