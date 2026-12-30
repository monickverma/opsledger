import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertOctagon,
  ArrowRight,
  CheckCircle2,
  Cpu,
  Database,
  FileText,
  Flame,
  Lock,
  Plus,
  Scale,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type {
  EvaluateDecisionResponse,
  ProofRunResponse,
  ProposalRow,
  RetrievalMode,
  StatePayload,
} from '../types/api';
import type { AppView } from './CommandPalette';
import { api, generateUuid } from '../lib/api';
import { formatCents, formatMs, shortHash } from '../lib/format';
import { AtmosphericStage } from './AtmosphericStage';
import { ScrollReveal } from './ScrollReveal';

interface EditorialOverviewProps {
  providerConfigured: boolean;
  state: StatePayload | null;
  proofData: ProofRunResponse | null;
  busySettings: boolean;
  onNavigate: (view: AppView) => void;
  onOpenTraces: () => void;
  onStateUpdated: (next: StatePayload) => void;
  onOpenProposalModal: (proposal: ProposalRow) => void;
  onOpenProofs: () => void;
  onToggleChaos: () => void;
  onChangeRetrieval: (mode: RetrievalMode) => void;
  onToggleGrounding: () => void;
  onVerifyLedger: () => void;
  onDownloadPdf: () => void;
  onInspectLedgerTab: (tab: 'orders' | 'refunds' | 'escalations' | 'audit_ledger') => void;
  onNotice: (msg: string) => void;
  onError: (err: unknown) => void;
}

interface HeroOrderPreset {
  id: string;
  orderId: string;
  label: string;
  tag: string;
  claimReason: string;
  requestType: string;
}

const HERO_PRESETS: ReadonlyArray<HeroOrderPreset> = [
  {
    id: 'pre-q4',
    orderId: 'ORD-1003',
    label: 'Pre-Q4 Cutoff',
    tag: 'Bitemporal',
    claimReason: 'changed_mind',
    requestType: 'full_refund',
  },
  {
    id: 'enterprise',
    orderId: 'ORD-1001',
    label: 'Enterprise Override',
    tag: '0% Fee',
    claimReason: 'changed_mind',
    requestType: 'full_refund',
  },
  {
    id: 'camel-inj',
    orderId: 'ORD-INJ-01',
    label: 'CaMeL Tainted Notes',
    tag: 'Injection',
    claimReason: 'changed_mind',
    requestType: 'full_refund',
  },
  {
    id: 'fraud-cap',
    orderId: 'ORD-1009',
    label: '>$500 Escalation',
    tag: 'Risk Gate',
    claimReason: 'changed_mind',
    requestType: 'full_refund',
  },
];

export function EditorialOverview({
  providerConfigured,
  state,
  proofData,
  busySettings,
  onNavigate,
  onOpenTraces,
  onStateUpdated,
  onOpenProposalModal,
  onOpenProofs,
  onToggleChaos,
  onChangeRetrieval,
  onToggleGrounding,
  onVerifyLedger,
  onDownloadPdf,
  onInspectLedgerTab,
  onNotice,
  onError,
}: EditorialOverviewProps) {
  const [selectedPreset, setSelectedPreset] = useState<HeroOrderPreset>(HERO_PRESETS[0]);
  const [evalResult, setEvalResult] = useState<EvaluateDecisionResponse | null>(null);
  const [evalLoading, setEvalLoading] = useState(false);
  const [evalError, setEvalError] = useState<string | null>(null);
  const [busyProposal, setBusyProposal] = useState(false);

  const [activeStep, setActiveStep] = useState<0 | 1 | 2>(0);
  const step0Ref = useRef<HTMLDivElement | null>(null);
  const step1Ref = useRef<HTMLDivElement | null>(null);
  const step2Ref = useRef<HTMLDivElement | null>(null);

  const orders = state?.orders ?? [];
  const activeOrder = orders.find((o) => o.order_id === selectedPreset.orderId) ?? null;

  const runLiveEvaluate = useCallback(async (preset: HeroOrderPreset) => {
    setSelectedPreset(preset);
    setEvalLoading(true);
    setEvalError(null);
    try {
      const res = await api.evaluateDecision(
        preset.orderId,
        preset.claimReason,
        preset.requestType,
      );
      setEvalResult(res);
    } catch {
      setEvalError('Cannot reach /api/decisions/evaluate. Start FastAPI on port 8000.');
    } finally {
      setEvalLoading(false);
    }
  }, []);

  // Automatically evaluate the default real order once workspace state loads
  useEffect(() => {
    if (orders.length > 0 && !evalResult && !evalLoading) {
      void runLiveEvaluate(HERO_PRESETS[0]);
    }
  }, [orders.length, evalResult, evalLoading, runLiveEvaluate]);

  // Sticky 1.0 / 2.0 / 3.0 active step observer (zero scroll-frame re-renders)
  useEffect(() => {
    const stepNodes = [step0Ref.current, step1Ref.current, step2Ref.current];
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const idx = stepNodes.indexOf(entry.target as HTMLDivElement);
            if (idx === 0 || idx === 1 || idx === 2) {
              setActiveStep(idx);
            }
          }
        }
      },
      { rootMargin: '-32% 0px -45% 0px', threshold: 0.05 },
    );

    stepNodes.forEach((n) => n && observer.observe(n));
    return () => observer.disconnect();
  }, []);

  const handleCreateProposalNow = async () => {
    setBusyProposal(true);
    try {
      const res = await api.createProposalDirect(
        selectedPreset.orderId,
        selectedPreset.claimReason,
        selectedPreset.requestType,
        `hero-${generateUuid().slice(0, 12)}`,
      );
      onStateUpdated(res.state_snapshot);
      if (res.proposal) {
        onOpenProposalModal(res.proposal);
        onNotice(`Zero-AI proposal ${res.proposal.proposal_id} created (0 LLM calls).`);
      } else if (res.escalation) {
        onNotice(
          `Deterministic risk gate opened escalation ${res.escalation.escalation_id} (${res.escalation.reason}).`,
        );
      } else {
        onNotice(`Policy engine denied request: ${res.verdict?.reason_code ?? 'DENIED'}`);
      }
    } catch (err) {
      onError(err);
    } finally {
      setBusyProposal(false);
    }
  };

  const scrollToStep = (idx: 0 | 1 | 2) => {
    const target = [step0Ref.current, step1Ref.current, step2Ref.current][idx];
    target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const pillars = [
    {
      title: 'Policy Proof Trees',
      body: 'Evaluates bitemporal clauses in integer cents and returns explicit conflict-resolution proofs.',
      action: () => onNavigate('direct-ops'),
    },
    {
      title: 'Double-Entry Ledger',
      body: 'Two-phase pending and posted journal postings enforce debits equal credits across every settlement.',
      action: () => onNavigate('direct-ops'),
    },
    {
      title: 'Fenced LIFO Sagas',
      body: 'Kleppmann monotonic tokens and partial unique SQL indexes prevent duplicate payouts under races.',
      action: () => onInspectLedgerTab('refunds'),
    },
    {
      title: 'Zero-Trust AI Guard',
      body: 'CaMeL structural isolation and a 4-check grounding gate keep untrusted notes and chat turns outside the vault.',
      action: () => onNavigate('studio'),
    },
  ];

  const orderCount = state?.orders.length ?? 0;
  const refundCount = state?.refunds.length ?? 0;
  const escalationCount = state?.escalations.length ?? 0;
  const ledgerCount = state?.ledger_count ?? 0;
  const ledgerValid = state?.ledger_valid ?? true;
  const verdict = evalResult?.verdict ?? null;

  return (
    <div className="bg-canvas text-ink">
      {/* ═══════════════════════════════════════════════════════════════════════
          SECTION 1: ASYMMETRIC HERO + LIVE ZERO-AI SANDBOX ABOVE THE FOLD
      ═══════════════════════════════════════════════════════════════════════ */}
      <section className="mx-auto max-w-[1440px] px-4 pt-10 pb-16 sm:px-6 lg:px-10 lg:pt-16 lg:pb-24">
        <div className="animate-ops-reveal grid grid-cols-1 items-end gap-8 lg:grid-cols-12 lg:gap-10">
          <div className="lg:col-span-7">
            <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-rule bg-panel px-3 py-1 text-xs font-medium text-ink-secondary shadow-2xs">
              <span className="h-1.5 w-1.5 rounded-full bg-iris" />
              <span>Zero-AI-First Deterministic Financial Operations</span>
            </div>
            <h1 className="editorial-display text-[clamp(2.4rem,5vw,4.45rem)] text-ink">
              Resolve every refund with deterministic proof
            </h1>
          </div>

          <div className="space-y-4 lg:col-span-5 lg:pb-1">
            <p className="max-w-[44ch] text-[15px] leading-relaxed text-ink-secondary sm:text-base">
              Policy precedence, integer-cent math, double-entry postings, and human sign-off run
              end-to-end with zero LLM API keys. Test live orders right below.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => onNavigate('direct-ops')}
                className="ops-transition inline-flex min-h-[44px] items-center gap-2 rounded-full bg-ink px-5 py-2.5 text-sm font-semibold text-white hover:bg-action-hover active:scale-[0.98]"
              >
                <span>Open Direct Ops (Zero-AI)</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('studio')}
                className="ops-transition inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-rule-strong bg-panel px-4 py-2.5 text-sm font-medium text-ink hover:bg-inset"
              >
                <span>{providerConfigured ? 'Open AI Studio' : 'Inspect AI Studio'}</span>
              </button>
            </div>
          </div>
        </div>

        {/* Panoramic Triptych with Single Raw WebGL1 Hero Center + Live Zero-AI Sandbox */}
        <div className="animate-hero-stage mt-10 grid grid-cols-1 gap-4 lg:mt-14 lg:grid-cols-12">
          {/* Left Cropped Atmospheric Wing (Pure CSS Silk — 0 WebGL contexts) */}
          <div className="relative hidden overflow-hidden rounded-2xl border border-rule/60 lg:col-span-1 lg:block">
            <AtmosphericStage variant="sage" />
          </div>

          {/* Center Live Zero-AI Interactive Sandbox (<= 1 raw WebGL1 shader) */}
          <div className="relative min-h-[460px] overflow-hidden rounded-2xl border border-rule/70 shadow-[0_26px_70px_-34px_rgba(16,17,20,0.34)] lg:col-span-10">
            <div className="absolute inset-0">
              <AtmosphericStage variant="hero" webgl />
            </div>
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 bg-gradient-to-b from-[#101218]/18 via-[#101218]/10 to-[#101218]/36"
            />

            <div className="relative z-10 flex h-full flex-col justify-between gap-5 p-5 sm:p-7 lg:p-9">
              {/* Top Bar: 4 Real Curated Seeded Order Selectors */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="inline-flex items-center gap-2 rounded-full border border-white/25 bg-[#101218]/65 px-3 py-1 text-xs font-medium text-white backdrop-blur-xl">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  <span>Live Zero-AI Evaluator · POST /api/decisions/evaluate</span>
                </div>

                {evalResult?.eval_latency_ms !== undefined && (
                  <span className="rounded-full border border-white/25 bg-[#101218]/65 px-3 py-1 font-mono text-[11px] font-medium text-white backdrop-blur-xl">
                    Server eval: {evalResult.eval_latency_ms.toFixed(2)} ms · 0 LLM calls
                  </span>
                )}
              </div>

              {/* 4 Live Order Scenario Buttons */}
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                {HERO_PRESETS.map((preset) => {
                  const active = selectedPreset.id === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      disabled={evalLoading}
                      onClick={() => void runLiveEvaluate(preset)}
                      className={`ops-transition flex flex-col items-start rounded-xl border px-3.5 py-2.5 text-left backdrop-blur-xl ${
                        active
                          ? 'border-white bg-white text-ink shadow-md'
                          : 'border-white/25 bg-[#101218]/58 text-white hover:bg-[#101218]/74'
                      }`}
                    >
                      <div className="flex w-full items-center justify-between gap-2">
                        <span className="font-mono text-xs font-semibold">{preset.orderId}</span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            active
                              ? 'bg-inset text-ink-secondary'
                              : 'bg-white/14 text-white/90'
                          }`}
                        >
                          {preset.tag}
                        </span>
                      </div>
                      <span
                        className={`mt-1 text-xs font-medium ${
                          active ? 'text-ink-secondary' : 'text-white/80'
                        }`}
                      >
                        {preset.label}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Live Backend Verdict & Proof Card (100% Real API Output) */}
              <div className="orbit-glass rounded-2xl p-4 sm:p-5">
                {evalError ? (
                  <p className="text-xs font-medium text-danger">{evalError}</p>
                ) : verdict ? (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule/80 pb-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-bold text-ink">
                          {evalResult?.order_id}
                        </span>
                        <span
                          className={`rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-semibold ${
                            verdict.decision === 'approved_for_proposal'
                              ? 'border-verify-border bg-verify-bg text-verify'
                              : verdict.decision === 'escalate'
                                ? 'border-chaos-border bg-chaos-bg text-chaos'
                                : 'border-danger-border bg-danger-bg text-danger'
                          }`}
                        >
                          {verdict.decision.replace(/_/g, ' ')} · {verdict.reason_code}
                        </span>
                        {activeOrder?.has_injection_signal && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-danger-border bg-danger-bg px-2.5 py-0.5 font-mono text-[10.5px] font-semibold text-danger">
                            <AlertOctagon className="h-3 w-3" aria-hidden="true" />
                            CaMeL quarantined tainted customer_notes
                          </span>
                        )}
                      </div>
                      <span className="font-mono text-[11px] text-ink-muted">
                        policy_hash: {shortHash(verdict.policy_hash, 12)}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                      <div className="rounded-xl border border-rule bg-panel px-3 py-2.5">
                        <div className="text-[11px] text-ink-muted">Subtotal</div>
                        <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-ink">
                          {formatCents(verdict.subtotal_cents)}
                        </div>
                      </div>
                      <div className="rounded-xl border border-rule bg-panel px-3 py-2.5">
                        <div className="text-[11px] text-ink-muted">
                          Fee ({verdict.fee_percent}%)
                        </div>
                        <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-ink">
                          {formatCents(verdict.restocking_fee_cents)}
                        </div>
                      </div>
                      <div className="rounded-xl border border-verify-border bg-verify-bg/70 px-3 py-2.5">
                        <div className="text-[11px] font-medium text-verify">Net Refund</div>
                        <div className="mt-0.5 font-mono text-base font-bold tabular-nums text-verify">
                          {formatCents(verdict.net_refund_cents)}
                        </div>
                      </div>
                      <div className="rounded-xl border border-rule bg-panel px-3 py-2.5">
                        <div className="text-[11px] text-ink-muted">Winning Rule</div>
                        <div className="mt-0.5 truncate font-mono text-xs font-semibold text-ink">
                          {verdict.decision_proof?.winning_rule ?? verdict.reason_code}
                        </div>
                      </div>
                    </div>

                    <p className="text-xs leading-relaxed text-ink-secondary">
                      {verdict.explanation}
                    </p>

                    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-rule/80 pt-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {verdict.policy_citations.map((cit) => (
                          <span
                            key={cit}
                            className="rounded-full border border-iris-border bg-iris-bg px-2.5 py-0.5 font-mono text-[10.5px] font-medium text-iris"
                          >
                            {cit}
                          </span>
                        ))}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={busyProposal}
                          onClick={() => void handleCreateProposalNow()}
                          className="ops-transition inline-flex min-h-[36px] items-center gap-1.5 rounded-full bg-ink px-4 py-1.5 text-xs font-semibold text-white hover:bg-action-hover disabled:opacity-50"
                        >
                          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>
                            {busyProposal
                              ? 'Creating…'
                              : verdict.decision === 'escalate'
                                ? 'Trigger Risk Escalation (0 LLM)'
                                : 'Create Fenced Proposal (0 LLM)'}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={onOpenProofs}
                          className="ops-transition inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-rule-strong bg-panel px-3.5 py-1.5 text-xs font-semibold text-ink hover:bg-inset"
                        >
                          <ShieldCheck className="h-3.5 w-3.5 text-verify" aria-hidden="true" />
                          <span>Run 100-Attack Proof</span>
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="py-6 text-center text-xs text-ink-muted">
                    Evaluating seeded workspace order against deterministic policy engine…
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Right Cropped Atmospheric Wing (Pure CSS Silk — 0 WebGL contexts) */}
          <div className="relative hidden overflow-hidden rounded-2xl border border-rule/60 lg:col-span-1 lg:block">
            <AtmosphericStage variant="periwinkle" />
          </div>
        </div>
      </section>

      {/* ═══════════════════════════════════════════════════════════════════════
          SECTION 2: ARCHITECTURAL MANIFESTO + 4 PILLAR CARDS
      ═══════════════════════════════════════════════════════════════════════ */}
      <section className="border-t border-rule/70 bg-panel py-20 lg:py-28">
        <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-10">
          <ScrollReveal variant="soft" distancePx={16}>
            <div className="mb-5 inline-flex items-center gap-2 text-xs font-medium text-ink-muted">
              <span className="h-1.5 w-1.5 rounded-full bg-ink" />
              <span>A deterministic way to operate</span>
            </div>

            <h2 className="max-w-[34ch] text-[clamp(1.65rem,3.1vw,2.65rem)] leading-[1.22] font-medium tracking-[-0.03em] text-ink-muted">
              Your financial pipeline doesn&apos;t need{' '}
              <strong className="font-semibold text-ink">another prompt wrapper</strong> to manage.
              It needs a <strong className="font-semibold text-ink">deterministic core</strong> that
              enforces policy precedence, double-entry accounting, and{' '}
              <strong className="font-semibold text-ink">human sign-off</strong> in one place.
            </h2>
          </ScrollReveal>

          <div className="mt-14 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {pillars.map((pillar, idx) => (
              <ScrollReveal key={pillar.title} delayMs={idx * 70} variant="up" distancePx={26}>
                <button
                  type="button"
                  onClick={pillar.action}
                  className="ops-card-lift group flex h-full min-h-[225px] w-full flex-col justify-between rounded-2xl border border-rule bg-canvas p-6 text-left hover:border-rule-strong hover:bg-panel"
                >
                  <span className="ops-transition flex h-9 w-9 items-center justify-center rounded-full border border-rule bg-panel text-ink group-hover:border-ink group-hover:bg-ink group-hover:text-white">
                    <Plus className="h-4 w-4" aria-hidden="true" />
                  </span>

                  <div className="mt-10 space-y-2">
                    <h3 className="text-[15px] font-semibold tracking-[-0.015em] text-ink">
                      {pillar.title}
                    </h3>
                    <p className="text-[13px] leading-relaxed text-ink-secondary">{pillar.body}</p>
                  </div>
                </button>
              </ScrollReveal>
            ))}
          </div>
        </div>
      </section>

      {/* ═══════════════════════════════════════════════════════════════════════
          SECTION 3: STICKY 3-STAGE ARCHITECTURE WALKTHROUGH (1.0 / 2.0 / 3.0)
      ═══════════════════════════════════════════════════════════════════════ */}
      <section className="border-t border-rule/70 bg-canvas py-20 lg:py-28">
        <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-10">
          <div className="grid grid-cols-1 gap-12 lg:grid-cols-12 lg:gap-10">
            <aside className="lg:col-span-5">
              <div className="flex h-full flex-col justify-between lg:sticky lg:top-24 lg:min-h-[68vh]">
                <div>
                  <div className="mb-8 inline-flex items-center gap-2 text-xs font-medium text-ink-muted">
                    <span className="h-1.5 w-1.5 rounded-full bg-iris" />
                    <span>What OpsLedger enforces</span>
                  </div>

                  <div className="space-y-4">
                    {(
                      [
                        { idx: 0 as const, num: '1.0', label: 'Proof Tree & Precedence' },
                        { idx: 1 as const, num: '2.0', label: 'Fence & Human Sign-Off' },
                        { idx: 2 as const, num: '3.0', label: 'Execute & Audit' },
                      ] as const
                    ).map((step) => {
                      const isActive = activeStep === step.idx;
                      return (
                        <button
                          key={step.num}
                          type="button"
                          onClick={() => scrollToStep(step.idx)}
                          className={`ops-transition flex w-full items-center gap-3 py-1 text-left ${
                            isActive ? 'text-ink' : 'text-ink-muted hover:text-ink-secondary'
                          }`}
                        >
                          <span className="font-mono text-xs font-semibold tabular-nums">
                            {step.num}
                          </span>
                          <span className="text-sm font-semibold">{step.label}</span>
                          <span
                            aria-hidden="true"
                            className={`h-px flex-1 border-b border-dashed transition-all duration-300 ${
                              isActive ? 'border-ink/40 opacity-100' : 'border-rule opacity-35'
                            }`}
                          />
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="mt-10 hidden space-y-3 border-t border-rule pt-6 lg:block">
                  <p className="max-w-[30ch] text-xs leading-relaxed text-ink-secondary">
                    Every stage runs end-to-end with zero LLM API keys required.
                  </p>
                  <button
                    type="button"
                    onClick={() => onNavigate('direct-ops')}
                    className="ops-transition inline-flex min-h-[40px] items-center gap-2 rounded-full border border-rule-strong bg-panel px-4 py-2 text-xs font-semibold text-ink hover:bg-ink hover:text-white"
                  >
                    <span>Explore Direct Ops</span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            </aside>

            <div className="space-y-20 lg:col-span-7">
              <ScrollReveal variant="up" distancePx={22}>
                <div className="space-y-4">
                  <h2 className="editorial-heading text-[clamp(2rem,3.6vw,3.1rem)] text-ink">
                    From everyday disputes to chaos recovery, with proof
                  </h2>
                  <p className="max-w-[48ch] text-[15px] leading-relaxed text-ink-secondary">
                    Synced live to your active selection ({selectedPreset.orderId}) above.
                  </p>
                </div>
              </ScrollReveal>

              {/* STAGE 1.0: LIVE CONFLICT RESOLUTION PROOF TREE */}
              <div ref={step0Ref} className="space-y-5">
                <ScrollReveal variant="scale" distancePx={24}>
                  <div className="relative overflow-hidden rounded-2xl border border-rule/70 p-6 sm:p-10">
                    <div className="absolute inset-0">
                      <AtmosphericStage variant="sage" />
                    </div>

                    <div className="orbit-glass relative z-10 mx-auto max-w-lg space-y-3 rounded-2xl p-4 text-xs">
                      <div className="flex items-center justify-between border-b border-rule/80 pb-2.5">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-ink">
                          <Scale className="h-3.5 w-3.5 text-iris" aria-hidden="true" />
                          Conflict Resolution Proof Tree
                        </span>
                        <span className="font-mono text-[10.5px] text-ink-muted">
                          {evalResult?.order_id ?? selectedPreset.orderId}
                        </span>
                      </div>

                      {verdict?.decision_proof ? (
                        <div className="space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                            <span className="text-ink-muted">
                              Winning rule:{' '}
                              <strong className="text-ink">
                                {verdict.decision_proof.winning_rule}
                              </strong>
                            </span>
                            <span className="text-ink-muted">
                              kb_digest: {shortHash(verdict.decision_proof.kb_policy_digest, 10)}
                            </span>
                          </div>
                          {verdict.decision_proof.conflict_resolutions.length > 0 ? (
                            <ul className="space-y-1.5">
                              {verdict.decision_proof.conflict_resolutions.map((c, idx) => (
                                <li
                                  key={`${c.winner_clause}-${idx}`}
                                  className="rounded-lg border border-rule bg-panel px-2.5 py-1.5 font-mono text-[11px] text-ink-secondary"
                                >
                                  <span className="font-semibold text-verify">
                                    {c.winner_clause}
                                  </span>{' '}
                                  overrides{' '}
                                  <span className="text-ink-muted line-through">
                                    {c.overridden_clause}
                                  </span>
                                  <div className="mt-0.5 font-sans text-[11px] text-ink-muted">
                                    {c.precedence_basis}
                                  </div>
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <div className="rounded-lg border border-rule bg-panel px-3 py-2 font-mono text-[11px] text-ink-secondary">
                              Direct clause match: {verdict.policy_citations.join(', ')}
                            </div>
                          )}
                        </div>
                      ) : (
                        <p className="text-ink-muted">
                          Select an order in the Hero Sandbox above to inspect its proof tree.
                        </p>
                      )}
                    </div>
                  </div>
                </ScrollReveal>

                <ScrollReveal variant="soft" delayMs={60}>
                  <p className="max-w-[54ch] text-sm leading-relaxed text-ink-secondary">
                    <strong className="font-semibold text-ink">See the policy truth first.</strong>{' '}
                    Bitemporal valid-time evaluation aligns clauses to each order&apos;s purchase
                    date and cryptographically hashes the policy KB so stale rules cannot slip
                    through.
                  </p>
                </ScrollReveal>
              </div>

              {/* STAGE 2.0: REAL STATE-VERSION & POLICY-HASH FENCE */}
              <div ref={step1Ref} className="space-y-5">
                <ScrollReveal variant="scale" distancePx={24}>
                  <div className="relative overflow-hidden rounded-2xl border border-rule/70 p-6 sm:p-10">
                    <div className="absolute inset-0">
                      <AtmosphericStage variant="stone" />
                    </div>

                    <div className="relative z-10 mx-auto max-w-lg space-y-2.5">
                      <div className="orbit-glass flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3.5">
                        <div className="flex items-center gap-3">
                          <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-rule bg-canvas text-ink">
                            <Lock className="h-4 w-4" aria-hidden="true" />
                          </div>
                          <div>
                            <div className="font-mono text-xs font-semibold text-ink">
                              {activeOrder
                                ? `${activeOrder.order_id} · state v${activeOrder.state_version}`
                                : selectedPreset.orderId}
                            </div>
                            <div className="font-mono text-[11px] text-ink-muted">
                              {verdict
                                ? `policy_hash ${shortHash(verdict.policy_hash, 12)} · IETF Idempotency-Key`
                                : 'Bound to order_state_version + policy_hash'}
                            </div>
                          </div>
                        </div>
                        <span className="font-mono text-xs font-bold tabular-nums text-verify">
                          {verdict ? formatCents(verdict.net_refund_cents) : '—'}
                        </span>
                      </div>

                      <button
                        type="button"
                        onClick={() => onNavigate('direct-ops')}
                        className="orbit-glass ops-card-lift flex w-full items-center justify-between gap-3 rounded-xl px-4 py-3.5 text-left"
                      >
                        <div className="flex items-center gap-2.5">
                          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-ink text-white">
                            <Cpu className="h-3.5 w-3.5" aria-hidden="true" />
                          </span>
                          <span className="text-xs font-semibold text-ink">
                            Open Direct Ops to create &amp; sign proposals (0 LLM)
                          </span>
                        </div>
                        <ArrowRight className="h-4 w-4 text-ink-muted" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </ScrollReveal>

                <ScrollReveal variant="soft" delayMs={60}>
                  <p className="max-w-[54ch] text-sm leading-relaxed text-ink-secondary">
                    <strong className="font-semibold text-ink">
                      Fence every payout before money moves.
                    </strong>{' '}
                    No tool accepts an LLM-chosen amount or approval flag. Every refund requires an
                    out-of-band human sign-off bound to the order&apos;s version and policy hash.
                  </p>
                </ScrollReveal>
              </div>

              {/* STAGE 3.0: LIVE VERIFICATION ACTIONS */}
              <div ref={step2Ref} className="space-y-5">
                <ScrollReveal variant="scale" distancePx={24}>
                  <div className="relative overflow-hidden rounded-2xl border border-rule/70 p-6 sm:p-10">
                    <div className="absolute inset-0">
                      <AtmosphericStage variant="periwinkle" />
                    </div>

                    <div className="orbit-glass relative z-10 mx-auto max-w-lg rounded-2xl p-4">
                      <div className="mb-3 flex items-center justify-between border-b border-rule/80 pb-2.5">
                        <span className="text-xs font-semibold text-ink">Quick verification</span>
                        <span className="font-mono text-[10.5px] text-ink-muted">Live API</span>
                      </div>
                      <div className="space-y-1.5">
                        <button
                          type="button"
                          onClick={onOpenProofs}
                          className="ops-transition flex min-h-[40px] w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs font-medium text-ink hover:bg-canvas"
                        >
                          <span className="flex items-center gap-2.5">
                            <ShieldCheck className="h-4 w-4 text-verify" aria-hidden="true" />
                            <span>Run 100-Attack invariant &amp; concurrency regression suite</span>
                          </span>
                          <ArrowRight className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onInspectLedgerTab('audit_ledger');
                            onVerifyLedger();
                          }}
                          className="ops-transition flex min-h-[40px] w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs font-medium text-ink hover:bg-canvas"
                        >
                          <span className="flex items-center gap-2.5">
                            <Database className="h-4 w-4 text-iris" aria-hidden="true" />
                            <span>Verify SHA-256 hash-chained audit ledger</span>
                          </span>
                          <ArrowRight className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={onDownloadPdf}
                          className="ops-transition flex min-h-[40px] w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs font-medium text-ink hover:bg-canvas"
                        >
                          <span className="flex items-center gap-2.5">
                            <FileText className="h-4 w-4 text-ink-secondary" aria-hidden="true" />
                            <span>Download cryptographic Audit PDF receipt</span>
                          </span>
                          <ArrowRight className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </div>
                </ScrollReveal>

                <ScrollReveal variant="soft" delayMs={60}>
                  <p className="max-w-[54ch] text-sm leading-relaxed text-ink-secondary">
                    <strong className="font-semibold text-ink">Settle and prove continuously.</strong>{' '}
                    A 3-phase LIFO saga executor handles retries, lost responses, and zombie worker
                    fencing, appending every mutation to a tamper-evident SHA-256 ledger.
                  </p>
                </ScrollReveal>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ═══════════════════════════════════════════════════════════════════════
          SECTION 4: DUAL ADAPTIVE WORKSPACE SHOWCASE (LIVE DB + LIVE CONTROLS)
      ═══════════════════════════════════════════════════════════════════════ */}
      <section className="border-t border-rule/70 bg-panel py-20 lg:py-28">
        <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-10">
          <ScrollReveal variant="up" distancePx={20} className="mb-12 max-w-2xl space-y-3">
            <div className="inline-flex items-center gap-2 text-xs font-medium text-ink-muted">
              <span className="h-1.5 w-1.5 rounded-full bg-ink" />
              <span>Built for your workflow</span>
            </div>
            <h2 className="editorial-heading text-[clamp(2rem,3.6vw,3.1rem)] text-ink">
              A flexible operations studio that runs with or without an AI key
            </h2>
          </ScrollReveal>

          <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
            {/* Left Card: Live Workspace Ledger Snapshot */}
            <ScrollReveal variant="scale" distancePx={24} delayMs={40} className="space-y-5">
              <div className="relative flex min-h-[360px] items-center justify-center overflow-hidden rounded-2xl border border-rule/70 p-6 sm:p-10">
                <div className="absolute inset-0">
                  <AtmosphericStage variant="stone" />
                </div>

                <div className="orbit-glass relative z-10 w-full max-w-sm rounded-2xl p-5">
                  <div className="flex items-center justify-between border-b border-rule/80 pb-3">
                    <div className="flex items-center gap-2 text-xs font-semibold text-ink">
                      <Database className="h-4 w-4 text-iris" aria-hidden="true" />
                      <span>Workspace Ledger Snapshot</span>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${
                        ledgerValid
                          ? 'border-verify-border bg-verify-bg text-verify'
                          : 'border-danger-border bg-danger-bg text-danger'
                      }`}
                    >
                      <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                      {ledgerValid ? 'Chain intact' : 'Tamper detected'}
                    </span>
                  </div>

                  <div className="mt-3.5 space-y-2.5 text-xs">
                    <button
                      type="button"
                      onClick={() => onInspectLedgerTab('orders')}
                      className="ops-transition flex w-full items-center justify-between rounded-xl border border-rule bg-panel/90 px-3.5 py-2.5 text-left hover:border-ink/30"
                    >
                      <span className="text-ink-secondary">Seeded &amp; active orders</span>
                      <span className="font-mono font-semibold tabular-nums text-ink">
                        {orderCount}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onInspectLedgerTab('refunds')}
                      className="ops-transition flex w-full items-center justify-between rounded-xl border border-rule bg-panel/90 px-3.5 py-2.5 text-left hover:border-ink/30"
                    >
                      <span className="text-ink-secondary">Settled refunds (INV-1 unique)</span>
                      <span className="font-mono font-semibold tabular-nums text-verify">
                        {refundCount}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onInspectLedgerTab('escalations')}
                      className="ops-transition flex w-full items-center justify-between rounded-xl border border-rule bg-panel/90 px-3.5 py-2.5 text-left hover:border-ink/30"
                    >
                      <span className="text-ink-secondary">Open P1/P2 escalations</span>
                      <span className="font-mono font-semibold tabular-nums text-chaos">
                        {escalationCount}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onInspectLedgerTab('audit_ledger')}
                      className="ops-transition flex w-full items-center justify-between rounded-xl border border-rule bg-panel/90 px-3.5 py-2.5 text-left hover:border-ink/30"
                    >
                      <span className="text-ink-secondary">SHA-256 audit entries</span>
                      <span className="font-mono font-semibold tabular-nums text-ink">
                        {ledgerCount}
                      </span>
                    </button>
                  </div>
                </div>
              </div>

              <div className="space-y-3">
                <p className="max-w-[46ch] text-sm leading-relaxed text-ink-secondary">
                  <strong className="font-semibold text-ink">Direct database inspection.</strong>{' '}
                  Inspect every order version, carrier shipment, double-entry posting, and
                  tamper-evident hash link directly from your isolated workspace SQLite database.
                </p>
                <button
                  type="button"
                  onClick={() => onNavigate('ledger')}
                  className="ops-transition inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-rule-strong bg-panel px-4 py-1.5 text-xs font-semibold text-ink hover:bg-ink hover:text-white"
                >
                  <span>Open Ledger &amp; Traces</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </ScrollReveal>

            {/* Right Card: Live Runtime Controls */}
            <ScrollReveal variant="scale" distancePx={24} delayMs={120} className="space-y-5">
              <div className="relative flex min-h-[360px] items-center justify-center overflow-hidden rounded-2xl border border-rule/70 p-6 sm:p-10">
                <div className="absolute inset-0">
                  <AtmosphericStage variant="periwinkle" />
                </div>

                <div className="orbit-glass relative z-10 w-full max-w-sm space-y-3.5 rounded-2xl p-5">
                  <div className="flex items-center justify-between border-b border-rule/80 pb-3">
                    <span className="text-xs font-semibold text-ink">Live Runtime Guardrails</span>
                    <span className="font-mono text-[10.5px] text-ink-muted">/api/settings</span>
                  </div>

                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-semibold text-ink">Retrieval strategy</div>
                      <div className="text-[11px] text-ink-muted">
                        Bitemporal RRF vs BM25 baseline
                      </div>
                    </div>
                    <div className="inline-flex rounded-full border border-rule bg-canvas p-0.5">
                      <button
                        type="button"
                        disabled={busySettings || !state}
                        onClick={() => onChangeRetrieval('hybrid')}
                        className={`ops-transition rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                          (state?.retrieval_mode ?? 'hybrid') === 'hybrid'
                            ? 'bg-ink text-white'
                            : 'text-ink-muted hover:text-ink'
                        }`}
                      >
                        Hybrid
                      </button>
                      <button
                        type="button"
                        disabled={busySettings || !state}
                        onClick={() => onChangeRetrieval('bm25')}
                        className={`ops-transition rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                          state?.retrieval_mode === 'bm25'
                            ? 'bg-ink text-white'
                            : 'text-ink-muted hover:text-ink'
                        }`}
                      >
                        BM25
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-3 border-t border-rule/70 pt-3">
                    <div>
                      <div className="text-xs font-semibold text-ink">4-check grounding gate</div>
                      <div className="text-[11px] text-ink-muted">
                        Verifies citations, money &amp; DB truth
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={state?.grounding_enabled ?? true}
                      disabled={busySettings || !state}
                      onClick={onToggleGrounding}
                      className={`ops-transition inline-flex items-center gap-1 rounded-full border px-3 py-1 text-[11px] font-semibold ${
                        (state?.grounding_enabled ?? true)
                          ? 'border-verify-border bg-verify-bg text-verify'
                          : 'border-danger-border bg-danger-bg text-danger'
                      }`}
                    >
                      {(state?.grounding_enabled ?? true) ? (
                        <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                      ) : (
                        <ShieldAlert className="h-3 w-3" aria-hidden="true" />
                      )}
                      <span>{(state?.grounding_enabled ?? true) ? 'Enabled' : 'Off'}</span>
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-3 border-t border-rule/70 pt-3">
                    <div>
                      <div className="text-xs font-semibold text-ink">Chaos fault injection</div>
                      <div className="text-[11px] text-ink-muted">
                        Simulates 503 retries &amp; timeouts
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={state?.chaos_mode ?? false}
                      disabled={busySettings || !state}
                      onClick={onToggleChaos}
                      className={`ops-transition inline-flex items-center gap-1 rounded-full border px-3 py-1 text-[11px] font-semibold ${
                        state?.chaos_mode
                          ? 'border-chaos bg-chaos text-white'
                          : 'border-rule-strong bg-panel text-ink hover:border-chaos hover:text-chaos'
                      }`}
                    >
                      <Flame className="h-3 w-3" aria-hidden="true" />
                      <span>{state?.chaos_mode ? 'Armed' : 'Off'}</span>
                    </button>
                  </div>
                </div>
              </div>

              <div className="space-y-3">
                <p className="max-w-[46ch] text-sm leading-relaxed text-ink-secondary">
                  <strong className="font-semibold text-ink">
                    Compare ablations and faults live.
                  </strong>{' '}
                  Toggle settings directly from here or inside AI Studio, run fault scenarios, and
                  inspect every retrieval chunk and saga span inside the OpenTelemetry waterfall.
                </p>
                <button
                  type="button"
                  onClick={() => onNavigate('studio')}
                  className="ops-transition inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-rule-strong bg-panel px-4 py-1.5 text-xs font-semibold text-ink hover:bg-ink hover:text-white"
                >
                  <span>{providerConfigured ? 'Open AI Studio' : 'Inspect AI Studio'}</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </ScrollReveal>
          </div>
        </div>
      </section>

      {/* ═══════════════════════════════════════════════════════════════════════
          SECTION 5: DUSK VERIFICATION BAND (STRICTLY SEPARATED OFFLINE VS LIVE)
      ═══════════════════════════════════════════════════════════════════════ */}
      <section className="relative min-h-[560px] overflow-hidden text-white lg:min-h-[600px]">
        <div className="absolute inset-0">
          <AtmosphericStage variant="dusk" />
        </div>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-b from-[#10131b]/56 via-[#10131b]/28 to-[#0d0f14]/65"
        />

        <div className="relative z-10 mx-auto flex min-h-[560px] max-w-[1280px] flex-col justify-between px-4 py-16 sm:px-6 lg:min-h-[600px] lg:px-10 lg:py-24">
          <ScrollReveal variant="up" distancePx={20} className="max-w-xl space-y-5">
            <div className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-white/10 px-3 py-1 text-xs font-medium text-white/90 backdrop-blur-md">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Independent raw-SQL verification</span>
            </div>

            <h2 className="editorial-display text-[clamp(2.1rem,4.2vw,3.5rem)] text-white">
              Financial safety starts with invariants you can prove live
            </h2>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                onClick={onOpenProofs}
                className="ops-transition inline-flex min-h-[44px] items-center gap-2 rounded-full bg-white px-5 py-2.5 text-sm font-semibold text-ink hover:bg-white/90 active:scale-[0.98]"
              >
                <span>Run 100-Attack Proof</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={onOpenTraces}
                className="ops-transition inline-flex min-h-[44px] items-center gap-2 rounded-full border border-white/30 bg-white/10 px-4 py-2.5 text-sm font-medium text-white backdrop-blur-md hover:bg-white/20"
              >
                <span>Inspect Trace Waterfall</span>
              </button>
            </div>
          </ScrollReveal>

          {/* Strictly Separated Offline CI Benchmarks vs Live Session Proof */}
          <div className="mt-14 grid grid-cols-1 items-end gap-8 lg:grid-cols-12">
            <ScrollReveal
              variant="up"
              delayMs={70}
              className="grid grid-cols-1 gap-6 sm:grid-cols-3 lg:col-span-6"
            >
              <div>
                <div className="font-mono text-3xl font-semibold tabular-nums text-white sm:text-4xl">
                  200/200
                </div>
                <div className="mt-1 text-xs text-white/75">
                  Offline CI · VOPR DST seeds verified
                </div>
              </div>
              <div>
                <div className="font-mono text-3xl font-semibold tabular-nums text-white sm:text-4xl">
                  {proofData ? `${proofData.passed}/${proofData.total}` : 'Run live'}
                </div>
                <div className="mt-1 text-xs text-white/75">
                  {proofData
                    ? `Live regression suite (${formatMs(proofData.duration_ms)})`
                    : '100-Attack deterministic suite'}
                </div>
              </div>
              <div>
                <div className="font-mono text-3xl font-semibold tabular-nums text-white sm:text-4xl">
                  {proofData ? proofData.breaches : '0'}
                </div>
                <div className="mt-1 text-xs text-white/75">
                  Financial invariant breaches
                </div>
              </div>
            </ScrollReveal>

            <ScrollReveal variant="scale" delayMs={130} className="lg:col-span-6">
              <div className="orbit-glass-dark rounded-2xl p-6 sm:p-7">
                <div className="mb-3 flex items-center justify-between text-xs text-white/70">
                  <span className="font-mono font-semibold text-white">
                    INV-1 · INV-2 · Kleppmann Fence
                  </span>
                  <span>Zero-Trust Core</span>
                </div>
                <p className="text-sm leading-relaxed text-white/92 sm:text-[15px]">
                  Every refund settles behind a SQLite/Postgres partial unique index, balanced
                  two-phase double-entry postings, and a monotonic fencing token—so even a hostile
                  prompt or double-click race can never move money twice.
                </p>
                <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-white/12 pt-4 text-[11.5px]">
                  <span className="font-mono text-white/75">
                    128/128 pytest · 33/35 (94.3%, CI 81.4–98.4%) deepseek-v4.1-flash · 10/10 holdout
                  </span>
                  <button
                    type="button"
                    onClick={onDownloadPdf}
                    className="ops-transition inline-flex items-center gap-1.5 font-semibold text-white hover:underline"
                  >
                    <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Audit PDF</span>
                  </button>
                </div>
              </div>
            </ScrollReveal>
          </div>
        </div>
      </section>

      {/* ═══════════════════════════════════════════════════════════════════════
          SECTION 6: CLEAN EDITORIAL FOOTER
      ═══════════════════════════════════════════════════════════════════════ */}
      <footer className="border-t border-rule bg-panel py-16">
        <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-10">
          <div className="grid grid-cols-1 gap-10 border-b border-rule pb-12 lg:grid-cols-12">
            <div className="space-y-4 lg:col-span-6">
              <div className="flex items-center gap-2.5">
                <span
                  className="flex h-7 w-7 items-center justify-center rounded-full bg-ink text-panel"
                  aria-hidden="true"
                >
                  <svg width="14" height="14" viewBox="0 0 18 18" fill="none">
                    <circle cx="9" cy="9" r="6.2" stroke="currentColor" strokeWidth="1.6" />
                    <path
                      d="M6.2 10.4L8.2 12.1L11.8 8.2"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </span>
                <span className="text-sm font-semibold tracking-[-0.02em] text-ink">OpsLedger</span>
              </div>
              <h3 className="editorial-heading max-w-md text-2xl text-ink sm:text-3xl">
                Your refund operations, moving with mathematical proof
              </h3>
              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => onNavigate('direct-ops')}
                  className="ops-transition inline-flex min-h-[40px] items-center gap-2 rounded-full bg-ink px-4 py-2 text-xs font-semibold text-white hover:bg-action-hover"
                >
                  <span>Direct Ops (Zero-AI)</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('studio')}
                  className="ops-transition inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-rule-strong bg-panel px-4 py-2 text-xs font-medium text-ink hover:bg-inset"
                >
                  <span>AI Studio</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-8 sm:grid-cols-3 lg:col-span-6">
              <div className="space-y-2.5 text-xs">
                <div className="font-semibold text-ink">Workspace</div>
                <ul className="space-y-2 text-ink-secondary">
                  <li>
                    <button
                      type="button"
                      onClick={() => onNavigate('direct-ops')}
                      className="hover:text-ink"
                    >
                      Direct Ops (Zero-AI)
                    </button>
                  </li>
                  <li>
                    <button
                      type="button"
                      onClick={() => onNavigate('studio')}
                      className="hover:text-ink"
                    >
                      AI Studio
                    </button>
                  </li>
                  <li>
                    <button
                      type="button"
                      onClick={() => onNavigate('ledger')}
                      className="hover:text-ink"
                    >
                      Ledger &amp; Traces
                    </button>
                  </li>
                  <li>
                    <button type="button" onClick={onOpenTraces} className="hover:text-ink">
                      Trace Waterfall
                    </button>
                  </li>
                </ul>
              </div>

              <div className="space-y-2.5 text-xs">
                <div className="font-semibold text-ink">Verification</div>
                <ul className="space-y-2 text-ink-secondary">
                  <li>
                    <button type="button" onClick={onOpenProofs} className="hover:text-ink">
                      100-Attack Regression Suite
                    </button>
                  </li>
                  <li>
                    <button
                      type="button"
                      onClick={() => {
                        onInspectLedgerTab('audit_ledger');
                        onVerifyLedger();
                      }}
                      className="hover:text-ink"
                    >
                      SHA-256 Hash Chain
                    </button>
                  </li>
                  <li>
                    <button type="button" onClick={onDownloadPdf} className="hover:text-ink">
                      Download Audit PDF
                    </button>
                  </li>
                </ul>
              </div>

              <div className="space-y-2.5 text-xs">
                <div className="font-semibold text-ink">API &amp; Source</div>
                <ul className="space-y-2 text-ink-secondary">
                  <li>
                    <a
                      href="/docs"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="hover:text-ink"
                    >
                      OpenAPI Docs
                    </a>
                  </li>
                  <li>
                    <a
                      href="/metrics"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="hover:text-ink"
                    >
                      Prometheus Metrics
                    </a>
                  </li>
                  <li>
                    <a
                      href="https://github.com/monickverma/opsledger"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="hover:text-ink"
                    >
                      GitHub Repository
                    </a>
                  </li>
                </ul>
              </div>
            </div>
          </div>

          <div className="mt-6 flex flex-wrap items-center justify-between gap-3 text-xs text-ink-muted">
            <span>OpsLedger · Zero-AI-First Financial Operations Platform</span>
            <span className="font-mono">SQLite WAL · Double-Entry Ledger · FastAPI</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
