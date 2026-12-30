"""4-Check Post-LLM Grounding Verifier and deterministic fail-closed renderer."""

from app.grounding.verifier import (
    GroundingReport,
    GroundingViolation,
    build_safe_fallback_response,
    verify_response,
)

__all__ = [
    "GroundingReport",
    "GroundingViolation",
    "build_safe_fallback_response",
    "verify_response",
]
