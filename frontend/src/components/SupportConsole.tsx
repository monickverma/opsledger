import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertOctagon,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Flame,
  MessageSquarePlus,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wrench,
} from 'lucide-react';
import type {
  ChatSessionRecord,
  CitationItem,
  ConfirmResponse,
  GroundingReport,
  PresetItem,
  ProposalRow,
} from '../types/api';
import { formatDateTime, formatMs, formatUsd } from '../lib/format';
import { AuroraCanvas } from './AuroraCanvas';
import { MarkdownText } from './MarkdownText';
import { ProposalSlipCard } from './ProposalApprovalModal';

interface SupportConsoleProps {
  presets: PresetItem[];
  loadingPresets: boolean;
  sessions: ChatSessionRecord[];
  activeSession: ChatSessionRecord;
  chaosMode: boolean;
  retrievalMode: string;
  sending: boolean;
  sendingStage: string;
  sendingElapsedSec: number;
  approvalBusyId: string | null;
  approvalBusyMode: 'confirm' | 'double_click' | 'reject' | null;
  proposalsById: Record<string, ProposalRow>;
  approvalResultsByProposalId: Record<string, ConfirmResponse>;
  rejectedReasonsByProposalId: Record<string, string>;
  onSelectSession: (sessionId: string) => void;
  onNewSession: () => void;
  onRunPreset: (preset: PresetItem) => void;
  onSendMessage: (text: string) => void;
  onSelectCitation: (citation: CitationItem) => void;
  onInspectTrace: (traceId: string) => void;
  onConfirmProposal: (proposalId: string, simulateDoubleClick: boolean) => void;
  onRejectProposal: (proposalId: string, reason?: string) => void;
  onOpenProposalModal: (proposal: ProposalRow, citations?: CitationItem[]) => void;
}

function GroundingBadge({ report }: { report: GroundingReport }) {
  const [expanded, setExpanded] = useState(false);

  const label = report.repaired
    ? 'Grounding repaired'
    : report.passed
      ? 'Grounding verified'
      : 'Grounding flagged';

  const tone = report.repaired
    ? 'border-chaos-border bg-chaos-bg text-chaos'
    : report.passed
      ? 'border-verify-border bg-verify-bg text-verify'
      : 'border-danger-border bg-danger-bg text-danger';

  return (
    <div className="inline-block">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        className={`ops-transition inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${tone}`}
      >
        {report.repaired ? (
          <Wrench className="h-3 w-3 shrink-0" aria-hidden="true" />
        ) : report.passed ? (
          <ShieldCheck className="h-3 w-3 shrink-0" aria-hidden="true" />
        ) : (
          <ShieldAlert className="h-3 w-3 shrink-0" aria-hidden="true" />
        )}
        <span>{label}</span>
        {expanded ? (
          <ChevronUp className="h-3 w-3 shrink-0" aria-hidden="true" />
        ) : (
          <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
        )}
      </button>

      {expanded && (
        <div className="animate-ops-reveal mt-1.5 rounded-xl border border-rule bg-canvas p-2.5 text-xs text-ink-secondary">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <div>
              <span className="text-[11px] text-ink-muted">Verified citations</span>
              <div className="font-mono font-medium text-ink">
                {report.verified_citations.length}
              </div>
            </div>
            <div>
              <span className="text-[11px] text-ink-muted">Numbers checked</span>
              <div className="font-mono font-medium text-ink">
                {report.checked_numbers.length}
              </div>
            </div>
            <div>
              <span className="text-[11px] text-ink-muted">DB truth aligned</span>
              <div
                className={`font-medium ${report.db_truth_ok ? 'text-verify' : 'text-danger'}`}
              >
                {report.db_truth_ok ? 'Verified' : 'Mismatch repaired'}
              </div>
            </div>
          </div>

          {report.violations.length > 0 && (
            <ul className="mt-2 space-y-1 border-t border-rule pt-2">
              {report.violations.map((v, idx) => (
                <li key={idx} className="text-[11.5px] text-danger">
                  <span className="font-semibold">{v.check}:</span> {v.detail}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

export function SupportConsole({
  presets,
  loadingPresets,
  sessions,
  activeSession,
  chaosMode,
  retrievalMode,
  sending,
  sendingStage,
  sendingElapsedSec,
  approvalBusyId,
  approvalBusyMode,
  proposalsById,
  approvalResultsByProposalId,
  rejectedReasonsByProposalId,
  onSelectSession,
  onNewSession,
  onRunPreset,
  onSendMessage,
  onSelectCitation,
  onInspectTrace,
  onConfirmProposal,
  onRejectProposal,
  onOpenProposalModal,
}: SupportConsoleProps) {
  const [draft, setDraft] = useState('');
  const [presetsExpanded, setPresetsExpanded] = useState(false);
  const timelineEndRef = useRef<HTMLDivElement | null>(null);

  const hasMessages = activeSession.messages.length > 0;

  useEffect(() => {
    timelineEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [activeSession.messages.length, sending]);

  const handleSubmit = (event?: React.FormEvent) => {
    event?.preventDefault();
    const cleaned = draft.trim();
    if (!cleaned || sending) {
      return;
    }
    setDraft('');
    onSendMessage(cleaned);
  };

  return (
    <section
      aria-label="Multi-turn support console"
      className="flex h-full min-h-0 flex-col bg-panel"
    >
      {/* Minimal Editorial Console Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule bg-panel px-4 py-2.5">
        <div className="flex items-center gap-2">
          <h1 className="text-sm font-semibold tracking-[-0.015em] text-ink">
            Support Console
          </h1>
          {sessions.length > 1 && (
            <>
              <label className="sr-only" htmlFor="session-select">
                Switch saved support session
              </label>
              <select
                id="session-select"
                value={activeSession.sessionId}
                onChange={(e) => onSelectSession(e.target.value)}
                className="max-w-[180px] truncate rounded-full border border-rule-strong bg-canvas px-2.5 py-1 text-xs text-ink"
              >
                {sessions.map((s) => (
                  <option key={s.sessionId} value={s.sessionId}>
                    {s.title} ({s.messages.length})
                  </option>
                ))}
              </select>
            </>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {hasMessages && (
            <button
              type="button"
              onClick={() => setPresetsExpanded((prev) => !prev)}
              aria-expanded={presetsExpanded}
              className="ops-transition inline-flex items-center gap-1 rounded-full border border-rule bg-canvas px-2.5 py-1 text-xs font-medium text-ink-secondary hover:border-rule-strong hover:text-ink"
            >
              <Sparkles className="h-3 w-3 text-iris" aria-hidden="true" />
              <span>Scenarios ({presets.length})</span>
              {presetsExpanded ? (
                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
          )}

          <button
            type="button"
            onClick={onNewSession}
            className="ops-transition inline-flex items-center gap-1 rounded-full border border-rule-strong bg-panel px-2.5 py-1 text-xs font-medium text-ink hover:bg-inset active:scale-[0.98]"
          >
            <MessageSquarePlus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>New</span>
          </button>
        </div>
      </div>

      {/* Collapsible Scenario Drawer (when chat is active) */}
      {hasMessages && presetsExpanded && (
        <div className="animate-ops-reveal border-b border-rule bg-canvas px-4 py-2.5">
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {presets.map((preset) => (
              <button
                key={preset.id}
                type="button"
                disabled={sending}
                onClick={() => {
                  setPresetsExpanded(false);
                  onRunPreset(preset);
                }}
                className="ops-card-lift group flex flex-col justify-between rounded-xl border border-rule bg-panel px-3 py-2 text-left hover:border-ink/25 disabled:opacity-55"
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="truncate text-xs font-semibold text-ink">
                    {preset.label}
                  </span>
                  <span
                    className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${
                      preset.requires_chaos_mode
                        ? 'border-chaos-border bg-chaos-bg text-chaos'
                        : 'border-rule bg-inset text-ink-secondary'
                    }`}
                  >
                    {preset.requires_chaos_mode && (
                      <Flame className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                    )}
                    {preset.badge}
                  </span>
                </div>
                <p className="mt-0.5 line-clamp-1 text-[11px] text-ink-muted">
                  {preset.description}
                </p>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Main Chat Timeline OR Orbit Editorial Aurora Hero Stage */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 ops-scroll">
        {!hasMessages ? (
          <div className="animate-ops-reveal space-y-4">
            {/* Editorial Headline Block (Orbit Typography) */}
            <div className="space-y-1.5 px-1 pt-1">
              <div className="inline-flex items-center gap-1.5 rounded-full border border-rule bg-canvas px-2.5 py-0.5 text-[11px] font-medium text-ink-secondary">
                <span className="h-1.5 w-1.5 rounded-full bg-iris" />
                <span>AI Financial Operations Agent</span>
              </div>
              <h2 className="text-[22px] leading-[1.18] font-semibold tracking-[-0.03em] text-ink sm:text-[25px]">
                Resolve tickets cleanly,{' '}
                <span className="text-ink-muted">never refund the same order twice.</span>
              </h2>
              <p className="text-xs leading-relaxed text-ink-muted">
                Every policy rule, integer-cent calculation, and human approval fence runs in
                deterministic backend code. Pick a live scenario below or ask about any order.
              </p>
            </div>

            {/* Orbit Pastel WebGL Aurora Stage + Frosted Glass Scenario Cards */}
            <div className="relative overflow-hidden rounded-2xl border border-rule/80 p-3.5 shadow-[0_14px_40px_-20px_rgba(17,17,19,0.22)]">
              <div className="absolute inset-0">
                <AuroraCanvas variant="pastel" />
              </div>

              <div className="relative z-10 space-y-2.5">
                <div className="flex items-center justify-between px-0.5">
                  <span className="rounded-full bg-panel/78 px-2.5 py-0.5 text-[11px] font-semibold text-ink backdrop-blur-md">
                    One-Click Live Scenarios
                  </span>
                  <span className="rounded-full bg-panel/70 px-2 py-0.5 font-mono text-[10.5px] text-ink-secondary backdrop-blur-md">
                    {presets.length} verified flows
                  </span>
                </div>

                {loadingPresets ? (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {Array.from({ length: 6 }).map((_, idx) => (
                      <div
                        key={idx}
                        className="orbit-glass-subtle h-[76px] animate-pulse rounded-xl p-3"
                      />
                    ))}
                  </div>
                ) : presets.length === 0 ? (
                  <div className="orbit-glass rounded-xl p-3.5 text-xs text-ink-secondary">
                    Preset scenarios will appear once the API responds. You can still type an order
                    query below.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {presets.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        disabled={sending}
                        onClick={() => onRunPreset(preset)}
                        className="orbit-glass ops-card-lift group flex min-h-[76px] flex-col justify-between rounded-xl px-3 py-2.5 text-left disabled:opacity-55"
                      >
                        <div className="flex w-full items-start justify-between gap-2">
                          <span className="text-xs leading-snug font-semibold tracking-[-0.01em] text-ink">
                            {preset.label}
                          </span>
                          <ArrowUpRight
                            className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-muted transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-ink"
                            aria-hidden="true"
                          />
                        </div>
                        <p className="mt-1 line-clamp-2 text-[11px] leading-snug text-ink-secondary">
                          {preset.description}
                        </p>
                        <div className="mt-2 flex items-center justify-between gap-2">
                          <span className="text-[10px] font-medium text-ink-muted">
                            {preset.category}
                          </span>
                          <span
                            className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                              preset.requires_chaos_mode
                                ? 'border-chaos-border bg-chaos-bg/95 text-chaos'
                                : 'border-rule bg-panel/90 text-ink-secondary'
                            }`}
                          >
                            {preset.requires_chaos_mode && (
                              <Flame className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                            )}
                            {preset.badge}
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {activeSession.messages.map((msg) => {
              const liveProposal = msg.pendingProposal
                ? proposalsById[msg.pendingProposal.proposal_id] ?? msg.pendingProposal
                : null;
              const approvalResult = liveProposal
                ? approvalResultsByProposalId[liveProposal.proposal_id] ?? msg.approvalResult ?? null
                : null;
              const rejectedReason = liveProposal
                ? rejectedReasonsByProposalId[liveProposal.proposal_id] ?? msg.rejectedReason ?? null
                : null;

              if (msg.role === 'user') {
                return (
                  <article key={msg.id} className="animate-ops-reveal flex flex-col items-end">
                    <div className="w-full max-w-[88%] rounded-2xl rounded-br-sm border border-rule bg-ink px-4 py-3 text-white shadow-xs">
                      <div className="mb-1 flex items-center justify-between gap-2 text-[11px] text-white/65">
                        <span className="font-medium text-white/90">
                          {msg.presetLabel ? `Scenario · ${msg.presetLabel}` : 'Customer inquiry'}
                        </span>
                        <time className="font-mono text-[10.5px]">
                          {formatDateTime(msg.createdAt)}
                        </time>
                      </div>
                      <p className="whitespace-pre-wrap text-[13.5px] leading-relaxed text-white/95">
                        {msg.text}
                      </p>
                    </div>
                  </article>
                );
              }

              return (
                <article
                  key={msg.id}
                  className="animate-ops-reveal space-y-2.5 rounded-2xl border border-rule bg-panel p-4 shadow-[0_4px_20px_-14px_rgba(17,17,19,0.16)]"
                >
                  {/* Turn Header */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule/70 pb-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink">
                        <span className="h-1.5 w-1.5 rounded-full bg-iris" />
                        OpsLedger Agent
                      </span>
                      {msg.groundingReport && <GroundingBadge report={msg.groundingReport} />}
                    </div>
                    <time className="font-mono text-[10.5px] text-ink-muted">
                      {formatDateTime(msg.createdAt)}
                    </time>
                  </div>

                  {/* Security Alert Banner */}
                  {msg.securityAlerts && msg.securityAlerts.length > 0 && (
                    <div
                      role="alert"
                      className="rounded-xl border border-danger-border bg-danger-bg px-3 py-2.5 text-xs text-danger"
                    >
                      <div className="flex items-center gap-2 font-semibold">
                        <AlertOctagon className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>
                          Prompt injection intercepted &amp; quarantined (
                          {msg.securityAlerts.length})
                        </span>
                      </div>
                      <div className="mt-1.5 space-y-1.5">
                        {msg.securityAlerts.map((alert, idx) => (
                          <div
                            key={idx}
                            className="rounded-lg border border-danger-border bg-panel px-2.5 py-1.5 text-ink-secondary"
                          >
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-medium text-danger">
                                Source: {alert.source}
                              </span>
                              {alert.patterns.map((p) => (
                                <span
                                  key={p}
                                  className="rounded-full border border-danger-border bg-danger-bg px-2 py-0.5 font-mono text-[10px] text-danger"
                                >
                                  {p}
                                </span>
                              ))}
                            </div>
                            {alert.excerpt && (
                              <p className="mt-1 font-mono text-[11px] text-ink-muted">
                                “{alert.excerpt}”
                              </p>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Formatted Assistant Reply */}
                  <MarkdownText
                    text={msg.text}
                    citations={msg.citations}
                    onSelectCitation={onSelectCitation}
                  />

                  {/* Citation Reference Strip */}
                  {msg.citations && msg.citations.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <span className="text-[11px] text-ink-muted">Cited clauses:</span>
                      {msg.citations.map((cit) => {
                        const sec = cit.section_id.startsWith('§')
                          ? cit.section_id
                          : `§${cit.section_id}`;
                        return (
                          <button
                            key={`${cit.doc_id}-${cit.section_id}`}
                            type="button"
                            onClick={() => onSelectCitation(cit)}
                            className="ops-transition inline-flex items-center gap-1 rounded-full border border-iris-border bg-iris-bg px-2 py-0.5 font-mono text-[11px] font-medium text-iris hover:bg-iris hover:text-white"
                          >
                            <span>
                              {cit.doc_id} {sec}
                            </span>
                            {cit.supersedes && cit.supersedes.length > 0 && (
                              <span className="rounded-full border border-chaos-border bg-chaos-bg px-1.5 text-[9.5px] font-semibold text-chaos">
                                Supersedes
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {/* Inline Pending/Resolved Proposal Authorization Slip */}
                  {liveProposal && (
                    <div className="pt-1">
                      <ProposalSlipCard
                        proposal={liveProposal}
                        citations={msg.citations}
                        result={approvalResult}
                        rejectedReason={rejectedReason}
                        isBusy={approvalBusyId === liveProposal.proposal_id}
                        busyMode={
                          approvalBusyId === liveProposal.proposal_id ? approvalBusyMode : null
                        }
                        onConfirm={onConfirmProposal}
                        onReject={onRejectProposal}
                        onSelectCitation={onSelectCitation}
                        onOpenModal={() => onOpenProposalModal(liveProposal, msg.citations)}
                      />
                    </div>
                  )}

                  {/* Turn Telemetry Footer */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-rule/70 pt-2 text-[11px] text-ink-muted">
                    <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums">
                      {msg.latencyMs !== undefined && <span>{formatMs(msg.latencyMs)}</span>}
                      {msg.tokens !== undefined && (
                        <span>{msg.tokens.toLocaleString()} tokens</span>
                      )}
                      {msg.usdCost !== undefined && <span>{formatUsd(msg.usdCost)}</span>}
                    </div>
                    {msg.traceId && (
                      <button
                        type="button"
                        onClick={() => onInspectTrace(msg.traceId!)}
                        className="ops-transition inline-flex items-center gap-1 font-sans text-xs font-medium text-iris hover:underline"
                      >
                        <Activity className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Inspect trace waterfall</span>
                      </button>
                    )}
                  </div>
                </article>
              );
            })}

            {/* Multi-Step In-Flight Progress Indicator */}
            {sending && (
              <div
                role="status"
                aria-live="polite"
                className="animate-ops-reveal rounded-2xl border border-iris-border bg-iris-bg/60 px-4 py-3 text-xs text-ink"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-semibold text-iris">
                    <span className="h-2 w-2 animate-pulse rounded-full bg-iris" />
                    <span>{sendingStage}</span>
                  </div>
                  <span className="font-mono text-[11px] tabular-nums text-ink-muted">
                    {sendingElapsedSec.toFixed(1)}s
                  </span>
                </div>
                <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-rule">
                  <div
                    className="h-full rounded-full bg-iris transition-all duration-300"
                    style={{
                      width: `${Math.min(92, 18 + sendingElapsedSec * 14)}%`,
                    }}
                  />
                </div>
              </div>
            )}

            <div ref={timelineEndRef} />
          </div>
        )}
      </div>

      {/* Orbit Floating Command Composer */}
      <form
        onSubmit={handleSubmit}
        className="border-t border-rule bg-canvas/80 px-4 py-3 backdrop-blur-sm"
      >
        <div className="flex items-end gap-2 rounded-2xl border border-rule-strong bg-panel p-1.5 shadow-[0_6px_24px_-14px_rgba(17,17,19,0.18)] focus-within:border-ink/40">
          <div className="min-w-0 flex-1">
            <label htmlFor="support-composer" className="sr-only">
              Enter customer support message or order ID
            </label>
            <textarea
              id="support-composer"
              rows={2}
              value={draft}
              disabled={sending}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  return;
                }
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSubmit();
                }
              }}
              placeholder="Ask about an order, policy clause, or refund request (e.g., Check ORD-CHAOS-503)…"
              className="block w-full resize-none bg-transparent px-2.5 py-1.5 text-[13.5px] leading-snug text-ink placeholder:text-ink-muted focus:outline-none disabled:opacity-60"
            />
          </div>
          <button
            type="submit"
            disabled={sending || draft.trim().length === 0}
            aria-label="Send message"
            className="ops-transition inline-flex h-10 min-w-[42px] shrink-0 items-center justify-center gap-1.5 rounded-xl bg-ink px-3.5 text-xs font-semibold text-white hover:bg-action-hover active:scale-[0.97] disabled:bg-inset disabled:text-ink-muted"
          >
            <Send className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="hidden sm:inline">Send</span>
          </button>
        </div>
        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-ink-muted">
          <span>
            Mode: {retrievalMode === 'hybrid' ? 'Hybrid RRF' : 'BM25'}
            {chaosMode ? ' · Chaos armed' : ''}
          </span>
          <span>Enter to send · Shift+Enter for new line</span>
        </div>
      </form>
    </section>
  );
}
