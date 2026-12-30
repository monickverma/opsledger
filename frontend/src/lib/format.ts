/**
 * Display formatters for integer-cent financial figures, timestamps, and hashes.
 * All arithmetic remains strictly integer-cents on the backend; division by 100
 * occurs solely at the string formatting boundary.
 */
export function formatCents(cents: number | null | undefined, currency = 'USD'): string {
  if (cents === null || cents === undefined || Number.isNaN(cents)) {
    return '—';
  }
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(Math.trunc(cents));
  const dollars = Math.floor(abs / 100);
  const remainder = abs % 100;
  const formattedDollars = dollars.toLocaleString('en-US');
  const formattedCents = String(remainder).padStart(2, '0');
  if (currency.toUpperCase() === 'USD') {
    return `${sign}$${formattedDollars}.${formattedCents}`;
  }
  return `${sign}${currency.toUpperCase()} ${formattedDollars}.${formattedCents}`;
}

export function formatMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || Number.isNaN(ms)) {
    return '—';
  }
  if (ms === 0) {
    return '0 ms';
  }
  if (ms < 1000) {
    return `${Math.round(ms)} ms`;
  }
  return `${(ms / 1000).toFixed(2)} s`;
}

export function formatUsd(usd: number | null | undefined): string {
  if (usd === null || usd === undefined || Number.isNaN(usd)) {
    return '$0.0000';
  }
  if (usd === 0) {
    return '$0.0000';
  }
  if (usd < 0.01) {
    return `$${usd.toFixed(4)}`;
  }
  return `$${usd.toFixed(3)}`;
}

export function formatShortDate(iso: string | null | undefined): string {
  if (!iso) {
    return '—';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) {
    return '—';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function shortHash(hash: string | null | undefined, length = 12): string {
  if (!hash) {
    return '—';
  }
  if (hash.length <= length) {
    return hash;
  }
  return `${hash.slice(0, length)}…`;
}

export function humanizeLabel(value: string | null | undefined): string {
  if (!value) {
    return '—';
  }
  const map: Record<string, string> = {
    pending_approval: 'Pending approval',
    pending_gateway: 'Pending gateway',
    in_transit: 'In transit',
    final_sale: 'Final sale',
    cancel_and_refund: 'Cancel & refund',
    refund_only: 'Refund',
    compensated_and_escalated: 'Compensated & escalated',
    deduplicated: 'Deduplicated',
    reconciled: 'Reconciled',
    succeeded: 'Settled',
    completed: 'Settled',
    rejected: 'Rejected',
    conflict: 'Conflict',
    executing: 'Executing',
    reinstated: 'Reinstated',
    cancelled: 'Cancelled',
    delivered: 'Delivered',
    refunded: 'Refunded',
    open: 'Open',
    resolved: 'Resolved',
    wrong_item: 'Wrong item',
    changed_mind: 'Changed mind',
    late_delivery: 'Late delivery',
    defective: 'Defective',
    damaged: 'Damaged',
    not_received: 'Not received',
  };
  const key = value.toLowerCase();
  if (map[key]) {
    return map[key];
  }
  return value
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function parseJsonSafe(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

export function citationKey(docId: string, sectionId: string): string {
  const cleanSection = sectionId.startsWith('§') ? sectionId : `§${sectionId}`;
  return `${docId} ${cleanSection}`.trim();
}
