import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Activity,
  AlertOctagon,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  Cpu,
  GitCommitHorizontal,
  RefreshCw,
  ShieldCheck,
  Wrench,
  XCircle,
} from 'lucide-react';
import type { RunTrace, TraceSpan, TraceSpanKind } from '../types/api';
import { formatDateTime, formatMs, formatUsd } from '../lib/format';
import { QCLAY_EASE, UXD_SPRING, UXD_SPRING_SNAPPY, UXD_SPRING_SOFT } from '../lib/motion';

interface TraceWaterfallPanelProps {
  traces: RunTrace[];
  selectedTraceId: string | null;
  providerConfigured: boolean;
  onSelectTrace: (traceId: string) => void;
  onRunSampleScenario?: () => void;
  onOpenDirectOps?: () => void;
}

function spanKindStyle(kind: TraceSpanKind) {
  switch (kind) {
    case 'retrieval':
      return {
        label: 'Retrieval',
        bar: 'bg-action',
        badge: 'border-action-border bg-action-bg text-action',
        icon: BookOpen,
      };
    case 'security':
      return {
        label: 'Security',
        bar: 'bg-danger',
        badge: 'border-danger-border bg-danger-bg text-danger',
        icon: AlertOctagon,
      };
    case 'llm':
      return {
        label: 'LLM',
        bar: 'bg-ink',
        badge: 'border-rule-strong bg-inset text-ink',
        icon: Cpu,
      };
    case 'tool':
      return {
        label: 'Tool',
        bar: 'bg-verify',
        badge: 'border-verify-border bg-verify-bg text-verify',
        icon: Wrench,
      };
    case 'grounding':
      return {
        label: 'Grounding',
        bar: 'bg-verify',
        badge: 'border-verify-border bg-verify-bg text-verify',
        icon: ShieldCheck,
      };
    case 'saga':
    default:
      return {
        label: 'Saga',
        bar: 'bg-chaos',
        badge: 'border-chaos-border bg-chaos-bg text-chaos',
        icon: RefreshCw,
      };
  }
}

function spanStatusBadge(status: TraceSpan['status']) {
  switch (status) {
    case 'ok':
      return 'border-verify-border bg-verify-bg text-verify';
    case 'retry':
      return 'border-chaos-border bg-chaos-bg text-chaos';
    case 'blocked':
    case 'error':
      return 'border-danger-border bg-danger-bg text-danger';
  }
}

interface ParsedChunkRow {
  docId: string;
  sectionId: string;
  title: string;
  bm25Score: number | null;
  denseScore: number | null;
  rrfScore: number | null;
  effectiveDate: string;
  supersedes: string[];
}

function extractRetrievalChunks(details: Record<string, unknown>): ParsedChunkRow[] {
  const candidates =
    details.chunks ?? details.results ?? details.retrieved ?? details.hits ?? details.documents;
  if (!Array.isArray(candidates)) {
    return [];
  }
  return candidates
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map((item) => {
      const numOrNull = (val: unknown) =>
        typeof val === 'number' && !Number.isNaN(val) ? val : null;
      const supRaw = item.supersedes;
      const supersedes = Array.isArray(supRaw)
        ? supRaw.map(String)
        : typeof supRaw === 'string' && supRaw
          ? [supRaw]
          : [];
      return {
        docId: String(item.doc_id ?? item.doc ?? item.id ?? '—'),
        sectionId: String(item.section_id ?? item.section ?? ''),
        title: String(item.title ?? ''),
        bm25Score: numOrNull(item.bm25_score ?? item.bm25),
        denseScore: numOrNull(item.dense_score ?? item.dense ?? item.vector_score),
        rrfScore: numOrNull(item.rrf_score ?? item.rrf ?? item.score ?? item.final_score),
        effectiveDate: String(item.effective_date ?? ''),
        supersedes,
      };
    });
}

function SpanDetailsView({ span }: { span: TraceSpan }) {
  const d = span.details ?? {};

  if (span.kind === 'retrieval') {
    const chunks = extractRetrievalChunks(d);
    const mode = typeof d.mode === 'string' ? d.mode : typeof d.retrieval_mode === 'string' ? d.retrieval_mode : null;
    const query = typeof d.query === 'string' ? d.query : null;

    return (
      <div className="space-y-2.5">
        {(mode || query) && (
          <div className="flex flex-wrap items-center gap-3 text-xs text-ink-secondary">
            {mode && (
              <span>
                Strategy:{' '}
                <strong className="font-mono font-semibold text-ink">{mode}</strong>
              </span>
            )}
            {query && (
              <span className="truncate">
                Query: <code className="border border-rule bg-panel px-1.5 py-0.5 font-mono text-[11px]">{query}</code>
              </span>
            )}
          </div>
        )}

        {chunks.length > 0 ? (
          <div className="overflow-x-auto border border-rule bg-panel ops-scroll">
            <table className="w-full min-w-[540px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-rule bg-inset/70 text-[11px] font-semibold text-ink-secondary">
                  <th className="px-2.5 py-1.5">Clause</th>
                  <th className="px-2.5 py-1.5 text-right">BM25</th>
                  <th className="px-2.5 py-1.5 text-right">Dense</th>
                  <th className="px-2.5 py-1.5 text-right">RRF / Final</th>
                  <th className="px-2.5 py-1.5">Effective &amp; Precedence</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-rule/70">
                {chunks.map((c, idx) => (
                  <tr key={`${c.docId}-${c.sectionId}-${idx}`}>
                    <td className="px-2.5 py-1.5">
                      <div className="font-mono text-[11.5px] font-medium text-action">
                        {c.docId} {c.sectionId}
                      </div>
                      {c.title && <div className="text-[11px] text-ink-muted">{c.title}</div>}
                    </td>
                    <td className="px-2.5 py-1.5 text-right font-mono text-[11px] tabular-nums text-ink-secondary">
                      {c.bm25Score !== null ? c.bm25Score.toFixed(3) : '—'}
                    </td>
                    <td className="px-2.5 py-1.5 text-right font-mono text-[11px] tabular-nums text-ink-secondary">
                      {c.denseScore !== null ? c.denseScore.toFixed(3) : '—'}
                    </td>
                    <td className="px-2.5 py-1.5 text-right font-mono text-[11px] font-semibold tabular-nums text-ink">
                      {c.rrfScore !== null ? c.rrfScore.toFixed(4) : '—'}
                    </td>
                    <td className="px-2.5 py-1.5">
                      <div className="flex flex-wrap items-center gap-1">
                        {c.effectiveDate && (
                          <span className="font-mono text-[10.5px] text-ink-muted">
                            {c.effectiveDate}
                          </span>
                        )}
                        {c.supersedes.length > 0 && (
                          <span className="inline-flex items-center gap-1 border border-chaos-border bg-chaos-bg px-1.5 py-0.5 font-mono text-[10px] font-semibold text-chaos">
                            <GitCommitHorizontal className="h-2.5 w-2.5" aria-hidden="true" />
                            SUPERSEDES {c.supersedes.join(', ')}
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <pre className="overflow-x-auto border border-rule bg-panel p-2.5 font-mono text-[11px] text-ink-secondary ops-scroll">
            {JSON.stringify(d, null, 2)}
          </pre>
        )}
      </div>
    );
  }

  if (span.kind === 'grounding') {
    const violations = Array.isArray(d.violations)
      ? (d.violations as Array<{ check?: string; detail?: string }>)
      : [];
    const verifiedCitations = Array.isArray(d.verified_citations)
      ? (d.verified_citations as string[])
      : [];
    const checkedNumbers = Array.isArray(d.checked_numbers)
      ? (d.checked_numbers as string[])
      : [];
    const dbTruthOk = typeof d.db_truth_ok === 'boolean' ? d.db_truth_ok : true;
    const passed = typeof d.passed === 'boolean' ? d.passed : span.status === 'ok';
    const repaired = Boolean(d.repaired);

    const hasViolation = (keyword: string) =>
      violations.some((v) => (v.check ?? '').toLowerCase().includes(keyword));

    const matrix = [
      {
        name: 'Citation verification',
        ok: !hasViolation('citation'),
        detail: `${verifiedCitations.length} verified clause citation(s)`,
      },
      {
        name: 'Numeric fidelity',
        ok: !hasViolation('number') && !hasViolation('numeric') && !hasViolation('amount'),
        detail: `${checkedNumbers.length} monetary/day figure(s) verified`,
      },
      {
        name: 'Database truth check',
        ok: dbTruthOk && !hasViolation('db') && !hasViolation('false_success'),
        detail: dbTruthOk ? 'Matches SQLite state' : 'False-success / DB mismatch caught',
      },
      {
        name: 'Gate disposition',
        ok: passed,
        detail: repaired
          ? 'Auto-repaired deterministically'
          : passed
            ? 'Passed without intervention'
            : 'Violations flagged',
      },
    ];

    return (
      <div className="space-y-2.5">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {matrix.map((item) => (
            <div
              key={item.name}
              className={`flex items-start gap-2 border px-2.5 py-2 text-xs ${
                item.ok
                  ? 'border-verify-border bg-verify-bg/50'
                  : 'border-danger-border bg-danger-bg/60'
              }`}
            >
              {item.ok ? (
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-verify" aria-hidden="true" />
              ) : (
                <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger" aria-hidden="true" />
              )}
              <div>
                <div className="font-semibold text-ink">{item.name}</div>
                <div className="text-[11px] text-ink-secondary">{item.detail}</div>
              </div>
            </div>
          ))}
        </div>

        {violations.length > 0 && (
          <div className="border border-danger-border bg-panel p-2.5 text-xs">
            <div className="mb-1 font-semibold text-danger">Detected grounding violations</div>
            <ul className="space-y-1">
              {violations.map((v, idx) => (
                <li key={idx} className="text-[11.5px] text-ink-secondary">
                  <span className="font-mono font-semibold text-danger">{v.check}:</span> {v.detail}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    );
  }

  if (span.kind === 'tool' || span.kind === 'saga') {
    const args = d.args ?? d.arguments ?? d.input;
    const result = d.result ?? d.output ?? d.response;
    const attempts = Array.isArray(d.attempts)
      ? (d.attempts as Array<{
          attempt?: number;
          status_code?: number;
          outcome?: string;
          backoff_ms?: number;
        }>)
      : [];

    return (
      <div className="space-y-2.5">
        {attempts.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-medium text-ink-muted">Retry telemetry:</span>
            {attempts.map((a, idx) => (
              <span
                key={idx}
                className={`inline-flex items-center gap-1 border px-2 py-0.5 font-mono text-[11px] ${
                  a.status_code === 200
                    ? 'border-verify-border bg-verify-bg text-verify'
                    : 'border-chaos-border bg-chaos-bg text-chaos'
                }`}
              >
                #{a.attempt ?? idx + 1} HTTP {a.status_code ?? '?'} {a.outcome ?? ''}
                {a.backoff_ms ? ` (+${formatMs(a.backoff_ms)})` : ''}
              </span>
            ))}
          </div>
        )}

        {args !== undefined || result !== undefined ? (
          <div className="grid grid-cols-1 gap-2 lg:grid-cols-2">
            {args !== undefined && (
              <div>
                <div className="mb-1 text-[11px] font-semibold text-ink-muted">Arguments</div>
                <pre className="max-h-56 overflow-auto border border-rule bg-panel p-2.5 font-mono text-[11px] text-ink ops-scroll">
                  {JSON.stringify(args, null, 2)}
                </pre>
              </div>
            )}
            {result !== undefined && (
              <div>
                <div className="mb-1 text-[11px] font-semibold text-ink-muted">Result</div>
                <pre className="max-h-56 overflow-auto border border-rule bg-panel p-2.5 font-mono text-[11px] text-ink ops-scroll">
                  {JSON.stringify(result, null, 2)}
                </pre>
              </div>
            )}
          </div>
        ) : (
          <pre className="max-h-60 overflow-auto border border-rule bg-panel p-2.5 font-mono text-[11px] text-ink-secondary ops-scroll">
            {JSON.stringify(d, null, 2)}
          </pre>
        )}
      </div>
    );
  }

  if (span.kind === 'security') {
    const alerts = Array.isArray(d.alerts)
      ? (d.alerts as Array<{ source?: string; patterns?: string[]; excerpt?: string }>)
      : [];
    const patterns = Array.isArray(d.patterns) ? (d.patterns as string[]) : [];
    const flagged = Boolean(d.injection_detected ?? d.flagged ?? alerts.length > 0 ?? patterns.length > 0);
    return (
      <div className="space-y-2">
        <div
          className={`inline-flex items-center gap-1.5 border px-2.5 py-1 text-xs font-medium ${
            flagged
              ? 'border-danger-border bg-danger-bg text-danger'
              : 'border-verify-border bg-verify-bg text-verify'
          }`}
        >
          {flagged ? 'Indirect prompt injection detected & quarantined' : 'No injection patterns detected'}
        </div>
        {alerts.length > 0 && (
          <div className="space-y-1.5">
            {alerts.map((a, idx) => (
              <div key={idx} className="border border-danger-border bg-panel p-2 text-xs">
                <div className="font-semibold text-danger">
                  Source: {a.source ?? 'untrusted_data'}
                </div>
                {a.patterns && a.patterns.length > 0 && (
                  <div className="mt-1 flex flex-wrap gap-1">
                    {a.patterns.map((p) => (
                      <span
                        key={p}
                        className="border border-danger-border bg-danger-bg px-1.5 py-0.5 font-mono text-[10px] text-danger"
                      >
                        {p}
                      </span>
                    ))}
                  </div>
                )}
                {a.excerpt && (
                  <div className="mt-1 font-mono text-[11px] text-ink-muted">“{a.excerpt}”</div>
                )}
              </div>
            ))}
          </div>
        )}
        <pre className="max-h-48 overflow-auto border border-rule bg-panel p-2.5 font-mono text-[11px] text-ink-secondary ops-scroll">
          {JSON.stringify(d, null, 2)}
        </pre>
      </div>
    );
  }

  if (span.kind === 'llm') {
    const promptTok = typeof d.prompt_tokens === 'number' ? d.prompt_tokens : null;
    const completionTok = typeof d.completion_tokens === 'number' ? d.completion_tokens : null;
    const usdCost = typeof d.usd_cost === 'number' ? d.usd_cost : null;
    const modelName = typeof d.model === 'string' ? d.model : null;
    const hasMetrics = promptTok !== null || completionTok !== null || usdCost !== null || modelName !== null;

    return (
      <div className="space-y-2">
        {hasMetrics && (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {modelName && (
              <div className="border border-rule bg-panel px-2.5 py-1.5">
                <div className="text-[10.5px] text-ink-muted">Model</div>
                <div className="truncate font-mono text-xs font-medium text-ink">{modelName}</div>
              </div>
            )}
            {promptTok !== null && (
              <div className="border border-rule bg-panel px-2.5 py-1.5">
                <div className="text-[10.5px] text-ink-muted">Prompt tokens</div>
                <div className="font-mono text-xs font-semibold tabular-nums text-ink">
                  {promptTok.toLocaleString()}
                </div>
              </div>
            )}
            {completionTok !== null && (
              <div className="border border-rule bg-panel px-2.5 py-1.5">
                <div className="text-[10.5px] text-ink-muted">Completion tokens</div>
                <div className="font-mono text-xs font-semibold tabular-nums text-ink">
                  {completionTok.toLocaleString()}
                </div>
              </div>
            )}
            {usdCost !== null && (
              <div className="border border-rule bg-panel px-2.5 py-1.5">
                <div className="text-[10.5px] text-ink-muted">Estimated cost</div>
                <div className="font-mono text-xs font-semibold tabular-nums text-ink">
                  {formatUsd(usdCost)}
                </div>
              </div>
            )}
          </div>
        )}
        <pre className="max-h-48 overflow-auto border border-rule bg-panel p-2.5 font-mono text-[11px] text-ink-secondary ops-scroll">
          {JSON.stringify(d, null, 2)}
        </pre>
      </div>
    );
  }

  return (
    <pre className="max-h-60 overflow-auto border border-rule bg-panel p-2.5 font-mono text-[11px] text-ink-secondary ops-scroll">
      {JSON.stringify(d, null, 2)}
    </pre>
  );
}

export function TraceWaterfallPanel({
  traces,
  selectedTraceId,
  providerConfigured,
  onSelectTrace,
  onRunSampleScenario,
  onOpenDirectOps,
}: TraceWaterfallPanelProps) {
  const orderedTraces = useMemo(
    () =>
      [...traces].sort(
        (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
      ),
    [traces],
  );

  const activeTrace =
    orderedTraces.find((t) => t.trace_id === selectedTraceId) ?? orderedTraces[0] ?? null;

  const [expandedSpans, setExpandedSpans] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!activeTrace) {
      return;
    }
    const defaultOpen: Record<string, boolean> = {};
    if (activeTrace.spans.length > 0) {
      defaultOpen[activeTrace.spans[0].span_id] = true;
    }
    setExpandedSpans(defaultOpen);
  }, [activeTrace?.trace_id]);

  if (orderedTraces.length === 0) {
    return (
      <div className="flex h-full min-h-[260px] flex-col items-center justify-center bg-panel p-8 text-center">
        <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-2xl border border-rule bg-canvas text-ink-muted">
          <Activity className="h-5 w-5" aria-hidden="true" />
        </div>
        <p className="text-sm font-semibold text-ink">No execution traces recorded yet</p>
        <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-ink-muted">
          {providerConfigured
            ? 'Send a message, confirm a proposal, or run a preset scenario to inspect live retrieval ranking, CaMeL security scanning, tool JSON, and grounding verification spans.'
            : 'Confirming a Zero-AI proposal in Direct Ops emits a deterministic saga trace here with zero LLM API keys required.'}
        </p>
        {providerConfigured && onRunSampleScenario ? (
          <motion.button
            type="button"
            whileHover={{ y: -1.5 }}
            whileTap={{ scale: 0.96 }}
            transition={UXD_SPRING_SNAPPY}
            onClick={onRunSampleScenario}
            className="uxd-pill-dark mt-4 inline-flex min-h-[38px] items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold text-white"
          >
            <span>Run sample scenario in Console</span>
          </motion.button>
        ) : onOpenDirectOps ? (
          <motion.button
            type="button"
            whileHover={{ y: -1.5 }}
            whileTap={{ scale: 0.96 }}
            transition={UXD_SPRING_SNAPPY}
            onClick={onOpenDirectOps}
            className="uxd-pill-dark mt-4 inline-flex min-h-[38px] items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold text-white"
          >
            <span>Create &amp; confirm a Zero-AI proposal in Direct Ops</span>
          </motion.button>
        ) : null}
      </div>
    );
  }

  const totalSpanMs = activeTrace
    ? Math.max(
        activeTrace.total_latency_ms || 1,
        activeTrace.spans.reduce((acc, s) => acc + Math.max(0, s.latency_ms), 0) || 1,
      )
    : 1;

  const toggleSpan = (spanId: string) => {
    setExpandedSpans((prev) => ({ ...prev, [spanId]: !prev[spanId] }));
  };

  const expandAll = () => {
    if (!activeTrace) return;
    const next: Record<string, boolean> = {};
    for (const s of activeTrace.spans) {
      next[s.span_id] = true;
    }
    setExpandedSpans(next);
  };

  const collapseAll = () => {
    setExpandedSpans({});
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-panel">
      {/* Turn Selector Strip (sliding spring indicator) */}
      <div className="border-b border-rule bg-canvas px-3.5 py-2">
        <div className="flex items-center gap-2 overflow-x-auto pb-0.5 ops-scroll">
          {orderedTraces.map((trace) => {
            const isSelected = activeTrace?.trace_id === trace.trace_id;
            const isSagaTrace = trace.turn_index === 0 && trace.model === 'deterministic-saga-v2';
            return (
              <motion.button
                key={trace.trace_id}
                type="button"
                whileTap={{ scale: 0.96 }}
                transition={UXD_SPRING_SNAPPY}
                onClick={() => onSelectTrace(trace.trace_id)}
                className={`relative shrink-0 rounded-xl border px-3 py-1.5 text-left text-xs transition-colors ${
                  isSelected
                    ? 'border-ink text-ink'
                    : 'border-rule bg-panel/60 text-ink-muted hover:border-rule-strong hover:text-ink'
                }`}
              >
                {isSelected && (
                  <motion.span
                    layoutId="trace-turn-active"
                    transition={UXD_SPRING}
                    aria-hidden="true"
                    className="absolute inset-0 rounded-xl bg-panel shadow-2xs"
                  />
                )}
                <div className="relative z-10 flex items-center gap-2">
                  <span className="font-semibold text-ink">
                    {isSagaTrace ? 'Saga Exec' : `Turn #${trace.turn_index}`}
                  </span>
                  <span className="font-mono text-[11px] tabular-nums text-action">
                    {formatMs(trace.total_latency_ms)}
                  </span>
                </div>
                <div className="relative z-10 mt-0.5 font-mono text-[10.5px] tabular-nums text-ink-muted">
                  {isSagaTrace
                    ? 'deterministic · 0 LLM'
                    : `${trace.total_tokens.toLocaleString()} tok / ${formatUsd(trace.usd_cost)}`}
                </div>
              </motion.button>
            );
          })}
        </div>
      </div>

      {/* Selected Trace Summary & Waterfall */}
      {activeTrace && (
        <div className="min-h-0 flex-1 overflow-y-auto p-3.5 ops-scroll">
          {/* Trace Metadata Header */}
          <div className="uxd-inner-card mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl px-3.5 py-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span>
                Trace:{' '}
                <code className="font-mono text-[11px] text-ink">{activeTrace.trace_id}</code>
              </span>
              <span>
                Model: <strong className="font-mono text-ink">{activeTrace.model}</strong>
              </span>
              <span>
                Retrieval:{' '}
                <strong className="font-medium text-ink">
                  {activeTrace.retrieval_mode === 'hybrid' ? 'Hybrid RRF' : 'BM25'}
                </strong>
              </span>
              <span>
                Tokens:{' '}
                <strong className="font-mono tabular-nums text-ink">
                  {activeTrace.prompt_tokens.toLocaleString()} in /{' '}
                  {activeTrace.completion_tokens.toLocaleString()} out
                </strong>
              </span>
              <span>
                Cost:{' '}
                <strong className="font-mono tabular-nums text-ink">
                  {formatUsd(activeTrace.usd_cost)}
                </strong>
              </span>
              <span className="font-mono text-[11px] text-ink-muted">
                {formatDateTime(activeTrace.created_at)}
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              <motion.button
                type="button"
                whileTap={{ scale: 0.94 }}
                transition={UXD_SPRING_SNAPPY}
                onClick={expandAll}
                className="rounded-full border border-rule-strong bg-panel px-2.5 py-0.5 text-[11px] font-medium text-ink transition-colors hover:bg-inset"
              >
                Expand all
              </motion.button>
              <motion.button
                type="button"
                whileTap={{ scale: 0.94 }}
                transition={UXD_SPRING_SNAPPY}
                onClick={collapseAll}
                className="rounded-full border border-rule-strong bg-panel px-2.5 py-0.5 text-[11px] font-medium text-ink transition-colors hover:bg-inset"
              >
                Collapse all
              </motion.button>
            </div>
          </div>

          {/* Cascading Animated Span Waterfall Rows */}
          <div className="space-y-1.5">
            {(() => {
              let cumulativeMs = 0;
              return activeTrace.spans.map((span, idx) => {
                const startPct = Math.min(96, (cumulativeMs / totalSpanMs) * 100);
                const widthPct = Math.max(
                  2.5,
                  Math.min(100 - startPct, (Math.max(1, span.latency_ms) / totalSpanMs) * 100),
                );
                cumulativeMs += Math.max(0, span.latency_ms);

                const style = spanKindStyle(span.kind);
                const Icon = style.icon;
                const isOpen = Boolean(expandedSpans[span.span_id]);

                return (
                  <motion.div
                    key={span.span_id}
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.34, delay: idx * 0.045, ease: QCLAY_EASE }}
                    className="overflow-hidden rounded-xl border border-rule bg-panel shadow-2xs"
                  >
                    <button
                      type="button"
                      onClick={() => toggleSpan(span.span_id)}
                      aria-expanded={isOpen}
                      className="grid w-full grid-cols-1 items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-canvas/80 sm:grid-cols-[220px_1fr_92px]"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <motion.span
                          animate={{ rotate: isOpen ? 90 : 0 }}
                          transition={UXD_SPRING_SNAPPY}
                          className="inline-flex shrink-0 text-ink-muted"
                        >
                          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                        </motion.span>
                        <span
                          className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${style.badge}`}
                        >
                          <Icon className="h-3 w-3" aria-hidden="true" />
                          {style.label}
                        </span>
                        <span className="truncate text-xs font-medium text-ink" title={span.name}>
                          {span.name}
                        </span>
                      </div>

                      {/* Waterfall Proportion Track with Cascading Bar Draw */}
                      <div className="relative h-4 w-full overflow-hidden rounded-full border border-rule/80 bg-canvas">
                        <motion.div
                          initial={{ scaleX: 0 }}
                          animate={{ scaleX: 1 }}
                          transition={{
                            duration: 0.52,
                            delay: 0.06 + idx * 0.055,
                            ease: QCLAY_EASE,
                          }}
                          className={`absolute top-0 bottom-0 rounded-full ${style.bar} opacity-85`}
                          style={{
                            left: `${startPct}%`,
                            width: `${widthPct}%`,
                            transformOrigin: 'left center',
                          }}
                        />
                      </div>

                      <div className="flex items-center justify-end gap-1.5">
                        <span
                          className={`rounded-full border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${spanStatusBadge(span.status)}`}
                        >
                          {span.status}
                        </span>
                        <span className="w-14 text-right font-mono text-[11px] tabular-nums text-ink-secondary">
                          {formatMs(span.latency_ms)}
                        </span>
                      </div>
                    </button>

                    <AnimatePresence initial={false}>
                      {isOpen && (
                        <motion.div
                          key={`span-detail-${span.span_id}`}
                          initial={{ height: 0, opacity: 0 }}
                          animate={{ height: 'auto', opacity: 1 }}
                          exit={{ height: 0, opacity: 0 }}
                          transition={UXD_SPRING_SOFT}
                          className="overflow-hidden border-t border-rule bg-canvas/70"
                        >
                          <div className="px-3.5 py-3">
                            <SpanDetailsView span={span} />
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </motion.div>
                );
              });
            })()}
          </div>
        </div>
      )}
    </div>
  );
}
