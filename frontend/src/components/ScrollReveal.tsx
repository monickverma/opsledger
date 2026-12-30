import { type ReactNode } from 'react';
import { motion } from 'motion/react';
import { QCLAY_EASE, UXD_SPRING_SOFT, VIEWPORT_ONCE, prefersReducedMotion } from '../lib/motion';
import { RollingMetric } from './MotionPrimitives';

interface ScrollRevealProps {
  children: ReactNode;
  className?: string;
  delayMs?: number;
  variant?: 'up' | 'scale' | 'soft' | 'pop';
  distancePx?: number;
}

/**
 * Scroll-triggered entrance driven by measured QClay / uxdamini spring curves.
 * Cleanly glides and pops elements into place with zero layout shift.
 */
export function ScrollReveal({
  children,
  className = '',
  delayMs = 0,
  variant = 'up',
  distancePx = 28,
}: ScrollRevealProps) {
  if (prefersReducedMotion()) {
    return <div className={className}>{children}</div>;
  }

  const delay = delayMs / 1000;

  if (variant === 'pop') {
    return (
      <motion.div
        className={className}
        initial={{ opacity: 0, y: distancePx, scale: 0.94 }}
        whileInView={{ opacity: 1, y: 0, scale: 1 }}
        viewport={VIEWPORT_ONCE}
        transition={{ ...UXD_SPRING_SOFT, delay }}
      >
        {children}
      </motion.div>
    );
  }

  const initial =
    variant === 'scale'
      ? { opacity: 0, y: Math.round(distancePx * 0.8), scale: 0.95 }
      : variant === 'soft'
        ? { opacity: 0, y: Math.round(distancePx * 0.55) }
        : { opacity: 0, y: distancePx, scale: 0.985 };

  return (
    <motion.div
      className={className}
      initial={initial}
      whileInView={{ opacity: 1, y: 0, scale: 1 }}
      viewport={VIEWPORT_ONCE}
      transition={{
        duration: variant === 'scale' ? 0.72 : 0.66,
        delay,
        ease: QCLAY_EASE,
      }}
    >
      {children}
    </motion.div>
  );
}

interface AnimatedCounterProps {
  target: number;
  prefix?: string;
  suffix?: string;
  durationMs?: number;
  className?: string;
}

export function AnimatedCounter({
  target,
  prefix = '',
  suffix = '',
  durationMs = 880,
  className = '',
}: AnimatedCounterProps) {
  return (
    <RollingMetric
      target={target}
      prefix={prefix}
      suffix={suffix}
      durationMs={durationMs}
      className={className}
    />
  );
}
