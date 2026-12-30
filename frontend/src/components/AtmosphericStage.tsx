import { useEffect, useRef, useState } from 'react';
import { prefersReducedMotion } from '../lib/motion';

export type AtmosphericVariant = 'hero' | 'sage' | 'stone' | 'periwinkle' | 'dusk';

interface AtmosphericStageProps {
  variant?: AtmosphericVariant;
  className?: string;
  /**
   * When true, mounts a single zero-dependency raw WebGL1 fragment shader canvas (<3 kB, zero Three.js).
   * Defaults to false so secondary surfaces render pure GPU-composited CSS silk (<= 1 WebGL context per page).
   */
  webgl?: boolean;
}

const FALLBACK_CLASS_MAP: Record<AtmosphericVariant, string> = {
  hero: 'orbit-aurora-hero',
  sage: 'orbit-aurora-sage',
  stone: 'orbit-aurora-stone',
  periwinkle: 'orbit-aurora-periwinkle',
  dusk: 'orbit-aurora-dusk',
};

const VERTEX_SHADER = `
  attribute vec2 a_pos;
  varying vec2 v_uv;
  void main() {
    v_uv = a_pos * 0.5 + 0.5;
    gl_Position = vec4(a_pos, 0.0, 1.0);
  }
`;

const FRAGMENT_SHADER = `
  precision mediump float;
  varying vec2 v_uv;
  uniform float u_time;
  uniform vec2 u_pointer;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
      mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.52;
    mat2 rot = mat2(0.88, 0.47, -0.47, 0.88);
    for (int i = 0; i < 4; i++) {
      v += a * noise(p);
      p = rot * p * 1.92 + vec2(1.4, 0.65);
      a *= 0.50;
    }
    return v;
  }

  void main() {
    vec2 uv = v_uv;
    float t = u_time * 0.11;
    vec2 parallax = (u_pointer - 0.5) * 0.07;

    vec2 streakCoord = vec2(uv.x * 1.05 + t * 0.34 + parallax.x, uv.y * 3.1 - t * 0.07 + parallax.y);
    float n1 = fbm(streakCoord);
    float n2 = fbm(vec2(uv.x * 1.42 - t * 0.20 + n1 * 0.90, uv.y * 2.5 + n1 * 0.50));
    float band = fbm(vec2(uv.x * 0.72 + t * 0.44 + n2 * 0.34, uv.y * 5.0 + n1 * 0.42));

    vec3 cSky = vec3(0.76, 0.81, 0.89);
    vec3 cMid = vec3(0.87, 0.90, 0.93);
    vec3 cHorizon = vec3(0.47, 0.56, 0.50);
    vec3 cAccent = vec3(0.80, 0.77, 0.88);
    vec3 cMist = vec3(0.95, 0.96, 0.98);

    float skyMask = smoothstep(0.28, 0.96, uv.y + (n1 - 0.5) * 0.30);
    float groundMask = smoothstep(0.58, 0.04, uv.y + (n2 - 0.5) * 0.26);

    vec3 col = mix(cMid, cSky, skyMask);
    col = mix(col, cHorizon, groundMask * (0.78 + 0.22 * band));
    col = mix(col, cAccent, smoothstep(0.25, 0.85, uv.x * 0.65 + n2 * 0.55 - uv.y * 0.2) * 0.34);

    float horizonLine = 0.52 + 0.11 * sin(uv.x * 2.4 + t * 1.1) + (n1 - 0.5) * 0.16;
    float ribbon = exp(-pow((uv.y - horizonLine) * 3.8, 2.0));
    col = mix(col, cMist, ribbon * 0.55);

    float grain = (hash(gl_FragCoord.xy * 0.8 + fract(u_time) * 19.0) - 0.5) * 0.024;
    gl_FragColor = vec4(clamp(col + grain, 0.0, 1.0), 1.0);
  }
`;

function compileShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function isSoftwareRenderer(gl: WebGLRenderingContext): boolean {
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    if (!ext) return false;
    const r = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '').toLowerCase();
    return (
      r.includes('swiftshader') ||
      r.includes('llvmpipe') ||
      r.includes('softpipe') ||
      r.includes('microsoft basic render')
    );
  } catch {
    return false;
  }
}

/**
 * Lean atmospheric backdrop: pure GPU-composited CSS silk by default,
 * with an optional single zero-dependency raw WebGL1 shader canvas for the hero centerpiece.
 */
export function AtmosphericStage({
  variant = 'hero',
  className = '',
  webgl = false,
}: AtmosphericStageProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [useCanvas, setUseCanvas] = useState(webgl);

  useEffect(() => {
    if (!webgl || !useCanvas) return;
    const canvas = canvasRef.current;
    if (!canvas) return;

    const reduced = prefersReducedMotion();
    const gl = canvas.getContext('webgl', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'low-power',
    });
    if (!gl || isSoftwareRenderer(gl)) {
      setUseCanvas(false);
      return;
    }

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    if (!vs || !fs) {
      setUseCanvas(false);
      return;
    }

    const program = gl.createProgram();
    if (!program) {
      setUseCanvas(false);
      return;
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      setUseCanvas(false);
      return;
    }

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW,
    );

    const posLoc = gl.getAttribLocation(program, 'a_pos');
    const timeLoc = gl.getUniformLocation(program, 'u_time');
    const ptrLoc = gl.getUniformLocation(program, 'u_pointer');

    let isVisible = true;
    let rafId = 0;
    let slowFrames = 0;
    let ptrTx = 0.5;
    let ptrTy = 0.5;
    let ptrX = 0.5;
    let ptrY = 0.5;

    const syncSize = () => {
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(120, Math.floor(rect.width * 0.58));
      const h = Math.max(80, Math.floor(rect.height * 0.58));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      gl.viewport(0, 0, canvas.width, canvas.height);
    };

    const io = new IntersectionObserver(
      (entries) => {
        isVisible = entries[0]?.isIntersecting ?? true;
      },
      { rootMargin: '120px 0px' },
    );
    io.observe(canvas);

    const onPointerMove = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = (e.clientX - rect.left) / rect.width;
      const ny = 1 - (e.clientY - rect.top) / rect.height;
      if (nx >= 0 && nx <= 1 && ny >= 0 && ny <= 1) {
        ptrTx = nx;
        ptrTy = ny;
      }
    };
    if (!reduced) {
      window.addEventListener('pointermove', onPointerMove, { passive: true });
    }

    const startMs = performance.now();

    const draw = (nowMs: number) => {
      if (!reduced) {
        rafId = window.requestAnimationFrame(draw);
      }
      if (!isVisible) return;

      const frameStart = performance.now();
      syncSize();
      ptrX += (ptrTx - ptrX) * 0.06;
      ptrY += (ptrTy - ptrY) * 0.06;

      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(posLoc);
      gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
      gl.uniform1f(timeLoc, (nowMs - startMs) / 1000.0);
      gl.uniform2f(ptrLoc, ptrX, ptrY);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      const frameMs = performance.now() - frameStart;
      if (frameMs > 48) {
        slowFrames += 1;
        if (slowFrames > 16) {
          window.cancelAnimationFrame(rafId);
          setUseCanvas(false);
        }
      } else {
        slowFrames = Math.max(0, slowFrames - 1);
      }
    };

    draw(startMs);

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      io.disconnect();
      window.removeEventListener('pointermove', onPointerMove);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    };
  }, [webgl, useCanvas]);

  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none relative h-full w-full overflow-hidden ${FALLBACK_CLASS_MAP[variant]} ${className}`}
    >
      {webgl && useCanvas && (
        <canvas ref={canvasRef} className="pointer-events-none block h-full w-full" />
      )}
    </div>
  );
}
