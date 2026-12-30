import type {
  ChatResponse,
  ConfirmResponse,
  DirectProposalResponse,
  DoubleEntryReport,
  EvaluateDecisionResponse,
  HealthResponse,
  LedgerTamperResponse,
  LedgerVerifyResponse,
  PresetItem,
  ProofRunResponse,
  RejectResponse,
  ResolveEscalationResponse,
  RunTrace,
  SettingsPatch,
  SettingsResponse,
  StatePayload,
} from '../types/api';

const WORKSPACE_STORAGE_KEY = 'opsledger_workspace_id';

export function generateUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function getWorkspaceId(): string {
  try {
    const existing = window.localStorage.getItem(WORKSPACE_STORAGE_KEY);
    if (existing && existing.trim().length > 0) {
      return existing;
    }
    const fresh = generateUuid();
    window.localStorage.setItem(WORKSPACE_STORAGE_KEY, fresh);
    return fresh;
  } catch {
    return generateUuid();
  }
}

export class ApiError extends Error {
  status: number;
  userMessage: string;

  constructor(status: number, userMessage: string) {
    super(userMessage);
    this.name = 'ApiError';
    this.status = status;
    this.userMessage = userMessage;
  }
}

function toPlainLanguageError(status: number, rawDetail?: string): string {
  if (status === 0) {
    return 'Cannot reach the OpsLedger backend service. Check that the API server is running on port 8000 and try again.';
  }
  if (status === 404) {
    return 'The requested record could not be found in this workspace. Refresh the ledger or reset the workspace.';
  }
  if (status === 409) {
    return rawDetail && !rawDetail.includes('Traceback')
      ? rawDetail
      : 'This authorization conflicted with a newer order state or duplicate execution. Inspect the Refunds table for the settled record.';
  }
  if (status === 422) {
    return 'The request was missing required information. Check the order ID or message text and try again.';
  }
  if (status === 503) {
    return rawDetail && rawDetail.trim().length > 0 && !rawDetail.includes('Traceback')
      ? rawDetail.trim()
      : 'The backend service or payment gateway returned a temporary unavailability error. Retry in a moment.';
  }
  if (status >= 500) {
    return 'The server encountered an internal problem processing this action. Check server logs or reset the workspace to recover.';
  }
  if (rawDetail && rawDetail.length > 0 && rawDetail.length < 220 && !rawDetail.includes('Traceback')) {
    return rawDetail;
  }
  return `Request could not be completed (status ${status}). Try again or reset the workspace.`;
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const workspaceId = getWorkspaceId();
  const headers = new Headers(init?.headers ?? {});
  headers.set('X-Workspace-Id', workspaceId);
  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      credentials: 'same-origin',
      headers,
    });
  } catch {
    throw new ApiError(0, toPlainLanguageError(0));
  }

  const text = await response.text();
  let parsed: unknown = null;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    let detail: string | undefined;
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      if (typeof obj.detail === 'string') {
        detail = obj.detail;
      } else if (
        obj.detail &&
        typeof obj.detail === 'object' &&
        typeof (obj.detail as Record<string, unknown>).message === 'string'
      ) {
        detail = (obj.detail as Record<string, unknown>).message as string;
      } else if (typeof obj.message === 'string') {
        detail = obj.message;
      }
    }
    throw new ApiError(response.status, toPlainLanguageError(response.status, detail));
  }

  return parsed as T;
}

export const api = {
  getHealth(): Promise<HealthResponse> {
    return requestJson<HealthResponse>('/api/health');
  },

  getPresets(): Promise<PresetItem[]> {
    return requestJson<PresetItem[]>('/api/presets');
  },

  getState(): Promise<StatePayload> {
    return requestJson<StatePayload>('/api/state');
  },

  updateSettings(patch: SettingsPatch): Promise<SettingsResponse | StatePayload> {
    return requestJson<SettingsResponse | StatePayload>('/api/settings', {
      method: 'POST',
      body: JSON.stringify(patch),
    });
  },

  resetWorkspace(): Promise<StatePayload> {
    return requestJson<StatePayload>('/api/reset', {
      method: 'POST',
    });
  },

  sendChat(sessionId: string, message: string): Promise<ChatResponse> {
    return requestJson<ChatResponse>('/api/chat', {
      method: 'POST',
      body: JSON.stringify({ session_id: sessionId, message }),
    });
  },

  confirmProposal(proposalId: string, simulateDoubleClick = false): Promise<ConfirmResponse> {
    return requestJson<ConfirmResponse>(`/api/approvals/${encodeURIComponent(proposalId)}/confirm`, {
      method: 'POST',
      body: JSON.stringify({ simulate_double_click: simulateDoubleClick }),
    });
  },

  rejectProposal(proposalId: string, reason?: string): Promise<RejectResponse> {
    return requestJson<RejectResponse>(`/api/approvals/${encodeURIComponent(proposalId)}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason: reason?.trim() || 'Rejected by operator' }),
    });
  },

  getTraces(): Promise<RunTrace[]> {
    return requestJson<RunTrace[]>('/api/traces');
  },

  verifyLedger(): Promise<LedgerVerifyResponse> {
    return requestJson<LedgerVerifyResponse>('/api/ledger/verify');
  },

  tamperDemo(): Promise<LedgerTamperResponse> {
    return requestJson<LedgerTamperResponse>('/api/ledger/tamper-demo', {
      method: 'POST',
    });
  },

  async downloadAuditPdf(): Promise<void> {
    const workspaceId = getWorkspaceId();
    const res = await fetch('/api/audit/report.pdf', {
      credentials: 'same-origin',
      headers: { 'X-Workspace-Id': workspaceId },
    });
    if (!res.ok) {
      throw new ApiError(res.status, toPlainLanguageError(res.status));
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `opsledger-audit-${workspaceId.slice(0, 8)}.pdf`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  },

  runProofs(): Promise<ProofRunResponse> {
    return requestJson<ProofRunResponse>('/api/proofs/run', {
      method: 'POST',
    });
  },

  evaluateDecision(
    orderId: string,
    claimReason: string,
    requestType: string,
  ): Promise<EvaluateDecisionResponse> {
    return requestJson<EvaluateDecisionResponse>('/api/decisions/evaluate', {
      method: 'POST',
      body: JSON.stringify({
        order_id: orderId,
        claim_reason: claimReason,
        request_type: requestType,
      }),
    });
  },

  createProposalDirect(
    orderId: string,
    claimReason: string,
    requestType: string,
    idempotencyKey?: string,
  ): Promise<DirectProposalResponse> {
    const headers: Record<string, string> = {};
    if (idempotencyKey) {
      headers['Idempotency-Key'] = idempotencyKey;
    }
    return requestJson<DirectProposalResponse>('/api/proposals', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        order_id: orderId,
        claim_reason: claimReason,
        request_type: requestType,
      }),
    });
  },

  getDoubleEntryAccounts(): Promise<DoubleEntryReport> {
    return requestJson<DoubleEntryReport>('/api/ledger/accounts');
  },

  resolveEscalation(
    escalationId: string,
    status: 'in_review' | 'resolved' | 'dismissed',
    resolutionNotes: string,
  ): Promise<ResolveEscalationResponse> {
    return requestJson<ResolveEscalationResponse>(
      `/api/escalations/${encodeURIComponent(escalationId)}/resolve`,
      {
        method: 'POST',
        body: JSON.stringify({
          status,
          resolution_notes: resolutionNotes,
          resolved_by: 'ops_console_operator',
        }),
      },
    );
  },
};

/** Escapes a single CSV field per RFC 4180 and guards against spreadsheet formula injection. */
export function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function downloadCsv(filename: string, headers: string[], rows: Array<Array<unknown>>): void {
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((row) => row.map(escapeCsvCell).join(',')),
  ];
  const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
