import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import Lenis from 'lenis';
import {
  AnimatePresence,
  motion,
  useInView,
  useReducedMotion,
  useScroll,
  useTransform,
} from 'motion/react';
import { ChevronDown } from 'lucide-react';
import {
  QCLAY_EASE,
  UXD_SPRING_BLOOM,
  UXD_SPRING_SNAPPY,
  UXD_SPRING_SOFT,
  easeOutExpo,
  prefersReducedMotion,
} from '../lib/motion';

/* ============================================================================
   1. LENIS SILKY SMOOTH SCROLL PROVIDER (QClay inertial glide + scrollTo hook)
============================================================================ */
interface SmoothScrollContextValue {
  scrollToElement: (el: HTMLElement | null, offsetPx?: number) => void;
}

const SmoothScrollContext = createContext<SmoothScrollContextValue>({
  scrollToElement: (el) => {
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  },
});

export function useSmoothScroll(): SmoothScrollContextValue {
  return useContext(SmoothScrollContext);
}

interface SmoothScrollProviderProps {
  enabled: boolean;
  locked?: boolean;
  children: ReactNode;
}

export function SmoothScrollProvider({
  enabled,
  locked = false,
  children,
}: SmoothScrollProviderProps) {
  const lenisRef = useRef<Lenis | null>(null);
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    if (!enabled || reducedMotion || prefersReducedMotion()) {
      lenisRef.current?.destroy();
      lenisRef.current = null;
      return;
    }

    const lenis = new Lenis({
      lerp: 0.088,
      orientation: 'vertical',
      gestureOrientation: 'vertical',
      smoothWheel: true,
      wheelMultiplier: 0.95,
      touchMultiplier: 1.5,
      prevent: (node) => {
        return Boolean(
          node.closest('[data-lenis-prevent], [role="dialog"], .ops-scroll'),
        );
      },
    });
    lenisRef.current = lenis;

    let rafId = 0;
    const raf = (time: number) => {
      lenis.raf(time);
      rafId = window.requestAnimationFrame(raf);
    };
    rafId = window.requestAnimationFrame(raf);

    return () => {
      window.cancelAnimationFrame(rafId);
      lenis.destroy();
      lenisRef.current = null;
    };
  }, [enabled, reducedMotion]);

  useEffect(() => {
    const lenis = lenisRef.current;
    if (!lenis) return;
    if (locked) {
      lenis.stop();
    } else {
      lenis.start();
    }
  }, [locked]);

  const scrollToElement = useCallback((el: HTMLElement | null, offsetPx = -120) => {
    if (!el) return;
    const lenis = lenisRef.current;
    if (lenis) {
      lenis.scrollTo(el, { offset: offsetPx, duration: 1.05 });
    } else {
      el.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
    }
  }, []);

  const ctx = useMemo(() => ({ scrollToElement }), [scrollToElement]);

  return (
    <SmoothScrollContext.Provider value={ctx}>{children}</SmoothScrollContext.Provider>
  );
}

/* ============================================================================
   2. MASKED WORD-BY-WORD HEADLINE REVEAL (QClay 0.40s -> 0.80s clip-up wipe)
============================================================================ */
interface MaskedHeadlineProps {
  text: string;
  as?: 'h1' | 'h2' | 'h3';
  className?: string;
  immediate?: boolean;
  delayStart?: number;
  wordStagger?: number;
}

export function MaskedHeadline({
  text,
  as = 'h2',
  className = '',
  immediate = false,
  delayStart = 0.06,
  wordStagger = 0.048,
}: MaskedHeadlineProps) {
  const words = useMemo(() => text.split(' '), [text]);
  const containerRef = useRef<HTMLHeadingElement | null>(null);
  const inView = useInView(containerRef, { once: true, amount: 0.05 });
  const reduced = useReducedMotion() || prefersReducedMotion();
  const show = immediate || inView;

  const Tag = as;

  if (reduced) {
    return <Tag className={className}>{text}</Tag>;
  }

  return (
    <Tag ref={containerRef} className={className} aria-label={text}>
      {words.map((word, idx) => (
        <span
          key={`${word}-${idx}`}
          className="inline-block overflow-hidden align-bottom pb-[0.16em] -mb-[0.16em]"
          aria-hidden="true"
        >
          <motion.span
            className="inline-block will-change-transform"
            initial={{ y: '108%', opacity: 0.01 }}
            animate={show ? { y: '0%', opacity: 1 } : { y: '108%', opacity: 0.01 }}
            transition={{
              duration: 0.66,
              delay: delayStart + idx * wordStagger,
              ease: QCLAY_EASE,
            }}
          >
            {word}
            {idx < words.length - 1 ? '\u00A0' : ''}
          </motion.span>
        </span>
      ))}
    </Tag>
  );
}

/* ============================================================================
   3. SCROLL-SCRUBBED & SEQUENTIALLY ILLUMINATED MANIFESTO (QClay 5.8s -> 7.4s)
============================================================================ */
export interface ManifestoSegment {
  text: string;
  highlight?: boolean;
}

interface ScrollHighlightManifestoProps {
  segments: ReadonlyArray<ManifestoSegment>;
  className?: string;
}

interface ManifestoToken {
  word: string;
  highlight: boolean;
  highlightGroupIdx: number;
  globalIdx: number;
}

function ScrollWord({
  token,
  totalWords,
  progress,
  inView,
}: {
  token: ManifestoToken;
  totalWords: number;
  progress: ReturnType<typeof useScroll>['scrollYProgress'];
  inView: boolean;
}) {
  const start = (token.globalIdx / Math.max(totalWords, 1)) * 0.55;
  const end = Math.min(1, start + 0.22);
  const scrubOpacity = useTransform(progress, [start, end], [0.24, 1]);

  if (token.highlight) {
    return (
      <motion.strong
        className="inline-block font-semibold will-change-[color,transform]"
        initial={{ color: '#9ca1af', scale: 0.99 }}
        animate={
          inView
            ? {
                color: '#101114',
                scale: [0.99, 1.015, 1],
              }
            : { color: '#9ca1af', scale: 0.99 }
        }
        transition={{
          duration: 0.52,
          delay: 0.2 + token.highlightGroupIdx * 0.22,
          ease: QCLAY_EASE,
        }}
      >
        {token.word}
        {'\u00A0'}
      </motion.strong>
    );
  }

  return (
    <motion.span
      style={{ opacity: scrubOpacity }}
      className="inline-block text-ink-secondary transition-colors duration-300"
    >
      {token.word}
      {'\u00A0'}
    </motion.span>
  );
}

export function ScrollHighlightManifesto({
  segments,
  className = '',
}: ScrollHighlightManifestoProps) {
  const containerRef = useRef<HTMLHeadingElement | null>(null);
  const inView = useInView(containerRef, { once: true, amount: 0.15 });
  const reduced = useReducedMotion() || prefersReducedMotion();

  const { scrollYProgress } = useScroll({
    target: containerRef,
    offset: ['start 0.88', 'end 0.45'],
  });

  const tokens = useMemo<ManifestoToken[]>(() => {
    const out: ManifestoToken[] = [];
    let highlightGroup = 0;
    let globalIdx = 0;
    for (const seg of segments) {
      const words = seg.text.trim().split(/\s+/);
      const groupId = seg.highlight ? highlightGroup++ : -1;
      for (const word of words) {
        if (!word) continue;
        out.push({
          word,
          highlight: Boolean(seg.highlight),
          highlightGroupIdx: groupId,
          globalIdx: globalIdx++,
        });
      }
    }
    return out;
  }, [segments]);

  if (reduced) {
    return (
      <h2 className={className}>
        {segments.map((seg, i) =>
          seg.highlight ? (
            <strong key={i} className="font-semibold text-ink">
              {seg.text}
            </strong>
          ) : (
            <span key={i}>{seg.text}</span>
          ),
        )}
      </h2>
    );
  }

  return (
    <h2 ref={containerRef} className={className}>
      {tokens.map((tok) => (
        <ScrollWord
          key={tok.globalIdx}
          token={tok}
          totalWords={tokens.length}
          progress={scrollYProgress}
          inView={inView}
        />
      ))}
    </h2>
  );
}

/* ============================================================================
   4. ROLLING FINTECH ODOMETER (uxdamini 11.6s -> 12.5s + QClay metrics roll)
============================================================================ */
interface RollingCentsProps {
  cents: number;
  signed?: boolean;
  blurred?: boolean;
  durationMs?: number;
  className?: string;
}

export function RollingCents({
  cents,
  signed = false,
  blurred = false,
  durationMs = 560,
  className = '',
}: RollingCentsProps) {
  const [displayCents, setDisplayCents] = useState(cents);
  const prevCentsRef = useRef(cents);

  useEffect(() => {
    const from = prevCentsRef.current;
    const to = cents;
    prevCentsRef.current = to;

    if (from === to || prefersReducedMotion()) {
      setDisplayCents(to);
      return;
    }

    let rafId = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - t0) / durationMs);
      const next = Math.round(from + (to - from) * easeOutExpo(p));
      setDisplayCents(next);
      if (p < 1) {
        rafId = window.requestAnimationFrame(tick);
      }
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [cents, durationMs]);

  const abs = Math.abs(displayCents);
  const formatted = `$${(abs / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
  const text =
    displayCents < 0 ? `-${formatted}` : signed && displayCents > 0 ? `+${formatted}` : formatted;

  return (
    <span
      className={`inline-block tabular-nums select-none transition-[filter,transform,opacity] duration-300 ease-out ${
        blurred
          ? 'scale-[0.97] opacity-72 blur-[9px]'
          : 'scale-100 opacity-100 blur-none'
      } ${className}`}
      aria-label={blurred ? 'Amount hidden' : text}
    >
      {text}
    </span>
  );
}

interface RollingMetricProps {
  target: number;
  prefix?: string;
  suffix?: string;
  durationMs?: number;
  className?: string;
  startWhenInView?: boolean;
  /** External trigger gate (e.g., parent card inView) when startWhenInView is false. */
  active?: boolean;
  delayMs?: number;
}

export function RollingMetric({
  target,
  prefix = '',
  suffix = '',
  durationMs = 900,
  className = '',
  startWhenInView = true,
  active,
  delayMs = 0,
}: RollingMetricProps) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const inView = useInView(ref, { once: true, amount: 0.15 });
  const shouldRun = active !== undefined ? active : !startWhenInView || inView;
  const [value, setValue] = useState(() => (prefersReducedMotion() ? target : 0));
  const currentRef = useRef(prefersReducedMotion() ? target : 0);

  useEffect(() => {
    if (!shouldRun) return;
    if (prefersReducedMotion()) {
      currentRef.current = target;
      setValue(target);
      return;
    }

    const from = currentRef.current;
    let rafId = 0;
    const timeoutId = window.setTimeout(() => {
      const t0 = performance.now();
      const tick = (now: number) => {
        const p = Math.min(1, (now - t0) / durationMs);
        const next = Math.round(from + (target - from) * easeOutExpo(p));
        currentRef.current = next;
        setValue(next);
        if (p < 1) {
          rafId = window.requestAnimationFrame(tick);
        }
      };
      rafId = window.requestAnimationFrame(tick);
    }, delayMs);

    return () => {
      window.clearTimeout(timeoutId);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [shouldRun, target, durationMs, delayMs]);

  return (
    <span ref={ref} className={`tabular-nums ${className}`}>
      {prefix}
      {value.toLocaleString()}
      {suffix}
    </span>
  );
}

/* ============================================================================
   5. UXDAMINI CHECKMARK BLOOM + RADIAL MONOCHROME CONFETTI BURST (9.20s -> 9.50s)
============================================================================ */
interface BloomCheckmarkProps {
  tone?: 'ink' | 'verify';
  size?: 'sm' | 'md' | 'lg';
}

const CONFETTI_PARTICLES = Array.from({ length: 16 }, (_, i) => {
  const angle = (i / 16) * Math.PI * 2 + (i % 2 === 0 ? 0.1 : -0.1);
  const dist = 36 + (i % 3) * 14;
  return {
    id: i,
    x: Math.cos(angle) * dist,
    y: Math.sin(angle) * dist,
    rot: (i * 47) % 360,
    w: i % 3 === 0 ? 6 : 4,
    h: i % 2 === 0 ? 2.5 : 3.5,
    shade: i % 3 === 0 ? '#101114' : i % 3 === 1 ? '#767b89' : '#b7bdc9',
    delay: 0.06 + (i % 4) * 0.02,
  };
});

export function BloomCheckmark({ tone = 'ink', size = 'md' }: BloomCheckmarkProps) {
  const reduced = useReducedMotion() || prefersReducedMotion();
  const dims =
    size === 'sm' ? 'h-9 w-9' : size === 'lg' ? 'h-16 w-16' : 'h-12 w-12';
  const iconDims = size === 'sm' ? 16 : size === 'lg' ? 28 : 22;
  const radiusScale = size === 'sm' ? 0.5 : size === 'md' ? 0.85 : 1;
  const bgClass = tone === 'verify' ? 'bg-verify text-white' : 'bg-ink text-white';

  return (
    <div className="relative inline-flex items-center justify-center">
      {!reduced &&
        CONFETTI_PARTICLES.map((p) => (
          <motion.span
            key={p.id}
            aria-hidden="true"
            initial={{ x: 0, y: 0, scale: 0, opacity: 1, rotate: 0 }}
            animate={{
              x: p.x * radiusScale,
              y: p.y * radiusScale,
              scale: [0, 1.1, 0.85],
              opacity: [0, 0.95, 0],
              rotate: p.rot,
            }}
            transition={{
              duration: 0.78,
              delay: p.delay,
              ease: [0.16, 1, 0.3, 1],
            }}
            style={{
              width: p.w,
              height: p.h,
              backgroundColor: p.shade,
            }}
            className="pointer-events-none absolute rounded-[1px]"
          />
        ))}

      {!reduced && (
        <motion.span
          aria-hidden="true"
          initial={{ scale: 0.7, opacity: 0.45 }}
          animate={{ scale: size === 'sm' ? 1.45 : 1.75, opacity: 0 }}
          transition={{ duration: 0.65, ease: QCLAY_EASE }}
          className={`pointer-events-none absolute inset-0 rounded-full ${
            tone === 'verify' ? 'bg-verify/30' : 'bg-ink/20'
          }`}
        />
      )}

      <motion.div
        initial={reduced ? false : { scale: 0.35, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={UXD_SPRING_BLOOM}
        className={`relative z-10 flex items-center justify-center rounded-full shadow-[0_12px_28px_-10px_rgba(16,17,20,0.45)] ${dims} ${bgClass}`}
      >
        <svg
          width={iconDims}
          height={iconDims}
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
        >
          <motion.path
            d="M5.5 12.6L10 17L18.5 7.5"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            initial={reduced ? false : { pathLength: 0, opacity: 0 }}
            animate={{ pathLength: 1, opacity: 1 }}
            transition={{ duration: 0.42, delay: 0.14, ease: QCLAY_EASE }}
          />
        </svg>
      </motion.div>
    </div>
  );
}

/* ============================================================================
   6. UXDAMINI SPRING-HEIGHT ACCORDION DRAWER (12.70s -> 13.80s)
============================================================================ */
interface SpringAccordionProps {
  label: string;
  badge?: string;
  defaultOpen?: boolean;
  children: ReactNode;
  className?: string;
}

export function SpringAccordion({
  label,
  badge,
  defaultOpen = false,
  children,
  className = '',
}: SpringAccordionProps) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div className={className}>
      <div className="flex justify-center">
        <motion.button
          type="button"
          whileHover={{ y: -1 }}
          whileTap={{ scale: 0.965 }}
          transition={UXD_SPRING_SNAPPY}
          aria-expanded={open}
          onClick={() => setOpen((prev) => !prev)}
          className="inline-flex items-center gap-2 rounded-full border border-white/80 bg-white/80 px-4 py-1.5 text-xs font-medium text-ink shadow-[0_6px_18px_-8px_rgba(16,17,20,0.18),inset_0_1px_0_rgba(255,255,255,0.95)] backdrop-blur-xl transition-colors hover:bg-white"
        >
          <span>{label}</span>
          {badge && (
            <span className="rounded-full bg-inset px-1.5 py-0.5 font-mono text-[10px] font-semibold text-ink-secondary">
              {badge}
            </span>
          )}
          <motion.span
            animate={{ rotate: open ? 180 : 0 }}
            transition={UXD_SPRING_SNAPPY}
            className="inline-flex"
          >
            <ChevronDown className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
          </motion.span>
        </motion.button>
      </div>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            key="accordion-body"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={UXD_SPRING_SOFT}
            className="overflow-hidden"
          >
            <div className="pt-3">{children}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
