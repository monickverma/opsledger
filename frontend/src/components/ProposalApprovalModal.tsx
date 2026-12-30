import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  FileWarning,
  GitCompareArrows,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import type { CitationItem, ConfirmResponse, ProposalRow } from '../types/api';
import { formatCents, formatDateTime, formatMs, humanizeLabel, shortHash } from '../lib/format';

interface ProposalSlipCardProps {
  proposal: ProposalRow;
  citations?: CitationItem[];
  result?: ConfirmResponse | null;
  rejectedReason?: string | null;
  isBusy: boolean;
  busyMode: 'confirm' | 'double_click' | 'reject' | null;
  inModal?: boolean;
  onConfirm: (proposalId: string, simulateDoubleClick: boolean) => void;
  onReject: (proposalId: string, reason?: string) => void;
  onSelectCitation?: (citation: CitationItem) => void;
  onOpenModal?: () => void;
}

function resolveCitationItem(code: string, citations: CitationItem[]): CitationItem {
  const parts = code.trim().split(/\s+/);
  const docId = parts[0] ?? code;
  const sectionId = parts[1] ?? '';
  const cleanSec = sectionId.replace(/^§/, '');
  const matched = citations.find(
    (c) =>
      c.doc_id.toLowerCase() === docId.toLowerCase() &&
      (cleanSec === '' || c.section_id.replace(/^§/, '').toLowerCase() === cleanSec.toLowerCase()),
  );
  if (matched) {
    return matched;
  }
  return {
    doc_id: docId,
    section_id: sectionId || '§',
    title: 'Deterministic policy citation',
    snippet: 'Applied directly by the backend policy engine while computing this settlement proposal.',
    effective_date: '',
    supersedes: [],
  };
}

function outcomeStyles(status: ConfirmResponse['status']) {
  switch (status) {
    case 'succeeded':
    case 'reconciled':
      return {
        border: 'border-verify-border',
        bg: 'bg-verify-bg',
        text: 'text-verify',
        icon: CheckCircle2,
      };
    case 'deduplicated':
      return {
        border: 'border-action-border',
        bg: 'bg-action-bg',
        text: 'text-action',
        icon: ShieldCheck,
      };
    case 'compensated_and_escalated':
    case 'needs_ops_review':
    case 'stale_fence_rejected':
      return {
        border: 'border-chaos-border',
        bg: 'bg-chaos-bg',
        text: 'text-chaos',
        icon: AlertTriangle,
      };
    case 'conflict':
    case 'rejected':
    default:
      return {
        border: 'border-danger-border',
        bg: 'bg-danger-bg',
        text: 'text-danger',
        icon: XCircle,
      };
  }
}

export function ProposalSlipCard({
  proposal,
  citations = [],
  result,
  rejectedReason,
  isBusy,
  busyMode,
  inModal = false,
  onConfirm,
  onReject,
  onSelectCitation,
  onOpenModal,
}: ProposalSlipCardProps) {
  const [copiedKey, setCopiedKey] = useState(false);
  const [showRejectInput, setShowRejectInput] = useState(false);
  const [rejectReasonInput, setRejectReasonInput] = useState('');

  const isPending = proposal.status === 'pending_approval' && !result && !rejectedReason;

  const handleCopyIdemKey = async () => {
    try {
      await navigator.clipboard.writeText(proposal.server_idem_key);
      setCopiedKey(true);
      window.setTimeout(() => setCopiedKey(false), 1600);
    } catch {
      // Clipboard unavailable in insecure context
    }
  };

  const handleRejectSubmit = () => {
    onReject(proposal.proposal_id, rejectReasonInput);
    setShowRejectInput(false);
    setRejectReasonInput('');
  };

  return (
    <div
      className={`overflow-hidden rounded-2xl border bg-panel ${
        isPending
          ? 'border-iris-border shadow-[0_10px_28px_-14px_rgba(99,85,232,0.28)]'
          : 'border-rule-strong'
      }`}
    >
      {/* Slip Header */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 border-b px-3.5 py-2.5 ${
          isPending ? 'border-action-border bg-action-bg/70' : 'border-rule bg-inset/60'
        }`}
      >
        <div className="flex items-center gap-2">
          <Lock className="h-3.5 w-3.5 text-action" aria-hidden="true" />
          <span className="text-xs font-semibold text-ink">
            Out-of-Band Settlement Authorization
          </span>
          <span className="border border-rule-strong bg-panel px-1.5 py-0.5 font-mono text-[11px] text-ink-secondary">
            {proposal.proposal_id}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <span
            className={`inline-flex items-center border px-2 py-0.5 text-[11px] font-medium ${
              isPending
                ? 'border-chaos-border bg-chaos-bg text-chaos'
                : result?.status === 'succeeded' || result?.status === 'reconciled'
                  ? 'border-verify-border bg-verify-bg text-verify'
                  : result?.status === 'compensated_and_escalated'
                    ? 'border-chaos-border bg-chaos-bg text-chaos'
                    : 'border-rule-strong bg-panel text-ink-muted'
            }`}
          >
            {result
              ? humanizeLabel(result.status)
              : rejectedReason
                ? 'Rejected'
                : humanizeLabel(proposal.status)}
          </span>
          {!inModal && onOpenModal && (
            <button
              type="button"
              onClick={onOpenModal}
              className="ops-transition border border-rule-strong bg-panel px-2 py-0.5 text-[11px] font-medium text-action hover:border-action hover:bg-action-bg"
            >
              Open sign-off sheet
            </button>
          )}
        </div>
      </div>

      {/* Immutable Backend-Computed Financial Figures */}
      <div className="px-3.5 py-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="border border-rule bg-canvas px-3 py-2">
            <div className="text-[11px] text-ink-muted">Order subtotal</div>
            <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-ink">
              {formatCents(proposal.subtotal_cents)}
            </div>
          </div>
          <div className="border border-rule bg-canvas px-3 py-2">
            <div className="text-[11px] text-ink-muted">Restocking fee</div>
            <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-ink">
              {proposal.restocking_fee_cents > 0
                ? `-${formatCents(proposal.restocking_fee_cents)}`
                : formatCents(0)}
            </div>
          </div>
          <div className="border border-verify-border bg-verify-bg/70 px-3 py-2">
            <div className="text-[11px] font-medium text-verify">Net refund (server-computed)</div>
            <div className="mt-0.5 font-mono text-base font-bold tabular-nums text-verify">
              {formatCents(proposal.net_refund_cents)}
            </div>
          </div>
        </div>

        {/* Cryptographic Fence Metadata */}
        <div className="ledger-perforation my-3 h-2" aria-hidden="true" />

        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs sm:grid-cols-3">
          <div>
            <dt className="text-[11px] text-ink-muted">Order &amp; version</dt>
            <dd className="mt-0.5 font-mono text-ink">
              {proposal.order_id}{' '}
              <span className="border border-rule bg-inset px-1 py-0.5 text-[10px] text-ink-secondary">
                v{proposal.order_state_version}
              </span>
            </dd>
          </div>
          <div>
            <dt className="text-[11px] text-ink-muted">Operation</dt>
            <dd className="mt-0.5 font-medium text-ink">
              {humanizeLabel(proposal.request_type)} ({humanizeLabel(proposal.claim_reason)})
            </dd>
          </div>
          <div>
            <dt className="text-[11px] text-ink-muted">Session fence</dt>
            <dd className="mt-0.5 font-mono text-ink">rev {proposal.session_revision}</dd>
          </div>
          <div className="col-span-2 sm:col-span-2">
            <dt className="text-[11px] text-ink-muted">Server idempotency key</dt>
            <dd className="mt-0.5 flex items-center gap-1.5">
              <code className="truncate border border-rule bg-inset px-1.5 py-0.5 font-mono text-[11px] text-ink">
                {shortHash(proposal.server_idem_key, 24)}
              </code>
              <button
                type="button"
                onClick={handleCopyIdemKey}
                aria-label="Copy full server idempotency key"
                className="ops-transition inline-flex items-center gap-1 border border-rule bg-panel px-1.5 py-0.5 text-[11px] text-ink-muted hover:text-ink"
              >
                {copiedKey ? (
                  <>
                    <Check className="h-3 w-3 text-verify" aria-hidden="true" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" aria-hidden="true" />
                    Copy
                  </>
                )}
              </button>
            </dd>
          </div>
          <div>
            <dt className="text-[11px] text-ink-muted">Expires</dt>
            <dd className="mt-0.5 font-mono text-[11px] text-ink-secondary">
              {formatDateTime(proposal.expires_at)}
            </dd>
          </div>
        </dl>

        {/* Policy Citations */}
        {proposal.policy_citations && proposal.policy_citations.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-medium text-ink-muted">Policy authority:</span>
            {proposal.policy_citations.map((code) => (
              <button
                key={code}
                type="button"
                onClick={() => onSelectCitation?.(resolveCitationItem(code, citations))}
                className="ops-transition border border-action-border bg-action-bg px-1.5 py-0.5 font-mono text-[11px] font-medium text-action hover:bg-action hover:text-white"
              >
                {code}
              </button>
            ))}
          </div>
        )}

        {proposal.explanation && (
          <p className="mt-2.5 border-l-2 border-rule-strong bg-canvas px-2.5 py-1.5 text-xs leading-relaxed text-ink-secondary">
            {proposal.explanation}
          </p>
        )}

        {/* Active Execution Progress */}
        {isBusy && (
          <div
            role="status"
            className="mt-3 flex items-center gap-2.5 border border-action-border bg-action-bg px-3 py-2 text-xs text-action"
          >
            <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" />
            <span>
              {busyMode === 'double_click'
                ? 'Firing two concurrent confirmation requests against the atomic claim lock and database unique index…'
                : busyMode === 'reject'
                  ? 'Recording rejection and sealing audit ledger entry…'
                  : 'Acquiring atomic proposal lock, re-validating policy engine, and executing gateway saga…'}
            </span>
          </div>
        )}

        {/* Action Controls (only while pending) */}
        {isPending && !isBusy && (
          <div className="mt-3.5 space-y-2 border-t border-rule pt-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onConfirm(proposal.proposal_id, false)}
                className="ops-transition inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-verify bg-verify px-4 py-1.5 text-xs font-semibold text-white hover:bg-verify/90 active:scale-[0.98]"
              >
                <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Confirm &amp; Execute Refund</span>
              </button>

              <button
                type="button"
                onClick={() => onConfirm(proposal.proposal_id, true)}
                className="ops-transition inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-rule-strong bg-panel px-4 py-1.5 text-xs font-semibold text-ink hover:bg-inset active:scale-[0.98]"
              >
                <GitCompareArrows className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Test Double-Click Race (2× Concurrent)</span>
              </button>

              <button
                type="button"
                onClick={() => setShowRejectInput((prev) => !prev)}
                className="ops-transition inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-danger-border bg-panel px-3.5 py-1.5 text-xs font-medium text-danger hover:bg-danger-bg active:scale-[0.98]"
              >
                <XCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Reject</span>
              </button>
            </div>

            {showRejectInput && (
              <div className="flex flex-wrap items-center gap-2 border border-danger-border bg-danger-bg/60 p-2.5">
                <input
                  type="text"
                  value={rejectReasonInput}
                  onChange={(e) => setRejectReasonInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.stopPropagation();
                      setShowRejectInput(false);
                    } else if (e.key === 'Enter') {
                      e.preventDefault();
                      handleRejectSubmit();
                    }
                  }}
                  placeholder="Optional rejection reason for the audit ledger"
                  className="min-w-[200px] flex-1 border border-rule-strong bg-panel px-2.5 py-1.5 text-xs text-ink placeholder:text-ink-muted"
                />
                <button
                  type="button"
                  onClick={handleRejectSubmit}
                  className="ops-transition border border-danger bg-danger px-3 py-1.5 text-xs font-semibold text-white hover:bg-danger/90"
                >
                  Confirm rejection
                </button>
              </div>
            )}
          </div>
        )}

        {/* Rejected Confirmation */}
        {rejectedReason && !result && (
          <div className="mt-3 flex items-start gap-2 border border-danger-border bg-danger-bg px-3 py-2 text-xs text-danger">
            <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div>
              <div className="font-semibold">Proposal rejected by human operator</div>
              <div className="mt-0.5 text-ink-secondary">
                Reason: {rejectedReason}. Zero money moved; logged to the append-only audit ledger.
              </div>
            </div>
          </div>
        )}

        {/* Execution Receipt & Telemetry */}
        {result && (
          <div className="animate-ops-reveal mt-3.5 space-y-2.5 border-t border-rule pt-3">
            {(() => {
              const style = outcomeStyles(result.status);
              const Icon = style.icon;
              return (
                <div className={`flex items-start gap-2 border px-3 py-2 text-xs ${style.border} ${style.bg}`}>
                  <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${style.text}`} aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <div className={`font-semibold ${style.text}`}>
                      {humanizeLabel(result.status)}
                    </div>
                    <p className="mt-0.5 leading-relaxed text-ink-secondary">{result.message}</p>
                  </div>
                </div>
              );
            })()}

            {/* Side-by-Side Concurrent Race Proof */}
            {result.concurrent_results && result.concurrent_results.length > 0 && (
              <div className="border border-rule bg-canvas p-2.5">
                <div className="mb-2 flex items-center justify-between text-xs">
                  <span className="font-semibold text-ink">
                    Concurrent double-click race outcome ({result.concurrent_results.length} workers)
                  </span>
                  <span className="border border-verify-border bg-verify-bg px-1.5 py-0.5 font-mono text-[11px] font-medium text-verify">
                    Exactly 1 settlement permitted
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {result.concurrent_results.map((worker) => {
                    const isWinner =
                      worker.status === 'succeeded' || worker.status === 'reconciled';
                    return (
                      <div
                        key={worker.worker}
                        className={`border px-2.5 py-2 text-xs ${
                          isWinner
                            ? 'border-verify-border bg-verify-bg/60'
                            : 'border-action-border bg-action-bg/60'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-semibold text-ink">
                            Worker #{worker.worker}
                          </span>
                          <span
                            className={`border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                              isWinner
                                ? 'border-verify-border bg-panel text-verify'
                                : 'border-action-border bg-panel text-action'
                            }`}
                          >
                            {humanizeLabel(worker.status)}
                          </span>
                        </div>
                        {worker.refund_id && (
                          <div className="mt-1 font-mono text-[11px] text-ink-secondary">
                            Refund: {worker.refund_id}
                          </div>
                        )}
                        {worker.message && (
                          <div className="mt-0.5 text-[11px] text-ink-muted">{worker.message}</div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Gateway Retry Attempts */}
            {result.attempts && result.attempts.length > 0 && (
              <div className="border border-rule bg-canvas p-2.5">
                <div className="mb-1.5 text-xs font-semibold text-ink">
                  Gateway execution &amp; retry schedule ({result.attempts.length} attempt
                  {result.attempts.length === 1 ? '' : 's'})
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {result.attempts.map((att) => {
                    const isOk = att.status_code >= 200 && att.status_code < 300;
                    const isRetry = att.status_code === 503;
                    return (
                      <div
                        key={att.attempt}
                        className={`inline-flex items-center gap-1.5 border px-2 py-1 font-mono text-[11px] ${
                          isOk
                            ? 'border-verify-border bg-verify-bg text-verify'
                            : isRetry
                              ? 'border-chaos-border bg-chaos-bg text-chaos'
                              : 'border-danger-border bg-danger-bg text-danger'
                        }`}
                      >
                        <span className="font-semibold">#{att.attempt}</span>
                        <span>HTTP {att.status_code}</span>
                        <span>{att.outcome}</span>
                        {att.backoff_ms > 0 && (
                          <span className="text-ink-muted">backoff {formatMs(att.backoff_ms)}</span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Structured Settlement / Compensation Receipt */}
            {result.receipt && Object.keys(result.receipt).length > 0 && (
              <div className="border border-rule bg-inset/50 p-2.5">
                <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-ink">
                  {result.status === 'compensated_and_escalated' ? (
                    <FileWarning className="h-3.5 w-3.5 text-chaos" aria-hidden="true" />
                  ) : (
                    <ShieldAlert className="h-3.5 w-3.5 text-verify" aria-hidden="true" />
                  )}
                  <span>Settlement &amp; saga receipt</span>
                </div>
                <dl className="grid grid-cols-1 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-2">
                  {Object.entries(result.receipt).map(([k, v]) => {
                    if (v === null || v === undefined || v === '') {
                      return null;
                    }
                    const displayValue =
                      k.endsWith('_cents') && typeof v === 'number'
                        ? formatCents(v)
                        : typeof v === 'boolean'
                          ? v
                            ? 'Yes'
                            : 'No'
                          : typeof v === 'object'
                            ? JSON.stringify(v)
                            : String(v);
                    return (
                      <div key={k} className="min-w-0">
                        <dt className="text-[11px] text-ink-muted">{humanizeLabel(k)}</dt>
                        <dd className="truncate font-mono text-[11.5px] text-ink" title={displayValue}>
                          {displayValue}
                        </dd>
                      </div>
                    );
                  })}
                </dl>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

interface ProposalApprovalModalProps {
  proposal: ProposalRow | null;
  citations?: CitationItem[];
  result?: ConfirmResponse | null;
  rejectedReason?: string | null;
  isBusy: boolean;
  busyMode: 'confirm' | 'double_click' | 'reject' | null;
  onConfirm: (proposalId: string, simulateDoubleClick: boolean) => void;
  onReject: (proposalId: string, reason?: string) => void;
  onSelectCitation?: (citation: CitationItem) => void;
  onClose: () => void;
}

export function ProposalApprovalModal({
  proposal,
  citations,
  result,
  rejectedReason,
  isBusy,
  busyMode,
  onConfirm,
  onReject,
  onSelectCitation,
  onClose,
}: ProposalApprovalModalProps) {
  useEffect(() => {
    if (!proposal) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        const tag = (event.target as HTMLElement | null)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA') {
          return;
        }
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [proposal, onClose]);

  if (!proposal) {
    return null;
  }

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-ink/40 p-3 backdrop-blur-[1px] sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="approval-modal-heading"
      onClick={onClose}
    >
      <div
        className="animate-ops-reveal max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-rule-strong bg-canvas shadow-2xl ops-scroll"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-rule-strong bg-panel px-4 py-3">
          <div>
            <h2 id="approval-modal-heading" className="text-sm font-semibold text-ink">
              Human Sign-Off Required Before Money Moves
            </h2>
            <p className="mt-0.5 text-xs text-ink-muted">
              The language model cannot supply refund amounts or trigger settlement. Confirming below
              executes the server-computed proposal directly against the payment gateway.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Minimize approval modal to chat timeline"
            className="ops-transition flex h-8 w-8 shrink-0 items-center justify-center border border-transparent text-ink-muted hover:border-rule hover:bg-inset hover:text-ink"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="p-4">
          <ProposalSlipCard
            proposal={proposal}
            citations={citations}
            result={result}
            rejectedReason={rejectedReason}
            isBusy={isBusy}
            busyMode={busyMode}
            inModal
            onConfirm={onConfirm}
            onReject={onReject}
            onSelectCitation={onSelectCitation}
          />
        </div>

        <div className="flex items-center justify-between border-t border-rule bg-panel px-4 py-2.5 text-xs text-ink-muted">
          <span>Fenced to order state v{proposal.order_state_version} and policy hash {shortHash(proposal.policy_hash, 10)}</span>
          <button
            type="button"
            onClick={onClose}
            className="ops-transition rounded-full border border-rule-strong bg-panel px-3.5 py-1.5 font-medium text-ink hover:bg-inset"
          >
            {result || rejectedReason ? 'Done' : 'Minimize to chat'}
          </button>
        </div>
      </div>
    </div>
  );
}
