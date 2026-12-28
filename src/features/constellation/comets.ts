import { useCallback, useEffect, useRef } from 'react';
import type { Point } from './layout';

interface Spark extends Point {
  vx: number;
  vy: number;
  age: number;
}
interface Comet extends Spark {
  bend: number;
  trail: Point[];
  sparks: Spark[];
}
/** Seconds of its path that the tail covers. */
const TAIL = 0.42;
const SPARK_LIVES = 0.7;
const STREAK_LIVES = 0.9;
const MOST = 6;

const start = (x: number, y: number, w: number, h: number, still: boolean): Comet => {
  // Off toward the emptier side.
  const way = x < w / 2 ? 1 : -1;
  const tilt = (y < h / 2 ? 1 : -1) * (0.14 + Math.random() * 0.26);
  const speed = 560 + Math.random() * 160;
  const [vx, vy] = [Math.cos(tilt) * speed * way, Math.sin(tilt) * speed];
  const bend = -Math.sign(tilt) * way * (0.08 + Math.random() * 0.2);
  // With reduced motion, a still streak that fades takes the place of the flight.
  const trail = still
    ? Array.from({ length: 24 }, (_, i) => ({ x: x - vx * 0.3 * (1 - i / 23), y: y - vy * 0.3 * (1 - i / 23) }))
    : [{ x, y }];
  return { x, y, vx, vy, bend, age: 0, trail, sparks: [] };
};

const fly = (c: Comet, dt: number) => {
  const [cos, sin] = [Math.cos(c.bend * dt), Math.sin(c.bend * dt)];
  [c.vx, c.vy] = [c.vx * cos - c.vy * sin, c.vx * sin + c.vy * cos];
  c.x += c.vx * dt;
  c.y += c.vy * dt;
  c.trail.push({ x: c.x, y: c.y });
  const most = Math.max(2, Math.round(TAIL / Math.max(dt, 0.004)));
  if (c.trail.length > most) c.trail.splice(0, c.trail.length - most);
  if (Math.random() < dt * 45) {
    const jitter = () => (Math.random() - 0.5) * 34;
    c.sparks.push({ x: c.x, y: c.y, vx: c.vx * 0.16 + jitter(), vy: c.vy * 0.16 + jitter(), age: 0 });
  }
};

/** Returns a function that sends a comet from a point. */
export function useComets(canvas: { current: HTMLCanvasElement | null }, still: boolean) {
  const comets = useRef<Comet[]>([]);
  const frame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  return useCallback(
    ({ x, y }: Point) => {
      const el = canvas.current;
      const g = el?.getContext('2d');
      if (!el || !g) return;
      comets.current = [...comets.current.slice(1 - MOST), start(x, y, el.clientWidth, el.clientHeight, still)];
      if (frame.current) return;
      const style = getComputedStyle(el);
      const [ink, accent] = [style.getPropertyValue('--sky-ink'), style.getPropertyValue('--accent')];
      const scale = Math.min(2, devicePixelRatio || 1);
      let last = performance.now();
      const draw = (now: number) => {
        const dt = Math.min(1 / 30, Math.max(0, (now - last) / 1000));
        last = now;
        const [w, h] = [el.clientWidth, el.clientHeight];
        const [cw, ch] = [Math.round(w * scale), Math.round(h * scale)];
        if (el.width !== cw || el.height !== ch) Object.assign(el, { width: cw, height: ch });
        g.setTransform(scale, 0, 0, scale, 0, 0);
        g.clearRect(0, 0, w, h);
        comets.current = comets.current.filter(c => {
          c.age += dt;
          const fade = still ? Math.max(0, Math.min(c.age / 0.12, 1 - (c.age - 0.4) / 0.5)) : 1;
          if (!still) fly(c, dt);
          // Tapered, and brightest at the head. Round ends would overlap and show as beads.
          g.lineCap = 'butt';
          g.strokeStyle = accent;
          let before = c.trail[0] ?? c;
          for (const [i, point] of c.trail.entries()) {
            if (!i) continue;
            const p = i / (c.trail.length - 1);
            g.globalAlpha = p * p * 0.9 * fade;
            g.lineWidth = 0.4 + p * 3.4;
            g.beginPath();
            g.moveTo(before.x, before.y);
            g.lineTo(point.x, point.y);
            g.stroke();
            before = point;
          }
          const disc = (at: Point, r: number) => {
            g.beginPath();
            g.arc(at.x, at.y, r, 0, Math.PI * 2);
            g.fill();
          };
          g.fillStyle = accent;
          c.sparks = c.sparks.filter(s => {
            s.age += dt;
            s.x += s.vx * dt;
            s.y += s.vy * dt;
            g.globalAlpha = Math.max(0, 1 - s.age / SPARK_LIVES) * 0.8;
            disc(s, 1.1);
            return s.age < SPARK_LIVES;
          });
          g.globalAlpha = fade;
          g.fillStyle = ink;
          disc(c, 2.8);
          if (still) return c.age < STREAK_LIVES;
          const end = c.trail[0] ?? c;
          return c.sparks.length > 0 || (end.x > -10 && end.x < w + 10 && end.y > -10 && end.y < h + 10);
        });
        g.globalAlpha = 1;
        if (!comets.current.length) g.clearRect(0, 0, w, h);
        frame.current = comets.current.length ? requestAnimationFrame(draw) : 0;
      };
      frame.current = requestAnimationFrame(draw);
    },
    [canvas, still],
  );
}
