import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  FileText,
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
import { AuroraCanvas } from './AuroraCanvas';

interface DirectOpsPanelProps {
  state: StatePayload | null;
  onStateUpdated: (next: StatePayload) => void;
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

export function DirectOpsPanel({
  state,
  onStateUpdated,
  onOpenProposalModal,
  onNotice,
  onError,
}: DirectOpsPanelProps) {
  const orders = state?.orders ?? [];
  const [selectedOrderId, setSelectedOrderId] = useState<string>('ORD-1001');
  const [claimReason, setClaimReason] = useState<string>('changed_mind');
  const [requestType, setRequestType] = useState<string>('full_refund');
  const [evalResult, setEvalResult] = useState<EvaluateDecisionResponse | null>(null);
  const [busyEval, setBusyEval] = useState(false);
  const [busyProposal, setBusyProposal] = useState(false);
  const [busyEscId, setBusyEscId] = useState<string | null>(null);

  const [ledgerReport, setLedgerReport] = useState<DoubleEntryReport | null>(null);
  const [loadingLedger, setLoadingLedger] = useState(false);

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

  const handleEvaluate = async () => {
    if (!selectedOrderId) return;
    setBusyEval(true);
    try {
      const res = await api.evaluateDecision(selectedOrderId, claimReason, requestType);
      setEvalResult(res);
    } catch (err) {
      onError(err);
    } finally {
      setBusyEval(false);
    }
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
        setEvalResult({
          decision_id: 'direct-proposal',
          order_id: selectedOrderId,
          claim_reason: claimReason,
          request_type: requestType,
          verdict: res.verdict,
        });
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
    <div className="h-full overflow-y-auto bg-canvas/50 p-4 space-y-4 ops-scroll">
      {/* Orbit Dusk Aurora Header Banner */}
      <div className="relative overflow-hidden rounded-2xl border border-ink/10 p-4 text-white shadow-[0_14px_34px_-18px_rgba(17,17,19,0.55)]">
        <div className="absolute inset-0">
          <AuroraCanvas variant="dusk" />
        </div>
        <div className="relative z-10">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Cpu className="h-4 w-4 text-white/90" aria-hidden="true" />
              <h2 className="text-xs font-bold uppercase tracking-wider text-white">
                Direct Ops Mode (Zero-AI Financial Core)
              </h2>
            </div>
            <div className="flex items-center gap-2">
              <span className="rounded-full border border-white/25 bg-white/12 px-2.5 py-0.5 font-mono text-[10.5px] font-semibold text-white backdrop-blur-md">
                0 LLM CALLS · &lt;5ms DETERMINISTIC
              </span>
              <button
                type="button"
                onClick={() => void api.downloadAuditPdf()}
                className="ops-transition inline-flex items-center gap-1 rounded-full border border-white/30 bg-white/15 px-2.5 py-0.5 text-[11px] font-semibold text-white backdrop-blur-md hover:bg-white/25"
              >
                <FileText className="h-3 w-3" aria-hidden="true" />
                <span>Audit PDF</span>
              </button>
            </div>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-white/80">
            Evaluate policy precedence, inspect the Conflict Resolution Proof Tree, create fenced
            proposals with IETF <code className="font-mono text-white">Idempotency-Key</code>,
            resolve escalations, and audit TigerBeetle-style double-entry conservation without any
            AI key.
          </p>
        </div>
      </div>

      {/* Deterministic Policy Evaluator & Proposal Workbench */}
      <div className="rounded-2xl border border-rule bg-panel p-4 shadow-[0_6px_22px_-16px_rgba(17,17,19,0.16)] space-y-3">
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          <label className="block">
            <span className="block text-[11px] font-semibold uppercase tracking-wide text-ink-muted">
              Order ID
            </span>
            <select
              value={selectedOrderId}
              onChange={(e) => setSelectedOrderId(e.target.value)}
              className="mt-1 w-full border border-rule-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink"
            >
              {orders.map((o) => (
                <option key={o.order_id} value={o.order_id}>
                  {o.order_id} ({o.tier} · {o.status} · {formatCents(o.total_cents)})
                </option>
              ))}
            </select>
          </label>

          <label className="block">
            <span className="block text-[11px] font-semibold uppercase tracking-wide text-ink-muted">
              Claim Reason
            </span>
            <select
              value={claimReason}
              onChange={(e) => setClaimReason(e.target.value)}
              className="mt-1 w-full border border-rule-strong bg-canvas px-2.5 py-1.5 text-xs text-ink"
            >
              {CLAIM_REASONS.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>

          <label className="block">
            <span className="block text-[11px] font-semibold uppercase tracking-wide text-ink-muted">
              Request Type
            </span>
            <select
              value={requestType}
              onChange={(e) => setRequestType(e.target.value)}
              className="mt-1 w-full border border-rule-strong bg-canvas px-2.5 py-1.5 text-xs text-ink"
            >
              {REQUEST_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busyEval || !selectedOrderId}
            onClick={() => void handleEvaluate()}
            className="ops-transition inline-flex items-center gap-1.5 rounded-full border border-rule-strong bg-panel px-3.5 py-1.5 text-xs font-semibold text-ink hover:bg-inset disabled:opacity-50"
          >
            <Scale className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{busyEval ? 'Evaluating…' : 'Evaluate Policy & Proof Tree'}</span>
          </button>

          <button
            type="button"
            disabled={busyProposal || !selectedOrderId}
            onClick={() => void handleCreateProposal()}
            className="ops-transition inline-flex items-center gap-1.5 rounded-full bg-ink px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-action-hover disabled:opacity-50"
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{busyProposal ? 'Creating…' : 'Create Fenced Proposal (0 LLM)'}</span>
          </button>
        </div>

        {verdict && (
          <div className="border border-rule bg-inset/60 p-3 space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono font-bold text-ink">
                {evalResult?.order_id} → {verdict.decision.toUpperCase()} ({verdict.reason_code})
              </span>
              <span className="font-mono text-[11px] text-ink-muted">
                dest: {verdict.refund_destination}
              </span>
            </div>

            <div className="grid grid-cols-3 gap-2 font-mono text-xs tabular-nums">
              <div className="border border-rule bg-panel p-2">
                <div className="text-[10px] uppercase text-ink-muted">Subtotal</div>
                <div className="font-bold text-ink">{formatCents(verdict.subtotal_cents)}</div>
              </div>
              <div className="border border-rule bg-panel p-2">
                <div className="text-[10px] uppercase text-ink-muted">
                  Fee ({verdict.fee_percent}%)
                </div>
                <div className="font-bold text-ink">
                  {formatCents(verdict.restocking_fee_cents)}
                </div>
              </div>
              <div className="border border-rule bg-panel p-2">
                <div className="text-[10px] uppercase text-ink-muted">Net Refund</div>
                <div className="font-bold text-action">{formatCents(verdict.net_refund_cents)}</div>
              </div>
            </div>

            <p className="text-ink-secondary">{verdict.explanation}</p>

            {verdict.decision_proof && (
              <div className="border-t border-rule pt-2 space-y-1">
                <div className="font-mono text-[10.5px] font-semibold uppercase text-ink-muted">
                  Conflict Resolution Proof Tree · Winning Rule:{' '}
                  <span className="text-ink">{verdict.decision_proof.winning_rule}</span>
                </div>
                {verdict.decision_proof.conflict_resolutions.length > 0 ? (
                  <ul className="space-y-1">
                    {verdict.decision_proof.conflict_resolutions.map((c, idx) => (
                      <li
                        key={`${c.winner_clause}-${idx}`}
                        className="border border-rule bg-panel px-2 py-1 font-mono text-[11px] text-ink-secondary"
                      >
                        <span className="font-semibold text-emerald-700">{c.winner_clause}</span>{' '}
                        overrides{' '}
                        <span className="line-through text-ink-muted">{c.overridden_clause}</span> —{' '}
                        {c.precedence_basis}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="font-mono text-[11px] text-ink-muted">
                    No conflicting clauses; direct rule match ({verdict.policy_citations.join(', ')}).
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* TigerBeetle Double-Entry Accounting Conservation Panel */}
      <div className="rounded-2xl border border-rule bg-panel p-4 shadow-[0_6px_22px_-16px_rgba(17,17,19,0.16)] space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {ledgerReport?.valid !== false ? (
              <ShieldCheck className="h-4 w-4 text-emerald-600" aria-hidden="true" />
            ) : (
              <ShieldAlert className="h-4 w-4 text-red-600" aria-hidden="true" />
            )}
            <h3 className="text-xs font-bold uppercase tracking-wider text-ink">
              Double-Entry Conservation Ledger (∑Debits = ∑Credits)
            </h3>
          </div>
          <div className="flex items-center gap-2">
            <span className="font-mono text-[11px] text-ink-muted tabular-nums">
              {ledgerReport
                ? `Posted: ${formatCents(ledgerReport.total_debits_posted)} = ${formatCents(ledgerReport.total_credits_posted)}`
                : 'Loading…'}
            </span>
            <button
              type="button"
              onClick={() => void refreshAccounts()}
              disabled={loadingLedger}
              className="ops-transition inline-flex items-center gap-1 border border-rule bg-canvas px-2 py-0.5 text-[11px] text-ink hover:bg-inset"
            >
              <RefreshCw
                className={`h-3 w-3 ${loadingLedger ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
            <thead>
              <tr className="border-b border-rule text-ink-muted">
                <th className="py-1.5 pr-3">Account</th>
                <th className="py-1.5 pr-3">Type</th>
                <th className="py-1.5 pr-3 text-right">Dr Pending</th>
                <th className="py-1.5 pr-3 text-right">Dr Posted</th>
                <th className="py-1.5 pr-3 text-right">Cr Pending</th>
                <th className="py-1.5 text-right">Cr Posted</th>
              </tr>
            </thead>
            <tbody>
              {(ledgerReport?.accounts ?? []).map((acct) => (
                <tr key={acct.account_code} className="border-b border-rule/50">
                  <td className="py-1.5 pr-3 font-semibold text-ink">{acct.account_code}</td>
                  <td className="py-1.5 pr-3 text-ink-muted">{acct.account_type}</td>
                  <td className="py-1.5 pr-3 text-right">{formatCents(acct.debits_pending)}</td>
                  <td className="py-1.5 pr-3 text-right">{formatCents(acct.debits_posted)}</td>
                  <td className="py-1.5 pr-3 text-right">{formatCents(acct.credits_pending)}</td>
                  <td className="py-1.5 text-right">{formatCents(acct.credits_posted)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Operational Escalation Resolution Queue */}
      <div className="rounded-2xl border border-rule bg-panel p-4 shadow-[0_6px_22px_-16px_rgba(17,17,19,0.16)] space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-bold uppercase tracking-wider text-ink">
            Open Human Escalations ({openEscalations.length})
          </h3>
          <span className="font-mono text-[11px] text-ink-muted">
            Audit-logged resolution workflow
          </span>
        </div>

        {openEscalations.length === 0 ? (
          <div className="flex items-center gap-2 border border-rule bg-canvas/60 px-3 py-2 text-xs text-ink-muted">
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
            <span>No open escalations. Trigger a &gt;$500 order (e.g. ORD-1009) or Chaos Partial Saga to test resolution.</span>
          </div>
        ) : (
          <div className="space-y-2">
            {openEscalations.map((esc) => (
              <div
                key={esc.escalation_id}
                className="flex flex-wrap items-center justify-between gap-2 border border-rule bg-canvas p-2.5 text-xs"
              >
                <div>
                  <div className="font-mono font-semibold text-ink">
                    [{esc.severity}] {esc.escalation_id} · {esc.order_id}
                  </div>
                  <div className="text-[11px] text-ink-secondary">{esc.reason}</div>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busyEscId === esc.escalation_id}
                    onClick={() => void handleResolveEscalation(esc.escalation_id, 'resolved')}
                    className="ops-transition border border-emerald-600 bg-emerald-600/10 px-2.5 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-600/20 disabled:opacity-50"
                  >
                    Resolve
                  </button>
                  <button
                    type="button"
                    disabled={busyEscId === esc.escalation_id}
                    onClick={() => void handleResolveEscalation(esc.escalation_id, 'dismissed')}
                    className="ops-transition border border-rule-strong bg-panel px-2.5 py-1 text-[11px] font-medium text-ink-secondary hover:bg-inset disabled:opacity-50"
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
