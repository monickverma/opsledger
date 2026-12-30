"""Application settings, frozen simulation clock, and model pricing metadata."""

from __future__ import annotations

from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path
from typing import Final

from pydantic_settings import BaseSettings, SettingsConfigDict

PROJECT_ROOT: Final[Path] = Path(__file__).resolve().parent.parent

# USD pricing per 1,000,000 tokens (telemetry / cost estimation only; never used for financial ledger math).
MODEL_PRICING_USD_PER_1M: Final[dict[str, dict[str, float]]] = {
    "deepseek-v4.1-flash-1214": {"input": 0.15, "output": 0.60},
    "openrouter:deepseek/deepseek-v4.1-flash-1214": {"input": 0.15, "output": 0.60},
    "gemini-2.5-flash": {"input": 0.15, "output": 0.60},
    "google-gla:gemini-2.5-flash": {"input": 0.15, "output": 0.60},
    "gemini-2.5-pro": {"input": 1.25, "output": 10.00},
    "google-gla:gemini-2.5-pro": {"input": 1.25, "output": 10.00},
    "gemini-2.0-flash": {"input": 0.10, "output": 0.40},
    "google-gla:gemini-2.0-flash": {"input": 0.10, "output": 0.40},
    "gpt-4.1-mini": {"input": 0.40, "output": 1.60},
    "openai:gpt-4.1-mini": {"input": 0.40, "output": 1.60},
    "gpt-4.1": {"input": 2.00, "output": 8.00},
    "openai:gpt-4.1": {"input": 2.00, "output": 8.00},
    "gpt-4o-mini": {"input": 0.15, "output": 0.60},
    "openai:gpt-4o-mini": {"input": 0.15, "output": 0.60},
    "gpt-4o": {"input": 2.50, "output": 10.00},
    "openai:gpt-4o": {"input": 2.50, "output": 10.00},
    "claude-3-5-haiku": {"input": 0.80, "output": 4.00},
    "claude-3-5-haiku-latest": {"input": 0.80, "output": 4.00},
    "anthropic:claude-3-5-haiku-latest": {"input": 0.80, "output": 4.00},
    "claude-3-7-sonnet-latest": {"input": 3.00, "output": 15.00},
    "anthropic:claude-3-7-sonnet-latest": {"input": 3.00, "output": 15.00},
    "claude-sonnet-4-0": {"input": 3.00, "output": 15.00},
    "anthropic:claude-sonnet-4-0": {"input": 3.00, "output": 15.00},
}

DEFAULT_PRICING_USD_PER_1M: Final[dict[str, float]] = {"input": 0.30, "output": 1.20}


def parse_utc_iso(value: str) -> datetime:
    """Parse an ISO-8601 UTC timestamp string into an aware UTC datetime."""
    normalized = value.strip()
    if normalized.endswith("Z"):
        normalized = normalized[:-1] + "+00:00"
    dt = datetime.fromisoformat(normalized)
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def format_utc_iso(dt: datetime) -> str:
    """Format an aware datetime into canonical Z-suffixed ISO-8601 UTC string."""
    utc_dt = dt.astimezone(timezone.utc) if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    return utc_dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def estimate_usd_cost(model: str, prompt_tokens: int, completion_tokens: int) -> float:
    """Estimate LLM turn USD cost from token counts for observability telemetry."""
    key = model.strip()
    pricing = MODEL_PRICING_USD_PER_1M.get(key)
    if pricing is None and ":" in key:
        pricing = MODEL_PRICING_USD_PER_1M.get(key.split(":", 1)[1])
    if pricing is None:
        pricing = DEFAULT_PRICING_USD_PER_1M
    cost = (max(0, prompt_tokens) * pricing["input"] + max(0, completion_tokens) * pricing["output"]) / 1_000_000.0
    return round(cost, 6)


class Settings(BaseSettings):
    """Runtime settings for OpsLedger."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    APP_VERSION: str = "0.1.0"
    LLM_MODEL: str = "google-gla:gemini-2.5-flash"
    GEMINI_API_KEY: str = ""
    OPENAI_API_KEY: str = ""
    ANTHROPIC_API_KEY: str = ""
    OPENROUTER_API_KEY: str = ""
    DATABASE_URL: str = ""
    SIMULATION_NOW: str = "2026-12-30T12:00:00Z"
    WORKSPACES_DIR: Path = PROJECT_ROOT / "data" / "workspaces"
    PROPOSAL_TTL_SECONDS: int = 1800
    IDEMPOTENCY_LEASE_SECONDS: int = 30
    CHAOS_BACKOFF_BASE_MS: int = 150

    @property
    def simulation_now_dt(self) -> datetime:
        """Frozen simulation clock as timezone-aware UTC datetime."""
        return parse_utc_iso(self.SIMULATION_NOW)

    @property
    def provider_configured(self) -> bool:
        """Return True if at least one LLM provider API key is configured."""
        return any(
            bool(k.strip())
            for k in (
                self.GEMINI_API_KEY,
                self.OPENAI_API_KEY,
                self.ANTHROPIC_API_KEY,
                self.OPENROUTER_API_KEY,
            )
        )


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return cached singleton Settings instance."""
    return Settings()


settings = get_settings()
