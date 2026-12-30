import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useInView, useScroll, useTransform } from 'motion/react';
import {
  AlertOctagon,
  ArrowRight,
  CheckCircle2,
  Cpu,
  Database,
  Eye,
  EyeOff,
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
import { formatMs, shortHash } from '../lib/format';
import {
  QCLAY_EASE,
  UXD_SPRING,
  UXD_SPRING_SNAPPY,
  UXD_SPRING_SOFT,
  VIEWPORT_ONCE,
  prefersReducedMotion,
} from '../lib/motion';
import { AtmosphericStage } from './AtmosphericStage';
import { ScrollReveal } from './ScrollReveal';
import {
  MaskedHeadline,
  RollingCents,
  RollingMetric,
  ScrollHighlightManifesto,
  SpringAccordion,
  useSmoothScroll,
  type ManifestoSegment,
} from './MotionPrimitives';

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

const MANIFESTO_SEGMENTS: ReadonlyArray<ManifestoSegment> = [
  { text: "Your financial pipeline doesn't need" },
  { text: 'another prompt wrapper', highlight: true },
  { text: 'to manage. It needs a' },
  { text: 'deterministic core', highlight: true },
  { text: 'that enforces policy precedence,' },
  { text: 'double-entry accounting,', highlight: true },
  { text: 'and' },
  { text: 'human sign-off', highlight: true },
  { text: 'in one place.' },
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
  const [privacyBlurred, setPrivacyBlurred] = useState(false);

  const [activeStep, setActiveStep] = useState<0 | 1 | 2>(0);
  const heroStageRef = useRef<HTMLDivElement | null>(null);
  const duskSectionRef = useRef<HTMLElement | null>(null);
  const duskCardRef = useRef<HTMLDivElement | null>(null);
  const step0Ref = useRef<HTMLDivElement | null>(null);
  const step1Ref = useRef<HTMLDivElement | null>(null);
  const step2Ref = useRef<HTMLDivElement | null>(null);

  const duskCardInView = useInView(duskCardRef, { once: true, amount: 0.08 });
  const reduced = prefersReducedMotion();
  const { scrollToElement } = useSmoothScroll();

  // Subtle GPU-composited scroll parallax on Hero Triptych & Dusk Band (matching QClay)
  const { scrollYProgress: heroScroll } = useScroll({
    target: heroStageRef,
    offset: ['start end', 'end start'],
  });
  const heroBackdropY = useTransform(heroScroll, [0, 1], reduced ? ['0%', '0%'] : ['-5%', '7%']);

  const { scrollYProgress: duskScroll } = useScroll({
    target: duskSectionRef,
    offset: ['start end', 'end start'],
  });
  const duskBackdropY = useTransform(duskScroll, [0, 1], reduced ? ['0%', '0%'] : ['-7%', '7%']);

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
    scrollToElement(target, -120);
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
          Choreography matched to QClay 0.00s -> 2.20s + uxdamini tactile card
      ═══════════════════════════════════════════════════════════════════════ */}
      <section className="mx-auto max-w-[1440px] px-4 pt-10 pb-16 sm:px-6 lg:px-10 lg:pt-16 lg:pb-24">
        <div className="grid grid-cols-1 items-end gap-8 lg:grid-cols-12 lg:gap-10">
          <div className="lg:col-span-7">
            <motion.div
              initial={reduced ? false : { opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.45, delay: 0.04, ease: QCLAY_EASE }}
              className="mb-4 inline-flex items-center gap-2 rounded-full border border-rule bg-panel px-3 py-1 text-xs font-medium text-ink-secondary shadow-2xs"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-iris" />
              <span>Zero-AI-First Deterministic Financial Operations</span>
            </motion.div>

            <MaskedHeadline
              as="h1"
              immediate
              delayStart={0.12}
              wordStagger={0.055}
              text="Resolve every refund with deterministic proof"
              className="editorial-display text-[clamp(2.4rem,5vw,4.45rem)] text-ink"
            />
          </div>

          <div className="space-y-4 lg:col-span-5 lg:pb-1">
            <motion.p
              initial={reduced ? false : { opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.56, delay: 0.32, ease: QCLAY_EASE }}
              className="max-w-[44ch] text-[15px] leading-relaxed text-ink-secondary sm:text-base"
            >
              Policy precedence, integer-cent math, double-entry postings, and human sign-off run
              end-to-end with zero LLM API keys. Test live orders right below.
            </motion.p>

            <motion.div
              initial={reduced ? false : { opacity: 0, y: 14, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={{ duration: 0.52, delay: 0.42, ease: QCLAY_EASE }}
              className="flex flex-wrap items-center gap-3"
            >
              <motion.button
                type="button"
                whileHover={{ y: -2 }}
                whileTap={{ scale: 0.965 }}
                transition={UXD_SPRING_SNAPPY}
                onClick={() => onNavigate('direct-ops')}
                className="uxd-pill-dark inline-flex min-h-[44px] items-center gap-2 rounded-full px-5 py-2.5 text-sm font-semibold text-white"
              >
                <span>Open Direct Ops (Zero-AI)</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </motion.button>
              <motion.button
                type="button"
                whileHover={{ y: -1.5 }}
                whileTap={{ scale: 0.97 }}
                transition={UXD_SPRING_SNAPPY}
                onClick={() => onNavigate('studio')}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-rule-strong bg-panel px-4 py-2.5 text-sm font-medium text-ink shadow-2xs transition-colors hover:bg-inset"
              >
                <span>{providerConfigured ? 'Open AI Studio' : 'Inspect AI Studio'}</span>
              </motion.button>
            </motion.div>
          </div>
        </div>

        {/* Panoramic Triptych with Single Raw WebGL1 Hero Center + Live Zero-AI Tactile Sandbox */}
        <div ref={heroStageRef} className="mt-10 grid grid-cols-1 gap-4 lg:mt-14 lg:grid-cols-12">
          {/* Left Cropped Atmospheric Wing */}
          <motion.div
            initial={reduced ? false : { opacity: 0, y: 34, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ duration: 0.78, delay: 0.32, ease: QCLAY_EASE }}
            className="relative hidden overflow-hidden rounded-2xl border border-rule/60 lg:col-span-1 lg:block"
          >
            <motion.div style={{ y: heroBackdropY }} className="absolute -inset-y-6 inset-x-0">
              <AtmosphericStage variant="sage" />
            </motion.div>
          </motion.div>

          {/* Center Live Zero-AI Interactive Sandbox */}
          <motion.div
            initial={reduced ? false : { opacity: 0, y: 36, scale: 0.975 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ duration: 0.82, delay: 0.38, ease: QCLAY_EASE }}
            className="relative min-h-[470px] overflow-hidden rounded-2xl border border-rule/70 shadow-[0_28px_74px_-34px_rgba(16,17,20,0.34)] lg:col-span-10"
          >
            <motion.div style={{ y: heroBackdropY }} className="absolute -inset-y-6 inset-x-0">
              <AtmosphericStage variant="hero" webgl />
            </motion.div>
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 bg-gradient-to-b from-[#101218]/18 via-[#101218]/10 to-[#101218]/36"
            />

            <div className="relative z-10 flex h-full flex-col justify-between gap-5 p-5 sm:p-7 lg:p-9">
              {/* Top Bar: Staggered status pills */}
              <motion.div
                initial={reduced ? false : { opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.55, delay: 0.56, ease: QCLAY_EASE }}
                className="flex flex-wrap items-center justify-between gap-3"
              >
                <div className="inline-flex items-center gap-2 rounded-full border border-white/25 bg-[#101218]/65 px-3 py-1 text-xs font-medium text-white backdrop-blur-xl">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                  <span>Live Zero-AI Evaluator · POST /api/decisions/evaluate</span>
                </div>

                <AnimatePresence mode="wait">
                  {evalResult?.eval_latency_ms !== undefined && (
                    <motion.span
                      key={`${evalResult.order_id}-${evalResult.eval_latency_ms}`}
                      initial={{ opacity: 0, y: -4, scale: 0.96 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: 4 }}
                      transition={UXD_SPRING_SNAPPY}
                      className="rounded-full border border-white/25 bg-[#101218]/65 px-3 py-1 font-mono text-[11px] font-medium text-white backdrop-blur-xl"
                    >
                      Server eval: {evalResult.eval_latency_ms.toFixed(2)} ms · 0 LLM calls
                    </motion.span>
                  )}
                </AnimatePresence>
              </motion.div>

              {/* 4 Live Order Scenario Buttons with uxdamini sliding spring highlight */}
              <motion.div
                initial={reduced ? false : { opacity: 0, y: 16 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.62, delay: 0.64, ease: QCLAY_EASE }}
                className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4"
              >
                {HERO_PRESETS.map((preset) => {
                  const active = selectedPreset.id === preset.id;
                  return (
                    <motion.button
                      key={preset.id}
                      type="button"
                      disabled={evalLoading}
                      aria-pressed={active}
                      whileHover={{ y: -2 }}
                      whileTap={{ scale: 0.97 }}
                      transition={UXD_SPRING_SNAPPY}
                      onClick={() => void runLiveEvaluate(preset)}
                      className={`relative flex flex-col items-start overflow-hidden rounded-xl border px-3.5 py-2.5 text-left backdrop-blur-xl transition-colors ${
                        active
                          ? 'border-white text-ink shadow-[0_12px_28px_-12px_rgba(16,17,20,0.32)]'
                          : 'border-white/25 bg-[#101218]/56 text-white hover:bg-[#101218]/72'
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId="hero-preset-pill"
                          transition={UXD_SPRING}
                          aria-hidden="true"
                          className="absolute inset-0 rounded-xl bg-white"
                        />
                      )}
                      <div className="relative z-10 flex w-full items-center justify-between gap-2">
                        <span className="font-mono text-xs font-semibold">{preset.orderId}</span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold transition-colors ${
                            active
                              ? 'bg-inset text-ink-secondary'
                              : 'bg-white/14 text-white/90'
                          }`}
                        >
                          {preset.tag}
                        </span>
                      </div>
                      <span
                        className={`relative z-10 mt-1 text-xs font-medium transition-colors ${
                          active ? 'text-ink-secondary' : 'text-white/80'
                        }`}
                      >
                        {preset.label}
                      </span>
                    </motion.button>
                  );
                })}
              </motion.div>

              {/* Live Backend Verdict & Proof Card (uxdamini frosted tactile shell + rolling odometer + privacy blur + spring accordion) */}
              <motion.div
                initial={reduced ? false : { opacity: 0, y: 20, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                transition={{ ...UXD_SPRING_SOFT, delay: 0.74 }}
                className="uxd-tactile-shell rounded-2xl p-4 sm:p-5"
              >
                {evalError ? (
                  <p className="text-xs font-medium text-danger">{evalError}</p>
                ) : verdict ? (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule/80 pb-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <motion.span
                          key={evalResult?.order_id}
                          initial={{ opacity: 0, y: -4 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={UXD_SPRING_SNAPPY}
                          className="font-mono text-sm font-bold text-ink"
                        >
                          {evalResult?.order_id}
                        </motion.span>
                        <motion.span
                          key={`${verdict.decision}-${verdict.reason_code}`}
                          initial={{ opacity: 0, scale: 0.92 }}
                          animate={{ opacity: 1, scale: 1 }}
                          transition={UXD_SPRING_SNAPPY}
                          className={`rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-semibold ${
                            verdict.decision === 'approved_for_proposal'
                              ? 'border-verify-border bg-verify-bg text-verify'
                              : verdict.decision === 'escalate'
                                ? 'border-chaos-border bg-chaos-bg text-chaos'
                                : 'border-danger-border bg-danger-bg text-danger'
                          }`}
                        >
                          {verdict.decision.replace(/_/g, ' ')} · {verdict.reason_code}
                        </motion.span>
                        {activeOrder?.has_injection_signal && (
                          <motion.span
                            initial={{ opacity: 0, scale: 0.9 }}
                            animate={{ opacity: 1, scale: 1 }}
                            transition={UXD_SPRING_SNAPPY}
                            className="inline-flex items-center gap-1 rounded-full border border-danger-border bg-danger-bg px-2.5 py-0.5 font-mono text-[10.5px] font-semibold text-danger"
                          >
                            <AlertOctagon className="h-3 w-3" aria-hidden="true" />
                            CaMeL quarantined tainted customer_notes
                          </motion.span>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[11px] text-ink-muted">
                          policy_hash: {shortHash(verdict.policy_hash, 12)}
                        </span>
                        {/* uxdamini Privacy Blur Toggle (00:01 -> 00:02.5) */}
                        <motion.button
                          type="button"
                          whileHover={{ scale: 1.06 }}
                          whileTap={{ scale: 0.9 }}
                          transition={UXD_SPRING_SNAPPY}
                          onClick={() => setPrivacyBlurred((prev) => !prev)}
                          aria-pressed={privacyBlurred}
                          aria-label={
                            privacyBlurred ? 'Reveal monetary figures' : 'Blur monetary figures'
                          }
                          title={privacyBlurred ? 'Reveal amounts' : 'Privacy blur amounts'}
                          className="flex h-7 w-7 items-center justify-center rounded-full border border-rule bg-panel text-ink-secondary shadow-2xs transition-colors hover:border-ink/30 hover:text-ink"
                        >
                          <AnimatePresence mode="wait" initial={false}>
                            <motion.span
                              key={privacyBlurred ? 'off' : 'on'}
                              initial={{ scale: 0.65, opacity: 0, rotate: -20 }}
                              animate={{ scale: 1, opacity: 1, rotate: 0 }}
                              exit={{ scale: 0.65, opacity: 0, rotate: 20 }}
                              transition={{ duration: 0.16 }}
                            >
                              {privacyBlurred ? (
                                <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                              ) : (
                                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                            </motion.span>
                          </AnimatePresence>
                        </motion.button>
                      </div>
                    </div>

                    {/* Rolling Fintech Odometer Figures */}
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                      <div className="uxd-inner-card rounded-xl px-3.5 py-2.5">
                        <div className="text-[11px] text-ink-muted">Subtotal</div>
                        <div className="mt-0.5 font-mono text-sm font-semibold text-ink">
                          <RollingCents
                            cents={verdict.subtotal_cents}
                            blurred={privacyBlurred}
                          />
                        </div>
                      </div>
                      <div className="uxd-inner-card rounded-xl px-3.5 py-2.5">
                        <div className="text-[11px] text-ink-muted">
                          Fee ({verdict.fee_percent}%)
                        </div>
                        <div className="mt-0.5 font-mono text-sm font-semibold text-ink">
                          <RollingCents
                            cents={verdict.restocking_fee_cents}
                            blurred={privacyBlurred}
                          />
                        </div>
                      </div>
                      <div className="rounded-xl border border-verify-border bg-verify-bg/80 px-3.5 py-2.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.85)]">
                        <div className="text-[11px] font-medium text-verify">Net Refund</div>
                        <div className="mt-0.5 font-mono text-base font-bold text-verify">
                          <RollingCents
                            cents={verdict.net_refund_cents}
                            blurred={privacyBlurred}
                          />
                        </div>
                      </div>
                      <div className="uxd-inner-card rounded-xl px-3.5 py-2.5">
                        <div className="text-[11px] text-ink-muted">Winning Rule</div>
                        <div
                          className="mt-0.5 truncate font-mono text-xs font-semibold text-ink"
                          title={verdict.decision_proof?.winning_rule ?? verdict.reason_code}
                        >
                          {verdict.decision_proof?.winning_rule ?? verdict.reason_code}
                        </div>
                      </div>
                    </div>

                    <motion.p
                      key={verdict.explanation}
                      initial={{ opacity: 0.4, y: 4 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.32, ease: QCLAY_EASE }}
                      className="text-xs leading-relaxed text-ink-secondary"
                    >
                      {privacyBlurred
                        ? verdict.explanation.replace(/\$[0-9,]+(?:\.\d{2})?/g, '$•••.••')
                        : verdict.explanation}
                    </motion.p>

                    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-rule/80 pt-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {verdict.policy_citations.map((cit, i) => (
                          <motion.span
                            key={`${evalResult?.order_id}-${cit}`}
                            initial={{ opacity: 0, scale: 0.9, y: 4 }}
                            animate={{ opacity: 1, scale: 1, y: 0 }}
                            transition={{ ...UXD_SPRING_SNAPPY, delay: i * 0.04 }}
                            className="rounded-full border border-iris-border bg-iris-bg px-2.5 py-0.5 font-mono text-[10.5px] font-medium text-iris"
                          >
                            {cit}
                          </motion.span>
                        ))}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <motion.button
                          type="button"
                          disabled={busyProposal}
                          whileHover={{ y: -1.5 }}
                          whileTap={{ scale: 0.96 }}
                          transition={UXD_SPRING_SNAPPY}
                          onClick={() => void handleCreateProposalNow()}
                          className="uxd-pill-dark inline-flex min-h-[36px] items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                        >
                          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>
                            {busyProposal
                              ? 'Processing…'
                              : verdict.decision === 'escalate'
                                ? 'Trigger Risk Escalation (0 LLM)'
                                : 'Create Fenced Proposal (0 LLM)'}
                          </span>
                        </motion.button>
                        <motion.button
                          type="button"
                          whileHover={{ y: -1.5 }}
                          whileTap={{ scale: 0.96 }}
                          transition={UXD_SPRING_SNAPPY}
                          onClick={onOpenProofs}
                          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-rule-strong bg-panel px-3.5 py-1.5 text-xs font-semibold text-ink shadow-2xs transition-colors hover:bg-inset"
                        >
                          <ShieldCheck className="h-3.5 w-3.5 text-verify" aria-hidden="true" />
                          <span>Run 100-Attack Proof</span>
                        </motion.button>
                      </div>
                    </div>

                    {/* uxdamini Spring-Height Expandable Proof History Drawer (12.70s -> 13.80s) */}
                    {verdict.decision_proof &&
                      (() => {
                        const clauseCount =
                          verdict.decision_proof.conflict_resolutions.length ||
                          verdict.policy_citations.length;
                        return (
                          <SpringAccordion
                            label="Proof Resolution Trace"
                            badge={`${clauseCount} ${clauseCount === 1 ? 'clause' : 'clauses'}`}
                            className="border-t border-rule/60 pt-3"
                          >
                        <div className="space-y-1.5">
                          {verdict.decision_proof.conflict_resolutions.length > 0 ? (
                            verdict.decision_proof.conflict_resolutions.map((c, idx) => (
                              <motion.div
                                key={`${c.winner_clause}-${idx}`}
                                initial={{ opacity: 0, y: 10 }}
                                animate={{ opacity: 1, y: 0 }}
                                transition={{ ...UXD_SPRING_SNAPPY, delay: idx * 0.06 }}
                                className="uxd-inner-card flex flex-wrap items-center justify-between gap-2 rounded-xl px-3.5 py-2.5 text-xs"
                              >
                                <div className="min-w-0">
                                  <div className="font-mono text-[11px] font-semibold text-verify">
                                    {c.winner_clause}{' '}
                                    <span className="font-sans font-normal text-ink-muted">
                                      overrides
                                    </span>{' '}
                                    <span className="text-ink-muted line-through">
                                      {c.overridden_clause}
                                    </span>
                                  </div>
                                  <div className="mt-0.5 text-[11px] text-ink-secondary">
                                    {c.precedence_basis}
                                  </div>
                                </div>
                                <span className="rounded-full bg-verify-bg px-2 py-0.5 font-mono text-[10px] font-semibold text-verify">
                                  Verified
                                </span>
                              </motion.div>
                            ))
                          ) : (
                            <motion.div
                              initial={{ opacity: 0, y: 8 }}
                              animate={{ opacity: 1, y: 0 }}
                              transition={UXD_SPRING_SNAPPY}
                              className="uxd-inner-card flex items-center justify-between rounded-xl px-3.5 py-2.5 font-mono text-[11px] text-ink-secondary"
                            >
                              <span>Direct match: {verdict.policy_citations.join(', ')}</span>
                              <span className="text-ink-muted">
                                digest {shortHash(verdict.decision_proof.kb_policy_digest, 8)}
                              </span>
                            </motion.div>
                          )}
                        </div>
                          </SpringAccordion>
                        );
                      })()}
                  </div>
                ) : (
                  <div className="py-6 text-center text-xs text-ink-muted">
                    Evaluating seeded workspace order against deterministic policy engine…
                  </div>
                )}
              </motion.div>
            </div>
          </motion.div>

          {/* Right Cropped Atmospheric Wing */}
          <motion.div
            initial={reduced ? false : { opacity: 0, y: 34, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ duration: 0.78, delay: 0.46, ease: QCLAY_EASE }}
            className="relative hidden overflow-hidden rounded-2xl border border-rule/60 lg:col-span-1 lg:block"
          >
            <motion.div style={{ y: heroBackdropY }} className="absolute -inset-y-6 inset-x-0">
              <AtmosphericStage variant="periwinkle" />
            </motion.div>
          </motion.div>
        </div>
      </section>

      {/* ═══════════════════════════════════════════════════════════════════════
          SECTION 2: SCROLL-ILLUMINATED MANIFESTO + STAGGERED 4 PILLAR WAVE
          Matched to bogdan_manifesto_scroll.png (5.80s -> 7.40s)
      ═══════════════════════════════════════════════════════════════════════ */}
      <section className="border-t border-rule/70 bg-panel py-20 lg:py-28">
        <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-10">
          <ScrollReveal variant="soft" distancePx={14}>
            <div className="mb-5 inline-flex items-center gap-2 text-xs font-medium text-ink-muted">
              <span className="h-1.5 w-1.5 rounded-full bg-ink" />
              <span>A deterministic way to operate</span>
            </div>
          </ScrollReveal>

          <ScrollHighlightManifesto
            segments={MANIFESTO_SEGMENTS}
            className="max-w-[34ch] text-[clamp(1.65rem,3.1vw,2.65rem)] leading-[1.24] font-medium tracking-[-0.03em] text-ink-muted"
          />

          <div className="mt-14 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {pillars.map((pillar, idx) => (
              <motion.div
                key={pillar.title}
                initial={reduced ? false : { opacity: 0, y: 30, scale: 0.96 }}
                whileInView={{ opacity: 1, y: 0, scale: 1 }}
                viewport={VIEWPORT_ONCE}
                transition={{
                  duration: 0.64,
                  delay: idx * 0.095,
                  ease: QCLAY_EASE,
                }}
              >
                <motion.button
                  type="button"
                  whileHover={{ y: -5 }}
                  whileTap={{ scale: 0.975 }}
                  transition={UXD_SPRING_SNAPPY}
                  onClick={pillar.action}
                  className="group flex h-full min-h-[228px] w-full flex-col justify-between rounded-2xl border border-rule bg-canvas p-6 text-left shadow-[0_2px_10px_-6px_rgba(16,17,20,0.08)] transition-colors hover:border-rule-strong hover:bg-panel hover:shadow-[0_20px_40px_-22px_rgba(16,17,20,0.2)]"
                >
                  <span className="flex h-9 w-9 items-center justify-center rounded-full border border-rule bg-panel text-ink transition-all duration-300 group-hover:rotate-90 group-hover:border-ink group-hover:bg-ink group-hover:text-white">
                    <Plus className="h-4 w-4" aria-hidden="true" />
                  </span>

                  <div className="mt-10 space-y-2">
                    <h3 className="text-[15px] font-semibold tracking-[-0.015em] text-ink">
                      {pillar.title}
                    </h3>
                    <p className="text-[13px] leading-relaxed text-ink-secondary">{pillar.body}</p>
                  </div>
                </motion.button>
              </motion.div>
            ))}
          </div>
        </div>
      </section>

      {/* ═══════════════════════════════════════════════════════════════════════
          SECTION 3: STICKY 3-STAGE ARCHITECTURE WALKTHROUGH (1.0 / 2.0 / 3.0)
          Matched to QClay 8.00s -> 14.50s (staggered stages + rolling metrics)
      ═══════════════════════════════════════════════════════════════════════ */}
      <section className="border-t border-rule/70 bg-canvas py-20 lg:py-28">
        <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-10">
          <div className="grid grid-cols-1 gap-12 lg:grid-cols-12 lg:gap-10">
            <aside className="lg:col-span-5">
              <div className="flex flex-col justify-between lg:sticky lg:top-24 lg:min-h-[62vh]">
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
                          aria-current={isActive ? 'step' : undefined}
                          onClick={() => scrollToStep(step.idx)}
                          className={`relative flex w-full items-center gap-3 py-1.5 text-left transition-colors duration-300 ${
                            isActive ? 'text-ink' : 'text-ink-muted hover:text-ink-secondary'
                          }`}
                        >
                          <span className="relative flex w-2 items-center justify-center">
                            {isActive && (
                              <motion.span
                                layoutId="walkthrough-step-dot"
                                transition={UXD_SPRING}
                                className="h-1.5 w-1.5 rounded-full bg-ink"
                              />
                            )}
                          </span>
                          <span className="font-mono text-xs font-semibold tabular-nums">
                            {step.num}
                          </span>
                          <span className="text-sm font-semibold">{step.label}</span>
                          <span
                            aria-hidden="true"
                            className={`h-px flex-1 border-b border-dashed transition-all duration-500 ${
                              isActive ? 'border-ink/45 opacity-100' : 'border-rule opacity-30'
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
                  <motion.button
                    type="button"
                    whileHover={{ y: -1.5 }}
                    whileTap={{ scale: 0.965 }}
                    transition={UXD_SPRING_SNAPPY}
                    onClick={() => onNavigate('direct-ops')}
                    className="inline-flex min-h-[40px] items-center gap-2 rounded-full border border-rule-strong bg-panel px-4 py-2 text-xs font-semibold text-ink shadow-2xs transition-colors hover:bg-ink hover:text-white"
                  >
                    <span>Explore Direct Ops</span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </motion.button>
                </div>
              </div>
            </aside>

            <div className="space-y-20 lg:col-span-7">
              <div className="space-y-4">
                <MaskedHeadline
                  as="h2"
                  text="From everyday disputes to chaos recovery, with proof"
                  className="editorial-heading text-[clamp(2rem,3.6vw,3.1rem)] text-ink"
                />
                <ScrollReveal variant="soft" delayMs={140} distancePx={12}>
                  <p className="max-w-[48ch] text-[15px] leading-relaxed text-ink-secondary">
                    Synced live to your active selection ({selectedPreset.orderId}) above.
                  </p>
                </ScrollReveal>
              </div>

              {/* STAGE 1.0: LIVE CONFLICT RESOLUTION PROOF TREE */}
              <div ref={step0Ref} className="space-y-5">
                <ScrollReveal variant="pop" distancePx={26}>
                  <div className="relative overflow-hidden rounded-2xl border border-rule/70 p-6 sm:p-10">
                    <div className="absolute inset-0">
                      <AtmosphericStage variant="sage" />
                    </div>

                    <motion.div
                      initial={reduced ? false : { opacity: 0, y: 20, scale: 0.95 }}
                      whileInView={{ opacity: 1, y: 0, scale: 1 }}
                      viewport={VIEWPORT_ONCE}
                      transition={{ ...UXD_SPRING_SOFT, delay: 0.1 }}
                      className="uxd-tactile-shell relative z-10 mx-auto max-w-lg space-y-3 rounded-2xl p-4 text-xs"
                    >
                      <div className="flex items-center justify-between border-b border-rule/80 pb-2.5">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-ink">
                          <Scale className="h-3.5 w-3.5 text-iris" aria-hidden="true" />
                          Conflict Resolution Proof Tree
                        </span>
                        <span className="rounded-full border border-rule bg-panel px-2 py-0.5 font-mono text-[10.5px] text-ink-secondary">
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
                                <motion.li
                                  key={`${c.winner_clause}-${idx}`}
                                  initial={reduced ? false : { opacity: 0, y: 10 }}
                                  whileInView={{ opacity: 1, y: 0 }}
                                  viewport={VIEWPORT_ONCE}
                                  transition={{ ...UXD_SPRING_SNAPPY, delay: 0.16 + idx * 0.08 }}
                                  className="uxd-inner-card rounded-xl px-3 py-2 font-mono text-[11px] text-ink-secondary"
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
                                </motion.li>
                              ))}
                            </ul>
                          ) : (
                            <div className="uxd-inner-card rounded-xl px-3 py-2 font-mono text-[11px] text-ink-secondary">
                              Direct clause match: {verdict.policy_citations.join(', ')}
                            </div>
                          )}
                        </div>
                      ) : (
                        <p className="text-ink-muted">
                          Select an order in the Hero Sandbox above to inspect its proof tree.
                        </p>
                      )}
                    </motion.div>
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

              {/* STAGE 2.0: REAL STATE-VERSION & POLICY-HASH FENCE (2-step staggered pop like Bogdan 11.0s -> 12.0s) */}
              <div ref={step1Ref} className="space-y-5">
                <ScrollReveal variant="pop" distancePx={26}>
                  <div className="relative overflow-hidden rounded-2xl border border-rule/70 p-6 sm:p-10">
                    <div className="absolute inset-0">
                      <AtmosphericStage variant="stone" />
                    </div>

                    <div className="relative z-10 mx-auto max-w-lg space-y-2.5">
                      <motion.div
                        initial={reduced ? false : { opacity: 0, y: 18, scale: 0.95 }}
                        whileInView={{ opacity: 1, y: 0, scale: 1 }}
                        viewport={VIEWPORT_ONCE}
                        transition={{ ...UXD_SPRING_SOFT, delay: 0.08 }}
                        className="uxd-tactile-shell flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3.5"
                      >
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
                        <span className="font-mono text-xs font-bold text-verify">
                          {verdict ? (
                            <RollingCents
                              cents={verdict.net_refund_cents}
                              blurred={privacyBlurred}
                            />
                          ) : (
                            '—'
                          )}
                        </span>
                      </motion.div>

                      <motion.button
                        type="button"
                        initial={reduced ? false : { opacity: 0, y: 20, scale: 0.94 }}
                        whileInView={{ opacity: 1, y: 0, scale: 1 }}
                        viewport={VIEWPORT_ONCE}
                        whileHover={{ y: -2 }}
                        whileTap={{ scale: 0.975 }}
                        transition={{ ...UXD_SPRING, delay: 0.2 }}
                        onClick={() => onNavigate('direct-ops')}
                        className="uxd-tactile-shell flex w-full items-center justify-between gap-3 rounded-xl px-4 py-3.5 text-left"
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
                      </motion.button>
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

              {/* STAGE 3.0: LIVE VERIFICATION ACTIONS + ROLLING METRICS (matching Bogdan 13.0s -> 14.0s) */}
              <div ref={step2Ref} className="space-y-5">
                <ScrollReveal variant="pop" distancePx={26}>
                  <div className="relative overflow-hidden rounded-2xl border border-rule/70 p-6 sm:p-10">
                    <div className="absolute inset-0">
                      <AtmosphericStage variant="periwinkle" />
                    </div>

                    <motion.div
                      initial={reduced ? false : { opacity: 0, y: 20, scale: 0.95 }}
                      whileInView={{ opacity: 1, y: 0, scale: 1 }}
                      viewport={VIEWPORT_ONCE}
                      transition={{ ...UXD_SPRING_SOFT, delay: 0.08 }}
                      className="uxd-tactile-shell relative z-10 mx-auto max-w-lg rounded-2xl p-4"
                    >
                      <div className="mb-3 flex items-center justify-between border-b border-rule/80 pb-2.5">
                        <span className="text-xs font-semibold text-ink">Quick verification</span>
                        <span className="font-mono text-[10.5px] text-ink-muted">Live API</span>
                      </div>
                      <div className="space-y-1.5">
                        {[
                          {
                            icon: ShieldCheck,
                            iconColor: 'text-verify',
                            label: 'Run 100-Attack invariant & concurrency regression suite',
                            onClick: onOpenProofs,
                          },
                          {
                            icon: Database,
                            iconColor: 'text-iris',
                            label: 'Verify SHA-256 hash-chained audit ledger',
                            onClick: () => {
                              onInspectLedgerTab('audit_ledger');
                              onVerifyLedger();
                            },
                          },
                          {
                            icon: FileText,
                            iconColor: 'text-ink-secondary',
                            label: 'Download cryptographic Audit PDF receipt',
                            onClick: onDownloadPdf,
                          },
                        ].map((row, idx) => {
                          const Icon = row.icon;
                          return (
                            <motion.button
                              key={row.label}
                              type="button"
                              initial={reduced ? false : { opacity: 0, x: -10 }}
                              whileInView={{ opacity: 1, x: 0 }}
                              viewport={VIEWPORT_ONCE}
                              whileHover={{ x: 2 }}
                              whileTap={{ scale: 0.98 }}
                              transition={{ ...UXD_SPRING_SNAPPY, delay: 0.14 + idx * 0.07 }}
                              onClick={row.onClick}
                              className="flex min-h-[40px] w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs font-medium text-ink transition-colors hover:bg-canvas"
                            >
                              <span className="flex items-center gap-2.5">
                                <Icon className={`h-4 w-4 ${row.iconColor}`} aria-hidden="true" />
                                <span>{row.label}</span>
                              </span>
                              <ArrowRight className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                            </motion.button>
                          );
                        })}
                      </div>
                    </motion.div>
                  </div>
                </ScrollReveal>

                <ScrollReveal variant="soft" delayMs={60}>
                  <p className="max-w-[54ch] text-sm leading-relaxed text-ink-secondary">
                    <strong className="font-semibold text-ink">Settle and prove continuously.</strong>{' '}
                    A 3-phase LIFO saga executor handles retries, lost responses, and zombie worker
                    fencing, appending every mutation to a tamper-evident SHA-256 ledger.
                  </p>
                </ScrollReveal>

                {/* Rolling Live Metrics Strip (matching Bogdan 13.50s -> 14.00s) */}
                <ScrollReveal variant="up" delayMs={100} className="pt-4">
                  <div className="grid grid-cols-2 gap-6 border-t border-rule pt-6 sm:max-w-md">
                    <div>
                      <div className="editorial-display text-3xl text-ink sm:text-4xl">
                        <RollingMetric target={proofData ? proofData.passed : 100} suffix="+" />
                      </div>
                      <div className="mt-1 text-xs text-ink-muted">
                        Adversarial &amp; Race Vectors Tested
                      </div>
                    </div>
                    <div>
                      <div className="editorial-display text-3xl text-ink sm:text-4xl">
                        <RollingMetric target={0} />
                        <span className="text-ink-muted">/</span>
                        <RollingMetric target={200} />
                      </div>
                      <div className="mt-1 text-xs text-ink-muted">
                        VOPR DST Invariant Breaches
                      </div>
                    </div>
                  </div>
                </ScrollReveal>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ═══════════════════════════════════════════════════════════════════════
          SECTION 4: DUAL ADAPTIVE WORKSPACE SHOWCASE (LIVE DB + LIVE CONTROLS)
          Matched to QClay 14.50s -> 18.50s (floating pop card + staggered rows)
      ═══════════════════════════════════════════════════════════════════════ */}
      <section className="border-t border-rule/70 bg-panel py-20 lg:py-28">
        <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-10">
          <div className="mb-12 max-w-2xl space-y-3">
            <ScrollReveal variant="soft" distancePx={12}>
              <div className="inline-flex items-center gap-2 text-xs font-medium text-ink-muted">
                <span className="h-1.5 w-1.5 rounded-full bg-ink" />
                <span>Built for your workflow</span>
              </div>
            </ScrollReveal>
            <MaskedHeadline
              as="h2"
              text="A flexible operations studio that runs with or without an AI key"
              className="editorial-heading text-[clamp(2rem,3.6vw,3.1rem)] text-ink"
            />
          </div>

          <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
            {/* Left Card: Live Workspace Ledger Snapshot */}
            <ScrollReveal variant="pop" distancePx={26} delayMs={40} className="space-y-5">
              <div className="relative flex min-h-[370px] items-center justify-center overflow-hidden rounded-2xl border border-rule/70 p-6 sm:p-10">
                <div className="absolute inset-0">
                  <AtmosphericStage variant="stone" />
                </div>

                <motion.div
                  initial={reduced ? false : { opacity: 0, y: 24, scale: 0.94 }}
                  whileInView={{ opacity: 1, y: 0, scale: 1 }}
                  viewport={VIEWPORT_ONCE}
                  transition={{ ...UXD_SPRING_SOFT, delay: 0.1 }}
                  className="uxd-tactile-shell relative z-10 w-full max-w-sm rounded-2xl p-5"
                >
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
                    {[
                      {
                        tab: 'orders' as const,
                        label: 'Seeded & active orders',
                        value: orderCount,
                        tone: 'text-ink',
                      },
                      {
                        tab: 'refunds' as const,
                        label: 'Settled refunds (INV-1 unique)',
                        value: refundCount,
                        tone: 'text-verify',
                      },
                      {
                        tab: 'escalations' as const,
                        label: 'Open P1/P2 escalations',
                        value: escalationCount,
                        tone: 'text-chaos',
                      },
                      {
                        tab: 'audit_ledger' as const,
                        label: 'SHA-256 audit entries',
                        value: ledgerCount,
                        tone: 'text-ink',
                      },
                    ].map((row, idx) => (
                      <motion.button
                        key={row.tab}
                        type="button"
                        initial={reduced ? false : { opacity: 0, y: 12 }}
                        whileInView={{ opacity: 1, y: 0 }}
                        viewport={VIEWPORT_ONCE}
                        whileHover={{ x: 2 }}
                        whileTap={{ scale: 0.98 }}
                        transition={{ ...UXD_SPRING_SNAPPY, delay: 0.16 + idx * 0.065 }}
                        onClick={() => onInspectLedgerTab(row.tab)}
                        className="uxd-inner-card flex w-full items-center justify-between rounded-xl px-3.5 py-2.5 text-left transition-colors hover:border-ink/30"
                      >
                        <span className="text-ink-secondary">{row.label}</span>
                        <span className={`font-mono font-semibold ${row.tone}`}>
                          <RollingMetric target={row.value} durationMs={650} />
                        </span>
                      </motion.button>
                    ))}
                  </div>
                </motion.div>
              </div>

              <div className="space-y-3">
                <p className="max-w-[46ch] text-sm leading-relaxed text-ink-secondary">
                  <strong className="font-semibold text-ink">Direct database inspection.</strong>{' '}
                  Inspect every order version, carrier shipment, double-entry posting, and
                  tamper-evident hash link directly from your isolated workspace SQLite database.
                </p>
                <motion.button
                  type="button"
                  whileHover={{ y: -1.5 }}
                  whileTap={{ scale: 0.965 }}
                  transition={UXD_SPRING_SNAPPY}
                  onClick={() => onNavigate('ledger')}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-rule-strong bg-panel px-4 py-1.5 text-xs font-semibold text-ink shadow-2xs transition-colors hover:bg-ink hover:text-white"
                >
                  <span>Open Ledger &amp; Traces</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </motion.button>
              </div>
            </ScrollReveal>

            {/* Right Card: Live Runtime Controls (with Bogdan floating status chip pop above main card) */}
            <ScrollReveal variant="pop" distancePx={26} delayMs={120} className="space-y-5">
              <div className="relative flex min-h-[370px] flex-col items-center justify-center gap-3 overflow-hidden rounded-2xl border border-rule/70 p-6 sm:p-10">
                <div className="absolute inset-0">
                  <AtmosphericStage variant="periwinkle" />
                </div>

                {/* Floating mini status card popping in above main card (matching Bogdan 16.00s) */}
                <motion.div
                  initial={reduced ? false : { opacity: 0, y: 18, scale: 0.9 }}
                  whileInView={{ opacity: 1, y: 0, scale: 1 }}
                  viewport={VIEWPORT_ONCE}
                  transition={{ ...UXD_SPRING, delay: 0.24 }}
                  className="uxd-tactile-shell relative z-10 inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-[11px] font-medium text-ink"
                >
                  <span
                    className={`h-2 w-2 rounded-full ${
                      state?.chaos_mode ? 'animate-pulse bg-chaos' : 'bg-verify'
                    }`}
                  />
                  <span>
                    {state?.chaos_mode
                      ? 'Chaos Injector Armed · 503 & Timeouts Active'
                      : 'Guardrails Armed · Zero-Trust Active'}
                  </span>
                </motion.div>

                <motion.div
                  initial={reduced ? false : { opacity: 0, y: 24, scale: 0.94 }}
                  whileInView={{ opacity: 1, y: 0, scale: 1 }}
                  viewport={VIEWPORT_ONCE}
                  transition={{ ...UXD_SPRING_SOFT, delay: 0.12 }}
                  className="uxd-tactile-shell relative z-10 w-full max-w-sm space-y-3.5 rounded-2xl p-5"
                >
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
                    <div
                      className="relative inline-flex rounded-full border border-rule bg-canvas p-0.5"
                      role="group"
                      aria-label="Retrieval strategy"
                    >
                      {(['hybrid', 'bm25'] as const).map((mode) => {
                        const selected = (state?.retrieval_mode ?? 'hybrid') === mode;
                        return (
                          <motion.button
                            key={mode}
                            type="button"
                            aria-pressed={selected}
                            whileTap={{ scale: 0.94 }}
                            transition={UXD_SPRING_SNAPPY}
                            disabled={busySettings || !state}
                            onClick={() => onChangeRetrieval(mode)}
                            className={`relative rounded-full px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                              selected ? 'text-white' : 'text-ink-muted hover:text-ink'
                            }`}
                          >
                            {selected && (
                              <motion.span
                                layoutId="overview-retrieval-pill"
                                transition={UXD_SPRING}
                                aria-hidden="true"
                                className="absolute inset-0 rounded-full bg-ink"
                              />
                            )}
                            <span className="relative z-10">
                              {mode === 'hybrid' ? 'Hybrid' : 'BM25'}
                            </span>
                          </motion.button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-3 border-t border-rule/70 pt-3">
                    <div>
                      <div className="text-xs font-semibold text-ink">4-check grounding gate</div>
                      <div className="text-[11px] text-ink-muted">
                        Verifies citations, money &amp; DB truth
                      </div>
                    </div>
                    <motion.button
                      type="button"
                      role="switch"
                      aria-checked={state?.grounding_enabled ?? true}
                      disabled={busySettings || !state}
                      whileTap={{ scale: 0.94 }}
                      transition={UXD_SPRING_SNAPPY}
                      onClick={onToggleGrounding}
                      className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 text-[11px] font-semibold transition-colors ${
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
                    </motion.button>
                  </div>

                  <div className="flex items-center justify-between gap-3 border-t border-rule/70 pt-3">
                    <div>
                      <div className="text-xs font-semibold text-ink">Chaos fault injection</div>
                      <div className="text-[11px] text-ink-muted">
                        Simulates 503 retries &amp; timeouts
                      </div>
                    </div>
                    <motion.button
                      type="button"
                      role="switch"
                      aria-checked={state?.chaos_mode ?? false}
                      disabled={busySettings || !state}
                      whileTap={{ scale: 0.94 }}
                      transition={UXD_SPRING_SNAPPY}
                      onClick={onToggleChaos}
                      className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 text-[11px] font-semibold transition-colors ${
                        state?.chaos_mode
                          ? 'border-chaos bg-chaos text-white'
                          : 'border-rule-strong bg-panel text-ink hover:border-chaos hover:text-chaos'
                      }`}
                    >
                      <Flame className="h-3 w-3" aria-hidden="true" />
                      <span>{state?.chaos_mode ? 'Armed' : 'Off'}</span>
                    </motion.button>
                  </div>
                </motion.div>
              </div>

              <div className="space-y-3">
                <p className="max-w-[46ch] text-sm leading-relaxed text-ink-secondary">
                  <strong className="font-semibold text-ink">
                    Compare ablations and faults live.
                  </strong>{' '}
                  Toggle settings directly from here or inside AI Studio, run fault scenarios, and
                  inspect every retrieval chunk and saga span inside the OpenTelemetry waterfall.
                </p>
                <motion.button
                  type="button"
                  whileHover={{ y: -1.5 }}
                  whileTap={{ scale: 0.965 }}
                  transition={UXD_SPRING_SNAPPY}
                  onClick={() => onNavigate('studio')}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-rule-strong bg-panel px-4 py-1.5 text-xs font-semibold text-ink shadow-2xs transition-colors hover:bg-ink hover:text-white"
                >
                  <span>{providerConfigured ? 'Open AI Studio' : 'Inspect AI Studio'}</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </motion.button>
              </div>
            </ScrollReveal>
          </div>
        </div>
      </section>

      {/* ═══════════════════════════════════════════════════════════════════════
          SECTION 5: DUSK VERIFICATION BAND — SIGNATURE BOGDAN EXPANDING DARK CARD
          Matched to bogdan_dusk_expand.png (19.50s -> 21.30s)
      ═══════════════════════════════════════════════════════════════════════ */}
      <section
        ref={duskSectionRef}
        className="relative min-h-[580px] overflow-hidden text-white lg:min-h-[620px]"
      >
        <motion.div style={{ y: duskBackdropY }} className="absolute -inset-y-8 inset-x-0">
          <AtmosphericStage variant="dusk" />
        </motion.div>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-b from-[#10131b]/56 via-[#10131b]/28 to-[#0d0f14]/65"
        />

        <div className="relative z-10 mx-auto flex min-h-[580px] max-w-[1280px] flex-col justify-between px-4 py-16 sm:px-6 lg:min-h-[620px] lg:px-10 lg:py-24">
          <div className="max-w-xl space-y-5">
            <ScrollReveal variant="soft" distancePx={12}>
              <div className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-white/10 px-3 py-1 text-xs font-medium text-white/90 backdrop-blur-md">
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Independent raw-SQL verification</span>
              </div>
            </ScrollReveal>

            <MaskedHeadline
              as="h2"
              text="Financial safety starts with invariants you can prove live"
              className="editorial-display text-[clamp(2.1rem,4.2vw,3.5rem)] text-white"
            />

            <ScrollReveal variant="up" delayMs={140} distancePx={16}>
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <motion.button
                  type="button"
                  whileHover={{ y: -2 }}
                  whileTap={{ scale: 0.965 }}
                  transition={UXD_SPRING_SNAPPY}
                  onClick={onOpenProofs}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-full bg-white px-5 py-2.5 text-sm font-semibold text-ink shadow-[0_14px_30px_-14px_rgba(0,0,0,0.5)] transition-colors hover:bg-white/92"
                >
                  <span>Run 100-Attack Proof</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </motion.button>
                <motion.button
                  type="button"
                  whileHover={{ y: -1.5 }}
                  whileTap={{ scale: 0.965 }}
                  transition={UXD_SPRING_SNAPPY}
                  onClick={onOpenTraces}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-full border border-white/30 bg-white/10 px-4 py-2.5 text-sm font-medium text-white backdrop-blur-md transition-colors hover:bg-white/20"
                >
                  <span>Inspect Trace Waterfall</span>
                </motion.button>
              </div>
            </ScrollReveal>
          </div>

          {/* Unified Expanding Dark Frosted Glass Proof Card (Bogdan 20.10s -> 21.30s) */}
          <div ref={duskCardRef} className="mt-14 flex justify-end">
            <motion.div
              initial={reduced ? false : { opacity: 0, y: 26, scale: 0.96 }}
              animate={duskCardInView ? { opacity: 1, y: 0, scale: 1 } : undefined}
              transition={{ duration: 0.68, ease: QCLAY_EASE }}
              className="orbit-glass-dark grid w-full grid-cols-1 overflow-hidden rounded-2xl lg:grid-cols-12"
            >
              {/* Left Expanding Metrics Wing (slides open + rolls metrics at 0.32s after right half) */}
              <motion.div
                initial={reduced ? false : { opacity: 0, x: 36 }}
                animate={duskCardInView ? { opacity: 1, x: 0 } : undefined}
                transition={{ ...UXD_SPRING_SOFT, delay: 0.28 }}
                className="flex flex-col justify-between gap-6 border-b border-white/12 p-6 sm:p-7 lg:col-span-6 lg:border-r lg:border-b-0"
              >
                <div className="flex items-center gap-2 text-xs font-semibold text-white/85">
                  <span className="h-2 w-2 rounded-full bg-emerald-400" />
                  <span>OpsLedger Verification Telemetry</span>
                </div>

                <div className="grid grid-cols-1 gap-5 sm:grid-cols-3">
                  <div>
                    <div className="font-mono text-2xl font-semibold text-white sm:text-3xl">
                      <RollingMetric
                        target={200}
                        suffix="/200"
                        active={duskCardInView}
                        delayMs={320}
                      />
                    </div>
                    <div className="mt-1 text-[11.5px] text-white/70">
                      Offline CI · VOPR DST seeds verified
                    </div>
                  </div>
                  <div>
                    <div className="font-mono text-2xl font-semibold text-white sm:text-3xl">
                      {proofData ? (
                        <RollingMetric
                          target={proofData.passed}
                          suffix={`/${proofData.total}`}
                          active={duskCardInView}
                          delayMs={180}
                        />
                      ) : (
                        'Run live'
                      )}
                    </div>
                    <div className="mt-1 text-[11.5px] text-white/70">
                      {proofData
                        ? `Live suite (${formatMs(proofData.duration_ms)})`
                        : '100-Attack deterministic suite'}
                    </div>
                  </div>
                  <div>
                    <div className="font-mono text-2xl font-semibold text-white sm:text-3xl">
                      <RollingMetric
                        target={proofData ? proofData.breaches : 0}
                        active={duskCardInView}
                        delayMs={380}
                      />
                    </div>
                    <div className="mt-1 text-[11.5px] text-white/70">
                      Financial invariant breaches
                    </div>
                  </div>
                </div>
              </motion.div>

              {/* Right Narrative / Proof Half (appears immediately at 0.08s) */}
              <div className="flex flex-col justify-between p-6 sm:p-7 lg:col-span-6">
                <div>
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
                </div>

                <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-white/12 pt-4 text-[11.5px]">
                  <span className="font-mono text-white/75">
                    128/128 pytest · 33/35 (94.3%, CI 81.4–98.4%) deepseek-v4.1-flash · 10/10 holdout
                  </span>
                  <button
                    type="button"
                    onClick={onDownloadPdf}
                    className="inline-flex items-center gap-1.5 font-semibold text-white transition-opacity hover:opacity-80"
                  >
                    <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Audit PDF</span>
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        </div>
      </section>

      {/* ═══════════════════════════════════════════════════════════════════════
          SECTION 6: CLEAN EDITORIAL FOOTER (QClay 22.00s -> 23.50s)
      ═══════════════════════════════════════════════════════════════════════ */}
      <footer className="border-t border-rule bg-panel py-16">
        <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-10">
          <div className="grid grid-cols-1 gap-10 border-b border-rule pb-12 lg:grid-cols-12">
            <div className="space-y-4 lg:col-span-6">
              <ScrollReveal variant="soft" distancePx={10}>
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
                  <span className="text-sm font-semibold tracking-[-0.02em] text-ink">
                    OpsLedger
                  </span>
                </div>
              </ScrollReveal>

              <MaskedHeadline
                as="h3"
                text="Your refund operations, moving with mathematical proof"
                className="editorial-heading max-w-md text-2xl text-ink sm:text-3xl"
              />

              <ScrollReveal variant="up" delayMs={120} distancePx={12}>
                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <motion.button
                    type="button"
                    whileHover={{ y: -1.5 }}
                    whileTap={{ scale: 0.965 }}
                    transition={UXD_SPRING_SNAPPY}
                    onClick={() => onNavigate('direct-ops')}
                    className="uxd-pill-dark inline-flex min-h-[40px] items-center gap-2 rounded-full px-4 py-2 text-xs font-semibold text-white"
                  >
                    <span>Direct Ops (Zero-AI)</span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </motion.button>
                  <motion.button
                    type="button"
                    whileHover={{ y: -1.5 }}
                    whileTap={{ scale: 0.965 }}
                    transition={UXD_SPRING_SNAPPY}
                    onClick={() => onNavigate('studio')}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-rule-strong bg-panel px-4 py-2 text-xs font-medium text-ink transition-colors hover:bg-inset"
                  >
                    <span>AI Studio</span>
                  </motion.button>
                </div>
              </ScrollReveal>
            </div>

            <div className="grid grid-cols-2 gap-8 sm:grid-cols-3 lg:col-span-6">
              <ScrollReveal variant="soft" delayMs={60} distancePx={14} className="space-y-2.5 text-xs">
                <div className="font-semibold text-ink">Workspace</div>
                <ul className="space-y-2 text-ink-secondary">
                  <li>
                    <button
                      type="button"
                      onClick={() => onNavigate('direct-ops')}
                      className="transition-colors hover:text-ink"
                    >
                      Direct Ops (Zero-AI)
                    </button>
                  </li>
                  <li>
                    <button
                      type="button"
                      onClick={() => onNavigate('studio')}
                      className="transition-colors hover:text-ink"
                    >
                      AI Studio
                    </button>
                  </li>
                  <li>
                    <button
                      type="button"
                      onClick={() => onNavigate('ledger')}
                      className="transition-colors hover:text-ink"
                    >
                      Ledger &amp; Traces
                    </button>
                  </li>
                  <li>
                    <button
                      type="button"
                      onClick={onOpenTraces}
                      className="transition-colors hover:text-ink"
                    >
                      Trace Waterfall
                    </button>
                  </li>
                </ul>
              </ScrollReveal>

              <ScrollReveal variant="soft" delayMs={130} distancePx={14} className="space-y-2.5 text-xs">
                <div className="font-semibold text-ink">Verification</div>
                <ul className="space-y-2 text-ink-secondary">
                  <li>
                    <button
                      type="button"
                      onClick={onOpenProofs}
                      className="transition-colors hover:text-ink"
                    >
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
                      className="transition-colors hover:text-ink"
                    >
                      SHA-256 Hash Chain
                    </button>
                  </li>
                  <li>
                    <button
                      type="button"
                      onClick={onDownloadPdf}
                      className="transition-colors hover:text-ink"
                    >
                      Download Audit PDF
                    </button>
                  </li>
                </ul>
              </ScrollReveal>

              <ScrollReveal variant="soft" delayMs={200} distancePx={14} className="space-y-2.5 text-xs">
                <div className="font-semibold text-ink">API &amp; Source</div>
                <ul className="space-y-2 text-ink-secondary">
                  <li>
                    <a
                      href="/docs"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="transition-colors hover:text-ink"
                    >
                      OpenAPI Docs
                    </a>
                  </li>
                  <li>
                    <a
                      href="/metrics"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="transition-colors hover:text-ink"
                    >
                      Prometheus Metrics
                    </a>
                  </li>
                  <li>
                    <a
                      href="https://github.com/monickverma/opsledger"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="transition-colors hover:text-ink"
                    >
                      GitHub Repository
                    </a>
                  </li>
                </ul>
              </ScrollReveal>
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
