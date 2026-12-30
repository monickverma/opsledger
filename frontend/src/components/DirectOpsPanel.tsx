import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  FileText,
  Flame,
  RefreshCw,
  Scale,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type {
  DoubleEntryReport,
  EvaluateDecisionResponse,
  ProposalRow,
  StatePayload,
} from '../types/api';
import { api, generateUuid } from '../lib/api';
import { formatCents } from '../lib/format';
import { AtmosphericStage } from './AtmosphericStage';

interface DirectOpsPanelProps {
  state: StatePayload | null;
  initialOrderId?: string | null;
  standalone?: boolean;
  onStateUpdated: (next: StatePayload) => void;
  onEnsureChaosMode?: () => Promise<void>;
  onOpenProposalModal: (proposal: ProposalRow) => void;
  onNotice: (msg: string) => void;
  onError: (err: unknown) => void;
}

const CLAIM_REASONS = [
  { value: 'changed_mind', label: 'Changed Mind' },
  { value: 'defective', label: 'Defective / DOA' },
  { value: 'damaged', label: 'Damaged in Transit' },
  { value: 'wrong_item', label: 'Wrong Item' },
  { value: 'late_delivery', label: 'Late Delivery (>5 bdays)' },
  { value: 'cancelled_pre_ship', label: 'Cancelled Pre-Ship' },
] as const;

const REQUEST_TYPES = [
  { value: 'full_refund', label: 'Full Refund' },
  { value: 'partial_refund', label: 'Partial Refund' },
  { value: 'cancel_and_refund', label: 'Cancel & Refund (Pre-Delivery)' },
] as const;

interface ZeroAiScenario {
  id: string;
  label: string;
  detail: string;
  orderId: string;
  claimReason: string;
  requestType: string;
  requiresChaos?: boolean;
}

const ZERO_AI_SCENARIOS: ReadonlyArray<ZeroAiScenario> = [
  {
    id: 'pre-q4',
    label: 'Pre-Q4 Cutoff',
    detail: 'ORD-1003 · 15% restocking fee',
    orderId: 'ORD-1003',
    claimReason: 'changed_mind',
    requestType: 'full_refund',
  },
  {
    id: 'enterprise',
    label: 'Enterprise Override',
    detail: 'ORD-1001 · 60d window, 0% fee',
    orderId: 'ORD-1001',
    claimReason: 'changed_mind',
    requestType: 'full_refund',
  },
  {
    id: 'fraud-cap',
    label: '>$500 Escalation',
    detail: 'ORD-1009 · Mandatory Fraud Ops gate',
    orderId: 'ORD-1009',
    claimReason: 'changed_mind',
    requestType: 'full_refund',
  },
  {
    id: 'store-credit',
    label: 'Store Credit Liability',
    detail: 'ORD-1022 · Gift card double-entry',
    orderId: 'ORD-1022',
    claimReason: 'changed_mind',
    requestType: 'full_refund',
  },
  {
    id: 'chaos-503',
    label: 'Chaos 503×2 Retry',
    detail: 'ORD-CHAOS-503 · Auto-arms chaos',
    orderId: 'ORD-CHAOS-503',
    claimReason: 'changed_mind',
    requestType: 'full_refund',
    requiresChaos: true,
  },
  {
    id: 'chaos-partial',
    label: 'Chaos LIFO Rollback',
    detail: 'ORD-CHAOS-PARTIAL · Cancel + timeout',
    orderId: 'ORD-CHAOS-PARTIAL',
    claimReason: 'cancelled_pre_ship',
    requestType: 'cancel_and_refund',
    requiresChaos: true,
  },
];

export function DirectOpsPanel({
  state,
  initialOrderId,
  standalone = false,
  onStateUpdated,
  onEnsureChaosMode,
  onOpenProposalModal,
  onNotice,
  onError,
}: DirectOpsPanelProps) {
  const orders = state?.orders ?? [];
  const [selectedOrderId, setSelectedOrderId] = useState<string>(initialOrderId || 'ORD-1003');
  const [claimReason, setClaimReason] = useState<string>('changed_mind');
  const [requestType, setRequestType] = useState<string>('full_refund');
  const [evalResult, setEvalResult] = useState<EvaluateDecisionResponse | null>(null);
  const [busyEval, setBusyEval] = useState(false);
  const [busyProposal, setBusyProposal] = useState(false);
  const [busyEscId, setBusyEscId] = useState<string | null>(null);

  const [ledgerReport, setLedgerReport] = useState<DoubleEntryReport | null>(null);
  const [loadingLedger, setLoadingLedger] = useState(false);

  useEffect(() => {
    if (initialOrderId && orders.some((o) => o.order_id === initialOrderId)) {
      setSelectedOrderId(initialOrderId);
    }
  }, [initialOrderId, orders]);

  useEffect(() => {
    if (orders.length > 0 && !orders.some((o) => o.order_id === selectedOrderId)) {
      setSelectedOrderId(orders[0].order_id);
    }
  }, [orders, selectedOrderId]);

  const refreshAccounts = useCallback(async () => {
    setLoadingLedger(true);
    try {
      const report = await api.getDoubleEntryAccounts();
      setLedgerReport(report);
    } catch (err) {
      onError(err);
    } finally {
      setLoadingLedger(false);
    }
  }, [onError]);

  useEffect(() => {
    void refreshAccounts();
  }, [refreshAccounts, state?.ledger_count]);

  const runEvaluate = async (oid: string, reason: string, reqType: string) => {
    if (!oid) return;
    setBusyEval(true);
    try {
      const res = await api.evaluateDecision(oid, reason, reqType);
      setEvalResult(res);
    } catch (err) {
      onError(err);
    } finally {
      setBusyEval(false);
    }
  };

  const handleEvaluate = () => {
    void runEvaluate(selectedOrderId, claimReason, requestType);
  };

  const handleRunZeroAiScenario = async (scenario: ZeroAiScenario) => {
    setSelectedOrderId(scenario.orderId);
    setClaimReason(scenario.claimReason);
    setRequestType(scenario.requestType);
    if (scenario.requiresChaos && !state?.chaos_mode && onEnsureChaosMode) {
      try {
        await onEnsureChaosMode();
        onNotice(
          `Chaos mode armed automatically for ${scenario.orderId}. Click "Create Fenced Proposal (0 LLM)" and confirm to watch fault recovery.`,
        );
      } catch {
        return;
      }
    }
    await runEvaluate(scenario.orderId, scenario.claimReason, scenario.requestType);
  };

  const handleCreateProposal = async () => {
    if (!selectedOrderId) return;
    setBusyProposal(true);
    try {
      const res = await api.createProposalDirect(
        selectedOrderId,
        claimReason,
        requestType,
        `direct-${generateUuid().slice(0, 12)}`,
      );
      onStateUpdated(res.state_snapshot);
      if (res.verdict) {
        setEvalResult((prev) => ({
          decision_id: 'direct-proposal',
          order_id: selectedOrderId,
          claim_reason: claimReason,
          request_type: requestType,
          eval_latency_ms: prev?.order_id === selectedOrderId ? prev.eval_latency_ms : undefined,
          verdict: res.verdict!,
        }));
      }
      if (res.proposal) {
        onOpenProposalModal(res.proposal);
        onNotice(`Zero-AI proposal ${res.proposal.proposal_id} created (0 LLM calls).`);
      } else if (res.escalation) {
        onNotice(
          `Deterministic risk gate opened escalation ${res.escalation.escalation_id} (${res.escalation.reason}).`,
        );
      } else {
        onNotice(`Policy engine denied request: ${res.verdict?.reason_code ?? 'DENIED'}`);
      }
    } catch (err) {
      onError(err);
    } finally {
      setBusyProposal(false);
    }
  };

  const handleResolveEscalation = async (
    escalationId: string,
    status: 'resolved' | 'dismissed',
  ) => {
    setBusyEscId(escalationId);
    try {
      const res = await api.resolveEscalation(
        escalationId,
        status,
        `Operator ${status} via Direct Ops Zero-AI Console`,
      );
      onStateUpdated(res.state_snapshot);
      onNotice(`Escalation ${escalationId} marked ${status} and appended to SHA-256 audit ledger.`);
    } catch (err) {
      onError(err);
    } finally {
      setBusyEscId(null);
    }
  };

  const openEscalations = (state?.escalations ?? []).filter((e) => e.status === 'open');
  const verdict = evalResult?.verdict ?? null;

  return (
    <div
      className={
        standalone
          ? 'space-y-5'
          : 'h-full space-y-4 overflow-y-auto bg-canvas/50 p-4 ops-scroll'
      }
    >
      {/* Pure CSS Dusk Banner (0 extra WebGL contexts) */}
      <div className="relative overflow-hidden rounded-2xl border border-ink/10 p-5 text-white shadow-[0_18px_42px_-22px_rgba(16,17,20,0.55)]">
        <div className="absolute inset-0">
          <AtmosphericStage variant="dusk" />
        </div>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#101218]/78 via-[#101218]/60 to-[#101218]/48"
        />
        <div className="relative z-10">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2">
              <Cpu className="h-4 w-4 text-white/90" aria-hidden="true" />
              <h2 className="text-sm font-semibold tracking-[-0.015em] text-white">
                Direct Ops — Zero-AI Financial Core
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full border border-white/25 bg-white/12 px-2.5 py-0.5 font-mono text-[11px] font-medium text-white backdrop-blur-md">
                {evalResult?.eval_latency_ms !== undefined
                  ? `0 LLM calls · Server eval: ${evalResult.eval_latency_ms.toFixed(2)} ms`
                  : '0 LLM calls · Deterministic integer-cent core'}
              </span>
              <button
                type="button"
                onClick={() => void api.downloadAuditPdf()}
                className="ops-transition inline-flex min-h-[30px] items-center gap-1.5 rounded-full border border-white/30 bg-white/15 px-3 py-0.5 text-xs font-medium text-white backdrop-blur-md hover:bg-white/25"
              >
                <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Audit PDF</span>
              </button>
            </div>
          </div>
          <p className="mt-2.5 max-w-[70ch] text-xs leading-relaxed text-white/84">
            Evaluate bitemporal policy precedence, inspect the Conflict Resolution Proof Tree,
            create fenced proposals with IETF{' '}
            <code className="font-mono text-white">Idempotency-Key</code>, resolve escalations, and
            verify double-entry conservation with zero LLM API keys.
          </p>
        </div>
      </div>

      {/* 1-Click Zero-AI Scenario Workbench */}
      <div className="space-y-4 rounded-2xl border border-rule bg-panel p-5 shadow-[0_8px_26px_-18px_rgba(16,17,20,0.16)]">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-ink">One-Click Zero-AI Scenarios</h3>
            <span className="text-[11px] text-ink-muted">
              Runs live against SQLite + Policy Engine (0 LLM calls)
            </span>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {ZERO_AI_SCENARIOS.map((sc) => {
              const isSelected =
                selectedOrderId === sc.orderId &&
                claimReason === sc.claimReason &&
                requestType === sc.requestType;
              return (
                <button
                  key={sc.id}
                  type="button"
                  disabled={busyEval}
                  onClick={() => void handleRunZeroAiScenario(sc)}
                  className={`ops-transition flex flex-col items-start rounded-xl border px-3 py-2.5 text-left ${
                    isSelected
                      ? 'border-ink bg-canvas shadow-2xs'
                      : 'border-rule bg-panel hover:border-rule-strong hover:bg-canvas/60'
                  }`}
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-ink">{sc.label}</span>
                    {sc.requiresChaos && (
                      <span className="inline-flex items-center gap-0.5 rounded-full border border-chaos-border bg-chaos-bg px-1.5 py-0.5 text-[10px] font-semibold text-chaos">
                        <Flame className="h-2.5 w-2.5" aria-hidden="true" />
                        Chaos
                      </span>
                    )}
                  </div>
                  <span className="mt-0.5 font-mono text-[11px] text-ink-muted">{sc.detail}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 border-t border-rule pt-4 sm:grid-cols-3">
          <label className="block">
            <span className="block text-xs font-medium text-ink-secondary">Order ID</span>
            <select
              value={selectedOrderId}
              onChange={(e) => setSelectedOrderId(e.target.value)}
              className="mt-1.5 min-h-[40px] w-full rounded-xl border border-rule-strong bg-canvas px-3 py-1.5 font-mono text-xs text-ink"
            >
              {orders.map((o) => (
                <option key={o.order_id} value={o.order_id}>
                  {o.order_id} ({o.tier} · {o.status} · {formatCents(o.total_cents)})
                </option>
              ))}
            </select>
          </label>

          <label className="block">
            <span className="block text-xs font-medium text-ink-secondary">Claim reason</span>
            <select
              value={claimReason}
              onChange={(e) => setClaimReason(e.target.value)}
              className="mt-1.5 min-h-[40px] w-full rounded-xl border border-rule-strong bg-canvas px-3 py-1.5 text-xs text-ink"
            >
              {CLAIM_REASONS.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>

          <label className="block">
            <span className="block text-xs font-medium text-ink-secondary">Request type</span>
            <select
              value={requestType}
              onChange={(e) => setRequestType(e.target.value)}
              className="mt-1.5 min-h-[40px] w-full rounded-xl border border-rule-strong bg-canvas px-3 py-1.5 text-xs text-ink"
            >
              {REQUEST_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={busyEval || !selectedOrderId}
            onClick={handleEvaluate}
            className="ops-transition inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-rule-strong bg-panel px-4 py-1.5 text-xs font-semibold text-ink hover:bg-inset disabled:opacity-50"
          >
            <Scale className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{busyEval ? 'Evaluating…' : 'Evaluate Policy & Proof Tree'}</span>
          </button>

          <button
            type="button"
            disabled={busyProposal || !selectedOrderId}
            onClick={() => void handleCreateProposal()}
            className="ops-transition inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-ink px-4 py-1.5 text-xs font-semibold text-white hover:bg-action-hover disabled:opacity-50"
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{busyProposal ? 'Creating…' : 'Create Fenced Proposal (0 LLM)'}</span>
          </button>
        </div>

        {verdict && (
          <div className="animate-ops-reveal space-y-3 rounded-xl border border-rule bg-canvas p-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono font-bold text-ink">{evalResult?.order_id}</span>
                <span
                  className={`rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-semibold ${
                    verdict.decision === 'approved_for_proposal'
                      ? 'border-verify-border bg-verify-bg text-verify'
                      : verdict.decision === 'escalate'
                        ? 'border-chaos-border bg-chaos-bg text-chaos'
                        : 'border-danger-border bg-danger-bg text-danger'
                  }`}
                >
                  {verdict.decision.replace(/_/g, ' ')} · {verdict.reason_code}
                </span>
              </div>
              <div className="flex items-center gap-3 font-mono text-[11px] text-ink-muted">
                {evalResult?.eval_latency_ms !== undefined && (
                  <span className="rounded-full border border-rule bg-panel px-2 py-0.5 text-ink">
                    Server eval: {evalResult.eval_latency_ms.toFixed(2)} ms
                  </span>
                )}
                <span>dest: {verdict.refund_destination}</span>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2.5 font-mono text-xs tabular-nums sm:grid-cols-3">
              <div className="rounded-xl border border-rule bg-panel p-3">
                <div className="font-sans text-[11px] text-ink-muted">Subtotal</div>
                <div className="mt-0.5 text-sm font-semibold text-ink">
                  {formatCents(verdict.subtotal_cents)}
                </div>
              </div>
              <div className="rounded-xl border border-rule bg-panel p-3">
                <div className="font-sans text-[11px] text-ink-muted">
                  Restocking fee ({verdict.fee_percent}%)
                </div>
                <div className="mt-0.5 text-sm font-semibold text-ink">
                  {formatCents(verdict.restocking_fee_cents)}
                </div>
              </div>
              <div className="rounded-xl border border-verify-border bg-verify-bg/60 p-3">
                <div className="font-sans text-[11px] font-medium text-verify">Net refund</div>
                <div className="mt-0.5 text-sm font-bold text-verify">
                  {formatCents(verdict.net_refund_cents)}
                </div>
              </div>
            </div>

            <p className="leading-relaxed text-ink-secondary">{verdict.explanation}</p>

            {verdict.decision_proof && (
              <div className="space-y-1.5 border-t border-rule pt-3">
                <div className="text-xs font-medium text-ink-muted">
                  Conflict Resolution Proof Tree — winning rule:{' '}
                  <span className="font-mono font-semibold text-ink">
                    {verdict.decision_proof.winning_rule}
                  </span>
                </div>
                {verdict.decision_proof.conflict_resolutions.length > 0 ? (
                  <ul className="space-y-1.5">
                    {verdict.decision_proof.conflict_resolutions.map((c, idx) => (
                      <li
                        key={`${c.winner_clause}-${idx}`}
                        className="rounded-lg border border-rule bg-panel px-3 py-1.5 font-mono text-[11px] text-ink-secondary"
                      >
                        <span className="font-semibold text-verify">{c.winner_clause}</span>{' '}
                        overrides{' '}
                        <span className="text-ink-muted line-through">{c.overridden_clause}</span> —{' '}
                        {c.precedence_basis}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="font-mono text-[11px] text-ink-muted">
                    Direct rule match ({verdict.policy_citations.join(', ')}).
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Double-Entry Accounting Conservation Panel */}
      <div className="space-y-3 rounded-2xl border border-rule bg-panel p-5 shadow-[0_8px_26px_-18px_rgba(16,17,20,0.16)]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {ledgerReport?.valid !== false ? (
              <ShieldCheck className="h-4 w-4 text-verify" aria-hidden="true" />
            ) : (
              <ShieldAlert className="h-4 w-4 text-danger" aria-hidden="true" />
            )}
            <h3 className="text-sm font-semibold tracking-[-0.015em] text-ink">
              Double-Entry Conservation Ledger (∑Debits = ∑Credits)
            </h3>
          </div>
          <div className="flex items-center gap-2">
            <span className="font-mono text-[11px] tabular-nums text-ink-muted">
              {ledgerReport
                ? `Posted: ${formatCents(ledgerReport.total_debits_posted)} = ${formatCents(ledgerReport.total_credits_posted)}`
                : 'Loading…'}
            </span>
            <button
              type="button"
              onClick={() => void refreshAccounts()}
              disabled={loadingLedger}
              className="ops-transition inline-flex min-h-[30px] items-center gap-1 rounded-full border border-rule bg-canvas px-2.5 py-0.5 text-[11px] font-medium text-ink hover:bg-inset"
            >
              <RefreshCw
                className={`h-3 w-3 ${loadingLedger ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        <div className="overflow-x-auto rounded-xl border border-rule ops-scroll">
          <table className="w-full min-w-[540px] border-collapse text-left font-mono text-[11.5px] tabular-nums">
            <thead>
              <tr className="border-b border-rule bg-inset/70 font-sans text-[11px] font-semibold text-ink-secondary">
                <th className="px-3 py-2">Account</th>
                <th className="px-3 py-2">Type</th>
                <th className="px-3 py-2 text-right">Dr Pending</th>
                <th className="px-3 py-2 text-right">Dr Posted</th>
                <th className="px-3 py-2 text-right">Cr Pending</th>
                <th className="px-3 py-2 text-right">Cr Posted</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-rule/60">
              {(ledgerReport?.accounts ?? []).map((acct) => (
                <tr key={acct.account_code} className="hover:bg-canvas/70">
                  <td className="px-3 py-2 font-semibold text-ink">{acct.account_code}</td>
                  <td className="px-3 py-2 text-ink-muted">{acct.account_type}</td>
                  <td className="px-3 py-2 text-right">{formatCents(acct.debits_pending)}</td>
                  <td className="px-3 py-2 text-right">{formatCents(acct.debits_posted)}</td>
                  <td className="px-3 py-2 text-right">{formatCents(acct.credits_pending)}</td>
                  <td className="px-3 py-2 text-right">{formatCents(acct.credits_posted)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Operational Escalation Resolution Queue */}
      <div className="space-y-3 rounded-2xl border border-rule bg-panel p-5 shadow-[0_8px_26px_-18px_rgba(16,17,20,0.16)]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold tracking-[-0.015em] text-ink">
            Open Human Escalations ({openEscalations.length})
          </h3>
          <span className="font-mono text-[11px] text-ink-muted">
            Audit-logged resolution workflow
          </span>
        </div>

        {openEscalations.length === 0 ? (
          <div className="flex items-center gap-2 rounded-xl border border-rule bg-canvas px-3.5 py-2.5 text-xs text-ink-muted">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-verify" aria-hidden="true" />
            <span>
              No open escalations. Run the &gt;$500 Escalation (ORD-1009) or Chaos LIFO Rollback
              scenario above to test operator resolution.
            </span>
          </div>
        ) : (
          <div className="space-y-2">
            {openEscalations.map((esc) => (
              <div
                key={esc.escalation_id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rule bg-canvas p-3 text-xs"
              >
                <div>
                  <div className="font-mono font-semibold text-ink">
                    [{esc.severity}] {esc.escalation_id} · {esc.order_id}
                  </div>
                  <div className="mt-0.5 text-[11.5px] text-ink-secondary">{esc.reason}</div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busyEscId === esc.escalation_id}
                    onClick={() => void handleResolveEscalation(esc.escalation_id, 'resolved')}
                    className="ops-transition min-h-[34px] rounded-full border border-verify-border bg-verify-bg px-3 py-1 text-xs font-semibold text-verify hover:bg-verify hover:text-white disabled:opacity-50"
                  >
                    Resolve
                  </button>
                  <button
                    type="button"
                    disabled={busyEscId === esc.escalation_id}
                    onClick={() => void handleResolveEscalation(esc.escalation_id, 'dismissed')}
                    className="ops-transition min-h-[34px] rounded-full border border-rule-strong bg-panel px-3 py-1 text-xs font-medium text-ink-secondary hover:bg-inset disabled:opacity-50"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
