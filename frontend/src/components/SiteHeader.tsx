import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Flame,
  Menu,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import type { HealthResponse, RetrievalMode, StatePayload } from '../types/api';
import type { AppView } from './CommandPalette';
import { LiquidGlassNav } from './LiquidGlassNav';
import { formatMs, formatUsd } from '../lib/format';
import { QCLAY_EASE, UXD_SPRING, UXD_SPRING_SNAPPY } from '../lib/motion';

interface SiteHeaderProps {
  activeView: AppView;
  health: HealthResponse | null;
  state: StatePayload | null;
  busySettings: boolean;
  busyReset: boolean;
  onNavigate: (view: AppView) => void;
  onOpenPalette: () => void;
  onToggleChaos: () => void;
  onChangeRetrieval: (mode: RetrievalMode) => void;
  onToggleGrounding: () => void;
  onOpenProofs: () => void;
  onResetWorkspace: () => void;
  onInspectLedger: () => void;
}

const NAV_ITEMS: ReadonlyArray<{ id: AppView; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'direct-ops', label: 'Direct Ops' },
  { id: 'studio', label: 'AI Studio' },
  { id: 'ledger', label: 'Ledger & Traces' },
];

export function SiteHeader({
  activeView,
  health,
  state,
  busySettings,
  busyReset,
  onNavigate,
  onOpenPalette,
  onToggleChaos,
  onChangeRetrieval,
  onToggleGrounding,
  onOpenProofs,
  onResetWorkspace,
  onInspectLedger,
}: SiteHeaderProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 14);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setMobileMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileMenuOpen]);

  const chaosOn = state?.chaos_mode ?? false;
  const retrievalMode = state?.retrieval_mode ?? 'hybrid';
  const groundingOn = state?.grounding_enabled ?? true;
  const ledgerValid = state?.ledger_valid ?? true;
  const kpis = state?.kpis;
  const providerConfigured = Boolean(health?.provider_configured);
  const inWorkspace = activeView !== 'overview';
  const isAiStudio = activeView === 'studio';

  const handleNavClick = (view: AppView) => {
    setMobileMenuOpen(false);
    onNavigate(view);
  };

  return (
    <motion.header
      initial={{ opacity: 0, y: -8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.48, ease: QCLAY_EASE }}
      className={`sticky top-0 z-30 border-b backdrop-blur-xl transition-all duration-300 ${
        scrolled
          ? 'border-rule/90 bg-panel/92 shadow-[0_10px_30px_-20px_rgba(16,17,20,0.22)]'
          : 'border-rule/70 bg-panel/82'
      }`}
    >
      {/* Primary Editorial Navigation Bar */}
      <div className="mx-auto flex h-16 max-w-[1480px] items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
        {/* Left: Brand Emblem */}
        <div className="flex shrink-0 items-center gap-3">
          <button
            type="button"
            onClick={() => handleNavClick('overview')}
            className="group flex items-center gap-2.5 rounded-full py-1 pr-2 text-left"
          >
            <span
              className="ops-transition flex h-8 w-8 items-center justify-center rounded-full bg-ink text-panel group-hover:scale-[1.04]"
              aria-hidden="true"
            >
              <svg width="16" height="16" viewBox="0 0 18 18" fill="none">
                <circle cx="9" cy="9" r="6.2" stroke="currentColor" strokeWidth="1.6" />
                <circle cx="12.4" cy="5.6" r="1.5" fill="currentColor" />
                <path
                  d="M6.2 10.4L8.2 12.1L11.8 8.2"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
            <span className="text-[16px] font-semibold tracking-[-0.03em] text-ink">
              OpsLedger
            </span>
          </button>

          <span
            className={`hidden items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] font-medium xl:inline-flex ${
              health?.status === 'ok'
                ? 'border-verify-border bg-verify-bg text-verify'
                : 'border-rule bg-canvas text-ink-muted'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                health?.status === 'ok' ? 'bg-verify' : 'bg-chaos'
              }`}
            />
            {health
              ? providerConfigured
                ? health.model.split(':').pop()
                : 'Zero-AI Core Ready'
              : 'Connecting…'}
          </span>
        </div>

        {/* Center: Signature Single-Instance Liquid Glass Top Navigation Pill */}
        <div className="hidden md:flex">
          <LiquidGlassNav
            items={NAV_ITEMS}
            activeId={activeView}
            onSelect={handleNavClick}
            ariaLabel="Primary navigation"
          />
        </div>

        {/* Right: Quick Jump, 100-Attack Proof & Zero-AI-Aware Primary CTA */}
        <div className="flex shrink-0 items-center gap-2">
          <motion.button
            type="button"
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.955 }}
            transition={UXD_SPRING_SNAPPY}
            onClick={onOpenPalette}
            aria-label="Open quick navigation palette"
            className="hidden min-h-[36px] shrink-0 items-center gap-2 whitespace-nowrap rounded-full border border-rule bg-canvas px-3 py-1.5 text-xs font-medium text-ink-secondary transition-colors hover:border-rule-strong hover:text-ink sm:inline-flex"
          >
            <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="hidden lg:inline">Jump</span>
            <kbd className="rounded border border-rule bg-panel px-1.5 py-0.5 font-mono text-[10px] text-ink-muted">
              ⌘K
            </kbd>
          </motion.button>

          <motion.button
            type="button"
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.955 }}
            transition={UXD_SPRING_SNAPPY}
            onClick={onOpenProofs}
            className="hidden min-h-[36px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-rule-strong bg-panel px-3.5 py-1.5 text-xs font-medium text-ink shadow-2xs transition-colors hover:bg-inset lg:inline-flex"
          >
            <span>100-Attack Proof</span>
          </motion.button>

          {activeView === 'overview' ? (
            <motion.button
              type="button"
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.96 }}
              transition={UXD_SPRING_SNAPPY}
              onClick={() => handleNavClick(providerConfigured ? 'studio' : 'direct-ops')}
              className="uxd-pill-dark inline-flex min-h-[36px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-4 py-1.5 text-xs font-semibold text-white"
            >
              <span>{providerConfigured ? 'Open AI Studio' : 'Open Direct Ops'}</span>
              <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            </motion.button>
          ) : (
            <motion.button
              type="button"
              disabled={busyReset}
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.955 }}
              transition={UXD_SPRING_SNAPPY}
              onClick={onResetWorkspace}
              className="uxd-pill-dark inline-flex min-h-[36px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-1.5 text-xs font-semibold text-white disabled:opacity-60"
            >
              <RotateCcw
                className={`h-3.5 w-3.5 shrink-0 ${busyReset ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>{busyReset ? 'Resetting…' : 'Reset DB'}</span>
            </motion.button>
          )}

          {/* Mobile Menu Button (in-flow 44px touch target) */}
          <motion.button
            type="button"
            whileTap={{ scale: 0.92 }}
            transition={UXD_SPRING_SNAPPY}
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            aria-expanded={mobileMenuOpen}
            aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            className="flex h-11 w-11 items-center justify-center rounded-full border border-rule bg-panel text-ink transition-colors hover:bg-inset md:hidden"
          >
            {mobileMenuOpen ? (
              <X className="h-5 w-5" aria-hidden="true" />
            ) : (
              <Menu className="h-5 w-5" aria-hidden="true" />
            )}
          </motion.button>
        </div>
      </div>

      {/* Mobile Navigation Drawer */}
      <AnimatePresence initial={false}>
        {mobileMenuOpen && (
          <motion.div
            key="mobile-nav-drawer"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.26, ease: QCLAY_EASE }}
            data-lenis-prevent
            className="max-h-[calc(100vh-4rem)] overflow-y-auto border-t border-rule bg-panel ops-scroll md:hidden"
          >
            <div className="px-4 py-3">
              <nav aria-label="Mobile navigation" className="grid grid-cols-2 gap-1.5">
                {NAV_ITEMS.map((item) => {
                  const active = activeView === item.id;
                  return (
                    <motion.button
                      key={item.id}
                      type="button"
                      whileTap={{ scale: 0.96 }}
                      transition={UXD_SPRING_SNAPPY}
                      aria-current={active ? 'page' : undefined}
                      onClick={() => handleNavClick(item.id)}
                      className={`min-h-[44px] rounded-xl border px-3 py-2 text-left text-sm font-medium ${
                        active
                          ? 'border-ink bg-ink text-white'
                          : 'border-rule bg-canvas text-ink-secondary hover:text-ink'
                      }`}
                    >
                      {item.label}
                    </motion.button>
                  );
                })}
              </nav>
              <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-rule pt-2.5">
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.96 }}
                  transition={UXD_SPRING_SNAPPY}
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onOpenPalette();
                  }}
                  className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-rule bg-canvas px-3 text-xs font-medium text-ink"
                >
                  <Search className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Quick Jump</span>
                </motion.button>
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.96 }}
                  transition={UXD_SPRING_SNAPPY}
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onOpenProofs();
                  }}
                  className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-rule-strong bg-panel px-3 text-xs font-semibold text-ink"
                >
                  <span>100-Attack Proof</span>
                </motion.button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Compact Operational Control Strip (scoped strictly to relevant route controls) */}
      <AnimatePresence initial={false}>
        {inWorkspace && (
          <motion.div
            key="workspace-control-strip"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.24, ease: QCLAY_EASE }}
            className="overflow-hidden border-t border-rule/80 bg-canvas/90"
          >
            <div className="px-4 py-1.5 sm:px-6 lg:px-8">
              <div className="mx-auto flex max-w-[1480px] flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <motion.button
                    type="button"
                    role="switch"
                    aria-checked={chaosOn}
                    disabled={busySettings || !state}
                    whileTap={{ scale: 0.94 }}
                    transition={UXD_SPRING_SNAPPY}
                    onClick={onToggleChaos}
                    className={`inline-flex min-h-[30px] items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold transition-colors ${
                      chaosOn
                        ? 'border-chaos bg-chaos text-white'
                        : 'border-rule-strong bg-panel text-ink hover:border-chaos hover:text-chaos'
                    }`}
                  >
                    <Flame className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>Chaos: {chaosOn ? 'Armed' : 'Off'}</span>
                  </motion.button>

                  {isAiStudio && (
                    <>
                      <div
                        className="relative inline-flex min-h-[30px] items-center rounded-full border border-rule bg-panel p-0.5"
                        role="group"
                        aria-label="Policy retrieval strategy"
                      >
                        {(
                          [
                            { id: 'hybrid' as const, label: 'Hybrid RRF' },
                            { id: 'bm25' as const, label: 'BM25' },
                          ] as const
                        ).map((m) => {
                          const selected = retrievalMode === m.id;
                          return (
                            <button
                              key={m.id}
                              type="button"
                              disabled={busySettings || !state}
                              aria-pressed={selected}
                              onClick={() => onChangeRetrieval(m.id)}
                              className={`relative rounded-full px-2.5 py-0.5 text-xs font-medium transition-colors ${
                                selected ? 'text-white' : 'text-ink-muted hover:text-ink'
                              }`}
                            >
                              {selected && (
                                <motion.span
                                  layoutId="header-retrieval-pill"
                                  transition={UXD_SPRING}
                                  aria-hidden="true"
                                  className="absolute inset-0 rounded-full bg-ink"
                                />
                              )}
                              <span className="relative z-10">{m.label}</span>
                            </button>
                          );
                        })}
                      </div>

                      <motion.button
                        type="button"
                        role="switch"
                        aria-checked={groundingOn}
                        disabled={busySettings || !state}
                        whileTap={{ scale: 0.94 }}
                        transition={UXD_SPRING_SNAPPY}
                        onClick={onToggleGrounding}
                        className={`inline-flex min-h-[30px] items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors ${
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
                      </motion.button>
                    </>
                  )}
                </div>

                <div
                  className="flex flex-wrap items-center divide-x divide-rule overflow-hidden rounded-full border border-rule bg-panel text-xs"
                  aria-label="Live performance and integrity metrics"
                >
                  {isAiStudio && (
                    <>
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
                          {kpis && kpis.total_turns > 0
                            ? Math.round(kpis.avg_tokens).toLocaleString()
                            : '—'}
                        </span>
                      </div>
                      <div className="hidden px-2.5 py-1 md:block">
                        <span className="mr-1 text-[11px] text-ink-muted">$/turn</span>
                        <span className="font-mono font-medium tabular-nums text-ink">
                          {kpis && kpis.total_turns > 0 ? formatUsd(kpis.avg_usd) : '—'}
                        </span>
                      </div>
                    </>
                  )}
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.95 }}
                    transition={UXD_SPRING_SNAPPY}
                    onClick={onInspectLedger}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 font-medium transition-colors ${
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
                  </motion.button>
                </div>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Unmistakable Armed Chaos Warning Rail */}
      <AnimatePresence initial={false}>
        {chaosOn && (
          <motion.div
            key="chaos-warning-rail"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.26, ease: QCLAY_EASE }}
            role="status"
            className="chaos-rail-stripes overflow-hidden border-t border-chaos-border bg-chaos-bg text-xs text-chaos"
          >
            <div className="px-4 py-1.5 sm:px-6 lg:px-8">
              <div className="mx-auto flex w-full max-w-[1480px] flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-medium">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    Chaos fault injection armed:{' '}
                    <code className="rounded bg-panel/85 px-1.5 py-0.5 font-mono font-semibold">
                      ORD-CHAOS-503
                    </code>{' '}
                    (503×2 retry),{' '}
                    <code className="rounded bg-panel/85 px-1.5 py-0.5 font-mono font-semibold">
                      ORD-CHAOS-PARTIAL
                    </code>{' '}
                    (cancel + timeout LIFO rollback), and{' '}
                    <code className="rounded bg-panel/85 px-1.5 py-0.5 font-mono font-semibold">
                      ORD-CHAOS-LOSTRESP
                    </code>{' '}
                    (lost-response reconcile).
                  </span>
                </div>
                <motion.button
                  type="button"
                  disabled={busySettings}
                  whileTap={{ scale: 0.94 }}
                  transition={UXD_SPRING_SNAPPY}
                  onClick={onToggleChaos}
                  className="rounded-full border border-chaos bg-panel px-2.5 py-0.5 text-[11px] font-semibold text-chaos transition-colors hover:bg-chaos hover:text-white"
                >
                  Disarm chaos
                </motion.button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.header>
  );
}
