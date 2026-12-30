import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Cpu,
  Database,
  Maximize2,
  Minimize2,
  RefreshCw,
  X,
} from 'lucide-react';
import type {
  ChatSessionRecord,
  ChatTurnMessage,
  CitationItem,
  ConfirmResponse,
  HealthResponse,
  LedgerVerifyResponse,
  OrderRow,
  PresetItem,
  ProofRunResponse,
  ProposalRow,
  RetrievalMode,
  RunTrace,
  StatePayload,
} from './types/api';
import { ApiError, api, generateUuid, getWorkspaceId } from './lib/api';
import { TopControlBar } from './components/TopControlBar';
import { SupportConsole } from './components/SupportConsole';
import { LiveLedgerPanel, type LedgerSubTab } from './components/LiveLedgerPanel';
import { TraceWaterfallPanel } from './components/TraceWaterfallPanel';
import { DirectOpsPanel } from './components/DirectOpsPanel';
import { ProposalApprovalModal } from './components/ProposalApprovalModal';
import { CitationPopover } from './components/CitationPopover';
import { ProofModal } from './components/ProofModal';

const SESSIONS_STORAGE_PREFIX = 'opsledger_sessions_v1_';

function createEmptySession(title = 'Active session'): ChatSessionRecord {
  const now = new Date().toISOString();
  return {
    sessionId: generateUuid(),
    title,
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
}

function loadSavedSessions(workspaceId: string): ChatSessionRecord[] {
  try {
    const raw = window.localStorage.getItem(`${SESSIONS_STORAGE_PREFIX}${workspaceId}`);
    if (!raw) {
      return [createEmptySession()];
    }
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed as ChatSessionRecord[];
    }
  } catch {
    // Ignore storage corruption
  }
  return [createEmptySession()];
}

function saveSessions(workspaceId: string, sessions: ChatSessionRecord[]): void {
  try {
    window.localStorage.setItem(
      `${SESSIONS_STORAGE_PREFIX}${workspaceId}`,
      JSON.stringify(sessions.slice(0, 20)),
    );
  } catch {
    // Ignore quota failures
  }
}

const CHAT_STAGES = [
  'Retrieving policy clauses & precedence rules…',
  'Scanning untrusted order records for prompt injections…',
  'Evaluating deterministic tools & policy engine…',
  'Running 4-check grounding verification gate…',
];

export function App() {
  const workspaceId = useMemo(() => getWorkspaceId(), []);

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [presets, setPresets] = useState<PresetItem[]>([]);
  const [loadingPresets, setLoadingPresets] = useState(true);
  const [state, setState] = useState<StatePayload | null>(null);
  const [loadingState, setLoadingState] = useState(true);
  const [traces, setTraces] = useState<RunTrace[]>([]);

  const [sessions, setSessions] = useState<ChatSessionRecord[]>(() =>
    loadSavedSessions(workspaceId),
  );
  const [activeSessionId, setActiveSessionId] = useState<string>(
    () => sessions[0].sessionId,
  );

  const [rightTab, setRightTab] = useState<'ledger' | 'traces' | 'direct'>('ledger');
  const [ledgerSubTab, setLedgerSubTab] = useState<LedgerSubTab>('orders');
  const [selectedTraceId, setSelectedTraceId] = useState<string | null>(null);
  const [mobilePane, setMobilePane] = useState<'console' | 'inspector'>('console');
  const [inspectorFocused, setInspectorFocused] = useState(false);

  const [busySettings, setBusySettings] = useState(false);
  const [busyReset, setBusyReset] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendingElapsedSec, setSendingElapsedSec] = useState(0);

  const [approvalBusyId, setApprovalBusyId] = useState<string | null>(null);
  const [approvalBusyMode, setApprovalBusyMode] = useState<
    'confirm' | 'double_click' | 'reject' | null
  >(null);
  const [approvalResultsByProposalId, setApprovalResultsByProposalId] = useState<
    Record<string, ConfirmResponse>
  >({});
  const [rejectedReasonsByProposalId, setRejectedReasonsByProposalId] = useState<
    Record<string, string>
  >({});

  const [modalProposal, setModalProposal] = useState<{
    proposal: ProposalRow;
    citations?: CitationItem[];
  } | null>(null);
  const [activeCitation, setActiveCitation] = useState<CitationItem | null>(null);

  const [ledgerVerifyResult, setLedgerVerifyResult] = useState<LedgerVerifyResponse | null>(null);
  const [brokenSeq, setBrokenSeq] = useState<number | null>(null);
  const [busyLedgerAction, setBusyLedgerAction] = useState<'verify' | 'tamper' | null>(null);

  const [proofModalOpen, setProofModalOpen] = useState(false);
  const [proofLoading, setProofLoading] = useState(false);
  const [proofError, setProofError] = useState<string | null>(null);
  const [proofData, setProofData] = useState<ProofRunResponse | null>(null);

  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [noticeBanner, setNoticeBanner] = useState<string | null>(null);

  const inspectorSectionRef = useRef<HTMLElement | null>(null);

  const activeSession = useMemo(() => {
    return sessions.find((s) => s.sessionId === activeSessionId) ?? sessions[0];
  }, [sessions, activeSessionId]);

  const proposalsById = useMemo(() => {
    const map: Record<string, ProposalRow> = {};
    for (const p of state?.proposals ?? []) {
      map[p.proposal_id] = p;
    }
    return map;
  }, [state?.proposals]);

  // Persist sessions for current workspace
  useEffect(() => {
    saveSessions(workspaceId, sessions);
  }, [workspaceId, sessions]);

  // Live timer for in-flight chat turns
  useEffect(() => {
    if (!sending) {
      setSendingElapsedSec(0);
      return;
    }
    const started = Date.now();
    const interval = window.setInterval(() => {
      setSendingElapsedSec((Date.now() - started) / 1000);
    }, 150);
    return () => window.clearInterval(interval);
  }, [sending]);

  // Escape key exits inspector focus mode (never steals Esc from inputs/modals)
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') {
        return;
      }
      const tag = (event.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        return;
      }
      if (activeCitation || modalProposal || proofModalOpen) {
        return;
      }
      if (inspectorFocused) {
        setInspectorFocused(false);
        if (document.fullscreenElement) {
          void document.exitFullscreen().catch(() => {});
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeCitation, modalProposal, proofModalOpen, inspectorFocused]);

  // Auto-dismiss transient success notices
  useEffect(() => {
    if (!noticeBanner) {
      return;
    }
    const timer = window.setTimeout(() => setNoticeBanner(null), 5000);
    return () => window.clearTimeout(timer);
  }, [noticeBanner]);

  const showError = useCallback((err: unknown) => {
    if (err instanceof ApiError) {
      setErrorBanner(err.userMessage);
    } else if (err instanceof Error) {
      setErrorBanner(err.message);
    } else {
      setErrorBanner('An unexpected error occurred while communicating with the OpsLedger API.');
    }
  }, []);

  const hydrateAll = useCallback(async () => {
    setErrorBanner(null);
    setLoadingState(true);
    setLoadingPresets(true);
    try {
      const [healthRes, presetsRes, stateRes, tracesRes] = await Promise.all([
        api.getHealth(),
        api.getPresets(),
        api.getState(),
        api.getTraces(),
      ]);
      setHealth(healthRes);
      setPresets(presetsRes);
      setState(stateRes);
      setTraces(tracesRes);
      if (tracesRes.length > 0) {
        setSelectedTraceId((prev) => prev ?? tracesRes[0].trace_id);
      }
    } catch (err) {
      showError(err);
    } finally {
      setLoadingState(false);
      setLoadingPresets(false);
    }
  }, [showError]);

  useEffect(() => {
    void hydrateAll();
  }, [hydrateAll]);

  const applySettingsPatch = useCallback(
    async (patch: { chaos_mode?: boolean; retrieval_mode?: RetrievalMode; grounding_enabled?: boolean }) => {
      setBusySettings(true);
      setErrorBanner(null);
      try {
        const updated = await api.updateSettings(patch);
        setState((prev) => {
          if ('orders' in updated) {
            return updated;
          }
          if (!prev) {
            return prev;
          }
          return {
            ...prev,
            chaos_mode: updated.chaos_mode,
            retrieval_mode: updated.retrieval_mode,
            grounding_enabled: updated.grounding_enabled,
          };
        });
      } catch (err) {
        showError(err);
        throw err;
      } finally {
        setBusySettings(false);
      }
    },
    [showError],
  );

  const handleToggleChaos = () => {
    if (!state) return;
    void applySettingsPatch({ chaos_mode: !state.chaos_mode });
  };

  const handleChangeRetrieval = (mode: RetrievalMode) => {
    if (!state || state.retrieval_mode === mode) return;
    void applySettingsPatch({ retrieval_mode: mode });
  };

  const handleToggleGrounding = () => {
    if (!state) return;
    void applySettingsPatch({ grounding_enabled: !state.grounding_enabled });
  };

  const executeChatTurn = useCallback(
    async (targetSessionId: string, prompt: string, presetLabel?: string) => {
      setErrorBanner(null);
      setSending(true);

      const userMsg: ChatTurnMessage = {
        id: generateUuid(),
        role: 'user',
        text: prompt,
        createdAt: new Date().toISOString(),
        presetLabel,
      };

      setSessions((prev) =>
        prev.map((s) => {
          if (s.sessionId !== targetSessionId) return s;
          const nextTitle =
            s.messages.length === 0
              ? presetLabel || prompt.slice(0, 36)
              : s.title;
          return {
            ...s,
            title: nextTitle,
            updatedAt: userMsg.createdAt,
            messages: [...s.messages, userMsg],
          };
        }),
      );

      try {
        const res = await api.sendChat(targetSessionId, prompt);
        const assistantMsg: ChatTurnMessage = {
          id: generateUuid(),
          role: 'assistant',
          text: res.reply,
          createdAt: new Date().toISOString(),
          citations: res.citations,
          pendingProposal: res.pending_proposal,
          securityAlerts: res.security_alerts,
          groundingReport: res.grounding_report,
          traceId: res.trace.trace_id,
          latencyMs: res.trace.total_latency_ms,
          tokens: res.trace.total_tokens,
          usdCost: res.trace.usd_cost,
        };

        setSessions((prev) =>
          prev.map((s) =>
            s.sessionId === targetSessionId
              ? {
                  ...s,
                  updatedAt: assistantMsg.createdAt,
                  messages: [...s.messages, assistantMsg],
                }
              : s,
          ),
        );

        setState(res.state_snapshot);
        setTraces((prev) => {
          const withoutDup = prev.filter((t) => t.trace_id !== res.trace.trace_id);
          return [res.trace, ...withoutDup];
        });
        setSelectedTraceId(res.trace.trace_id);

        if (res.pending_proposal && res.pending_proposal.status === 'pending_approval') {
          setModalProposal({
            proposal: res.pending_proposal,
            citations: res.citations,
          });
        }
      } catch (err) {
        showError(err);
      } finally {
        setSending(false);
      }
    },
    [showError],
  );

  const handleSendMessage = (text: string) => {
    void executeChatTurn(activeSession.sessionId, text);
  };

  const handleNewSession = () => {
    const fresh = createEmptySession();
    setSessions((prev) => [fresh, ...prev]);
    setActiveSessionId(fresh.sessionId);
    setMobilePane('console');
  };

  const handleRunPreset = async (preset: PresetItem) => {
    if (sending) return;
    setErrorBanner(null);

    if (preset.requires_chaos_mode && !state?.chaos_mode) {
      try {
        await applySettingsPatch({ chaos_mode: true });
        setNoticeBanner(`Chaos mode armed automatically for "${preset.label}".`);
      } catch {
        return;
      }
    }

    let targetSessionId = activeSession.sessionId;
    if (activeSession.messages.length > 0) {
      const fresh = createEmptySession(preset.label);
      setSessions((prev) => [fresh, ...prev]);
      setActiveSessionId(fresh.sessionId);
      targetSessionId = fresh.sessionId;
    }

    setMobilePane('console');
    await executeChatTurn(targetSessionId, preset.prompt, preset.label);
  };

  const handleQuickQueryOrder = (order: OrderRow) => {
    if (sending) return;
    const prompt = `Check refund eligibility and policy rules for order ${order.order_id}.`;
    setMobilePane('console');
    void executeChatTurn(activeSession.sessionId, prompt);
  };

  const handleConfirmProposal = async (proposalId: string, simulateDoubleClick: boolean) => {
    setErrorBanner(null);
    setApprovalBusyId(proposalId);
    setApprovalBusyMode(simulateDoubleClick ? 'double_click' : 'confirm');

    try {
      const res = await api.confirmProposal(proposalId, simulateDoubleClick);
      setState(res.state_snapshot);
      setApprovalResultsByProposalId((prev) => ({ ...prev, [proposalId]: res }));

      // Keep modal synced with updated proposal row if open
      const updatedProp = res.state_snapshot.proposals.find((p) => p.proposal_id === proposalId);
      if (updatedProp) {
        setModalProposal((prev) =>
          prev && prev.proposal.proposal_id === proposalId
            ? { ...prev, proposal: updatedProp }
            : prev,
        );
      }

      if (res.status === 'compensated_and_escalated') {
        setLedgerSubTab('escalations');
        setNoticeBanner('Partial timeout rolled back: shipment reinstated and P1 escalation logged.');
      } else if (res.status === 'needs_ops_review') {
        setLedgerSubTab('escalations');
        setNoticeBanner('Ambiguous downstream timeout held safely; P1 Ops review escalation opened.');
      } else if (res.status === 'stale_fence_rejected') {
        setNoticeBanner('Stale worker blocked by Kleppmann fencing token; authoritative state preserved.');
      } else if (res.status === 'succeeded' || res.status === 'reconciled') {
        setLedgerSubTab('refunds');
        setNoticeBanner(
          simulateDoubleClick
            ? 'Double-click race resolved: exactly 1 refund settled, duplicate blocked.'
            : 'Refund settled and recorded to the hash-chained audit ledger.',
        );
      } else if (res.status === 'deduplicated') {
        setLedgerSubTab('refunds');
        setNoticeBanner('Duplicate request safely deduplicated using cached settlement receipt.');
      }

      // Quietly refresh traces and focus newly emitted saga trace for immediate inspection
      void api
        .getTraces()
        .then((freshTraces) => {
          setTraces(freshTraces);
          if (freshTraces.length > 0) {
            setSelectedTraceId(freshTraces[0].trace_id);
          }
        })
        .catch(() => {});
    } catch (err) {
      showError(err);
    } finally {
      setApprovalBusyId(null);
      setApprovalBusyMode(null);
    }
  };

  const handleRejectProposal = async (proposalId: string, reason?: string) => {
    setErrorBanner(null);
    setApprovalBusyId(proposalId);
    setApprovalBusyMode('reject');

    try {
      const cleanReason = reason?.trim() || 'Rejected by operator';
      const res = await api.rejectProposal(proposalId, cleanReason);
      setState(res.state_snapshot);
      setRejectedReasonsByProposalId((prev) => ({ ...prev, [proposalId]: cleanReason }));

      const updatedProp = res.state_snapshot.proposals.find((p) => p.proposal_id === proposalId);
      if (updatedProp) {
        setModalProposal((prev) =>
          prev && prev.proposal.proposal_id === proposalId
            ? { ...prev, proposal: updatedProp }
            : prev,
        );
      }
      setNoticeBanner(`Proposal ${proposalId} rejected. Zero funds moved.`);
    } catch (err) {
      showError(err);
    } finally {
      setApprovalBusyId(null);
      setApprovalBusyMode(null);
    }
  };

  const handleVerifyLedger = async () => {
    setBusyLedgerAction('verify');
    setErrorBanner(null);
    try {
      const res = await api.verifyLedger();
      setLedgerVerifyResult(res);
      setBrokenSeq(res.broken_seq);
      setState((prev) => (prev ? { ...prev, ledger_valid: res.valid } : prev));
      setNoticeBanner(
        res.valid
          ? `Verified all ${res.checked_entries} hash-chained ledger entries.`
          : `Integrity check failed at sequence #${res.broken_seq ?? '?'}.`,
      );
    } catch (err) {
      showError(err);
    } finally {
      setBusyLedgerAction(null);
    }
  };

  const handleTamperDemo = async () => {
    setBusyLedgerAction('tamper');
    setErrorBanner(null);
    try {
      const res = await api.tamperDemo();
      setState(res.state_snapshot);
      setBrokenSeq(res.verify_result.broken_seq ?? res.tampered_seq);
      setLedgerVerifyResult({
        valid: res.verify_result.valid,
        checked_entries: res.state_snapshot.ledger_count,
        broken_seq: res.verify_result.broken_seq ?? res.tampered_seq,
        message: res.verify_result.message,
      });
      setRightTab('ledger');
      setLedgerSubTab('audit_ledger');
      setNoticeBanner(
        `Simulated tamper on audit sequence #${res.tampered_seq}. SHA-256 verification caught the break immediately.`,
      );
    } catch (err) {
      showError(err);
    } finally {
      setBusyLedgerAction(null);
    }
  };

  const handleRunProofs = async () => {
    setProofModalOpen(true);
    setProofLoading(true);
    setProofError(null);
    try {
      const res = await api.runProofs();
      setProofData(res);
    } catch (err) {
      if (err instanceof ApiError) {
        setProofError(err.userMessage);
      } else if (err instanceof Error) {
        setProofError(err.message);
      } else {
        setProofError('Could not complete the 100-attack proof run.');
      }
    } finally {
      setProofLoading(false);
    }
  };

  const handleResetWorkspace = async () => {
    setBusyReset(true);
    setErrorBanner(null);
    try {
      const freshState = await api.resetWorkspace();
      setState(freshState);
      setTraces([]);
      setSelectedTraceId(null);
      setApprovalResultsByProposalId({});
      setRejectedReasonsByProposalId({});
      setModalProposal(null);
      setLedgerVerifyResult(null);
      setBrokenSeq(null);

      const freshSession = createEmptySession();
      setSessions([freshSession]);
      setActiveSessionId(freshSession.sessionId);
      setNoticeBanner('Workspace database reset to clean initial seed state.');
    } catch (err) {
      showError(err);
    } finally {
      setBusyReset(false);
    }
  };

  const handleInspectTrace = (traceId: string) => {
    setSelectedTraceId(traceId);
    setRightTab('traces');
    setMobilePane('inspector');
  };

  const handleInspectLedger = () => {
    setRightTab('ledger');
    setLedgerSubTab('audit_ledger');
    setMobilePane('inspector');
  };

  const handleToggleInspectorFocus = () => {
    setInspectorFocused((prev) => {
      const next = !prev;
      if (!next && document.fullscreenElement) {
        void document.exitFullscreen().catch(() => {});
      }
      return next;
    });
  };

  const sendingStage =
    CHAT_STAGES[Math.min(CHAT_STAGES.length - 1, Math.floor(sendingElapsedSec / 1.8))];

  const liveModalProposal = modalProposal
    ? proposalsById[modalProposal.proposal.proposal_id] ?? modalProposal.proposal
    : null;

  return (
    <div className="flex min-h-screen flex-col bg-canvas text-ink lg:h-screen lg:overflow-hidden">
      <a
        href="#main-console"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:border focus:border-action focus:bg-panel focus:px-3 focus:py-1.5 focus:text-xs focus:font-semibold focus:text-action"
      >
        Skip to operations workspace
      </a>

      <TopControlBar
        health={health}
        state={state}
        busySettings={busySettings}
        busyReset={busyReset}
        onToggleChaos={handleToggleChaos}
        onChangeRetrieval={handleChangeRetrieval}
        onToggleGrounding={handleToggleGrounding}
        onOpenProofs={() => void handleRunProofs()}
        onResetWorkspace={() => void handleResetWorkspace()}
        onInspectLedger={handleInspectLedger}
      />

      {/* Global Error / Notice Rail */}
      {errorBanner && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-danger-border bg-danger-bg px-3.5 py-2 text-xs text-danger"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{errorBanner}</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void hydrateAll()}
              className="inline-flex items-center gap-1 border border-danger bg-panel px-2 py-0.5 font-medium text-danger hover:bg-danger hover:text-white"
            >
              <RefreshCw className="h-3 w-3" aria-hidden="true" />
              Retry
            </button>
            <button
              type="button"
              onClick={() => setErrorBanner(null)}
              aria-label="Dismiss error banner"
              className="p-0.5 text-danger hover:opacity-75"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {noticeBanner && !errorBanner && (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center justify-between gap-2 border-b border-verify-border bg-verify-bg px-3.5 py-1.5 text-xs text-verify"
        >
          <div className="flex items-center gap-2 font-medium">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{noticeBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => setNoticeBanner(null)}
            aria-label="Dismiss notification"
            className="p-0.5 text-verify hover:opacity-75"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Mobile / Tablet Pane Switcher (in-flow, never covers content) */}
      <div className="flex border-b border-rule-strong bg-inset p-1 lg:hidden">
        <button
          type="button"
          aria-pressed={mobilePane === 'console'}
          onClick={() => setMobilePane('console')}
          className={`min-h-[44px] flex-1 py-2 text-xs font-semibold ${
            mobilePane === 'console'
              ? 'bg-panel text-action shadow-2xs ring-1 ring-rule'
              : 'text-ink-muted'
          }`}
        >
          Support Console
        </button>
        <button
          type="button"
          aria-pressed={mobilePane === 'inspector'}
          onClick={() => setMobilePane('inspector')}
          className={`min-h-[44px] flex-1 py-2 text-xs font-semibold ${
            mobilePane === 'inspector'
              ? 'bg-panel text-action shadow-2xs ring-1 ring-rule'
              : 'text-ink-muted'
          }`}
        >
          Live Ledger &amp; Traces
        </button>
      </div>

      {/* Main Split-Screen Ops Workstation */}
      <main
        id="main-console"
        className="min-h-0 flex-1 grid grid-cols-1 lg:grid-cols-12 lg:overflow-hidden"
      >
        {/* Left Column: Multi-Turn Support Console */}
        {!inspectorFocused && (
          <div
            className={`min-h-[65vh] border-rule-strong lg:col-span-5 lg:min-h-0 lg:border-r lg:overflow-hidden ${
              mobilePane === 'console' ? 'block' : 'hidden lg:block'
            }`}
          >
            <SupportConsole
              presets={presets}
              loadingPresets={loadingPresets}
              sessions={sessions}
              activeSession={activeSession}
              chaosMode={state?.chaos_mode ?? false}
              retrievalMode={state?.retrieval_mode ?? 'hybrid'}
              sending={sending}
              sendingStage={sendingStage}
              sendingElapsedSec={sendingElapsedSec}
              approvalBusyId={approvalBusyId}
              approvalBusyMode={approvalBusyMode}
              proposalsById={proposalsById}
              approvalResultsByProposalId={approvalResultsByProposalId}
              rejectedReasonsByProposalId={rejectedReasonsByProposalId}
              onSelectSession={setActiveSessionId}
              onNewSession={handleNewSession}
              onRunPreset={(preset) => void handleRunPreset(preset)}
              onSendMessage={handleSendMessage}
              onSelectCitation={setActiveCitation}
              onInspectTrace={handleInspectTrace}
              onConfirmProposal={(id, dbl) => void handleConfirmProposal(id, dbl)}
              onRejectProposal={(id, reason) => void handleRejectProposal(id, reason)}
              onOpenProposalModal={(proposal, citations) =>
                setModalProposal({ proposal, citations })
              }
            />
          </div>
        )}

        {/* Right Column: Tabbed Live Operations Inspector */}
        <section
          ref={inspectorSectionRef}
          aria-label="Live operations inspector"
          className={`flex min-h-[65vh] flex-col bg-panel lg:min-h-0 lg:overflow-hidden ${
            inspectorFocused ? 'lg:col-span-12' : 'lg:col-span-7'
          } ${mobilePane === 'inspector' ? 'flex' : 'hidden lg:flex'}`}
        >
          {/* Inspector Top Tabs */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule bg-panel px-4 py-2">
            <div className="flex items-center gap-1 rounded-full border border-rule bg-inset p-0.5" role="tablist" aria-label="Inspector views">
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === 'ledger'}
                onClick={() => setRightTab('ledger')}
                className={`ops-transition inline-flex min-h-[32px] items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${
                  rightTab === 'ledger'
                    ? 'bg-panel text-ink shadow-2xs ring-1 ring-rule'
                    : 'text-ink-secondary hover:text-ink'
                }`}
              >
                <Database className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Live Ledger DB</span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={rightTab === 'traces'}
                onClick={() => setRightTab('traces')}
                className={`ops-transition inline-flex min-h-[32px] items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${
                  rightTab === 'traces'
                    ? 'bg-panel text-ink shadow-2xs ring-1 ring-rule'
                    : 'text-ink-secondary hover:text-ink'
                }`}
              >
                <Activity className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Trace Waterfall</span>
                <span className="rounded-full border border-rule bg-canvas px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums text-ink-muted">
                  {traces.length}
                </span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={rightTab === 'direct'}
                onClick={() => setRightTab('direct')}
                className={`ops-transition inline-flex min-h-[32px] items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${
                  rightTab === 'direct'
                    ? 'bg-panel text-ink shadow-2xs ring-1 ring-rule'
                    : 'text-ink-secondary hover:text-ink'
                }`}
              >
                <Cpu className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Direct Ops (Zero-AI)</span>
              </button>
            </div>

            <div className="hidden items-center gap-2 lg:flex">
              <span
                className="font-mono text-[11px] text-ink-muted"
                title={`Isolated workspace ID: ${workspaceId}`}
              >
                ws:{workspaceId.slice(0, 8)}
              </span>
              <button
                type="button"
                onClick={handleToggleInspectorFocus}
                aria-label={inspectorFocused ? 'Restore split console view' : 'Expand inspector to full width'}
                className="ops-transition inline-flex items-center gap-1 rounded-full border border-rule-strong bg-panel px-2.5 py-1 text-xs font-medium text-ink hover:bg-inset"
              >
                {inspectorFocused ? (
                  <>
                    <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Exit focus</span>
                  </>
                ) : (
                  <>
                    <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Focus</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Active Inspector Body */}
          <div className="min-h-0 flex-1 overflow-hidden">
            {rightTab === 'ledger' ? (
              <LiveLedgerPanel
                state={state}
                loading={loadingState}
                activeSubTab={ledgerSubTab}
                onChangeSubTab={setLedgerSubTab}
                ledgerVerifyResult={ledgerVerifyResult}
                brokenSeq={brokenSeq}
                busyLedgerAction={busyLedgerAction}
                onVerifyLedger={() => void handleVerifyLedger()}
                onTamperDemo={() => void handleTamperDemo()}
                onOpenProposalModal={(proposal) => setModalProposal({ proposal })}
                onQuickQueryOrder={handleQuickQueryOrder}
              />
            ) : rightTab === 'traces' ? (
              <TraceWaterfallPanel
                traces={traces}
                selectedTraceId={selectedTraceId}
                onSelectTrace={setSelectedTraceId}
              />
            ) : (
              <DirectOpsPanel
                state={state}
                onStateUpdated={setState}
                onOpenProposalModal={(proposal) => setModalProposal({ proposal })}
                onNotice={setNoticeBanner}
                onError={showError}
              />
            )}
          </div>
        </section>
      </main>

      {/* Out-of-Band Human Approval Modal */}
      <ProposalApprovalModal
        proposal={liveModalProposal}
        citations={modalProposal?.citations}
        result={
          liveModalProposal
            ? approvalResultsByProposalId[liveModalProposal.proposal_id] ?? null
            : null
        }
        rejectedReason={
          liveModalProposal
            ? rejectedReasonsByProposalId[liveModalProposal.proposal_id] ?? null
            : null
        }
        isBusy={
          liveModalProposal !== null && approvalBusyId === liveModalProposal.proposal_id
        }
        busyMode={
          liveModalProposal !== null && approvalBusyId === liveModalProposal.proposal_id
            ? approvalBusyMode
            : null
        }
        onConfirm={(id, dbl) => void handleConfirmProposal(id, dbl)}
        onReject={(id, reason) => void handleRejectProposal(id, reason)}
        onSelectCitation={setActiveCitation}
        onClose={() => setModalProposal(null)}
      />

      {/* Clickable Policy Clause Citation Popover */}
      <CitationPopover citation={activeCitation} onClose={() => setActiveCitation(null)} />

      {/* 100-Attack Adversarial Proof Modal */}
      <ProofModal
        open={proofModalOpen}
        loading={proofLoading}
        error={proofError}
        data={proofData}
        onRerun={() => void handleRunProofs()}
        onClose={() => setProofModalOpen(false)}
      />
    </div>
  );
}

export default App;
