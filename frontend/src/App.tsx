import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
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
import { SiteHeader } from './components/SiteHeader';
import { EditorialOverview } from './components/EditorialOverview';
import { CommandPalette, type AppView } from './components/CommandPalette';
import { SupportConsole } from './components/SupportConsole';
import { LiveLedgerPanel, type LedgerSubTab } from './components/LiveLedgerPanel';
import { TraceWaterfallPanel } from './components/TraceWaterfallPanel';
import { DirectOpsPanel } from './components/DirectOpsPanel';
import { ProposalApprovalModal } from './components/ProposalApprovalModal';
import { CitationPopover } from './components/CitationPopover';
import { ProofModal } from './components/ProofModal';
import { SmoothScrollProvider } from './components/MotionPrimitives';
import { QCLAY_EASE, UXD_SPRING, UXD_SPRING_SNAPPY } from './lib/motion';

const SESSIONS_STORAGE_PREFIX = 'opsledger_sessions_v1_';

function parseLocation(pathname: string): { view: AppView; ledgerMode?: 'ledger' | 'traces' } {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/direct-ops') return { view: 'direct-ops' };
  if (clean === '/studio') return { view: 'studio' };
  if (clean === '/traces') return { view: 'ledger', ledgerMode: 'traces' };
  if (clean === '/ledger') return { view: 'ledger', ledgerMode: 'ledger' };
  return { view: 'overview' };
}

function viewToPath(view: AppView, ledgerMode?: 'ledger' | 'traces'): string {
  switch (view) {
    case 'direct-ops':
      return '/direct-ops';
    case 'studio':
      return '/studio';
    case 'ledger':
      return ledgerMode === 'traces' ? '/traces' : '/ledger';
    case 'overview':
    default:
      return '/';
  }
}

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

export function App() {
  const workspaceId = useMemo(() => getWorkspaceId(), []);

  const initialLoc = useMemo(
    () =>
      typeof window !== 'undefined'
        ? parseLocation(window.location.pathname)
        : { view: 'overview' as AppView },
    [],
  );

  const [activeView, setActiveView] = useState<AppView>(initialLoc.view);
  const [ledgerRouteTab, setLedgerRouteTab] = useState<'ledger' | 'traces'>(
    initialLoc.ledgerMode ?? 'ledger',
  );
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [directOpsOrderId, setDirectOpsOrderId] = useState<string | null>(null);

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [presets, setPresets] = useState<PresetItem[]>([]);
  const [loadingPresets, setLoadingPresets] = useState(true);
  const [state, setState] = useState<StatePayload | null>(null);
  const [loadingState, setLoadingState] = useState(true);
  const [traces, setTraces] = useState<RunTrace[]>([]);

  const [sessions, setSessions] = useState<ChatSessionRecord[]>(() =>
    loadSavedSessions(workspaceId),
  );
  const [activeSessionId, setActiveSessionId] = useState<string>(() => sessions[0].sessionId);

  const [rightTab, setRightTab] = useState<'ledger' | 'traces'>('ledger');
  const [ledgerSubTab, setLedgerSubTab] = useState<LedgerSubTab>('orders');
  const [selectedTraceId, setSelectedTraceId] = useState<string | null>(null);
  const [mobilePane, setMobilePane] = useState<'console' | 'inspector'>('console');
  const [inspectorFocused, setInspectorFocused] = useState(false);
  const [consoleWidthPct, setConsoleWidthPct] = useState<number>(42);
  const [resizingSplit, setResizingSplit] = useState(false);
  const studioContainerRef = useRef<HTMLElement | null>(null);

  const [busySettings, setBusySettings] = useState(false);
  const [busyReset, setBusyReset] = useState(false);
  const [resetVersion, setResetVersion] = useState(0);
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
  const providerConfigured = Boolean(health?.provider_configured);

  const navigate = useCallback((view: AppView, nextLedgerMode?: 'ledger' | 'traces') => {
    setActiveView(view);
    if (nextLedgerMode) {
      setLedgerRouteTab(nextLedgerMode);
    } else if (view === 'ledger') {
      setLedgerRouteTab('ledger');
    }
    const nextPath = viewToPath(view, nextLedgerMode);
    if (window.location.pathname !== nextPath) {
      window.history.pushState({ view, ledgerMode: nextLedgerMode }, '', nextPath);
    }
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  useEffect(() => {
    const onPopState = () => {
      const parsed = parseLocation(window.location.pathname);
      setActiveView(parsed.view);
      if (parsed.ledgerMode) {
        setLedgerRouteTab(parsed.ledgerMode);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Global Cmd+K / Ctrl+K shortcut for instant navigation
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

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

  useEffect(() => {
    saveSessions(workspaceId, sessions);
  }, [workspaceId, sessions]);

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

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      const tag = (event.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (activeCitation || modalProposal || proofModalOpen || paletteOpen) return;
      if (inspectorFocused) {
        setInspectorFocused(false);
        if (document.fullscreenElement) {
          void document.exitFullscreen().catch(() => {});
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeCitation, modalProposal, proofModalOpen, paletteOpen, inspectorFocused]);

  useEffect(() => {
    if (!noticeBanner) return;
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
    async (patch: {
      chaos_mode?: boolean;
      retrieval_mode?: RetrievalMode;
      grounding_enabled?: boolean;
    }) => {
      setBusySettings(true);
      setErrorBanner(null);
      try {
        const updated = await api.updateSettings(patch);
        setState((prev) => {
          if ('orders' in updated) return updated;
          if (!prev) return prev;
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

  const handleEnsureChaosMode = async () => {
    if (state?.chaos_mode) return;
    await applySettingsPatch({ chaos_mode: true });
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
            s.messages.length === 0 ? presetLabel || prompt.slice(0, 36) : s.title;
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
    if (!providerConfigured) {
      navigate('direct-ops');
      return;
    }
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
    if (!providerConfigured) {
      navigate('direct-ops');
      return;
    }
    setErrorBanner(null);

    if (activeView !== 'studio') {
      navigate('studio');
    }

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
    if (!providerConfigured) {
      setDirectOpsOrderId(order.order_id);
      navigate('direct-ops');
      return;
    }
    const prompt = `Check refund eligibility and policy rules for order ${order.order_id}.`;
    if (activeView !== 'studio') {
      navigate('studio');
    }
    setMobilePane('console');
    void executeChatTurn(activeSession.sessionId, prompt);
  };

  const handleEvaluateOrderInDirectOps = (order: OrderRow) => {
    setDirectOpsOrderId(order.order_id);
    navigate('direct-ops');
  };

  const handleConfirmProposal = async (proposalId: string, simulateDoubleClick: boolean) => {
    setErrorBanner(null);
    setApprovalBusyId(proposalId);
    setApprovalBusyMode(simulateDoubleClick ? 'double_click' : 'confirm');

    try {
      const res = await api.confirmProposal(proposalId, simulateDoubleClick);
      setState(res.state_snapshot);
      setApprovalResultsByProposalId((prev) => ({ ...prev, [proposalId]: res }));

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

  const handleDownloadPdf = async () => {
    try {
      await api.downloadAuditPdf();
    } catch (err) {
      showError(err);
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
      setResetVersion((v) => v + 1);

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
    if (activeView === 'studio') {
      setRightTab('traces');
      setMobilePane('inspector');
    } else {
      navigate('ledger', 'traces');
    }
  };

  const handleInspectLedgerTab = (tab: LedgerSubTab) => {
    setLedgerSubTab(tab);
    if (activeView === 'studio') {
      setRightTab('ledger');
      setMobilePane('inspector');
    } else {
      navigate('ledger', 'ledger');
    }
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

  useEffect(() => {
    if (!resizingSplit) return;
    const handleMove = (e: PointerEvent) => {
      const container = studioContainerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = ((e.clientX - rect.left) / rect.width) * 100;
      setConsoleWidthPct(Math.max(30, Math.min(58, pct)));
    };
    const handleUp = () => setResizingSplit(false);
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };
  }, [resizingSplit]);

  const liveModalProposal = modalProposal
    ? proposalsById[modalProposal.proposal.proposal_id] ?? modalProposal.proposal
    : null;

  const isLockedWorkspace = activeView !== 'overview';
  const hasOpenOverlay = Boolean(
    modalProposal || proofModalOpen || paletteOpen || activeCitation,
  );

  useEffect(() => {
    if (!hasOpenOverlay) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [hasOpenOverlay]);

  return (
    <MotionConfig reducedMotion="user">
      <SmoothScrollProvider
        enabled={activeView === 'overview'}
        locked={hasOpenOverlay}
      >
        <div
          className={`flex min-h-screen flex-col bg-canvas text-ink ${
            isLockedWorkspace ? 'lg:h-screen lg:overflow-hidden' : ''
          }`}
        >
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-full focus:border focus:border-ink focus:bg-panel focus:px-4 focus:py-2 focus:text-xs focus:font-semibold focus:text-ink"
      >
        Skip to main content
      </a>

      <SiteHeader
        activeView={activeView}
        health={health}
        state={state}
        busySettings={busySettings}
        busyReset={busyReset}
        onNavigate={(v) => navigate(v)}
        onOpenPalette={() => setPaletteOpen(true)}
        onToggleChaos={handleToggleChaos}
        onChangeRetrieval={handleChangeRetrieval}
        onToggleGrounding={handleToggleGrounding}
        onOpenProofs={() => void handleRunProofs()}
        onResetWorkspace={() => void handleResetWorkspace()}
        onInspectLedger={() => handleInspectLedgerTab('audit_ledger')}
      />

      {/* Global Error / Notice Rail (spring slide-down) */}
      <AnimatePresence initial={false}>
        {errorBanner && (
          <motion.div
            key="global-error-banner"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.24, ease: QCLAY_EASE }}
            role="alert"
            className="overflow-hidden border-b border-danger-border bg-danger-bg text-xs text-danger"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 sm:px-6">
              <div className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{errorBanner}</span>
              </div>
              <div className="flex items-center gap-2">
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.94 }}
                  transition={UXD_SPRING_SNAPPY}
                  onClick={() => void hydrateAll()}
                  className="inline-flex items-center gap-1 rounded-full border border-danger bg-panel px-2.5 py-0.5 font-medium text-danger transition-colors hover:bg-danger hover:text-white"
                >
                  <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  Retry
                </motion.button>
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.88 }}
                  transition={UXD_SPRING_SNAPPY}
                  onClick={() => setErrorBanner(null)}
                  aria-label="Dismiss error banner"
                  className="p-0.5 text-danger hover:opacity-75"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </motion.button>
              </div>
            </div>
          </motion.div>
        )}

        {noticeBanner && !errorBanner && (
          <motion.div
            key="global-notice-banner"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.24, ease: QCLAY_EASE }}
            role="status"
            aria-live="polite"
            className="overflow-hidden border-b border-verify-border bg-verify-bg text-xs text-verify"
          >
            <div className="flex items-center justify-between gap-2 px-4 py-1.5 sm:px-6">
              <div className="flex items-center gap-2 font-medium">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{noticeBanner}</span>
              </div>
              <motion.button
                type="button"
                whileTap={{ scale: 0.88 }}
                transition={UXD_SPRING_SNAPPY}
                onClick={() => setNoticeBanner(null)}
                aria-label="Dismiss notification"
                className="p-0.5 text-verify hover:opacity-75"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </motion.button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ROUTE 1: OVERVIEW + LIVE ABOVE-THE-FOLD ZERO-AI SANDBOX */}
      {activeView === 'overview' && (
        <motion.main
          key="route-overview"
          id="main-content"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.26, ease: QCLAY_EASE }}
          className="flex-1"
        >
          <EditorialOverview
            providerConfigured={providerConfigured}
            state={state}
            proofData={proofData}
            busySettings={busySettings}
            onNavigate={(v) => navigate(v)}
            onOpenTraces={() => navigate('ledger', 'traces')}
            onStateUpdated={setState}
            onOpenProposalModal={(proposal) => setModalProposal({ proposal })}
            onOpenProofs={() => void handleRunProofs()}
            onToggleChaos={handleToggleChaos}
            onChangeRetrieval={handleChangeRetrieval}
            onToggleGrounding={handleToggleGrounding}
            onVerifyLedger={() => void handleVerifyLedger()}
            onDownloadPdf={() => void handleDownloadPdf()}
            onInspectLedgerTab={(tab) => handleInspectLedgerTab(tab)}
            onNotice={setNoticeBanner}
            onError={showError}
          />
        </motion.main>
      )}

      {/* ROUTE 2: DIRECT OPS (ZERO-AI CORE) */}
      {activeView === 'direct-ops' && (
        <motion.main
          key="route-direct-ops"
          id="main-content"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.34, ease: QCLAY_EASE }}
          className="min-h-0 flex-1 overflow-y-auto bg-canvas ops-scroll"
        >
          <div className="mx-auto max-w-[1240px] px-4 py-6 sm:px-6 lg:px-8">
            <DirectOpsPanel
              state={state}
              initialOrderId={directOpsOrderId}
              resetVersion={resetVersion}
              standalone
              onStateUpdated={setState}
              onEnsureChaosMode={handleEnsureChaosMode}
              onOpenProposalModal={(proposal) => setModalProposal({ proposal })}
              onNotice={setNoticeBanner}
              onError={showError}
            />
          </div>
        </motion.main>
      )}

      {/* ROUTE 3: AI STUDIO (SPLIT WORKSTATION WITH 2 FOCUSED INSPECTOR TABS) */}
      {activeView === 'studio' && (
        <>
          <div className="flex border-b border-rule bg-inset p-1.5 lg:hidden">
            {(['console', 'inspector'] as const).map((pane) => {
              const active = mobilePane === pane;
              return (
                <button
                  key={pane}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setMobilePane(pane)}
                  className={`relative min-h-[44px] flex-1 rounded-xl py-2 text-xs font-semibold transition-colors ${
                    active ? 'text-ink' : 'text-ink-muted'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="studio-mobile-pane"
                      transition={UXD_SPRING}
                      aria-hidden="true"
                      className="absolute inset-0 rounded-xl bg-panel shadow-2xs ring-1 ring-rule"
                    />
                  )}
                  <span className="relative z-10">
                    {pane === 'console' ? 'Support Console' : 'Ledger & Traces'}
                  </span>
                </button>
              );
            })}
          </div>

          <motion.main
            key="route-studio"
            ref={studioContainerRef}
            id="main-content"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.32, ease: QCLAY_EASE }}
            className={`flex min-h-0 flex-1 flex-col bg-canvas p-2 sm:p-3 lg:flex-row lg:overflow-hidden ${
              resizingSplit ? 'select-none' : ''
            }`}
          >
            {!inspectorFocused && (
              <div
                style={{ flexBasis: `${consoleWidthPct}%` }}
                className={`min-h-[65vh] overflow-hidden rounded-2xl border border-rule bg-panel shadow-[0_14px_38px_-24px_rgba(16,17,20,0.18)] lg:min-h-0 lg:shrink-0 lg:grow-0 ${
                  mobilePane === 'console' ? 'flex flex-col' : 'hidden lg:flex lg:flex-col'
                }`}
              >
                <SupportConsole
                  providerConfigured={providerConfigured}
                  presets={presets}
                  loadingPresets={loadingPresets}
                  sessions={sessions}
                  activeSession={activeSession}
                  traces={traces}
                  chaosMode={state?.chaos_mode ?? false}
                  retrievalMode={state?.retrieval_mode ?? 'hybrid'}
                  sending={sending}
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
                  onNavigateDirectOps={() => navigate('direct-ops')}
                  onOpenProofs={() => void handleRunProofs()}
                />
              </div>
            )}

            {!inspectorFocused && (
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize Support Console and Inspector panes (double-click to reset)"
                tabIndex={0}
                onPointerDown={(e) => {
                  e.preventDefault();
                  setResizingSplit(true);
                }}
                onDoubleClick={() => setConsoleWidthPct(42)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowLeft') setConsoleWidthPct((p) => Math.max(30, p - 3));
                  if (e.key === 'ArrowRight') setConsoleWidthPct((p) => Math.min(58, p + 3));
                }}
                className="group hidden w-3 shrink-0 cursor-col-resize items-center justify-center lg:flex"
              >
                <span
                  className={`h-10 w-1 rounded-full transition-all duration-200 ${
                    resizingSplit
                      ? 'h-16 bg-ink'
                      : 'bg-rule-strong group-hover:h-14 group-hover:bg-ink/70'
                  }`}
                />
              </div>
            )}

            <section
              ref={inspectorSectionRef}
              aria-label="Live operations inspector"
              className={`min-h-[65vh] min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-rule bg-panel shadow-[0_14px_38px_-24px_rgba(16,17,20,0.18)] lg:min-h-0 ${
                mobilePane === 'inspector' ? 'flex' : 'hidden lg:flex'
              }`}
            >
              {/* Tactile segmented tab bar with sliding spring indicator */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule bg-panel px-4 py-2">
                <div
                  className="inline-flex items-center gap-1 rounded-full border border-rule bg-inset p-0.5"
                  role="tablist"
                  aria-label="Inspector views"
                >
                  {(
                    [
                      { id: 'ledger' as const, label: 'Ledger DB', icon: Database },
                      { id: 'traces' as const, label: 'Traces', icon: Activity, count: traces.length },
                    ] as const
                  ).map((tab) => {
                    const active = rightTab === tab.id;
                    const Icon = tab.icon;
                    return (
                      <motion.button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        whileTap={{ scale: 0.96 }}
                        transition={UXD_SPRING_SNAPPY}
                        onClick={() => setRightTab(tab.id)}
                        className={`relative inline-flex min-h-[30px] items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
                          active ? 'text-ink' : 'text-ink-secondary hover:text-ink'
                        }`}
                      >
                        {active && (
                          <motion.span
                            layoutId="studio-inspector-tab"
                            transition={UXD_SPRING}
                            aria-hidden="true"
                            className="absolute inset-0 rounded-full bg-panel shadow-2xs ring-1 ring-rule"
                          />
                        )}
                        <Icon className="relative z-10 h-3.5 w-3.5" aria-hidden="true" />
                        <span className="relative z-10">{tab.label}</span>
                        {'count' in tab && (
                          <span className="relative z-10 rounded-full border border-rule bg-canvas px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-ink-muted">
                            {tab.count}
                          </span>
                        )}
                      </motion.button>
                    );
                  })}
                </div>

                <div className="hidden items-center gap-2 lg:flex">
                  <span
                    className="rounded-full border border-rule bg-canvas px-2.5 py-0.5 font-mono text-[11px] text-ink-muted"
                    title={`Isolated workspace ID: ${workspaceId}`}
                  >
                    ws:{workspaceId.slice(0, 8)}
                  </span>
                  <motion.button
                    type="button"
                    whileHover={{ y: -1 }}
                    whileTap={{ scale: 0.95 }}
                    transition={UXD_SPRING_SNAPPY}
                    onClick={handleToggleInspectorFocus}
                    aria-label={
                      inspectorFocused
                        ? 'Restore split console view'
                        : 'Expand inspector to full width'
                    }
                    className="inline-flex items-center gap-1 rounded-full border border-rule-strong bg-panel px-3 py-1 text-xs font-medium text-ink transition-colors hover:bg-inset"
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
                  </motion.button>
                </div>
              </div>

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
                    onEvaluateInDirectOps={handleEvaluateOrderInDirectOps}
                  />
                ) : (
                  <TraceWaterfallPanel
                    traces={traces}
                    selectedTraceId={selectedTraceId}
                    providerConfigured={providerConfigured}
                    onSelectTrace={setSelectedTraceId}
                    onRunSampleScenario={
                      presets[0] ? () => void handleRunPreset(presets[0]) : undefined
                    }
                    onOpenDirectOps={() => navigate('direct-ops')}
                  />
                )}
              </div>
            </section>
          </motion.main>
        </>
      )}

      {/* ROUTE 4: UNIFIED FULL-WIDTH LEDGER & TRACES */}
      {activeView === 'ledger' && (
        <motion.main
          key="route-ledger"
          id="main-content"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.32, ease: QCLAY_EASE }}
          className="flex min-h-0 flex-1 flex-col overflow-hidden bg-canvas"
        >
          <div className="mx-auto flex min-h-0 w-full max-w-[1440px] flex-1 flex-col p-3 sm:p-5">
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-rule bg-panel shadow-[0_12px_36px_-22px_rgba(16,17,20,0.18)]">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule bg-panel px-4 py-2">
                <div
                  className="inline-flex items-center gap-1 rounded-full border border-rule bg-inset p-0.5"
                  role="tablist"
                  aria-label="Ledger and traces view"
                >
                  {(
                    [
                      { id: 'ledger' as const, label: 'Live Ledger DB', icon: Database },
                      {
                        id: 'traces' as const,
                        label: 'Trace Waterfall',
                        icon: Activity,
                        count: traces.length,
                      },
                    ] as const
                  ).map((tab) => {
                    const active = ledgerRouteTab === tab.id;
                    const Icon = tab.icon;
                    return (
                      <motion.button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        whileTap={{ scale: 0.96 }}
                        transition={UXD_SPRING_SNAPPY}
                        onClick={() => navigate('ledger', tab.id)}
                        className={`relative inline-flex min-h-[30px] items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
                          active ? 'text-ink' : 'text-ink-secondary hover:text-ink'
                        }`}
                      >
                        {active && (
                          <motion.span
                            layoutId="ledger-route-tab"
                            transition={UXD_SPRING}
                            aria-hidden="true"
                            className="absolute inset-0 rounded-full bg-panel shadow-2xs ring-1 ring-rule"
                          />
                        )}
                        <Icon className="relative z-10 h-3.5 w-3.5" aria-hidden="true" />
                        <span className="relative z-10">{tab.label}</span>
                        {'count' in tab && (
                          <span className="relative z-10 rounded-full border border-rule bg-canvas px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-ink-muted">
                            {tab.count}
                          </span>
                        )}
                      </motion.button>
                    );
                  })}
                </div>

                <span
                  className="font-mono text-[11px] text-ink-muted"
                  title={`Isolated workspace ID: ${workspaceId}`}
                >
                  ws:{workspaceId.slice(0, 8)}
                </span>
              </div>

              <div className="min-h-0 flex-1 overflow-hidden">
                {ledgerRouteTab === 'ledger' ? (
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
                    onEvaluateInDirectOps={handleEvaluateOrderInDirectOps}
                  />
                ) : (
                  <TraceWaterfallPanel
                    traces={traces}
                    selectedTraceId={selectedTraceId}
                    providerConfigured={providerConfigured}
                    onSelectTrace={setSelectedTraceId}
                    onRunSampleScenario={
                      presets[0] ? () => void handleRunPreset(presets[0]) : undefined
                    }
                    onOpenDirectOps={() => navigate('direct-ops')}
                  />
                )}
              </div>
            </div>
          </div>
        </motion.main>
      )}

      {/* Command Palette (⌘K / Ctrl+K) */}
      <CommandPalette
        open={paletteOpen}
        activeView={activeView}
        providerConfigured={providerConfigured}
        state={state}
        presets={presets}
        onClose={() => setPaletteOpen(false)}
        onNavigate={(v) => navigate(v)}
        onOpenTraces={() => navigate('ledger', 'traces')}
        onRunPreset={(preset) => void handleRunPreset(preset)}
        onEvaluateOrder={handleEvaluateOrderInDirectOps}
        onOpenProofs={() => void handleRunProofs()}
        onToggleChaos={handleToggleChaos}
        onVerifyLedger={() => void handleVerifyLedger()}
        onDownloadPdf={() => void handleDownloadPdf()}
        onResetWorkspace={() => void handleResetWorkspace()}
      />

      {/* Out-of-Band Human Approval Modal */}
      <ProposalApprovalModal
        proposal={liveModalProposal}
        citations={modalProposal?.citations}
        escapeDisabled={Boolean(activeCitation || paletteOpen || proofModalOpen)}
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
        isBusy={liveModalProposal !== null && approvalBusyId === liveModalProposal.proposal_id}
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

      {/* 100-Attack Deterministic Invariant & Concurrency Regression Suite Modal */}
      <ProofModal
        open={proofModalOpen}
        loading={proofLoading}
        error={proofError}
        data={proofData}
        onRerun={() => void handleRunProofs()}
        onClose={() => setProofModalOpen(false)}
      />
        </div>
      </SmoothScrollProvider>
    </MotionConfig>
  );
}

export default App;
