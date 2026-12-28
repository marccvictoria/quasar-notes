import { motion, useReducedMotion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useDialogFocus } from '../../ui/hooks';

type RGB = [number, number, number];
const WHITE: RGB = [255, 250, 242];
const rgbOf = (name: '--accent' | '--accent-ink'): RGB => {
  const hex = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const part = (i: number) => Number.parseInt(hex.slice(i, i + 2), 16) || 0;
  return [part(1), part(3), part(5)];
};
const mix = (a: RGB, b: RGB, t: number): RGB => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
const css = (c: RGB, a: number) => `rgba(${c.map(Math.round).join(',')},${Math.max(0, a)})`;
const clamp = (v: number) => Math.min(1, Math.max(0, v));
const ease = (v: number) => 1 - (1 - clamp(v)) ** 3;
const many = <T,>(length: number, make: (i: number) => T) => Array.from({ length }, (_, i) => make(i));

/** Draws a moment of a scene, in seconds. */
type Draw = (t: number) => void;
type Scene = (canvas: HTMLCanvasElement) => Draw | null;

function measure(canvas: HTMLCanvasElement) {
  const g = canvas.getContext('2d');
  if (!g) return null;
  const dpr = Math.min(2, devicePixelRatio || 1);
  const { width, height } = canvas.getBoundingClientRect();
  canvas.width = width * dpr;
  canvas.height = height * dpr;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { g, width, height };
}

const QUASAR_ENDS = 3.2;
const quasar: Scene = canvas => {
  const size = measure(canvas);
  if (!size) return null;
  const { g, width, height } = size;
  const accent = rgbOf('--accent');
  const [cx, cy] = [width / 2, height * 0.37];
  const R = Math.min(width * 0.34, height * 0.48);
  const tilt = -0.32;
  const flat = 0.24;
  const dust = many(3400, () => {
    const k = Math.random() ** 1.25;
    const r = R * (0.17 + 0.83 * k);
    return {
      r,
      far: r + R * (0.7 + Math.random() * 1.5),
      a: Math.random() * Math.PI * 2,
      v: 1.5 * (R / r) ** 1.1,
      wait: Math.random() * 0.5,
      size: 0.8 + Math.random() * 1.7,
      tone: k,
      color: mix(WHITE, accent, clamp(k * 1.7)),
      lift: (Math.random() - 0.5) * 5,
    };
  });
  const jet = many(170, () => ({
    d: Math.random(),
    w: Math.random() - 0.5,
    s: 0.5 + Math.random(),
    side: Math.random() < 0.5 ? 1 : -1,
  }));
  const stars = many(130, () => ({
    x: Math.random() * width,
    y: Math.random() * height,
    r: 0.4 + Math.random() * 0.9,
    o: 0.2 + Math.random() * 0.5,
  }));

  return t => {
    const on = ease((t - 0.7) / 1.1);
    const jets = ease((t - 1.2) / 0.9);
    const calm = 1 - 0.38 * ease((t - 2.3) / 0.9);
    g.globalCompositeOperation = 'source-over';
    g.clearRect(0, 0, width, height);
    g.globalCompositeOperation = 'lighter';
    for (const s of stars) {
      g.fillStyle = css(WHITE, s.o * clamp(t * 1.5));
      g.beginPath();
      g.arc(s.x, s.y, s.r, 0, 7);
      g.fill();
    }

    const glow = g.createRadialGradient(cx, cy, 0, cx, cy, R * 1.5);
    glow.addColorStop(0, css(accent, 0.42 * on * calm));
    glow.addColorStop(0.2, css(accent, 0.24 * on * calm));
    glow.addColorStop(0.45, css(accent, 0.09 * on * calm));
    glow.addColorStop(0.72, css(accent, 0.025 * on * calm));
    glow.addColorStop(1, css(accent, 0));
    g.fillStyle = glow;
    g.fillRect(0, 0, width, height);

    g.save();
    g.translate(cx, cy);
    g.rotate(tilt);
    const ring = (front: boolean) => {
      for (const p of dust) {
        const arrived = ease((t - p.wait) / 1.4);
        if (arrived <= 0) continue;
        const r = p.far + (p.r - p.far) * arrived;
        const a = p.a + p.v * t * (0.4 + 0.6 * arrived);
        const s = Math.sin(a);
        if (s > 0 !== front) continue;
        // The side turning toward you is brighter, as in a real disc.
        const near = 0.7 + 0.3 * Math.cos(a);
        g.fillStyle = css(p.color, (0.25 + 0.65 * (1 - p.tone)) * near * arrived * calm);
        g.fillRect(Math.cos(a) * r, s * r * flat + p.lift * p.tone, p.size * (1 + 1.2 * (1 - arrived)), p.size);
      }
    };
    ring(false);
    if (jets > 0) {
      const L = R * 0.72 * jets;
      for (const side of [1, -1]) {
        const beam = g.createLinearGradient(0, 0, 0, -side * L);
        beam.addColorStop(0, css(WHITE, 0.95 * calm));
        beam.addColorStop(0.35, css(accent, 0.6 * calm));
        beam.addColorStop(1, css(accent, 0));
        g.fillStyle = beam;
        // Stacked widths give the beam a soft edge.
        g.globalAlpha = 0.3;
        for (const w of [1, 0.72, 0.46, 0.22]) {
          const tip = R * 0.06 * w;
          g.beginPath();
          g.moveTo(-2 * w, 0);
          g.quadraticCurveTo(-tip * 0.45, -side * L * 0.6, -tip, -side * L);
          g.lineTo(tip, -side * L);
          g.quadraticCurveTo(tip * 0.45, -side * L * 0.6, 2 * w, 0);
          g.fill();
        }
        g.globalAlpha = 1;
      }
      for (const p of jet) {
        const d = (p.d + t * 0.75 * p.s) % 1;
        g.fillStyle = css(mix(WHITE, accent, d), (1 - d) * 0.7 * jets * calm);
        g.fillRect(p.w * R * 0.09 * d, -p.side * d * L, 1.5, 1.5 + 5 * p.s);
      }
    }
    const core = g.createRadialGradient(0, 0, 0, 0, 0, R * 0.3);
    core.addColorStop(0, css(WHITE, 0.95 * on * calm));
    core.addColorStop(0.35, css(mix(WHITE, accent, 0.5), 0.5 * on * calm));
    core.addColorStop(1, css(accent, 0));
    g.fillStyle = core;
    g.fillRect(-R, -R, R * 2, R * 2);
    // The black hole itself.
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = `rgba(4,3,8,${on})`;
    g.beginPath();
    g.ellipse(0, 0, R * 0.062, R * 0.06, 0, 0, 7);
    g.fill();
    g.globalCompositeOperation = 'lighter';
    g.strokeStyle = css(WHITE, 0.9 * on * calm);
    g.lineWidth = 1.6;
    g.stroke();
    ring(true);
    g.restore();
  };
};

const METEORS_END = 2.2;
const meteors: Scene = canvas => {
  const size = measure(canvas);
  if (!size) return null;
  const { g, width, height } = size;
  const dark = document.documentElement.dataset.theme === 'dark';
  const color = rgbOf(dark ? '--accent' : '--accent-ink');
  const head = dark ? WHITE : color;
  const list = many(24, i => ({
    x: width * (0.15 + Math.random() * 1.05),
    y: -40 + Math.random() * height * 0.45,
    at: (i / 24) * 1.2 + Math.random() * 0.12,
    len: 90 + Math.random() * 170,
    speed: 620 + Math.random() * 520,
    w: 1 + Math.random() * 1.3,
  }));
  const [dx, dy] = [-0.86, 0.51];
  return t => {
    g.clearRect(0, 0, width, height);
    g.lineCap = 'round';
    for (const m of list) {
      const life = (t - m.at) / 0.9;
      if (life <= 0 || life >= 1) continue;
      const d = m.speed * life * 0.9;
      const [x, y] = [m.x + dx * d, m.y + dy * d];
      const tail = m.len * Math.min(1, life * 3);
      const a = Math.sin(life * Math.PI) * (dark ? 0.95 : 0.7);
      const trail = g.createLinearGradient(x, y, x - dx * tail, y - dy * tail);
      trail.addColorStop(0, css(head, a));
      trail.addColorStop(0.2, css(color, a * 0.7));
      trail.addColorStop(1, css(color, 0));
      g.strokeStyle = trail;
      g.lineWidth = m.w;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x - dx * tail, y - dy * tail);
      g.stroke();
    }
  };
};

const STILL_FOR_MS = 2000;

/** Plays a scene. Any key or click jumps to the end. `still` draws that one moment instead. */
function useScene(make: Scene, end: number, still: number | null, onEnd?: () => void) {
  const ref = useRef<HTMLCanvasElement>(null);
  const ended = useRef(onEnd);
  ended.current = onEnd;
  useEffect(() => {
    const draw = ref.current && make(ref.current);
    if (!draw) {
      ended.current?.();
      return;
    }
    if (still !== null) {
      draw(still);
      const timer = setTimeout(() => ended.current?.(), STILL_FOR_MS);
      return () => clearTimeout(timer);
    }
    let request = 0;
    let began = 0;
    const stop = () => {
      cancelAnimationFrame(request);
      removeEventListener('pointerdown', finish);
      removeEventListener('keydown', finish);
    };
    const finish = () => {
      stop();
      draw(end);
      ended.current?.();
    };
    const frame = (now: number) => {
      began ||= now;
      const t = (now - began) / 1000;
      if (t >= end) return finish();
      draw(t);
      request = requestAnimationFrame(frame);
    };
    request = requestAnimationFrame(frame);
    addEventListener('pointerdown', finish);
    addEventListener('keydown', finish);
    return stop;
  }, [make, end, still]);
  return ref;
}

/** A quasar lights up after the day's last card. */
export function ReviewDone({ title, detail, onClose }: { title: string; detail: string; onClose: () => void }) {
  const reduced = useReducedMotion();
  const dialog = useDialogFocus<HTMLDivElement>();
  const canvas = useScene(quasar, QUASAR_ENDS, reduced ? QUASAR_ENDS : null);
  return createPortal(
    <motion.div
      ref={dialog}
      className="space"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      tabIndex={-1}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.45 }}
      onClick={onClose}
      onKeyDown={e => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        onClose();
      }}
    >
      <canvas ref={canvas} />
      <motion.div
        className="space-text"
        initial={{ opacity: 0, y: reduced ? 0 : 14 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: reduced ? 0 : 0.5, type: 'spring', bounce: 0, duration: 0.7 }}
      >
        <h2>{title}</h2>
        <p>{detail}</p>
        <button type="button" data-autofocus className="primary" onClick={onClose}>
          Done
        </button>
      </motion.div>
    </motion.div>,
    document.body,
  );
}

/** A shower over the notes after a finished test. */
export function Meteors({ onEnd }: { onEnd: () => void }) {
  const reduced = useReducedMotion();
  const [gone, setGone] = useState(false);
  const canvas = useScene(meteors, METEORS_END, reduced ? 1 : null, () => setGone(true));
  return (
    <motion.canvas
      ref={canvas}
      className="meteors"
      aria-hidden="true"
      initial={{ opacity: reduced ? 0 : 1 }}
      animate={{ opacity: gone ? 0 : 1 }}
      transition={{ duration: 0.3 }}
      onAnimationComplete={() => gone && onEnd()}
    />
  );
}
