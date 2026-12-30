import { type ReactNode, useEffect, useRef, useState } from 'react';
import { easeOutExpo, prefersReducedMotion } from '../lib/motion';

interface ScrollRevealProps {
  children: ReactNode;
  className?: string;
  delayMs?: number;
  variant?: 'up' | 'scale' | 'soft';
  distancePx?: number;
}

/**
 * Scroll-triggered in-place reveal using Remotion's critically-damped `cubic-bezier(0.16, 1, 0.3, 1)` curve.
 * Elements glide cleanly into their resting geometry when entering the viewport, with zero layout shift.
 */
export function ScrollReveal({
  children,
  className = '',
  delayMs = 0,
  variant = 'up',
  distancePx = 26,
}: ScrollRevealProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(() => prefersReducedMotion());

  useEffect(() => {
    if (visible) return;
    const node = ref.current;
    if (!node) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { threshold: 0.12, rootMargin: '0px 0px -6% 0px' },
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [visible]);

  const hiddenTransform =
    variant === 'scale'
      ? `translate3d(0, ${Math.round(distancePx * 0.7)}px, 0) scale(0.955)`
      : variant === 'soft'
        ? `translate3d(0, ${Math.round(distancePx * 0.5)}px, 0)`
        : `translate3d(0, ${distancePx}px, 0) scale(0.988)`;

  return (
    <div
      ref={ref}
      className={className}
      style={{
        opacity: visible ? 1 : 0,
        transform: visible ? 'translate3d(0, 0, 0) scale(1)' : hiddenTransform,
        filter: visible ? 'blur(0px)' : variant === 'soft' ? 'blur(0px)' : 'blur(4px)',
        transition: visible
          ? `opacity 680ms cubic-bezier(0.16, 1, 0.3, 1) ${delayMs}ms, transform 760ms cubic-bezier(0.16, 1, 0.3, 1) ${delayMs}ms, filter 620ms cubic-bezier(0.16, 1, 0.3, 1) ${delayMs}ms`
          : 'none',
        willChange: visible ? 'auto' : 'opacity, transform, filter',
      }}
    >
      {children}
    </div>
  );
}

interface AnimatedCounterProps {
  target: number;
  prefix?: string;
  suffix?: string;
  durationMs?: number;
  className?: string;
}

/**
 * Counts smoothly from 0 -> target in-place using Remotion `easeOutExpo()` when scrolled into view.
 */
export function AnimatedCounter({
  target,
  prefix = '',
  suffix = '',
  durationMs = 880,
  className = '',
}: AnimatedCounterProps) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const [value, setValue] = useState(() => (prefersReducedMotion() ? target : 0));
  const [started, setStarted] = useState(() => prefersReducedMotion());

  useEffect(() => {
    if (started) {
      setValue(target);
      return;
    }
    const node = ref.current;
    if (!node) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setStarted(true);
          observer.disconnect();
        }
      },
      { threshold: 0.25 },
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [started, target]);

  useEffect(() => {
    if (!started || prefersReducedMotion()) {
      setValue(target);
      return;
    }
    let rafId = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - t0) / durationMs);
      const next = Math.round(target * easeOutExpo(p));
      setValue(next);
      if (p < 1) {
        rafId = window.requestAnimationFrame(tick);
      }
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [started, target, durationMs]);

  return (
    <span ref={ref} className={className}>
      {prefix}
      {value.toLocaleString()}
      {suffix}
    </span>
  );
}
