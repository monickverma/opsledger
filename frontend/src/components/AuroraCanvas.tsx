import { useEffect, useRef, useState } from 'react';

interface AuroraCanvasProps {
  className?: string;
  variant?: 'pastel' | 'dusk';
}

const VERTEX_SHADER_SRC = `
  attribute vec2 a_pos;
  varying vec2 v_uv;
  void main() {
    v_uv = a_pos * 0.5 + 0.5;
    gl_Position = vec4(a_pos, 0.0, 1.0);
  }
`;

const FRAGMENT_SHADER_SRC = `
  precision mediump float;
  varying vec2 v_uv;
  uniform float u_time;
  uniform float u_dusk;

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
    float a = 0.5;
    mat2 rot = mat2(0.86, 0.50, -0.50, 0.86);
    for (int i = 0; i < 4; i++) {
      v += a * noise(p);
      p = rot * p * 1.9 + vec2(1.3, 0.7);
      a *= 0.52;
    }
    return v;
  }

  void main() {
    // Stretched horizontal coordinates create the silky motion-blur sweep from Orbit/QClay
    vec2 uv = v_uv;
    float t = u_time * 0.14;

    vec2 flow = vec2(uv.x * 1.35 + t * 0.35, uv.y * 2.6 - t * 0.18);
    float n1 = fbm(flow);
    float n2 = fbm(vec2(uv.x * 1.8 - t * 0.25 + n1 * 0.85, uv.y * 2.2 + n1 * 0.65));
    float sweep = smoothstep(0.15, 0.88, n2);

    // Light pastel Orbit palette: alabaster mist, periwinkle sky, soft sage, dusty iris
    vec3 cAlabaster = vec3(0.92, 0.93, 0.96);
    vec3 cPeriwinkle = vec3(0.67, 0.76, 0.90);
    vec3 cSage = vec3(0.68, 0.80, 0.77);
    vec3 cLavender = vec3(0.79, 0.75, 0.89);

    vec3 pastel = mix(cPeriwinkle, cSage, smoothstep(0.1, 0.9, uv.x * 0.65 + n1 * 0.55));
    pastel = mix(pastel, cLavender, smoothstep(0.35, 0.92, uv.y * 0.55 + n2 * 0.6));
    pastel = mix(pastel, cAlabaster, pow(sweep, 1.8) * 0.62);

    // Dusk variant for proof/dark showcase cards
    vec3 dBase = vec3(0.09, 0.10, 0.13);
    vec3 dIndigo = vec3(0.24, 0.27, 0.42);
    vec3 dMist = vec3(0.45, 0.42, 0.56);
    vec3 dWarm = vec3(0.55, 0.50, 0.52);

    vec3 dusk = mix(dBase, dIndigo, smoothstep(0.12, 0.85, n1));
    dusk = mix(dusk, dMist, smoothstep(0.32, 0.92, n2) * 0.75);
    dusk = mix(dusk, dWarm, smoothstep(0.55, 0.98, uv.y * 0.7 + sweep * 0.5) * 0.38);

    vec3 col = mix(pastel, dusk, u_dusk);

    // Subtle diagonal luminous ribbon
    float ribbon = exp(-pow((uv.y - 0.52 - 0.16 * sin(uv.x * 3.1 + t)) * 3.6, 2.0));
    col += mix(vec3(0.07, 0.08, 0.10), vec3(0.06, 0.05, 0.09), u_dusk) * ribbon;

    // Fine editorial film grain
    float grain = (hash(gl_FragCoord.xy * 0.75 + fract(u_time) * 13.0) - 0.5) * 0.032;
    col = clamp(col + grain, 0.0, 1.0);

    gl_FragColor = vec4(col, 1.0);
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

/**
 * Hardware-accelerated GLSL silk-aurora motion backdrop inspired by Orbit/QClay.
 * Respects `prefers-reduced-motion` and falls back to a pure CSS mesh gradient if WebGL is unavailable.
 */
export function AuroraCanvas({ className = '', variant = 'pastel' }: AuroraCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [fallback, setFallback] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const gl = canvas.getContext('webgl', {
      alpha: false,
      antialias: false,
      powerPreference: 'low-power',
      preserveDrawingBuffer: false,
    });
    if (!gl) {
      setFallback(true);
      return;
    }

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
    if (!vs || !fs) {
      setFallback(true);
      return;
    }

    const program = gl.createProgram();
    if (!program) {
      setFallback(true);
      return;
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      setFallback(true);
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
    const duskLoc = gl.getUniformLocation(program, 'u_dusk');

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let rafId = 0;
    const startMs = performance.now();

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      // Deliberately render at ~0.55x DPR for ultra-soft motion-blur look + minimal GPU load
      const scale = 0.55;
      const w = Math.max(120, Math.floor(rect.width * scale));
      const h = Math.max(80, Math.floor(rect.height * scale));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      gl.viewport(0, 0, canvas.width, canvas.height);
    };

    const drawFrame = (nowMs: number) => {
      resize();
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(posLoc);
      gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
      gl.uniform1f(timeLoc, (nowMs - startMs) / 1000.0);
      gl.uniform1f(duskLoc, variant === 'dusk' ? 1.0 : 0.0);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      if (!reducedMotion) {
        rafId = window.requestAnimationFrame(drawFrame);
      }
    };

    drawFrame(startMs);

    return () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    };
  }, [variant]);

  if (fallback) {
    return (
      <div
        aria-hidden="true"
        className={`${variant === 'dusk' ? 'orbit-aurora-dusk' : 'orbit-aurora-pastel'} ${className}`}
      />
    );
  }

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={`pointer-events-none block h-full w-full ${className}`}
    />
  );
}
