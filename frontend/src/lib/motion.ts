/**
 * Measured motion & spring physics tokens derived from frame-by-frame Python analysis
 * of both reference videos (QClay/Orbit 60fps scroll choreography + uxdamini 60fps tactile fintech UI).
 */

export const QCLAY_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];
export const QCLAY_EASE_OUT: [number, number, number, number] = [0.16, 1, 0.3, 1];

export const UXD_SPRING = {
  type: 'spring' as const,
  stiffness: 360,
  damping: 28,
  mass: 0.9,
};

export const UXD_SPRING_SOFT = {
  type: 'spring' as const,
  stiffness: 255,
  damping: 28,
  mass: 1,
};

export const UXD_SPRING_SNAPPY = {
  type: 'spring' as const,
  stiffness: 460,
  damping: 32,
  mass: 0.75,
};

export const UXD_SPRING_BLOOM = {
  type: 'spring' as const,
  stiffness: 320,
  damping: 19,
  mass: 0.85,
};

export const VIEWPORT_ONCE = {
  once: true,
  amount: 0.06 as const,
};

export function easeOutExpo(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c === 1 ? 1 : 1 - Math.pow(2, -10 * c);
}

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
