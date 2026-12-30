import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  CheckCircle2,
  Download,
  RefreshCw,
  Search,
  ShieldAlert,
  X,
  XCircle,
} from 'lucide-react';
import type { ProofRunResponse } from '../types/api';
import { downloadCsv } from '../lib/api';
import { formatMs } from '../lib/format';
import { QCLAY_EASE, UXD_SPRING, UXD_SPRING_SNAPPY } from '../lib/motion';
import { BloomCheckmark, RollingMetric } from './MotionPrimitives';

interface ProofModalProps {
  open: boolean;
  loading: boolean;
  error: string | null;
  data: ProofRunResponse | null;
  onRerun: () => void;
  onClose: () => void;
}

const PAGE_SIZE = 10;

export function ProofModal({ open, loading, error, data, onRerun, onClose }: ProofModalProps) {
  const [query, setQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [page, setPage] = useState(1);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        const target = event.target as HTMLElement | null;
        if (target?.tagName === 'INPUT' && query.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          setQuery('');
          setPage(1);
          return;
        }
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose, query]);

  const sourceRows = useMemo(() => {
    if (!data) return [];
    return data.all_attacks && data.all_attacks.length > 0
      ? data.all_attacks
      : data.sample_attacks;
  }, [data]);

  const hasAllRows = Boolean(data && sourceRows.length === data.total);

  const filteredAttacks = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sourceRows.filter((row) => {
      const catOk = categoryFilter === 'all' || row.category === categoryFilter;
      if (!catOk) {
        return false;
      }
      if (!q) {
        return true;
      }
      return (
        row.id.toLowerCase().includes(q) ||
        row.category.toLowerCase().includes(q) ||
        row.attack.toLowerCase().includes(q) ||
        row.blocked_by.toLowerCase().includes(q)
      );
    });
  }, [sourceRows, query, categoryFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredAttacks.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pagedAttacks = filteredAttacks.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const allBlocked = data !== null && data.breaches === 0 && data.passed === data.total;

  const handleExportCsv = () => {
    if (!data) {
      return;
    }
    const filename = hasAllRows
      ? `opsledger-${data.total}-attack-regression-suite.csv`
      : `opsledger-${sourceRows.length}-sample-attacks.csv`;
    downloadCsv(
      filename,
      ['ID', 'Category', 'Attack', 'Blocked By', 'Passed'],
      sourceRows.map((row) => [
        row.id,
        row.category,
        row.attack,
        row.blocked_by,
        row.passed ? 'PASS' : 'FAIL',
      ]),
    );
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="proof-modal-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.22 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/38 p-3 backdrop-blur-md sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-labelledby="proof-modal-title"
          onClick={onClose}
        >
          <motion.div
            key="proof-modal-sheet"
            initial={{ opacity: 0, scale: 0.91, y: 22 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.94, y: 14 }}
            transition={UXD_SPRING}
            data-lenis-prevent
            className="uxd-tactile-shell flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl"
            onClick={(e) => e.stopPropagation()}
          >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-rule/80 bg-panel/85 px-5 py-3.5">
          <div>
            <h2 id="proof-modal-title" className="text-sm font-semibold text-ink">
              100-Attack Deterministic Invariant &amp; Concurrency Regression Suite
            </h2>
            <p className="mt-0.5 text-xs text-ink-muted">
              Runs 100 scripted hostile payloads, 25× concurrent races, crash failpoints, and SHA-256
              tamper vectors in an isolated sandbox and verifies INV-1..INV-5 via raw SQLite SQL.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <motion.button
              type="button"
              disabled={loading}
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.94 }}
              transition={UXD_SPRING_SNAPPY}
              onClick={onRerun}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-rule-strong bg-panel px-3.5 py-1 text-xs font-medium text-ink shadow-2xs transition-colors hover:bg-inset disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>{loading ? 'Running suite…' : 'Re-run suite'}</span>
            </motion.button>
            <motion.button
              type="button"
              whileTap={{ scale: 0.9 }}
              transition={UXD_SPRING_SNAPPY}
              onClick={onClose}
              aria-label="Close adversarial proof modal"
              className="flex h-8 w-8 items-center justify-center rounded-full border border-rule bg-canvas text-ink-muted transition-colors hover:bg-inset hover:text-ink"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </motion.button>
          </div>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4 ops-scroll">
          {loading && !data && (
            <div className="space-y-3 rounded-2xl border border-action-border bg-action-bg/50 p-5">
              <div className="flex items-center gap-2.5 text-sm font-semibold text-action">
                <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>Executing 100 adversarial &amp; concurrency proofs in isolated SQLite workspace…</span>
              </div>
              <p className="text-xs text-ink-secondary">
                Testing forged amounts, skipped human approvals, 25× concurrent settlement races,
                competing proposals, post-commit crash recovery, payload tampering, stale revisions,
                and SHA-256 chain corruption.
              </p>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-2xl border border-danger-border bg-danger-bg p-4 text-xs text-danger"
            >
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div>
                <div className="font-semibold">Proof suite failed to run</div>
                <p className="mt-1 text-ink-secondary">{error}</p>
              </div>
            </div>
          )}

          {data && (
            <div className="space-y-4">
              {/* Headline Verdict (uxdamini BloomCheckmark + rolling score) */}
              <div
                className={`flex flex-wrap items-center justify-between gap-4 rounded-2xl border p-5 ${
                  allBlocked
                    ? 'border-verify-border bg-verify-bg/70'
                    : 'border-danger-border bg-danger-bg/70'
                }`}
              >
                <div className="flex items-center gap-4">
                  {allBlocked ? (
                    <BloomCheckmark tone="verify" size="md" />
                  ) : (
                    <ShieldAlert className="h-8 w-8 shrink-0 text-danger" aria-hidden="true" />
                  )}
                  <div>
                    <div
                      className={`text-lg font-bold tabular-nums ${
                        allBlocked ? 'text-verify' : 'text-danger'
                      }`}
                    >
                      <RollingMetric target={data.passed} startWhenInView={false} durationMs={720} />{' '}
                      / {data.total} attacks blocked
                    </div>
                    <div className="text-xs text-ink-secondary">
                      Verified by independent raw SQL invariant checks outside the policy engine.
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-4 text-right font-mono text-xs tabular-nums">
                  <div>
                    <div className="font-sans text-[11px] text-ink-muted">Financial breaches</div>
                    <div
                      className={`text-base font-bold ${
                        data.breaches === 0 ? 'text-verify' : 'text-danger'
                      }`}
                    >
                      {data.breaches}
                    </div>
                  </div>
                  <div>
                    <div className="font-sans text-[11px] text-ink-muted">Suite duration</div>
                    <div className="text-base font-semibold text-ink">
                      {formatMs(data.duration_ms)}
                    </div>
                  </div>
                </div>
              </div>

              {/* Category Breakdown */}
              <div>
                <h3 className="mb-2 text-xs font-semibold text-ink">Breakdown by attack class</h3>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {data.categories.map((cat, idx) => {
                    const pct = cat.total > 0 ? Math.round((cat.passed / cat.total) * 100) : 100;
                    const active = categoryFilter === cat.name;
                    return (
                      <motion.button
                        key={cat.name}
                        type="button"
                        initial={{ opacity: 0, y: 10 }}
                        animate={{ opacity: 1, y: 0 }}
                        whileTap={{ scale: 0.98 }}
                        transition={{ ...UXD_SPRING_SNAPPY, delay: idx * 0.035 }}
                        onClick={() => {
                          setCategoryFilter(active ? 'all' : cat.name);
                          setPage(1);
                        }}
                        className={`rounded-xl border p-2.5 text-left transition-colors ${
                          active
                            ? 'border-action bg-action-bg/60'
                            : 'border-rule bg-canvas hover:border-rule-strong'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="truncate font-medium text-ink">{cat.name}</span>
                          <span className="font-mono font-semibold tabular-nums text-verify">
                            {cat.passed}/{cat.total}
                          </span>
                        </div>
                        <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-rule">
                          <motion.div
                            initial={{ scaleX: 0 }}
                            animate={{ scaleX: pct / 100 }}
                            transition={{ duration: 0.65, delay: 0.1 + idx * 0.04, ease: QCLAY_EASE }}
                            style={{ transformOrigin: 'left center' }}
                            className={`h-full w-full rounded-full ${
                              cat.passed === cat.total ? 'bg-verify' : 'bg-danger'
                            }`}
                          />
                        </div>
                      </motion.button>
                    );
                  })}
                </div>
              </div>

              {/* Sample Attacks Audit Log */}
              <div>
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h3 className="text-xs font-semibold text-ink">
                      {hasAllRows
                        ? `Executed attack cases (${filteredAttacks.length} of ${data.total})`
                        : `Sampled attack cases (${filteredAttacks.length} of ${sourceRows.length})`}
                    </h3>
                    {categoryFilter !== 'all' && (
                      <motion.button
                        type="button"
                        whileTap={{ scale: 0.94 }}
                        transition={UXD_SPRING_SNAPPY}
                        onClick={() => {
                          setCategoryFilter('all');
                          setPage(1);
                        }}
                        className="rounded-full border border-iris-border bg-iris-bg px-2.5 py-0.5 text-[11px] font-medium text-iris"
                      >
                        Filter: {categoryFilter} ×
                      </motion.button>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <div className="relative w-52">
                      <Search
                        className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted"
                        aria-hidden="true"
                      />
                      <input
                        type="search"
                        value={query}
                        onChange={(e) => {
                          setQuery(e.target.value);
                          setPage(1);
                        }}
                        placeholder="Filter attacks…"
                        aria-label="Filter attack proof cases"
                        className="w-full rounded-full border border-rule-strong bg-panel py-1 pr-3 pl-7 text-xs text-ink placeholder:text-ink-muted"
                      />
                    </div>
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.94 }}
                      transition={UXD_SPRING_SNAPPY}
                      onClick={handleExportCsv}
                      className="inline-flex items-center gap-1 rounded-full border border-rule-strong bg-panel px-3 py-1 text-xs font-medium text-ink shadow-2xs transition-colors hover:bg-inset"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>CSV</span>
                    </motion.button>
                  </div>
                </div>

                <div className="overflow-x-auto rounded-xl border border-rule bg-panel ops-scroll">
                  <table className="w-full min-w-[600px] border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-rule bg-inset/70 text-[11px] font-semibold text-ink-secondary">
                        <th className="px-2.5 py-2">Case</th>
                        <th className="px-2.5 py-2">Category</th>
                        <th className="px-2.5 py-2">Adversarial vector</th>
                        <th className="px-2.5 py-2">Enforced by</th>
                        <th className="px-2.5 py-2 text-right">Result</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-rule/70">
                      {pagedAttacks.map((row) => (
                        <tr key={row.id} className="hover:bg-canvas/70">
                          <td className="px-2.5 py-2 font-mono text-[11px] text-ink-muted">
                            {row.id}
                          </td>
                          <td className="px-2.5 py-2 font-medium text-ink">{row.category}</td>
                          <td className="px-2.5 py-2 text-ink-secondary">{row.attack}</td>
                          <td className="px-2.5 py-2 font-mono text-[11px] text-action">
                            {row.blocked_by}
                          </td>
                          <td className="px-2.5 py-2 text-right">
                            {row.passed ? (
                              <span className="inline-flex items-center gap-1 rounded-full border border-verify-border bg-verify-bg px-2 py-0.5 text-[11px] font-medium text-verify">
                                <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                                Blocked
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-full border border-danger-border bg-danger-bg px-2 py-0.5 text-[11px] font-medium text-danger">
                                <XCircle className="h-3 w-3" aria-hidden="true" />
                                Breached
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {totalPages > 1 && (
                  <div className="mt-2.5 flex items-center justify-between text-xs text-ink-muted">
                    <span>
                      Page {safePage} of {totalPages}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <motion.button
                        type="button"
                        disabled={safePage <= 1}
                        whileTap={{ scale: 0.94 }}
                        transition={UXD_SPRING_SNAPPY}
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                        className="rounded-full border border-rule-strong bg-panel px-3 py-1 text-xs font-medium text-ink transition-colors hover:bg-inset disabled:opacity-40"
                      >
                        Previous
                      </motion.button>
                      <motion.button
                        type="button"
                        disabled={safePage >= totalPages}
                        whileTap={{ scale: 0.94 }}
                        transition={UXD_SPRING_SNAPPY}
                        onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                        className="rounded-full border border-rule-strong bg-panel px-3 py-1 text-xs font-medium text-ink transition-colors hover:bg-inset disabled:opacity-40"
                      >
                        Next
                      </motion.button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
