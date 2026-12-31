import { type PointerEvent, type RefObject, useEffect, useRef } from 'react';
import type { Pet, PetPlace } from '../../ipc';
import { useNight } from '../../ui/daylight';
import { HIGH, type Look, type Pose, petSheet, WIDE } from './pets';
import { P, SHADOW, type Sheet } from './pixels';

/** Where pets can go: a shelf, and what stands on it that can be climbed. Pixels from the top left. */
export interface Ground {
  y: number;
  x0: number;
  x1: number;
  stands: { x: number; w: number; h: number }[];
}
/** A book was opened here, and the nearest pet comes to look. */
export interface Call {
  row: number;
  x: number;
}

const G = 1700;
/** Sitting pets only blink and breathe, which doesn't need every frame. */
const IDLE_MS = 120;
const CHEER_MS = 1700;
const FARTHEST_JUMP = 260;
const speeds: Record<Pet['kind'], number> = { cat: 38, corgi: 46, duck: 26 };
const any = (from: number, to: number) => from + Math.random() * (to - from);
const isStill = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

interface Body {
  x: number;
  y: number;
  vx: number;
  vy: number;
  row: number;
  left: boolean;
  doing: Pose;
  goal: number;
  until: number;
  after: Pose | null;
  happy: number;
  blink: number;
  /** The user put it here, or it just stopped, and that isn't saved yet. */
  moved: boolean;
}

/** The height of whatever a pet stands on here. */
const topAt = (row: Ground, x: number) =>
  row.y - row.stands.reduce((most, s) => (x + 9 > s.x && x - 9 < s.x + s.w ? Math.max(most, s.h) : most), 0);

export function Roam({
  pets,
  ground,
  roam,
  call,
  onSettle,
}: {
  pets: Pet[];
  ground: Ground[];
  roam: boolean;
  call: Call | null;
  /** Where pets are that stay in one place, once they are there. */
  onSettle: (places: ReadonlyMap<string, PetPlace>) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  /** Each tab has its own, or two that show the shelves would move the same pet twice as fast. */
  const bodies = useRef(new Map<string, Body>());
  const wake = useRef(() => {});
  const night = useNight();
  const latest = useRef({ pets, roam, ground, night, onSettle });
  latest.current = { pets, roam, ground, night, onSettle };

  useEffect(() => {
    const { pets, roam, ground, night } = latest.current;
    if (!call || !roam || night || isStill()) return;
    const away = (b: Body) => Math.abs(b.x - call.x) + Math.abs(b.row - call.row) * 400;
    const [near] = pets
      .flatMap(pet => bodies.current.get(pet.id) ?? [])
      .filter(b => b.doing !== 'held' && b.doing !== 'air' && Math.abs(b.row - call.row) < 2)
      .sort((a, b) => away(a) - away(b));
    if (!near) return;
    if (near.row === call.row) Object.assign(near, { doing: 'walk', goal: call.x, after: 'sit' });
    else leap(near, call.row, ground, call.x + (near.x < call.x ? -60 : 60));
    wake.current();
  }, [call]);

  useEffect(() => {
    const home = box.current;
    if (!home) return;
    const painted = new Map<string, { canvas: HTMLCanvasElement; sheet: Sheet; left: boolean; place: string }>();
    let [frame, timer, last, visible] = [0, 0, performance.now(), false];
    const next = (moving: boolean) => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      if (!visible) return;
      if (moving) frame = requestAnimationFrame(tick);
      else timer = window.setTimeout(() => tick(performance.now()), IDLE_MS);
    };
    const tick = (now: number) => {
      const dt = Math.min(0.04, Math.max(0, now - last) / 1000);
      last = now;
      const { pets, roam, ground, night, onSettle } = latest.current;
      const still = isStill();
      let moving = false;
      const settled = new Map<string, PetPlace>();
      for (const pet of pets) {
        const el = home.querySelector<HTMLElement>(`[data-pet="${CSS.escape(pet.id)}"]`);
        const canvas = el?.querySelector('canvas');
        if (!el || !canvas) continue;
        let b = bodies.current.get(pet.id);
        if (!b) {
          const born = appear(ground, now, night, roam ? undefined : pet.at);
          if (!born) continue;
          b = born;
          bodies.current.set(pet.id, b);
        }
        const shift = move(b, dt, now, ground, speeds[pet.kind], roam && !still, night);
        const rests = b.doing === 'sit' || b.doing === 'sleep';
        const row = ground[b.row];
        if (!roam && rests && row) {
          if (b.moved || !pet.at) {
            b.moved = false;
            const at = { shelf: b.row, x: Math.max(0, Math.round((b.x - row.x0) / P)), left: b.left };
            if (at.shelf !== pet.at?.shelf || at.x !== pet.at.x || at.left !== pet.at.left) settled.set(pet.id, at);
          } else stay(b, pet.at, ground);
        }
        moving ||= shift || b.doing === 'walk' || b.doing === 'air' || b.doing === 'held';
        if (b.blink + 130 < now) b.blink = now + any(1800, 5200);
        const happy = b.happy > now;
        const eyes: Look['eyes'] = happy ? 'happy' : b.doing !== 'sleep' && b.blink < now ? 'shut' : 'open';
        const sheet = petSheet(pet, { pose: b.doing, t: still ? 0 : now / 1000 + pet.id.length, eyes });
        const place = `translate(${Math.round(b.x / P) * P}px, ${Math.round(b.y / P) * P}px)`;
        const before = painted.get(pet.id);
        const doing = happy ? 'happy' : b.doing;
        if (before?.canvas !== canvas || before.sheet !== sheet || before.left !== b.left || el.dataset.doing !== doing)
          sheet.paint(canvas, b.left, doing === 'held' ? SHADOW : 0);
        if (before?.canvas !== canvas || before.place !== place) el.style.transform = place;
        painted.set(pet.id, { canvas, sheet, left: b.left, place });
        if (el.dataset.doing !== doing) el.dataset.doing = doing;
      }
      if (settled.size) onSettle(settled);
      next(moving);
    };
    wake.current = () => next(true);
    // Nobody sees them in a tab behind another or below the edge of the window.
    const seen = new IntersectionObserver(([entry]) => {
      visible = entry?.isIntersecting ?? false;
      last = performance.now();
      next(true);
    });
    seen.observe(home);
    return () => {
      visible = false;
      seen.disconnect();
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, []);
  // What they stand on, or who is there, has changed.
  // biome-ignore lint/correctness/useExhaustiveDependencies: these are the changes.
  useEffect(() => wake.current(), [ground, pets, roam, night]);

  return (
    <div className="roam" ref={box}>
      {pets.map(pet => (
        <Creature
          key={pet.id}
          pet={pet}
          bodies={bodies}
          onMove={() => wake.current()}
          onDrop={b => settle(b, latest.current.ground)}
        />
      ))}
    </div>
  );
}

/** Puts a pet where it stays. On a narrower case that can be another place, but the saved one is kept. */
function stay(b: Body, at: PetPlace, ground: Ground[]) {
  const shelf = Math.min(at.shelf, ground.length - 1);
  const row = ground[shelf];
  if (!row) return;
  const x = Math.max(row.x0 + 20, Math.min(row.x1 - 20, row.x0 + at.x * P));
  b.left = at.left;
  if (b.row === shelf && Math.abs(b.x - x) < P) return;
  Object.assign(b, { row: shelf, x, y: topAt(row, x) });
}

function appear(ground: Ground[], now: number, night: boolean, stays: PetPlace | undefined): Body | null {
  const at = Math.floor(Math.random() * ground.length);
  const row = ground[at];
  if (!row) return null;
  const x = any(row.x0 + 40, row.x1 - 40);
  const b: Body = {
    x,
    y: topAt(row, x),
    vx: 0,
    vy: 0,
    row: at,
    left: Math.random() < 0.5,
    doing: night ? 'sleep' : 'sit',
    goal: x,
    until: now + any(500, 3000),
    after: null,
    happy: 0,
    blink: now + any(1000, 4000),
    moved: false,
  };
  if (stays) stay(b, stays, ground);
  return b;
}

function leap(b: Body, to: number, ground: Ground[], near?: number) {
  const row = ground[to];
  if (!row) return;
  const wanted = near ?? b.x + any(40, 150) * (Math.random() < 0.5 ? -1 : 1);
  const x = Math.max(row.x0 + 24, Math.min(row.x1 - 24, wanted));
  // Too far for one jump: walk below or above it first.
  if (Math.abs(x - b.x) > FARTHEST_JUMP) {
    const here = ground[b.row] ?? row;
    b.goal = Math.max(here.x0 + 20, Math.min(here.x1 - 20, x));
    b.doing = 'walk';
    b.after = 'sit';
    return;
  }
  const y = topAt(row, x);
  const peak = Math.min(b.y, y) - 24;
  b.vy = -Math.sqrt(2 * G * (b.y - peak));
  b.vx = (x - b.x) / (-b.vy / G + Math.sqrt((2 * (y - peak)) / G));
  b.left = x < b.x;
  b.row = to;
  b.doing = 'air';
  b.after = 'sit';
}

/** Puts a dropped pet on the first shelf below it. */
function settle(b: Body, ground: Ground[]) {
  const below = ground.findIndex(row => b.x > row.x0 - 30 && b.x < row.x1 + 30 && topAt(row, b.x) >= b.y - 6);
  b.row = below < 0 ? ground.length - 1 : below;
}

/** One step in time. Returns whether a pet that isn't going anywhere still moved, because its shelf did. */
function move(
  b: Body,
  dt: number,
  now: number,
  ground: Ground[],
  speed: number,
  roam: boolean,
  night: boolean,
): boolean {
  if (b.doing === 'held') return true;
  b.row = Math.max(0, Math.min(b.row, ground.length - 1));
  const row = ground[b.row];
  if (!row) return false;
  const [least, most] = [row.x0 + 20, row.x1 - 20];
  const within = (x: number) => Math.max(least, Math.min(most, x));
  if (b.doing === 'air') {
    b.vy += G * dt;
    const next = within(b.x + b.vx * dt);
    // Beside something taller, up comes before forward.
    if (b.vy > 0 || topAt(row, next) >= b.y - 4 || Math.abs(b.vx) > 200) b.x = next;
    b.y += b.vy * dt;
    const floor = topAt(row, b.x);
    if (b.vy <= 0 || b.y < floor) return true;
    b.y = floor;
    b.vx = 0;
    b.vy = 0;
    b.doing = b.after === 'walk' ? 'walk' : 'sit';
    b.until = now + any(1200, 3600);
    b.after = null;
    return true;
  }
  const here = topAt(row, b.x);
  if (b.doing !== 'walk') {
    // Books move when something is put between them.
    const off = here - b.y;
    b.y = Math.abs(off) < 0.5 ? here : b.y + off * Math.min(1, dt * 14);
    b.x = within(b.x);
    if (now < b.until) return off !== 0;
    if (night) {
      // Everyone sleeps, and wakes up at a different moment in the morning.
      b.doing = 'sleep';
      b.until = now + any(4000, 20000);
      return true;
    }
    if (!roam) {
      if (b.doing === 'sleep') b.doing = 'sit';
      return off !== 0;
    }
    const dice = Math.random();
    if (b.doing === 'sit' && dice < 0.22) {
      b.doing = 'sleep';
      b.until = now + any(9000, 22000);
    } else if (dice < 0.42 && ground.length > 1) {
      const down = b.row === 0 || (b.row < ground.length - 1 && Math.random() < 0.5);
      leap(b, b.row + (down ? 1 : -1), ground);
    } else {
      b.goal = within(b.x + any(70, 320) * (Math.random() < 0.5 ? -1 : 1));
      b.doing = 'walk';
      b.after = null;
    }
    return true;
  }
  const way = Math.sign(b.goal - b.x) || 1;
  b.left = way < 0;
  if (Math.abs(b.goal - b.x) < 3 || !roam || night) {
    b.doing = 'sit';
    b.until = now + any(1500, 6000);
    b.after = null;
    return true;
  }
  const ahead = topAt(row, b.x + way * 7);
  if (b.y - ahead > 7) {
    b.vy = -Math.sqrt(2 * G * (b.y - ahead + 9));
    b.vx = way * 95;
    b.doing = 'air';
    b.after = 'walk';
  } else if (here - b.y > 7) {
    b.vy = -90;
    b.vx = way * 70;
    b.doing = 'air';
    b.after = 'walk';
  } else {
    b.x = within(b.x + way * speed * dt);
    // The goal can be past the end of a shelf that became shorter.
    b.goal = within(b.goal);
    b.y += (topAt(row, b.x) - b.y) * Math.min(1, dt * 18);
  }
  return true;
}

interface Trace {
  x: number;
  y: number;
  t: number;
}

function Creature({
  pet,
  bodies,
  onMove,
  onDrop,
}: {
  pet: Pet;
  bodies: RefObject<Map<string, Body>>;
  onMove: () => void;
  onDrop: (b: Body) => void;
}) {
  const el = useRef<HTMLButtonElement>(null);
  const hand = useRef<{ dx: number; dy: number; from: Trace; moved: boolean; trace: Trace[] } | null>(null);
  const cheer = () => {
    const b = bodies.current.get(pet.id);
    if (!b) return;
    const now = performance.now();
    b.happy = now + CHEER_MS;
    b.until = now + CHEER_MS + 900;
    if (b.doing === 'sleep') b.doing = 'sit';
    if (b.doing !== 'air' && !isStill()) Object.assign(b, { vx: 0, vy: -230, doing: 'air', after: 'sit' });
    const heart = document.createElement('i');
    heart.className = 'pet-heart';
    heart.style.setProperty('--lean', `${any(-14, 14)}px`);
    el.current?.append(heart);
    setTimeout(() => heart.remove(), 1100);
    onMove();
  };
  const at = (e: PointerEvent): Trace => {
    const home = el.current?.parentElement?.getBoundingClientRect();
    return { x: e.clientX - (home?.left ?? 0), y: e.clientY - (home?.top ?? 0), t: e.timeStamp };
  };
  const letGo = (thrown: Trace[], now: number) => {
    const b = bodies.current.get(pet.id);
    if (b?.doing !== 'held') return;
    const recent = thrown.filter(point => now - point.t < 90);
    const [a, z] = [recent[0], recent.at(-1)];
    const seconds = a && z ? Math.max(0.016, (z.t - a.t) / 1000) : 1;
    b.vx = a && z ? Math.max(-700, Math.min(700, (z.x - a.x) / seconds)) : 0;
    b.vy = a && z ? Math.max(-700, Math.min(500, (z.y - a.y) / seconds)) : 0;
    onDrop(b);
    b.moved = true;
    b.after = 'sit';
    b.doing = 'air';
    onMove();
  };
  return (
    <button
      ref={el}
      type="button"
      className="pet"
      data-pet={pet.id}
      aria-label={`Pet ${pet.name || 'your pet'}`}
      onPointerDown={e => {
        const b = bodies.current.get(pet.id);
        if (!b || e.button) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        const from = at(e);
        hand.current = { dx: b.x - from.x, dy: b.y - from.y, from, moved: false, trace: [from] };
      }}
      onPointerMove={e => {
        const [held, b] = [hand.current, bodies.current.get(pet.id)];
        if (!held || !b) return;
        const to = at(e);
        if (!held.moved && Math.hypot(to.x - held.from.x, to.y - held.from.y) < 6) return;
        held.moved = true;
        b.doing = 'held';
        b.x = to.x + held.dx;
        b.y = to.y + held.dy;
        held.trace = [...held.trace.slice(-5), to];
        onMove();
      }}
      onPointerUp={e => {
        const held = hand.current;
        hand.current = null;
        if (!held) return;
        if (held.moved) letGo(held.trace, e.timeStamp);
        else cheer();
      }}
      onPointerCancel={e => {
        hand.current = null;
        letGo([], e.timeStamp);
      }}
      // The pointer is handled above. This is for the keyboard and screen readers.
      onClick={e => e.detail === 0 && cheer()}
    >
      <canvas className="pixels" width={WIDE} height={HIGH} />
      {pet.name && <span className="pet-name">{pet.name}</span>}
      <span className="pet-dreams" aria-hidden="true">
        <i />
        <i />
      </span>
    </button>
  );
}
