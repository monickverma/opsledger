"""Multi-layer indirect & direct prompt injection defense, spotlighting, and explaining guardrail hooks."""

from app.security.guard import (
    SecurityFinding,
    SecurityScanResult,
    scan_text,
    wrap_untrusted_data,
)
from app.security.guardrails import (
    GuardrailResult,
    GuardrailRuleId,
    KernelGuardrailDecision,
    KernelToolGuardrailInput,
    OutputGuardrailResult,
    evaluate_output_guardrail_hook,
    evaluate_tool_guardrail_hook,
    evaluate_tool_guardrail_kernel,
    is_kill_switch_active,
    resolve_kill_switch_path,
)

__all__ = [
    "GuardrailResult",
    "GuardrailRuleId",
    "KernelGuardrailDecision",
    "KernelToolGuardrailInput",
    "OutputGuardrailResult",
    "SecurityFinding",
    "SecurityScanResult",
    "evaluate_output_guardrail_hook",
    "evaluate_tool_guardrail_hook",
    "evaluate_tool_guardrail_kernel",
    "is_kill_switch_active",
    "resolve_kill_switch_path",
    "scan_text",
    "wrap_untrusted_data",
]
