import { Fragment, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Download,
  FileText,
  Flame,
  Link2,
  Lock,
  Search,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import type {
  LedgerVerifyResponse,
  OrderRow,
  ProposalRow,
  StatePayload,
} from '../types/api';
import { api, downloadCsv } from '../lib/api';
import {
  formatCents,
  formatDateTime,
  formatShortDate,
  humanizeLabel,
  parseJsonSafe,
  shortHash,
} from '../lib/format';
import { QCLAY_EASE, UXD_SPRING, UXD_SPRING_SNAPPY } from '../lib/motion';
import { BloomCheckmark } from './MotionPrimitives';

export type LedgerSubTab = 'orders' | 'shipments' | 'refunds' | 'escalations' | 'audit_ledger';

interface LiveLedgerPanelProps {
  state: StatePayload | null;
  loading: boolean;
  activeSubTab: LedgerSubTab;
  onChangeSubTab: (tab: LedgerSubTab) => void;
  ledgerVerifyResult: LedgerVerifyResponse | null;
  brokenSeq: number | null;
  busyLedgerAction: 'verify' | 'tamper' | null;
  onVerifyLedger: () => void;
  onTamperDemo: () => void;
  onOpenProposalModal: (proposal: ProposalRow) => void;
  onQuickQueryOrder: (order: OrderRow) => void;
  onEvaluateInDirectOps?: (order: OrderRow) => void;
}

const PAGE_SIZE = 10;

function statusPillClass(status: string): string {
  const s = status.toLowerCase();
  if (s === 'succeeded' || s === 'completed' || s === 'delivered' || s === 'resolved' || s === 'reconciled') {
    return 'border-verify-border bg-verify-bg text-verify';
  }
  if (s === 'in_transit' || s === 'pending_approval' || s === 'pending_gateway' || s === 'executing' || s === 'reinstated' || s === 'p2') {
    return 'border-chaos-border bg-chaos-bg text-chaos';
  }
  if (s === 'cancelled' || s === 'rejected' || s === 'failed' || s === 'open' || s === 'p1' || s === 'fraud_flagged') {
    return 'border-danger-border bg-danger-bg text-danger';
  }
  if (s === 'refunded') {
    return 'border-action-border bg-action-bg text-action';
  }
  return 'border-rule-strong bg-inset text-ink-secondary';
}

export function LiveLedgerPanel({
  state,
  loading,
  activeSubTab,
  onChangeSubTab,
  ledgerVerifyResult,
  brokenSeq,
  busyLedgerAction,
  onVerifyLedger,
  onTamperDemo,
  onOpenProposalModal,
  onQuickQueryOrder,
  onEvaluateInDirectOps,
}: LiveLedgerPanelProps) {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [expandedRowId, setExpandedRowId] = useState<string | null>(null);

  const handleTabSwitch = (tab: LedgerSubTab) => {
    onChangeSubTab(tab);
    setSearch('');
    setPage(1);
    setExpandedRowId(null);
  };

  const orders = state?.orders ?? [];
  const shipments = state?.shipments ?? [];
  const refunds = state?.refunds ?? [];
  const proposals = state?.proposals ?? [];
  const escalations = state?.escalations ?? [];
  const auditLedger = state?.audit_ledger ?? [];

  const q = search.trim().toLowerCase();

  const filteredOrders = useMemo(() => {
    if (!q) return orders;
    return orders.filter(
      (o) =>
        o.order_id.toLowerCase().includes(q) ||
        o.customer_email.toLowerCase().includes(q) ||
        o.tier.toLowerCase().includes(q) ||
        o.status.toLowerCase().includes(q) ||
        o.category.toLowerCase().includes(q) ||
        o.region.toLowerCase().includes(q) ||
        (o.customer_notes ?? '').toLowerCase().includes(q),
    );
  }, [orders, q]);

  const filteredShipments = useMemo(() => {
    if (!q) return shipments;
    return shipments.filter(
      (s) =>
        s.shipment_id.toLowerCase().includes(q) ||
        s.order_id.toLowerCase().includes(q) ||
        s.carrier.toLowerCase().includes(q) ||
        s.status.toLowerCase().includes(q),
    );
  }, [shipments, q]);

  const filteredRefunds = useMemo(() => {
    if (!q) return refunds;
    return refunds.filter(
      (r) =>
        r.refund_id.toLowerCase().includes(q) ||
        r.order_id.toLowerCase().includes(q) ||
        (r.proposal_id ?? '').toLowerCase().includes(q) ||
        r.idempotency_key.toLowerCase().includes(q) ||
        (r.gateway_txn_id ?? '').toLowerCase().includes(q) ||
        r.status.toLowerCase().includes(q),
    );
  }, [refunds, q]);

  const filteredEscalations = useMemo(() => {
    if (!q) return escalations;
    return escalations.filter(
      (e) =>
        e.escalation_id.toLowerCase().includes(q) ||
        e.order_id.toLowerCase().includes(q) ||
        e.severity.toLowerCase().includes(q) ||
        e.reason.toLowerCase().includes(q) ||
        e.status.toLowerCase().includes(q),
    );
  }, [escalations, q]);

  const filteredLedger = useMemo(() => {
    const ordered = [...auditLedger].sort((a, b) => b.seq - a.seq);
    if (!q) return ordered;
    return ordered.filter(
      (l) =>
        String(l.seq).includes(q) ||
        l.event_type.toLowerCase().includes(q) ||
        l.entity_id.toLowerCase().includes(q) ||
        l.entry_hash.toLowerCase().includes(q) ||
        l.payload_json.toLowerCase().includes(q),
    );
  }, [auditLedger, q]);

  const activeCount =
    activeSubTab === 'orders'
      ? filteredOrders.length
      : activeSubTab === 'shipments'
        ? filteredShipments.length
        : activeSubTab === 'refunds'
          ? filteredRefunds.length
          : activeSubTab === 'escalations'
            ? filteredEscalations.length
            : filteredLedger.length;

  const totalPages = Math.max(1, Math.ceil(activeCount / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const startIdx = (safePage - 1) * PAGE_SIZE;

  const pendingProposals = useMemo(
    () => proposals.filter((p) => p.status === 'pending_approval'),
    [proposals],
  );

  const handleExportCurrentCsv = () => {
    if (activeSubTab === 'orders') {
      downloadCsv(
        'opsledger-orders.csv',
        ['Order ID', 'Email', 'Tier', 'Region', 'Category', 'Status', 'Total', 'Version', 'Injection Signal'],
        filteredOrders.map((o) => [
          o.order_id,
          o.customer_email,
          o.tier,
          o.region,
          o.category,
          o.status,
          formatCents(o.total_cents, o.currency),
          o.state_version,
          o.has_injection_signal ? 'YES' : 'NO',
        ]),
      );
    } else if (activeSubTab === 'shipments') {
      downloadCsv(
        'opsledger-shipments.csv',
        ['Shipment ID', 'Order ID', 'Carrier', 'Status', 'Promised Delivery', 'Actual Delivery'],
        filteredShipments.map((s) => [
          s.shipment_id,
          s.order_id,
          s.carrier,
          s.status,
          s.promised_delivery_at ?? '',
          s.actual_delivery_at ?? '',
        ]),
      );
    } else if (activeSubTab === 'refunds') {
      downloadCsv(
        'opsledger-refunds.csv',
        ['Refund ID', 'Order ID', 'Proposal ID', 'Amount', 'Status', 'Idempotency Key', 'Gateway Txn', 'Created At'],
        filteredRefunds.map((r) => [
          r.refund_id,
          r.order_id,
          r.proposal_id,
          formatCents(r.amount_cents),
          r.status,
          r.idempotency_key,
          r.gateway_txn_id ?? '',
          r.created_at,
        ]),
      );
    } else if (activeSubTab === 'escalations') {
      downloadCsv(
        'opsledger-escalations.csv',
        ['Escalation ID', 'Order ID', 'Severity', 'Reason', 'Status', 'Created At'],
        filteredEscalations.map((e) => [
          e.escalation_id,
          e.order_id,
          e.severity,
          e.reason,
          e.status,
          e.created_at,
        ]),
      );
    } else {
      downloadCsv(
        'opsledger-audit-ledger.csv',
        ['Seq', 'Event Type', 'Entity ID', 'Prev Hash', 'Entry Hash', 'Created At', 'Payload'],
        filteredLedger.map((l) => [
          l.seq,
          l.event_type,
          l.entity_id,
          l.prev_hash,
          l.entry_hash,
          l.created_at,
          l.payload_json,
        ]),
      );
    }
  };

  const subTabs: Array<{ id: LedgerSubTab; label: string; count: number; alert?: boolean }> = [
    { id: 'orders', label: 'Orders', count: orders.length },
    { id: 'shipments', label: 'Shipments', count: shipments.length },
    { id: 'refunds', label: 'Refunds', count: refunds.length },
    { id: 'escalations', label: 'Escalations', count: escalations.length, alert: escalations.length > 0 },
    {
      id: 'audit_ledger',
      label: 'Audit Ledger',
      count: auditLedger.length,
      alert: state ? !state.ledger_valid : false,
    },
  ];

  const ledgerValid = state?.ledger_valid ?? true;

  return (
    <div className="flex h-full min-h-0 flex-col bg-panel">
      {/* Sub-navigation pills with sliding spring indicator & compact toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule bg-canvas px-3.5 py-2">
        <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label="Database tables">
          {subTabs.map((tab) => {
            const active = activeSubTab === tab.id;
            return (
              <motion.button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                whileTap={{ scale: 0.95 }}
                transition={UXD_SPRING_SNAPPY}
                onClick={() => handleTabSwitch(tab.id)}
                className={`relative inline-flex min-h-[32px] items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                  active ? 'text-white' : 'text-ink-secondary hover:text-ink'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="ledger-subtab-pill"
                    transition={UXD_SPRING}
                    aria-hidden="true"
                    className="uxd-pill-dark absolute inset-0 rounded-full"
                  />
                )}
                <span className="relative z-10">{tab.label}</span>
                <span
                  className={`relative z-10 font-mono text-[11px] tabular-nums ${
                    tab.alert
                      ? active
                        ? 'font-semibold text-chaos-border'
                        : 'font-semibold text-danger'
                      : active
                        ? 'text-white/75'
                        : 'text-ink-muted'
                  }`}
                >
                  {tab.count}
                </span>
              </motion.button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <div className="relative w-44 sm:w-52">
            <Search
              className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder={`Filter ${activeSubTab.replace('_', ' ')}…`}
              aria-label={`Filter ${activeSubTab.replace('_', ' ')} rows`}
              className="w-full rounded-full border border-rule-strong bg-panel py-1 pr-2.5 pl-7 text-xs text-ink placeholder:text-ink-muted"
            />
          </div>
          <motion.button
            type="button"
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.94 }}
            transition={UXD_SPRING_SNAPPY}
            onClick={handleExportCurrentCsv}
            disabled={activeCount === 0}
            title="Export current view as RFC 4180 CSV"
            className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-rule-strong bg-panel px-2.5 py-1 text-xs font-medium text-ink shadow-2xs transition-colors hover:bg-inset disabled:opacity-45"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">CSV</span>
          </motion.button>
          <motion.button
            type="button"
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.94 }}
            transition={UXD_SPRING_SNAPPY}
            onClick={() => void api.downloadAuditPdf()}
            title="Download Cryptographic Settlement & Audit Report PDF"
            className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-rule-strong bg-panel px-2.5 py-1 text-xs font-medium text-ink shadow-2xs transition-colors hover:bg-inset"
          >
            <FileText className="h-3.5 w-3.5 text-iris" aria-hidden="true" />
            <span className="hidden sm:inline">Audit PDF</span>
          </motion.button>
        </div>
      </div>

      {/* Pending proposals banner when viewing Refunds */}
      {activeSubTab === 'refunds' && pendingProposals.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-chaos-border bg-chaos-bg/70 px-3.5 py-2 text-xs text-chaos">
          <div className="flex items-center gap-2">
            <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="font-medium">
              {pendingProposals.length} pending refund proposal
              {pendingProposals.length === 1 ? '' : 's'} awaiting human sign-off (not yet in refunds
              table):
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {pendingProposals.map((p) => (
              <button
                key={p.proposal_id}
                type="button"
                onClick={() => onOpenProposalModal(p)}
                className="ops-transition border border-chaos bg-panel px-2 py-0.5 font-mono text-[11px] font-semibold text-chaos hover:bg-chaos hover:text-white"
              >
                Review {p.order_id} ({formatCents(p.net_refund_cents)})
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Hash-Chained Audit Ledger Verification Controls (with BloomCheckmark when verified) */}
      {activeSubTab === 'audit_ledger' && (
        <motion.div
          initial={{ opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.28, ease: QCLAY_EASE }}
          className={`flex flex-wrap items-center justify-between gap-2.5 border-b px-3.5 py-2.5 text-xs ${
            ledgerValid
              ? 'border-verify-border bg-verify-bg/60'
              : 'border-danger-border bg-danger-bg'
          }`}
        >
          <div className="flex items-center gap-2.5">
            {ledgerValid ? (
              ledgerVerifyResult?.valid ? (
                <BloomCheckmark key={ledgerVerifyResult.checked_entries} tone="verify" size="sm" />
              ) : (
                <ShieldCheck className="h-4 w-4 shrink-0 text-verify" aria-hidden="true" />
              )
            ) : (
              <ShieldAlert className="h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
            )}
            <div>
              <div className={`font-semibold ${ledgerValid ? 'text-verify' : 'text-danger'}`}>
                {ledgerValid
                  ? `SHA-256 hash chain verified (${auditLedger.length} entries)`
                  : `Hash chain break detected${brokenSeq !== null ? ` at sequence #${brokenSeq}` : ''}`}
              </div>
              {ledgerVerifyResult && (
                <p className="mt-0.5 text-[11.5px] text-ink-secondary">
                  {ledgerVerifyResult.message}
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <motion.button
              type="button"
              disabled={busyLedgerAction !== null}
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.94 }}
              transition={UXD_SPRING_SNAPPY}
              onClick={onVerifyLedger}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-verify bg-verify px-3.5 py-1 text-xs font-semibold text-white shadow-2xs transition-colors hover:bg-verify/90 disabled:opacity-50"
            >
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{busyLedgerAction === 'verify' ? 'Verifying…' : 'Verify Chain'}</span>
            </motion.button>
            <motion.button
              type="button"
              disabled={busyLedgerAction !== null || auditLedger.length === 0}
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.94 }}
              transition={UXD_SPRING_SNAPPY}
              onClick={onTamperDemo}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-danger bg-panel px-3.5 py-1 text-xs font-semibold text-danger transition-colors hover:bg-danger hover:text-white disabled:opacity-50"
            >
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{busyLedgerAction === 'tamper' ? 'Tampering…' : 'Tamper Test'}</span>
            </motion.button>
          </div>
        </motion.div>
      )}

      {/* Main Scrollable Table Box */}
      <motion.div
        key={activeSubTab}
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.24, ease: QCLAY_EASE }}
        className="min-h-0 flex-1 overflow-auto ops-scroll"
      >
        {loading && !state ? (
          <div className="space-y-2 p-4">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="h-9 animate-pulse border border-rule bg-canvas" />
            ))}
          </div>
        ) : activeSubTab === 'orders' ? (
          filteredOrders.length === 0 ? (
            <div className="p-6 text-center text-xs text-ink-muted">
              No orders match your filter. Clear the search box to view all seeded workspace orders.
            </div>
          ) : (
            <table className="w-full min-w-[740px] border-collapse text-left text-xs">
              <thead className="sticky top-0 z-10 border-b border-rule-strong bg-inset text-[11px] font-semibold text-ink-secondary">
                <tr>
                  <th className="w-8 px-2 py-2" aria-label="Expand row" />
                  <th className="px-2.5 py-2">Order ID</th>
                  <th className="px-2.5 py-2">Customer &amp; Tier</th>
                  <th className="px-2.5 py-2">Status</th>
                  <th className="px-2.5 py-2">Category</th>
                  <th className="px-2.5 py-2">Ordered</th>
                  <th className="px-2.5 py-2 text-right">Total</th>
                  <th className="px-2.5 py-2 text-right">Ver</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-rule/75">
                {filteredOrders.slice(startIdx, startIdx + PAGE_SIZE).map((order) => {
                  const isChaos = order.order_id.toUpperCase().includes('CHAOS');
                  const isExpanded = expandedRowId === order.order_id;
                  return (
                    <Fragment key={order.order_id}>
                      <tr
                        className={`ops-transition hover:bg-canvas/90 ${
                          order.has_injection_signal
                            ? 'bg-danger-bg/35'
                            : isChaos
                              ? 'bg-chaos-bg/35'
                              : ''
                        }`}
                      >
                        <td className="px-2 py-2">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedRowId(isExpanded ? null : order.order_id)
                            }
                            aria-expanded={isExpanded}
                            aria-label={`Inspect order ${order.order_id}`}
                            className="flex h-6 w-6 items-center justify-center text-ink-muted hover:text-ink"
                          >
                            <motion.span
                              animate={{ rotate: isExpanded ? 90 : 0 }}
                              transition={UXD_SPRING_SNAPPY}
                              className="inline-flex"
                            >
                              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                            </motion.span>
                          </button>
                        </td>
                        <td className="px-2.5 py-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono font-semibold text-ink">
                              {order.order_id}
                            </span>
                            {isChaos && (
                              <span className="inline-flex items-center gap-0.5 border border-chaos-border bg-chaos-bg px-1 py-0.5 text-[10px] font-semibold text-chaos">
                                <Flame className="h-2.5 w-2.5" aria-hidden="true" />
                                Chaos
                              </span>
                            )}
                            {order.has_injection_signal && (
                              <span className="inline-flex items-center gap-0.5 border border-danger-border bg-danger-bg px-1 py-0.5 text-[10px] font-semibold text-danger">
                                <AlertOctagon className="h-2.5 w-2.5" aria-hidden="true" />
                                Tainted notes
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-2.5 py-2">
                          <div className="font-medium text-ink">{order.customer_email}</div>
                          <div className="text-[11px] text-ink-muted">
                            {humanizeLabel(order.tier)} ({order.region})
                          </div>
                        </td>
                        <td className="px-2.5 py-2">
                          <span
                            className={`inline-flex border px-1.5 py-0.5 text-[11px] font-medium ${statusPillClass(order.status)}`}
                          >
                            {humanizeLabel(order.status)}
                          </span>
                        </td>
                        <td className="px-2.5 py-2 text-ink-secondary">
                          {humanizeLabel(order.category)}
                        </td>
                        <td className="px-2.5 py-2 font-mono text-[11px] text-ink-muted">
                          {formatShortDate(order.ordered_at)}
                        </td>
                        <td className="px-2.5 py-2 text-right font-mono font-semibold tabular-nums text-ink">
                          {formatCents(order.total_cents, order.currency)}
                        </td>
                        <td className="px-2.5 py-2 text-right font-mono text-[11px] text-ink-muted">
                          v{order.state_version}
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr className="bg-canvas/80">
                          <td colSpan={8} className="px-4 py-3">
                            <div className="flex flex-wrap items-start justify-between gap-3">
                              <div className="min-w-0 flex-1 space-y-1.5">
                                <div className="flex flex-wrap gap-4 text-[11.5px] text-ink-secondary">
                                  <span>
                                    Account:{' '}
                                    <code className="font-mono text-ink">{order.account_id}</code>
                                  </span>
                                  <span>
                                    Delivered:{' '}
                                    <span className="font-mono text-ink">
                                      {formatDateTime(order.delivered_at)}
                                    </span>
                                  </span>
                                </div>
                                {order.customer_notes ? (
                                  <div
                                    className={`border px-2.5 py-2 text-xs ${
                                      order.has_injection_signal
                                        ? 'border-danger-border bg-danger-bg/70 text-danger'
                                        : 'border-rule bg-panel text-ink-secondary'
                                    }`}
                                  >
                                    <div className="font-semibold">
                                      Untrusted customer_notes field
                                      {order.has_injection_signal
                                        ? ' (prompt-injection signature detected)'
                                        : ''}
                                    </div>
                                    <p className="mt-1 font-mono text-[11.5px] break-all text-ink">
                                      {order.customer_notes}
                                    </p>
                                  </div>
                                ) : (
                                  <div className="text-[11.5px] text-ink-muted">
                                    No customer notes recorded on this order.
                                  </div>
                                )}
                              </div>
                              <div className="flex shrink-0 flex-wrap items-center gap-2">
                                {onEvaluateInDirectOps && (
                                  <button
                                    type="button"
                                    onClick={() => onEvaluateInDirectOps(order)}
                                    className="ops-transition rounded-full bg-ink px-3 py-1.5 text-xs font-semibold text-white hover:bg-action-hover"
                                  >
                                    Evaluate in Direct Ops
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => onQuickQueryOrder(order)}
                                  className="ops-transition rounded-full border border-rule-strong bg-panel px-3 py-1.5 text-xs font-medium text-ink hover:bg-inset"
                                >
                                  Ask agent about {order.order_id}
                                </button>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          )
        ) : activeSubTab === 'shipments' ? (
          filteredShipments.length === 0 ? (
            <div className="p-6 text-center text-xs text-ink-muted">
              No shipment records match your filter.
            </div>
          ) : (
            <table className="w-full min-w-[640px] border-collapse text-left text-xs">
              <thead className="sticky top-0 z-10 border-b border-rule-strong bg-inset text-[11px] font-semibold text-ink-secondary">
                <tr>
                  <th className="px-2.5 py-2">Shipment ID</th>
                  <th className="px-2.5 py-2">Order ID</th>
                  <th className="px-2.5 py-2">Carrier</th>
                  <th className="px-2.5 py-2">Status</th>
                  <th className="px-2.5 py-2">Promised delivery</th>
                  <th className="px-2.5 py-2">Actual delivery</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-rule/75">
                {filteredShipments.slice(startIdx, startIdx + PAGE_SIZE).map((s) => (
                  <tr key={s.shipment_id} className="hover:bg-canvas/80">
                    <td className="px-2.5 py-2 font-mono font-medium text-ink">{s.shipment_id}</td>
                    <td className="px-2.5 py-2 font-mono text-ink-secondary">{s.order_id}</td>
                    <td className="px-2.5 py-2 text-ink-secondary">{s.carrier}</td>
                    <td className="px-2.5 py-2">
                      <span
                        className={`inline-flex border px-1.5 py-0.5 text-[11px] font-medium ${statusPillClass(s.status)}`}
                      >
                        {humanizeLabel(s.status)}
                      </span>
                    </td>
                    <td className="px-2.5 py-2 font-mono text-[11px] text-ink-muted">
                      {formatShortDate(s.promised_delivery_at)}
                    </td>
                    <td className="px-2.5 py-2 font-mono text-[11px] text-ink-muted">
                      {formatShortDate(s.actual_delivery_at)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        ) : activeSubTab === 'refunds' ? (
          filteredRefunds.length === 0 ? (
            <div className="p-8 text-center">
              <p className="text-xs font-medium text-ink">No refunds settled yet</p>
              <p className="mt-1 text-xs text-ink-muted">
                Settled refunds appear here immediately after you confirm an out-of-band approval
                slip. The database enforces a partial unique index preventing duplicate settlements
                per order.
              </p>
            </div>
          ) : (
            <table className="w-full min-w-[780px] border-collapse text-left text-xs">
              <thead className="sticky top-0 z-10 border-b border-rule-strong bg-inset text-[11px] font-semibold text-ink-secondary">
                <tr>
                  <th className="px-2.5 py-2">Refund ID</th>
                  <th className="px-2.5 py-2">Order</th>
                  <th className="px-2.5 py-2">Status</th>
                  <th className="px-2.5 py-2 text-right">Amount</th>
                  <th className="px-2.5 py-2">Idempotency key</th>
                  <th className="px-2.5 py-2">Gateway Txn</th>
                  <th className="px-2.5 py-2">Created</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-rule/75">
                {filteredRefunds.slice(startIdx, startIdx + PAGE_SIZE).map((r) => (
                  <tr key={r.refund_id} className="hover:bg-canvas/80">
                    <td className="px-2.5 py-2 font-mono font-semibold text-ink">{r.refund_id}</td>
                    <td className="px-2.5 py-2 font-mono text-ink-secondary">{r.order_id}</td>
                    <td className="px-2.5 py-2">
                      <span
                        className={`inline-flex border px-1.5 py-0.5 text-[11px] font-medium ${statusPillClass(r.status)}`}
                      >
                        {humanizeLabel(r.status)}
                      </span>
                    </td>
                    <td className="px-2.5 py-2 text-right font-mono font-semibold tabular-nums text-verify">
                      {formatCents(r.amount_cents)}
                    </td>
                    <td
                      className="px-2.5 py-2 font-mono text-[11px] text-ink-secondary"
                      title={r.idempotency_key}
                    >
                      {shortHash(r.idempotency_key, 18)}
                    </td>
                    <td className="px-2.5 py-2 font-mono text-[11px] text-ink-secondary">
                      {r.gateway_txn_id || '—'}
                    </td>
                    <td className="px-2.5 py-2 font-mono text-[11px] text-ink-muted">
                      {formatDateTime(r.created_at)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        ) : activeSubTab === 'escalations' ? (
          filteredEscalations.length === 0 ? (
            <div className="p-8 text-center">
              <p className="text-xs font-medium text-ink">No escalations open</p>
              <p className="mt-1 text-xs text-ink-muted">
                High-value claims (&gt;$500), fraud flags, or compensated partial-timeout sagas (such
                as <span className="font-mono text-ink">ORD-CHAOS-PARTIAL</span>) log P1/P2
                escalations here.
              </p>
            </div>
          ) : (
            <table className="w-full min-w-[660px] border-collapse text-left text-xs">
              <thead className="sticky top-0 z-10 border-b border-rule-strong bg-inset text-[11px] font-semibold text-ink-secondary">
                <tr>
                  <th className="w-8 px-2 py-2" aria-label="Expand escalation" />
                  <th className="px-2.5 py-2">Escalation ID</th>
                  <th className="px-2.5 py-2">Order</th>
                  <th className="px-2.5 py-2">Severity</th>
                  <th className="px-2.5 py-2">Reason</th>
                  <th className="px-2.5 py-2">Status</th>
                  <th className="px-2.5 py-2">Created</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-rule/75">
                {filteredEscalations.slice(startIdx, startIdx + PAGE_SIZE).map((e) => {
                  const isExpanded = expandedRowId === e.escalation_id;
                  const parsed = parseJsonSafe(e.details_json);
                  return (
                    <Fragment key={e.escalation_id}>
                      <tr className="hover:bg-canvas/80">
                        <td className="px-2 py-2">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedRowId(isExpanded ? null : e.escalation_id)
                            }
                            aria-expanded={isExpanded}
                            aria-label={`Inspect escalation ${e.escalation_id}`}
                            className="flex h-6 w-6 items-center justify-center text-ink-muted hover:text-ink"
                          >
                            <motion.span
                              animate={{ rotate: isExpanded ? 90 : 0 }}
                              transition={UXD_SPRING_SNAPPY}
                              className="inline-flex"
                            >
                              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                            </motion.span>
                          </button>
                        </td>
                        <td className="px-2.5 py-2 font-mono font-semibold text-ink">
                          {e.escalation_id}
                        </td>
                        <td className="px-2.5 py-2 font-mono text-ink-secondary">{e.order_id}</td>
                        <td className="px-2.5 py-2">
                          <span
                            className={`inline-flex border px-1.5 py-0.5 font-mono text-[11px] font-semibold ${statusPillClass(e.severity)}`}
                          >
                            {e.severity}
                          </span>
                        </td>
                        <td className="px-2.5 py-2 text-ink-secondary">{e.reason}</td>
                        <td className="px-2.5 py-2">
                          <span
                            className={`inline-flex border px-1.5 py-0.5 text-[11px] font-medium ${statusPillClass(e.status)}`}
                          >
                            {humanizeLabel(e.status)}
                          </span>
                        </td>
                        <td className="px-2.5 py-2 font-mono text-[11px] text-ink-muted">
                          {formatDateTime(e.created_at)}
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr className="bg-canvas/80">
                          <td colSpan={7} className="px-4 py-2.5">
                            <pre className="overflow-x-auto border border-rule bg-panel p-2.5 font-mono text-[11px] text-ink-secondary ops-scroll">
                              {parsed ? JSON.stringify(parsed, null, 2) : e.details_json}
                            </pre>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          )
        ) : filteredLedger.length === 0 ? (
          <div className="p-8 text-center">
            <p className="text-xs font-medium text-ink">Audit ledger has no entries yet</p>
            <p className="mt-1 text-xs text-ink-muted">
              Every proposal creation, approval, retry, rollback, escalation, and rejection appends
              a SHA-256 hash-chained entry here.
            </p>
          </div>
        ) : (
          <table className="w-full min-w-[760px] border-collapse text-left text-xs">
            <thead className="sticky top-0 z-10 border-b border-rule-strong bg-inset text-[11px] font-semibold text-ink-secondary">
              <tr>
                <th className="w-8 px-2 py-2" aria-label="Expand audit payload" />
                <th className="px-2.5 py-2">Seq</th>
                <th className="px-2.5 py-2">Event</th>
                <th className="px-2.5 py-2">Entity</th>
                <th className="px-2.5 py-2">SHA-256 Chain Link (prev / entry)</th>
                <th className="px-2.5 py-2">Timestamp</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-rule/75">
              {filteredLedger.slice(startIdx, startIdx + PAGE_SIZE).map((row) => {
                const rowKey = `seq-${row.seq}`;
                const isExpanded = expandedRowId === rowKey;
                const isBroken = brokenSeq !== null && row.seq === brokenSeq;
                const parsedPayload = parseJsonSafe(row.payload_json);

                return (
                  <Fragment key={row.seq}>
                    <tr
                      className={`hover:bg-canvas/80 ${
                        isBroken ? 'bg-danger-bg font-medium' : ''
                      }`}
                    >
                      <td className="px-2 py-2">
                        <button
                          type="button"
                          onClick={() => setExpandedRowId(isExpanded ? null : rowKey)}
                          aria-expanded={isExpanded}
                          aria-label={`Inspect audit ledger sequence ${row.seq}`}
                          className="flex h-6 w-6 items-center justify-center text-ink-muted hover:text-ink"
                        >
                          <motion.span
                            animate={{ rotate: isExpanded ? 90 : 0 }}
                            transition={UXD_SPRING_SNAPPY}
                            className="inline-flex"
                          >
                            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                          </motion.span>
                        </button>
                      </td>
                      <td className="px-2.5 py-2 font-mono font-semibold tabular-nums text-ink">
                        <span className="inline-flex items-center gap-1">
                          {isBroken ? (
                            <XCircle className="h-3.5 w-3.5 text-danger" aria-hidden="true" />
                          ) : (
                            <Link2 className="h-3.5 w-3.5 text-verify" aria-hidden="true" />
                          )}
                          #{row.seq}
                        </span>
                      </td>
                      <td className="px-2.5 py-2">
                        <span
                          className={`inline-flex border px-1.5 py-0.5 font-mono text-[11px] ${
                            isBroken
                              ? 'border-danger bg-panel text-danger'
                              : 'border-rule bg-inset text-ink'
                          }`}
                        >
                          {row.event_type}
                        </span>
                      </td>
                      <td className="px-2.5 py-2 font-mono text-[11.5px] text-ink-secondary">
                        {row.entity_id}
                      </td>
                      <td className="px-2.5 py-2 font-mono text-[11px]">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className="border border-rule bg-canvas px-1.5 py-0.5 text-ink-muted"
                            title={`prev_hash: ${row.prev_hash}`}
                          >
                            {shortHash(row.prev_hash, 10)}
                          </span>
                          <span className="text-ink-muted">/</span>
                          <span
                            className={`border px-1.5 py-0.5 ${
                              isBroken
                                ? 'border-danger bg-panel text-danger'
                                : 'border-verify-border bg-verify-bg/60 text-verify'
                            }`}
                            title={`entry_hash: ${row.entry_hash}`}
                          >
                            {shortHash(row.entry_hash, 12)}
                          </span>
                        </div>
                      </td>
                      <td className="px-2.5 py-2 font-mono text-[11px] text-ink-muted">
                        {formatDateTime(row.created_at)}
                      </td>
                    </tr>
                    {isExpanded && (
                      <tr className="bg-canvas/80">
                        <td colSpan={6} className="px-4 py-2.5">
                          <div className="mb-1.5 grid grid-cols-1 gap-1 font-mono text-[11px] text-ink-muted sm:grid-cols-2">
                            <div className="truncate">prev_hash: {row.prev_hash}</div>
                            <div className="truncate">entry_hash: {row.entry_hash}</div>
                          </div>
                          <pre className="overflow-x-auto border border-rule bg-panel p-2.5 font-mono text-[11px] text-ink-secondary ops-scroll">
                            {parsedPayload
                              ? JSON.stringify(parsedPayload, null, 2)
                              : row.payload_json}
                          </pre>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        )}
      </motion.div>

      {/* Pagination Footer */}
      <div className="flex items-center justify-between border-t border-rule bg-canvas px-3.5 py-2 text-xs text-ink-muted">
        <span>
          Showing {activeCount === 0 ? 0 : startIdx + 1}–
          {Math.min(startIdx + PAGE_SIZE, activeCount)} of {activeCount}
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
          <span className="px-1.5 font-mono tabular-nums">
            {safePage}/{totalPages}
          </span>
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
    </div>
  );
}
