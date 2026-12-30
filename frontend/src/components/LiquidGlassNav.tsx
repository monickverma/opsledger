import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { prefersReducedMotion } from '../lib/motion';

export interface LiquidNavItem<T extends string> {
  id: T;
  label: string;
}

interface LiquidGlassNavProps<T extends string> {
  items: ReadonlyArray<LiquidNavItem<T>>;
  activeId: T;
  onSelect: (id: T) => void;
  ariaLabel?: string;
  size?: 'md' | 'sm';
  className?: string;
}

/**
 * Generates a convex-lens normal map PNG data URL for SVG `feDisplacementMap`.
 * Red = horizontal optical bend, Green = vertical optical bend, steepest along the curved meniscus rim.
 */
function createLensDisplacementMap(width = 196, height = 68): string {
  if (typeof document === 'undefined') return '';
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const img = ctx.createImageData(width, height);
  const data = img.data;
  const rx = width / 2;
  const ry = height / 2;
  const pillStraight = Math.max(0, rx - ry);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const dxRaw = x - rx;
      const dyRaw = y - ry;
      const clampedX = Math.max(-pillStraight, Math.min(pillStraight, dxRaw));
      const nx = (dxRaw - clampedX) / ry;
      const ny = dyRaw / ry;
      const dist = Math.sqrt(nx * nx + ny * ny);

      let dispX = 0;
      let dispY = 0;
      if (dist > 0.001 && dist <= 1.0) {
        const rimFactor = Math.pow(dist, 2.25);
        const bulge = 0.24 * dist + 0.76 * rimFactor;
        dispX = -(nx / dist) * bulge;
        dispY = -(ny / dist) * bulge;
      }

      const idx = (y * width + x) * 4;
      data[idx] = Math.round(128 + dispX * 122);
      data[idx + 1] = Math.round(128 + dispY * 122);
      data[idx + 2] = 128;
      data[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  try {
    return canvas.toDataURL('image/png');
  } catch {
    return '';
  }
}

/**
 * Interactive iOS-26-inspired Liquid Glass navigation pill bar.
 *
 * - Single-line `whitespace-nowrap` labels (zero text wrapping at any viewport width)
 * - Clean single-click navigation AND press-and-drag liquid scrubbing across tabs
 * - Spring-physics droplet with velocity-driven stretch, vertical lift swell, and prismatic caustic rim
 * - Optical lens magnification of labels inside the droplet + SVG `feDisplacementMap` refraction
 */
export function LiquidGlassNav<T extends string>({
  items,
  activeId,
  onSelect,
  ariaLabel = 'Primary navigation',
  size = 'md',
  className = '',
}: LiquidGlassNavProps<T>) {
  const filterId = `liquid-lens-${useId().replace(/:/g, '')}`;
  const trackRef = useRef<HTMLDivElement | null>(null);
  const buttonRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const [lensMapUrl, setLensMapUrl] = useState<string>('');
  const [measured, setMeasured] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [hoverPreviewId, setHoverPreviewId] = useState<T | null>(null);

  const itemsSignature = items.map((i) => `${i.id}:${i.label}`).join('|');

  const animRef = useRef({
    x: 0,
    w: 84,
    vx: 0,
    vw: 0,
    targetX: 0,
    targetW: 84,
    scaleX: 1,
    scaleY: 1,
    chroma: 0,
    dragging: false,
    dragStartX: 0,
    pointerId: -1,
    pointerDown: false,
    moved: false,
    suppressNextClick: false,
  });

  const lensRef = useRef<HTMLDivElement | null>(null);
  const mirrorRef = useRef<HTMLDivElement | null>(null);
  const chromaRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number>(0);

  useEffect(() => {
    setLensMapUrl(createLensDisplacementMap(196, 68));
  }, []);

  const getTabMetrics = useCallback((id: T) => {
    const track = trackRef.current;
    const btn = buttonRefs.current[id];
    if (!track || !btn) return null;
    const trackRect = track.getBoundingClientRect();
    const btnRect = btn.getBoundingClientRect();
    if (trackRect.width <= 0 || btnRect.width <= 0) return null;
    return {
      x: btnRect.left - trackRect.left,
      w: btnRect.width,
      trackW: trackRect.width,
    };
  }, []);

  const findNearestTab = useCallback(
    (centerX: number): T => {
      const track = trackRef.current;
      if (!track) return activeId;
      const trackRect = track.getBoundingClientRect();
      let bestId = activeId;
      let bestDist = Number.POSITIVE_INFINITY;

      for (const item of items) {
        const btn = buttonRefs.current[item.id];
        if (!btn) continue;
        const r = btn.getBoundingClientRect();
        const mid = r.left - trackRect.left + r.width / 2;
        const d = Math.abs(centerX - mid);
        if (d < bestDist) {
          bestDist = d;
          bestId = item.id;
        }
      }
      return bestId;
    },
    [items, activeId],
  );

  const applyLensDom = useCallback(() => {
    const s = animRef.current;
    const lens = lensRef.current;
    const mirror = mirrorRef.current;
    const chroma = chromaRef.current;
    if (!lens) return;

    const motionBoost = Math.min(1, s.chroma);
    const liftX = s.dragging ? 1.09 : 1 + motionBoost * 0.04;
    const liftY = s.dragging ? 1.15 : 1 + motionBoost * 0.07;
    const sx = s.scaleX * liftX;
    const sy = s.scaleY * liftY;

    lens.style.transform = `translate3d(${s.x.toFixed(2)}px, 0px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
    lens.style.width = `${s.w.toFixed(2)}px`;

    if (mirror) {
      mirror.style.transform = `translate3d(${(-s.x).toFixed(2)}px, 0px, 0)`;
    }

    if (chroma) {
      const opacity = Math.min(1, s.dragging ? 1 : 0.28 + motionBoost * 0.72);
      chroma.style.opacity = opacity.toFixed(3);
    }
  }, []);

  const startLoop = useCallback(() => {
    if (rafRef.current) return;
    const reduced = prefersReducedMotion();
    let last = performance.now();

    const step = (now: number) => {
      const dt = Math.min(0.032, Math.max(0.004, (now - last) / 1000));
      last = now;
      const s = animRef.current;

      if (reduced) {
        s.x = s.targetX;
        s.w = s.targetW;
        s.vx = 0;
        s.vw = 0;
        s.scaleX = 1;
        s.scaleY = 1;
        s.chroma = 0;
        applyLensDom();
        rafRef.current = 0;
        return;
      }

      const stiffness = s.dragging ? 460 : 300;
      const damping = s.dragging ? 29 : 24;

      const ax = (s.targetX - s.x) * stiffness - s.vx * damping;
      const aw = (s.targetW - s.w) * stiffness - s.vw * damping;

      s.vx += ax * dt;
      s.vw += aw * dt;
      s.x += s.vx * dt;
      s.w = Math.max(48, s.w + s.vw * dt);

      // Velocity-coupled liquid jelly deformation + chromatic caustic flare
      const speed = Math.abs(s.vx);
      const stretch = Math.min(0.15, speed * 0.00018);
      const targetSX = 1 + stretch;
      const targetSY = 1 - stretch * 0.36;
      s.scaleX += (targetSX - s.scaleX) * 0.28;
      s.scaleY += (targetSY - s.scaleY) * 0.28;

      const targetChroma = Math.min(1, speed / 340);
      s.chroma += (targetChroma - s.chroma) * 0.22;

      applyLensDom();

      const settled =
        !s.dragging &&
        Math.abs(s.targetX - s.x) < 0.2 &&
        Math.abs(s.targetW - s.w) < 0.2 &&
        Math.abs(s.vx) < 0.5 &&
        Math.abs(s.vw) < 0.5 &&
        Math.abs(s.scaleX - 1) < 0.002 &&
        s.chroma < 0.02;

      if (settled) {
        s.x = s.targetX;
        s.w = s.targetW;
        s.vx = 0;
        s.vw = 0;
        s.scaleX = 1;
        s.scaleY = 1;
        s.chroma = 0;
        applyLensDom();
        rafRef.current = 0;
      } else {
        rafRef.current = window.requestAnimationFrame(step);
      }
    };

    rafRef.current = window.requestAnimationFrame(step);
  }, [applyLensDom]);

  // Sync droplet target when activeId or labels change; never snap away mid-animation
  useEffect(() => {
    const sync = (snap = false) => {
      const m = getTabMetrics(activeId);
      if (!m) return;
      const s = animRef.current;
      s.targetX = m.x;
      s.targetW = m.w;
      if (snap || !measured) {
        s.x = m.x;
        s.w = m.w;
        s.vx = 0;
        s.vw = 0;
        setMeasured(true);
        applyLensDom();
      } else {
        startLoop();
      }
    };

    sync(!measured);

    // Re-measure cleanly once webfonts finish loading (prevents 6–8px initial offset)
    let cancelled = false;
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!cancelled) sync(true);
      });
    }

    const track = trackRef.current;
    if (!track) {
      return () => {
        cancelled = true;
      };
    }
    let firstResize = true;
    const ro = new ResizeObserver(() => {
      if (firstResize && measured && animRef.current.w > 0) {
        firstResize = false;
        return;
      }
      firstResize = false;
      sync(true);
    });
    ro.observe(track);

    return () => {
      cancelled = true;
      ro.disconnect();
    };
  }, [activeId, itemsSignature, measured, getTabMetrics, applyLensDom, startLoop]);

  useEffect(() => {
    return () => {
      if (rafRef.current) window.cancelAnimationFrame(rafRef.current);
    };
  }, []);

  // Only capture pointer AFTER dragging > 6px so native single-click works 100% reliably
  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const track = trackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    const s = animRef.current;
    s.pointerDown = true;
    s.pointerId = e.pointerId;
    s.moved = false;
    s.dragging = false;
    s.suppressNextClick = false;
    s.dragStartX = e.clientX - rect.left;
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const s = animRef.current;
    if (!s.pointerDown) return;
    const track = trackRef.current;
    if (!track) return;

    const rect = track.getBoundingClientRect();
    const localX = e.clientX - rect.left;

    if (!s.moved && Math.abs(localX - s.dragStartX) > 6) {
      s.moved = true;
      s.dragging = true;
      s.suppressNextClick = true;
      setIsDragging(true);
      try {
        track.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture failure on synthetic pointers
      }
    }

    if (s.dragging) {
      const nearest = findNearestTab(localX);
      const nearestMetrics = getTabMetrics(nearest);
      const desiredW = nearestMetrics ? nearestMetrics.w : s.w;
      const clampedX = Math.max(4, Math.min(rect.width - desiredW - 4, localX - desiredW / 2));
      s.targetX = clampedX;
      s.targetW = desiredW;
      setHoverPreviewId(nearest);
      startLoop();
    }
  };

  const finishPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const s = animRef.current;
    if (!s.pointerDown) return;
    const wasDragging = s.dragging;
    s.pointerDown = false;
    s.dragging = false;
    setIsDragging(false);

    if (wasDragging && trackRef.current) {
      try {
        if (trackRef.current.hasPointerCapture(e.pointerId)) {
          trackRef.current.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore
      }
      const rect = trackRef.current.getBoundingClientRect();
      const localX = e.clientX - rect.left;
      const targetId = findNearestTab(localX);
      setHoverPreviewId(null);
      if (targetId !== activeId) {
        onSelect(targetId);
      } else {
        const m = getTabMetrics(activeId);
        if (m) {
          s.targetX = m.x;
          s.targetW = m.w;
          startLoop();
        }
      }
      window.setTimeout(() => {
        animRef.current.suppressNextClick = false;
      }, 60);
    } else {
      setHoverPreviewId(null);
    }
  };

  const padClass = size === 'sm' ? 'px-3 py-1 text-xs' : 'px-3.5 py-1.5 text-[13px]';
  const highlightedId = hoverPreviewId ?? activeId;

  const lensFilterStyle = useMemo(() => {
    if (!lensMapUrl) return undefined;
    return {
      backdropFilter: `url(#${filterId}) blur(1.4px) saturate(195%) contrast(1.05)`,
      WebkitBackdropFilter: 'blur(14px) saturate(190%)',
    } as React.CSSProperties;
  }, [lensMapUrl, filterId]);

  return (
    <nav aria-label={ariaLabel} className={`relative inline-flex shrink-0 select-none ${className}`}>
      {/* Hidden SVG Optical Refraction Filter */}
      {lensMapUrl && (
        <svg
          aria-hidden="true"
          className="pointer-events-none absolute h-0 w-0 overflow-hidden"
          focusable="false"
        >
          <defs>
            <filter
              id={filterId}
              x="-14%"
              y="-14%"
              width="128%"
              height="128%"
              colorInterpolationFilters="sRGB"
            >
              <feImage
                href={lensMapUrl}
                x="0%"
                y="0%"
                width="100%"
                height="100%"
                preserveAspectRatio="none"
                result="lensMap"
              />
              <feDisplacementMap
                in="SourceGraphic"
                in2="lensMap"
                scale={isDragging ? 18 : 9}
                xChannelSelector="R"
                yChannelSelector="G"
                result="refracted"
              />
            </filter>
          </defs>
        </svg>
      )}

      {/* Recessed Glass Capsule Track */}
      <div
        ref={trackRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishPointer}
        onPointerCancel={finishPointer}
        className="liquid-track relative inline-flex touch-none items-center gap-0.5 rounded-full border border-rule/90 bg-inset/90 p-1 shadow-[inset_0_1px_2px_rgba(16,17,20,0.07)]"
      >
        {/* Base Layer: Clickable Single-Line Buttons */}
        {items.map((item) => {
          const isActive = item.id === highlightedId;
          return (
            <button
              key={item.id}
              ref={(el) => {
                buttonRefs.current[item.id] = el;
              }}
              type="button"
              aria-current={item.id === activeId ? 'page' : undefined}
              onClick={() => {
                if (animRef.current.suppressNextClick) return;
                onSelect(item.id);
              }}
              className={`relative z-10 shrink-0 whitespace-nowrap rounded-full font-medium transition-colors duration-200 ${padClass} ${
                isActive ? 'text-ink' : 'text-ink-secondary hover:text-ink'
              }`}
            >
              {item.label}
            </button>
          );
        })}

        {/* Floating Liquid Glass Optical Droplet */}
        <div
          ref={lensRef}
          aria-hidden="true"
          style={lensFilterStyle}
          className={`liquid-droplet pointer-events-none absolute top-1 bottom-1 left-0 z-20 overflow-hidden rounded-full transition-opacity duration-200 ${
            measured ? 'opacity-100' : 'opacity-0'
          }`}
        >
          {/* Prismatic Chromatic Caustic Dispersion Rim */}
          <div
            ref={chromaRef}
            className="liquid-chroma-rim pointer-events-none absolute inset-0 rounded-full"
          />

          {/* Curved Fresnel Specular Highlight */}
          <div className="liquid-specular pointer-events-none absolute inset-0 rounded-full" />

          {/* Magnified Clipped Refracted Label Mirror inside the Liquid Droplet */}
          <div
            ref={mirrorRef}
            className="pointer-events-none flex h-full items-center gap-0.5 px-1 will-change-transform"
          >
            {items.map((item) => (
              <span
                key={item.id}
                className={`inline-flex shrink-0 origin-center items-center justify-center whitespace-nowrap rounded-full font-semibold text-ink transition-transform duration-150 ${
                  isDragging ? 'scale-[1.11]' : 'scale-[1.04]'
                } ${padClass}`}
              >
                {item.label}
              </span>
            ))}
          </div>
        </div>
      </div>
    </nav>
  );
}
