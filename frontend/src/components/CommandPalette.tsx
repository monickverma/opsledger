import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Activity,
  ArrowRight,
  Compass,
  Cpu,
  Database,
  FileText,
  Flame,
  MessageSquare,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import type { OrderRow, PresetItem, StatePayload } from '../types/api';
import { formatCents } from '../lib/format';
import { UXD_SPRING, UXD_SPRING_SNAPPY } from '../lib/motion';

export type AppView = 'overview' | 'direct-ops' | 'studio' | 'ledger';

interface CommandPaletteProps {
  open: boolean;
  activeView: AppView;
  providerConfigured: boolean;
  state: StatePayload | null;
  presets: PresetItem[];
  onClose: () => void;
  onNavigate: (view: AppView) => void;
  onOpenTraces: () => void;
  onRunPreset: (preset: PresetItem) => void;
  onEvaluateOrder: (order: OrderRow) => void;
  onOpenProofs: () => void;
  onToggleChaos: () => void;
  onVerifyLedger: () => void;
  onDownloadPdf: () => void;
  onResetWorkspace: () => void;
}

interface PaletteItem {
  id: string;
  group: 'Navigation' | 'Actions' | 'Live AI Scenarios' | 'Seeded Orders';
  title: string;
  subtitle: string;
  badge?: string;
  icon: typeof Compass;
  run: () => void;
}

export function CommandPalette({
  open,
  activeView,
  providerConfigured,
  state,
  presets,
  onClose,
  onNavigate,
  onOpenTraces,
  onRunPreset,
  onEvaluateOrder,
  onOpenProofs,
  onToggleChaos,
  onVerifyLedger,
  onDownloadPdf,
  onResetWorkspace,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<Record<number, HTMLButtonElement | null>>({});

  useEffect(() => {
    if (!open) {
      setQuery('');
      setSelectedIndex(0);
      return;
    }
    const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(timer);
  }, [open]);

  const allItems = useMemo<PaletteItem[]>(() => {
    const items: PaletteItem[] = [
      {
        id: 'nav-overview',
        group: 'Navigation',
        title: 'Overview & Live Sandbox',
        subtitle: 'Interactive Zero-AI policy sandbox and architecture guarantees',
        badge: activeView === 'overview' ? 'Current' : '/',
        icon: Compass,
        run: () => onNavigate('overview'),
      },
      {
        id: 'nav-direct',
        group: 'Navigation',
        title: 'Direct Ops (Zero-AI Core)',
        subtitle: '1-click scenarios, Conflict Proof Trees, fenced proposals, and double-entry ledger',
        badge: activeView === 'direct-ops' ? 'Current' : '/direct-ops',
        icon: Cpu,
        run: () => onNavigate('direct-ops'),
      },
      {
        id: 'nav-studio',
        group: 'Navigation',
        title: 'AI Studio (Split Workstation)',
        subtitle: providerConfigured
          ? 'Support Console chat + live Ledger DB & Trace Waterfall'
          : 'Zero-AI status & Support Console (requires LLM key for chat)',
        badge: activeView === 'studio' ? 'Current' : '/studio',
        icon: MessageSquare,
        run: () => onNavigate('studio'),
      },
      {
        id: 'nav-ledger',
        group: 'Navigation',
        title: 'Ledger & Traces — Live Ledger DB',
        subtitle: 'Orders, shipments, settled refunds, escalations, and SHA-256 audit chain',
        badge: activeView === 'ledger' ? 'Current' : '/ledger',
        icon: Database,
        run: () => onNavigate('ledger'),
      },
      {
        id: 'nav-traces',
        group: 'Navigation',
        title: 'Ledger & Traces — Trace Waterfall',
        subtitle: 'OpenTelemetry spans for retrieval, security, tools, grounding, and sagas',
        badge: '/traces',
        icon: Activity,
        run: onOpenTraces,
      },
      {
        id: 'act-proofs',
        group: 'Actions',
        title: 'Run 100-Attack Regression Suite',
        subtitle: 'Verify hostile payloads, double-click races, and invariants via raw SQL',
        badge: 'Live Test',
        icon: ShieldCheck,
        run: onOpenProofs,
      },
      {
        id: 'act-chaos',
        group: 'Actions',
        title: state?.chaos_mode ? 'Disarm Chaos Fault Injection' : 'Arm Chaos Fault Injection',
        subtitle: 'Inject 503 retries, partial timeouts, and lost-response reconciliation',
        badge: state?.chaos_mode ? 'Armed' : 'Off',
        icon: Flame,
        run: onToggleChaos,
      },
      {
        id: 'act-verify',
        group: 'Actions',
        title: 'Verify SHA-256 Audit Chain',
        subtitle: 'Cryptographically verify every entry in the append-only audit ledger',
        icon: ShieldCheck,
        run: () => {
          onNavigate('ledger');
          onVerifyLedger();
        },
      },
      {
        id: 'act-pdf',
        group: 'Actions',
        title: 'Download Cryptographic Audit Report (PDF)',
        subtitle: 'Export zero-dependency PDF-1.4 settlement and hash-chain verification',
        icon: FileText,
        run: onDownloadPdf,
      },
      {
        id: 'act-reset',
        group: 'Actions',
        title: 'Reset Workspace Database',
        subtitle: 'Restore clean initial seeded orders, shipments, and empty audit ledger',
        icon: RotateCcw,
        run: onResetWorkspace,
      },
    ];

    if (providerConfigured) {
      for (const preset of presets) {
        items.push({
          id: `preset-${preset.id}`,
          group: 'Live AI Scenarios',
          title: preset.label,
          subtitle: preset.description,
          badge: preset.badge,
          icon: Sparkles,
          run: () => {
            onNavigate('studio');
            onRunPreset(preset);
          },
        });
      }
    }

    for (const order of (state?.orders ?? []).slice(0, 14)) {
      items.push({
        id: `order-${order.order_id}`,
        group: 'Seeded Orders',
        title: `${order.order_id} · ${order.customer_email}`,
        subtitle: `${order.tier} · ${order.status} · ${formatCents(order.total_cents, order.currency)} (Evaluate in Direct Ops)`,
        badge: order.has_injection_signal ? 'Tainted' : order.category,
        icon: Database,
        run: () => onEvaluateOrder(order),
      });
    }

    return items;
  }, [
    activeView,
    providerConfigured,
    state,
    presets,
    onNavigate,
    onOpenTraces,
    onRunPreset,
    onEvaluateOrder,
    onOpenProofs,
    onToggleChaos,
    onVerifyLedger,
    onDownloadPdf,
    onResetWorkspace,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allItems;
    return allItems.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.subtitle.toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q) ||
        (item.badge ?? '').toLowerCase().includes(q),
    );
  }, [allItems, query]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  const safeSelectedIndex = Math.min(selectedIndex, Math.max(0, filtered.length - 1));

  useEffect(() => {
    if (!open) return;
    itemRefs.current[safeSelectedIndex]?.scrollIntoView({ block: 'nearest' });
  }, [open, safeSelectedIndex]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((prev) => (filtered.length > 0 ? (prev + 1) % filtered.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((prev) =>
          filtered.length > 0 ? (prev - 1 + filtered.length) % filtered.length : 0,
        );
      } else if (e.key === 'Enter' && filtered[safeSelectedIndex]) {
        e.preventDefault();
        filtered[safeSelectedIndex].run();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, filtered, safeSelectedIndex, onClose]);

  const grouped: Array<{
    group: PaletteItem['group'];
    items: Array<{ item: PaletteItem; flatIndex: number }>;
  }> = [];
  filtered.forEach((item, flatIndex) => {
    const existing = grouped.find((g) => g.group === item.group);
    if (existing) {
      existing.items.push({ item, flatIndex });
    } else {
      grouped.push({ group: item.group, items: [{ item, flatIndex }] });
    }
  });

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="palette-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          className="fixed inset-0 z-50 flex items-start justify-center bg-ink/35 px-4 pt-[10vh] backdrop-blur-md"
          role="dialog"
          aria-modal="true"
          aria-label="Quick navigation command palette"
          onClick={onClose}
        >
          <motion.div
            key="palette-sheet"
            initial={{ opacity: 0, scale: 0.93, y: 18 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 10 }}
            transition={UXD_SPRING}
            data-lenis-prevent
            className="uxd-tactile-shell flex max-h-[76vh] w-full max-w-xl flex-col overflow-hidden rounded-3xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 border-b border-rule/80 bg-panel/85 px-4 py-3.5">
              <Search className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Jump to a view, order ID (e.g. ORD-INJ-01), or verification tool…"
                aria-label="Search views, orders, and actions"
                className="min-w-0 flex-1 bg-transparent text-sm text-ink placeholder:text-ink-muted focus:outline-none"
              />
              <motion.button
                type="button"
                whileTap={{ scale: 0.9 }}
                transition={UXD_SPRING_SNAPPY}
                onClick={onClose}
                aria-label="Close command palette"
                className="flex h-8 w-8 items-center justify-center rounded-full border border-rule bg-canvas text-ink-muted transition-colors hover:bg-inset hover:text-ink"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </motion.button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-2 ops-scroll">
              {grouped.length === 0 ? (
                <div className="px-4 py-10 text-center text-xs text-ink-muted">
                  No matching views or orders. Try “Direct Ops”, “ORD-INJ-01”, or “Chaos”.
                </div>
              ) : (
                grouped.map((sec) => (
                  <div key={sec.group} className="mb-2 last:mb-0">
                    <div className="px-3 py-1.5 text-[11px] font-medium text-ink-muted">
                      {sec.group}
                    </div>
                    <div className="space-y-0.5">
                      {sec.items.map(({ item, flatIndex }) => {
                        const Icon = item.icon;
                        const active = flatIndex === safeSelectedIndex;
                        return (
                          <motion.button
                            key={item.id}
                            ref={(el) => {
                              itemRefs.current[flatIndex] = el;
                            }}
                            type="button"
                            whileTap={{ scale: 0.985 }}
                            transition={UXD_SPRING_SNAPPY}
                            onMouseEnter={() => setSelectedIndex(flatIndex)}
                            onClick={() => {
                              item.run();
                              onClose();
                            }}
                            className={`relative flex min-h-[44px] w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left transition-colors ${
                              active ? 'text-ink' : 'text-ink-secondary'
                            }`}
                          >
                            {active && (
                              <motion.span
                                layoutId="palette-active-row"
                                transition={UXD_SPRING}
                                aria-hidden="true"
                                className="absolute inset-0 rounded-xl bg-inset/90 shadow-2xs ring-1 ring-rule/80"
                              />
                            )}
                            <div className="relative z-10 flex min-w-0 items-center gap-3">
                              <span
                                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition-colors ${
                                  active
                                    ? 'border-rule-strong bg-panel text-ink shadow-2xs'
                                    : 'border-rule bg-canvas text-ink-muted'
                                }`}
                              >
                                <Icon className="h-4 w-4" aria-hidden="true" />
                              </span>
                              <div className="min-w-0">
                                <div className="truncate text-[13px] font-semibold text-ink">
                                  {item.title}
                                </div>
                                <div className="truncate text-[11.5px] text-ink-muted">
                                  {item.subtitle}
                                </div>
                              </div>
                            </div>
                            <div className="relative z-10 flex shrink-0 items-center gap-2">
                              {item.badge && (
                                <span className="rounded-full border border-rule bg-panel px-2 py-0.5 font-mono text-[10.5px] text-ink-secondary">
                                  {item.badge}
                                </span>
                              )}
                              {active && (
                                <ArrowRight className="h-3.5 w-3.5 text-ink" aria-hidden="true" />
                              )}
                            </div>
                          </motion.button>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="flex items-center justify-between border-t border-rule/80 bg-canvas/85 px-4 py-2 text-[11px] text-ink-muted">
              <span>↑↓ Navigate · Enter Select · Esc Close</span>
              <span className="font-mono">⌘K / Ctrl+K</span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
