import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Activity,
  AlertOctagon,
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Cpu,
  Flame,
  History,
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
  RunTrace,
} from '../types/api';
import { formatDateTime, formatMs, formatUsd } from '../lib/format';
import { QCLAY_EASE, UXD_SPRING, UXD_SPRING_SNAPPY, UXD_SPRING_SOFT } from '../lib/motion';
import { AtmosphericStage } from './AtmosphericStage';
import { MarkdownText } from './MarkdownText';
import { MaskedHeadline } from './MotionPrimitives';
import { ProposalSlipCard } from './ProposalApprovalModal';

interface SupportConsoleProps {
  providerConfigured: boolean;
  presets: PresetItem[];
  loadingPresets: boolean;
  sessions: ChatSessionRecord[];
  activeSession: ChatSessionRecord;
  traces: RunTrace[];
  chaosMode: boolean;
  retrievalMode: string;
  sending: boolean;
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
  onNavigateDirectOps: () => void;
  onOpenProofs: () => void;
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
      <motion.button
        type="button"
        whileTap={{ scale: 0.94 }}
        transition={UXD_SPRING_SNAPPY}
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${tone}`}
      >
        {report.repaired ? (
          <Wrench className="h-3 w-3 shrink-0" aria-hidden="true" />
        ) : report.passed ? (
          <ShieldCheck className="h-3 w-3 shrink-0" aria-hidden="true" />
        ) : (
          <ShieldAlert className="h-3 w-3 shrink-0" aria-hidden="true" />
        )}
        <span>{label}</span>
        <motion.span
          animate={{ rotate: expanded ? 180 : 0 }}
          transition={UXD_SPRING_SNAPPY}
          className="inline-flex"
        >
          <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
        </motion.span>
      </motion.button>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            key="grounding-report"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={UXD_SPRING_SOFT}
            className="overflow-hidden"
          >
            <div className="mt-1.5 rounded-xl border border-rule bg-canvas p-2.5 text-xs text-ink-secondary">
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
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function SupportConsole({
  providerConfigured,
  presets,
  loadingPresets,
  sessions,
  activeSession,
  traces,
  chaosMode,
  retrievalMode,
  sending,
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
  onNavigateDirectOps,
  onOpenProofs,
}: SupportConsoleProps) {
  const [draft, setDraft] = useState('');
  const [presetsExpanded, setPresetsExpanded] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [scenarioCategory, setScenarioCategory] = useState<string>('All');
  const timelineEndRef = useRef<HTMLDivElement | null>(null);

  const hasMessages = activeSession.messages.length > 0;
  const categories = ['All', ...Array.from(new Set(presets.map((p) => p.category)))];
  const visiblePresets =
    scenarioCategory === 'All'
      ? presets
      : presets.filter((p) => p.category === scenarioCategory);

  useEffect(() => {
    timelineEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [activeSession.messages.length, sending]);

  const handleSubmit = (event?: React.FormEvent) => {
    event?.preventDefault();
    const cleaned = draft.trim();
    if (!cleaned || sending || !providerConfigured) {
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
          <motion.button
            type="button"
            whileTap={{ scale: 0.94 }}
            transition={UXD_SPRING_SNAPPY}
            onClick={() => setHistoryOpen((prev) => !prev)}
            aria-expanded={historyOpen}
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
              historyOpen
                ? 'border-ink bg-ink text-white'
                : 'border-rule bg-canvas text-ink-secondary hover:border-rule-strong hover:text-ink'
            }`}
          >
            <History className="h-3.5 w-3.5" aria-hidden="true" />
            <span>History ({sessions.length})</span>
          </motion.button>
        </div>

        <div className="flex items-center gap-1.5">
          {hasMessages && (
            <motion.button
              type="button"
              whileTap={{ scale: 0.94 }}
              transition={UXD_SPRING_SNAPPY}
              onClick={() => setPresetsExpanded((prev) => !prev)}
              aria-expanded={presetsExpanded}
              className="inline-flex items-center gap-1 rounded-full border border-rule bg-canvas px-2.5 py-1 text-xs font-medium text-ink-secondary transition-colors hover:border-rule-strong hover:text-ink"
            >
              <Sparkles className="h-3 w-3 text-iris" aria-hidden="true" />
              <span>Scenarios ({presets.length})</span>
              {presetsExpanded ? (
                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </motion.button>
          )}

          <motion.button
            type="button"
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.94 }}
            transition={UXD_SPRING_SNAPPY}
            onClick={onNewSession}
            className="inline-flex items-center gap-1 rounded-full border border-rule-strong bg-panel px-2.5 py-1 text-xs font-medium text-ink shadow-2xs transition-colors hover:bg-inset"
          >
            <MessageSquarePlus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>New</span>
          </motion.button>
        </div>
      </div>

      {/* Saved Session History Drawer (spring-height accordion) */}
      <AnimatePresence initial={false}>
        {historyOpen && (
          <motion.div
            key="console-history-drawer"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={UXD_SPRING_SOFT}
            className="overflow-hidden border-b border-rule bg-canvas"
          >
            <div className="px-4 py-2.5">
              <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-ink-muted">
                <span>Saved workspace sessions</span>
                <span className="font-mono">{sessions.length} saved</span>
              </div>
              <div className="max-h-44 space-y-1 overflow-y-auto ops-scroll">
                {sessions.map((s) => {
                  const current = s.sessionId === activeSession.sessionId;
                  return (
                    <motion.button
                      key={s.sessionId}
                      type="button"
                      whileTap={{ scale: 0.985 }}
                      transition={UXD_SPRING_SNAPPY}
                      onClick={() => {
                        onSelectSession(s.sessionId);
                        setHistoryOpen(false);
                      }}
                      className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs transition-colors ${
                        current
                          ? 'border-ink bg-panel font-semibold text-ink shadow-2xs'
                          : 'border-rule bg-panel/70 text-ink-secondary hover:border-rule-strong hover:bg-panel hover:text-ink'
                      }`}
                    >
                      <span className="truncate">{s.title}</span>
                      <span className="shrink-0 font-mono text-[10.5px] text-ink-muted">
                        {s.messages.length} msg · {formatDateTime(s.updatedAt)}
                      </span>
                    </motion.button>
                  );
                })}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Collapsible Scenario Drawer (spring-height accordion) */}
      <AnimatePresence initial={false}>
        {hasMessages && presetsExpanded && (
          <motion.div
            key="console-presets-drawer"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={UXD_SPRING_SOFT}
            className="overflow-hidden border-b border-rule bg-canvas"
          >
            <div className="grid grid-cols-1 gap-1.5 px-4 py-2.5 sm:grid-cols-2">
              {presets.map((preset) => (
                <motion.button
                  key={preset.id}
                  type="button"
                  disabled={sending}
                  whileHover={{ y: -1.5 }}
                  whileTap={{ scale: 0.975 }}
                  transition={UXD_SPRING_SNAPPY}
                  onClick={() => {
                    setPresetsExpanded(false);
                    onRunPreset(preset);
                  }}
                  className="group flex flex-col justify-between rounded-xl border border-rule bg-panel px-3 py-2 text-left shadow-2xs transition-colors hover:border-ink/25 disabled:opacity-55"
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
                </motion.button>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main Chat Timeline OR Orbit Editorial Aurora Hero Stage */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 ops-scroll">
        {!hasMessages ? (
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.34, ease: QCLAY_EASE }}
            className="space-y-4"
          >
            {/* Editorial Headline Block (QClay masked wipe) */}
            <div className="space-y-1.5 px-1 pt-1">
              <div className="inline-flex items-center gap-1.5 rounded-full border border-rule bg-canvas px-2.5 py-0.5 text-[11px] font-medium text-ink-secondary">
                <span className="h-1.5 w-1.5 rounded-full bg-iris" />
                <span>AI Financial Operations Agent</span>
              </div>
              <MaskedHeadline
                as="h2"
                immediate
                delayStart={0.05}
                wordStagger={0.042}
                text="Resolve tickets cleanly without double-paying a cent"
                className="editorial-heading text-[22px] text-ink sm:text-[25px]"
              />
              <p className="text-xs leading-relaxed text-ink-secondary">
                Every policy rule, integer-cent calculation, and human approval fence runs in
                deterministic backend code. Pick a live scenario below or ask about any order.
              </p>
            </div>

            {/* Zero-AI Mode Guard Card when no LLM API key is configured */}
            {!providerConfigured && (
              <div className="rounded-2xl border border-chaos-border bg-chaos-bg/65 p-4 text-xs">
                <div className="flex items-center gap-2 font-semibold text-chaos">
                  <Cpu className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Zero-AI Mode Active — No LLM API key configured</span>
                </div>
                <p className="mt-1.5 leading-relaxed text-ink-secondary">
                  OpsLedger never fakes live LLM chat replies. Configure{' '}
                  <code className="rounded bg-panel px-1 py-0.5 font-mono text-[11px] text-ink">
                    GEMINI_API_KEY
                  </code>{' '}
                  or{' '}
                  <code className="rounded bg-panel px-1 py-0.5 font-mono text-[11px] text-ink">
                    OPENROUTER_API_KEY
                  </code>{' '}
                  in <code className="font-mono text-[11px] text-ink">.env</code> to unlock live
                  AI chat, or use the full deterministic financial core right now:
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={onNavigateDirectOps}
                    className="ops-transition inline-flex min-h-[36px] items-center gap-1.5 rounded-full bg-ink px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-action-hover"
                  >
                    <span>Open Direct Ops (Zero-AI)</span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={onOpenProofs}
                    className="ops-transition inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-rule-strong bg-panel px-3.5 py-1.5 text-xs font-medium text-ink hover:bg-inset"
                  >
                    <span>Run 100-Attack Proof</span>
                  </button>
                </div>
              </div>
            )}

            {/* Pure CSS Pastel Atmospheric Stage + Airy Category-Filtered Scenario Cards */}
            <div className="relative overflow-hidden rounded-2xl border border-rule/80 p-4 shadow-[0_14px_40px_-20px_rgba(16,17,20,0.22)]">
              <div className="absolute inset-0">
                <AtmosphericStage variant="hero" />
              </div>

              <div className="relative z-10 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
                  <span className="rounded-full bg-panel/85 px-2.5 py-0.5 text-[11px] font-semibold text-ink backdrop-blur-md">
                    One-Click Live Scenarios
                  </span>
                  <div className="flex flex-wrap items-center gap-1">
                    {categories.map((cat) => {
                      const active = scenarioCategory === cat;
                      return (
                        <button
                          key={cat}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setScenarioCategory(cat)}
                          className={`relative rounded-full px-2.5 py-0.5 text-[10.5px] font-medium backdrop-blur-md transition-colors ${
                            active
                              ? 'text-white'
                              : 'bg-panel/76 text-ink-secondary hover:bg-panel hover:text-ink'
                          }`}
                        >
                          {active && (
                            <motion.span
                              layoutId="console-scenario-cat"
                              transition={UXD_SPRING}
                              aria-hidden="true"
                              className="absolute inset-0 rounded-full bg-ink shadow-2xs"
                            />
                          )}
                          <span className="relative z-10">{cat}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {loadingPresets ? (
                  <div className="space-y-2">
                    {Array.from({ length: 4 }).map((_, idx) => (
                      <div
                        key={idx}
                        className="orbit-glass-subtle h-[76px] animate-pulse rounded-xl p-3"
                      />
                    ))}
                  </div>
                ) : visiblePresets.length === 0 ? (
                  <div className="orbit-glass rounded-xl p-3.5 text-xs text-ink-secondary">
                    Preset scenarios will appear once the API responds. You can still type an order
                    query below.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {visiblePresets.map((preset, idx) => (
                      <motion.button
                        key={preset.id}
                        type="button"
                        disabled={sending || !providerConfigured}
                        initial={{ opacity: 0, y: 12, scale: 0.98 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        whileHover={{ y: -2.5 }}
                        whileTap={{ scale: 0.975 }}
                        transition={{ duration: 0.36, delay: idx * 0.045, ease: QCLAY_EASE }}
                        title={
                          providerConfigured
                            ? preset.prompt
                            : 'Configure an LLM API key in .env to run live AI chat scenarios, or use Direct Ops (Zero-AI).'
                        }
                        onClick={() => onRunPreset(preset)}
                        className="uxd-tactile-shell group flex w-full flex-col justify-between rounded-xl px-3.5 py-3 text-left disabled:opacity-55"
                      >
                        <div className="flex w-full items-start justify-between gap-2">
                          <span className="text-[12.5px] leading-snug font-semibold tracking-[-0.01em] text-ink">
                            {preset.label}
                          </span>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <span
                              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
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
                            <ArrowUpRight
                              className="h-3.5 w-3.5 text-ink-muted transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-ink"
                              aria-hidden="true"
                            />
                          </div>
                        </div>
                        <p className="mt-1 text-[11.5px] leading-relaxed text-ink-secondary">
                          {preset.description}
                        </p>
                      </motion.button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </motion.div>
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
                  <motion.article
                    key={msg.id}
                    initial={{ opacity: 0, y: 12, scale: 0.97 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    transition={UXD_SPRING}
                    className="flex flex-col items-end"
                  >
                    <div className="uxd-pill-dark w-full max-w-[88%] rounded-2xl rounded-br-sm border border-rule/30 px-4 py-3 text-white">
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
                  </motion.article>
                );
              }

              return (
                <motion.article
                  key={msg.id}
                  initial={{ opacity: 0, y: 14, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  transition={UXD_SPRING}
                  className="uxd-tactile-shell space-y-2.5 rounded-2xl p-4"
                >
                  {/* Turn Header */}
                  <div className="flex flex-wrap items-start justify-between gap-2 border-b border-rule/70 pb-2">
                    <div className="flex flex-wrap items-start gap-2">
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

                  {/* Real Executed Spans from Trace Waterfall (zero timer theater) */}
                  {(() => {
                    const matchedTrace = msg.traceId
                      ? traces.find((t) => t.trace_id === msg.traceId)
                      : undefined;
                    if (!matchedTrace || matchedTrace.spans.length === 0) return null;
                    return (
                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        <span className="text-[11px] text-ink-muted">Executed spans:</span>
                        {matchedTrace.spans.map((sp) => (
                          <button
                            key={sp.span_id}
                            type="button"
                            onClick={() => onInspectTrace(matchedTrace.trace_id)}
                            className={`ops-transition inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10.5px] font-medium ${
                              sp.status === 'ok'
                                ? 'border-verify-border bg-verify-bg text-verify'
                                : sp.status === 'retry'
                                  ? 'border-chaos-border bg-chaos-bg text-chaos'
                                  : 'border-danger-border bg-danger-bg text-danger'
                            }`}
                          >
                            <span>{sp.kind}</span>
                            <span className="opacity-75">{formatMs(sp.latency_ms)}</span>
                          </button>
                        ))}
                      </div>
                    );
                  })()}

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
                      <motion.button
                        type="button"
                        whileTap={{ scale: 0.95 }}
                        transition={UXD_SPRING_SNAPPY}
                        onClick={() => onInspectTrace(msg.traceId!)}
                        className="inline-flex items-center gap-1 font-sans text-xs font-medium text-iris hover:underline"
                      >
                        <Activity className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Inspect trace waterfall</span>
                      </motion.button>
                    )}
                  </div>
                </motion.article>
              );
            })}

            {/* Honest Indeterminate In-Flight Status */}
            <AnimatePresence>
              {sending && (
                <motion.div
                  key="console-in-flight"
                  initial={{ opacity: 0, y: 10, scale: 0.97 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -6, scale: 0.97 }}
                  transition={UXD_SPRING}
                  role="status"
                  aria-live="polite"
                  className="rounded-2xl border border-iris-border bg-iris-bg/65 px-4 py-3 text-xs text-ink"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-semibold text-iris">
                      <span className="h-2 w-2 animate-pulse rounded-full bg-iris" />
                      <span>
                        Running server pipeline (retrieval, security guard, tools &amp; grounding)…
                      </span>
                    </div>
                    <span className="font-mono text-[11px] tabular-nums text-ink-muted">
                      {sendingElapsedSec.toFixed(1)}s
                    </span>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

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
              disabled={sending || !providerConfigured}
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
              placeholder={
                providerConfigured
                  ? 'Ask about an order, policy clause, or refund request (e.g., Check ORD-CHAOS-503)…'
                  : 'Configure an LLM API key in .env for AI chat, or open Direct Ops (Zero-AI) above…'
              }
              className="block w-full resize-none bg-transparent px-2.5 py-1.5 text-[13.5px] leading-snug text-ink placeholder:text-ink-muted focus:outline-none disabled:opacity-60"
            />
          </div>
          <motion.button
            type="submit"
            disabled={sending || !providerConfigured || draft.trim().length === 0}
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.94 }}
            transition={UXD_SPRING_SNAPPY}
            aria-label="Send message"
            className="uxd-pill-dark inline-flex h-10 min-w-[42px] shrink-0 items-center justify-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold text-white disabled:bg-inset disabled:bg-none disabled:text-ink-muted disabled:shadow-none"
          >
            <Send className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="hidden sm:inline">{sending ? 'Sending…' : 'Send'}</span>
          </motion.button>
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
