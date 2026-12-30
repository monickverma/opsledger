import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Flame,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import type { HealthResponse, RetrievalMode, StatePayload } from '../types/api';
import { formatMs, formatUsd } from '../lib/format';

interface TopControlBarProps {
  health: HealthResponse | null;
  state: StatePayload | null;
  busySettings: boolean;
  busyReset: boolean;
  onToggleChaos: () => void;
  onChangeRetrieval: (mode: RetrievalMode) => void;
  onToggleGrounding: () => void;
  onOpenProofs: () => void;
  onResetWorkspace: () => void;
  onInspectLedger: () => void;
}

export function TopControlBar({
  health,
  state,
  busySettings,
  busyReset,
  onToggleChaos,
  onChangeRetrieval,
  onToggleGrounding,
  onOpenProofs,
  onResetWorkspace,
  onInspectLedger,
}: TopControlBarProps) {
  const chaosOn = state?.chaos_mode ?? false;
  const retrievalMode = state?.retrieval_mode ?? 'hybrid';
  const groundingOn = state?.grounding_enabled ?? true;
  const ledgerValid = state?.ledger_valid ?? true;
  const kpis = state?.kpis;

  return (
    <header className="sticky top-0 z-30 border-b border-rule bg-panel/92 backdrop-blur-md">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 px-4 py-2.5 sm:px-5">
        {/* Brand & System Identity (Orbit Minimalist Emblem) */}
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2.5">
            <div
              className="flex h-8 w-8 items-center justify-center rounded-full bg-ink text-panel shadow-xs"
              aria-hidden="true"
            >
              <svg width="16" height="16" viewBox="0 0 18 18" fill="none">
                <circle cx="9" cy="9" r="6.2" stroke="currentColor" strokeWidth="1.6" />
                <circle cx="12.2" cy="5.8" r="1.6" fill="currentColor" />
                <path
                  d="M6.2 10.6L8.2 12.2L11.8 8.2"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-[15px] font-bold tracking-[-0.025em] text-ink">
                  OpsLedger
                </span>
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                    health?.status === 'ok'
                      ? 'border-verify-border bg-verify-bg text-verify'
                      : 'border-chaos-border bg-chaos-bg text-chaos'
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      health?.status === 'ok' ? 'bg-verify' : 'bg-chaos'
                    }`}
                  />
                  {health ? health.model.split(':').pop() : 'Connecting'}
                </span>
                {health && !health.provider_configured && (
                  <span
                    className="inline-flex items-center rounded-full border border-chaos-border bg-chaos-bg px-2 py-0.5 text-[11px] font-medium text-chaos"
                    title="Live chat requires an LLM API key in .env; Direct Ops Zero-AI, Approvals, and 100-Attack Proofs work offline."
                  >
                    Zero-AI Mode
                  </span>
                )}
              </div>
              <p className="hidden text-[11px] text-ink-muted sm:block">
                Zero-trust financial operations &amp; settlement studio
              </p>
            </div>
          </div>
        </div>

        {/* Operational Switches */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Chaos Mode Switch */}
          <button
            type="button"
            role="switch"
            aria-checked={chaosOn}
            disabled={busySettings || !state}
            onClick={onToggleChaos}
            className={`ops-transition inline-flex min-h-[34px] items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold active:scale-[0.98] ${
              chaosOn
                ? 'border-chaos bg-chaos text-white shadow-xs'
                : 'border-rule-strong bg-panel text-ink hover:border-chaos hover:bg-chaos-bg hover:text-chaos'
            }`}
          >
            <Flame className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Chaos: {chaosOn ? 'Armed' : 'Off'}</span>
          </button>

          {/* Retrieval Mode Segmented Pill */}
          <div
            className="inline-flex min-h-[34px] items-center rounded-full border border-rule bg-inset p-0.5"
            role="group"
            aria-label="Policy retrieval strategy"
          >
            <button
              type="button"
              disabled={busySettings || !state}
              aria-pressed={retrievalMode === 'hybrid'}
              onClick={() => onChangeRetrieval('hybrid')}
              className={`ops-transition rounded-full px-2.5 py-1 text-xs font-medium ${
                retrievalMode === 'hybrid'
                  ? 'bg-panel text-ink shadow-2xs ring-1 ring-rule'
                  : 'text-ink-muted hover:text-ink'
              }`}
            >
              Hybrid RRF
            </button>
            <button
              type="button"
              disabled={busySettings || !state}
              aria-pressed={retrievalMode === 'bm25'}
              onClick={() => onChangeRetrieval('bm25')}
              className={`ops-transition rounded-full px-2.5 py-1 text-xs font-medium ${
                retrievalMode === 'bm25'
                  ? 'bg-panel text-ink shadow-2xs ring-1 ring-rule'
                  : 'text-ink-muted hover:text-ink'
              }`}
            >
              BM25
            </button>
          </div>

          {/* Grounding Gate Pill */}
          <button
            type="button"
            role="switch"
            aria-checked={groundingOn}
            disabled={busySettings || !state}
            onClick={onToggleGrounding}
            className={`ops-transition inline-flex min-h-[34px] items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium active:scale-[0.98] ${
              groundingOn
                ? 'border-verify-border bg-verify-bg text-verify hover:border-verify'
                : 'border-danger-border bg-danger-bg text-danger hover:border-danger'
            }`}
          >
            {groundingOn ? (
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )}
            <span>Grounding: {groundingOn ? 'On' : 'Off'}</span>
          </button>
        </div>

        {/* Live KPI Capsule & Orbit Obsidian CTA */}
        <div className="flex flex-wrap items-center gap-2">
          <div
            className="flex flex-wrap items-center divide-x divide-rule overflow-hidden rounded-full border border-rule bg-canvas text-xs"
            aria-label="Live performance and integrity metrics"
          >
            <div className="px-2.5 py-1">
              <span className="mr-1 text-[11px] text-ink-muted">p50</span>
              <span className="font-mono font-medium tabular-nums text-ink">
                {kpis && kpis.total_turns > 0 ? formatMs(kpis.p50_ms) : '—'}
              </span>
            </div>
            <div className="px-2.5 py-1">
              <span className="mr-1 text-[11px] text-ink-muted">p95</span>
              <span className="font-mono font-medium tabular-nums text-ink">
                {kpis && kpis.total_turns > 0 ? formatMs(kpis.p95_ms) : '—'}
              </span>
            </div>
            <div className="hidden px-2.5 py-1 xl:block">
              <span className="mr-1 text-[11px] text-ink-muted">Tok</span>
              <span className="font-mono font-medium tabular-nums text-ink">
                {kpis && kpis.total_turns > 0 ? Math.round(kpis.avg_tokens).toLocaleString() : '—'}
              </span>
            </div>
            <div className="hidden px-2.5 py-1 md:block">
              <span className="mr-1 text-[11px] text-ink-muted">$/turn</span>
              <span className="font-mono font-medium tabular-nums text-ink">
                {kpis && kpis.total_turns > 0 ? formatUsd(kpis.avg_usd) : '—'}
              </span>
            </div>
            <button
              type="button"
              onClick={onInspectLedger}
              title="Open hash-chained audit ledger"
              className={`ops-transition inline-flex items-center gap-1 px-2.5 py-1 font-medium ${
                ledgerValid
                  ? 'text-verify hover:bg-verify-bg'
                  : 'bg-danger-bg text-danger hover:bg-danger/15'
              }`}
            >
              {ledgerValid ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <XCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              )}
              <span>Ledger {ledgerValid ? 'intact' : 'broken'}</span>
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={busyReset}
              onClick={onResetWorkspace}
              className="ops-transition inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-rule-strong bg-panel px-3 py-1 text-xs font-medium text-ink hover:bg-inset active:scale-[0.98] disabled:opacity-60"
            >
              <RotateCcw
                className={`h-3.5 w-3.5 shrink-0 ${busyReset ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>{busyReset ? 'Resetting…' : 'Reset DB'}</span>
            </button>

            <button
              type="button"
              onClick={onOpenProofs}
              className="ops-transition inline-flex min-h-[34px] items-center gap-1.5 rounded-full bg-ink px-3.5 py-1 text-xs font-semibold text-white shadow-xs hover:bg-action-hover active:scale-[0.98]"
            >
              <span>100-Attack Proof</span>
              <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      {/* Unmistakable Armed Chaos Rail */}
      {chaosOn && (
        <div
          role="status"
          className="chaos-rail-stripes flex flex-wrap items-center justify-between gap-2 border-t border-chaos-border bg-chaos-bg px-4 py-1.5 text-xs text-chaos sm:px-5"
        >
          <div className="flex items-center gap-2 font-medium">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              Chaos fault injection armed:{' '}
              <code className="rounded bg-panel/80 px-1 py-0.5 font-mono font-semibold">
                ORD-CHAOS-503
              </code>{' '}
              (503×2 retry),{' '}
              <code className="rounded bg-panel/80 px-1 py-0.5 font-mono font-semibold">
                ORD-CHAOS-PARTIAL
              </code>{' '}
              (cancel + timeout LIFO rollback), and{' '}
              <code className="rounded bg-panel/80 px-1 py-0.5 font-mono font-semibold">
                ORD-CHAOS-LOSTRESP
              </code>{' '}
              (lost-response reconcile).
            </span>
          </div>
          <button
            type="button"
            disabled={busySettings}
            onClick={onToggleChaos}
            className="ops-transition rounded-full border border-chaos bg-panel px-2.5 py-0.5 text-[11px] font-semibold text-chaos hover:bg-chaos hover:text-white"
          >
            Disarm chaos
          </button>
        </div>
      )}
    </header>
  );
}
