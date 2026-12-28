import { boundsOf, eachPair, type Link, type Places, type Point, radiusOf, type Star } from './layout';
import { isFolder } from './stars';

export interface Body extends Point {
  id: string;
  vx: number;
  vy: number;
  /** Where it rests. */
  home: Point;
  /** False while the sky grows and it is this star's turn later. */
  born: boolean;
  links: Body[];
  /** The size of its dot at 100%. */
  r: number;
  /** How many notes it is linked with, whether the lines show or not. */
  weight: number;
}
/** The camera: a star at (x, y) is drawn at (x * k + view.x, y * k + view.y). */
export interface View extends Point {
  k: number;
}

const HOME = 45; // pull back to its resting place
const LOOSE = 14; // the same pull while a star is held, so linked ones follow further
/** Folders have a shape of their own instead of a size. */
const FOLDER = 6;
const LINK = 45; // pull along a link
const PUSH = 420; // push apart when crowded
const DRAG = 18; // friction, enough to arrive without bouncing
const NEAR = 16;
const SPACING = 26; // about how far apart notes are
const PAD = { x: 34, top: 22, bottom: 42 }; // room for the name under a star
const FIT = { x: 60, top: 40, bottom: 44 }; // more room, for names and controls
const NARROW = 560;
const ZOOM = { min: 0.35, max: 5, fit: 2.2 };
const GLIDE = (1000 * (1 - 0.99)) / 0.99; // a thrown view slows down like scrolling does
const EASE = 15;
const GROWS_MS = 1500;

/** How much larger or smaller than at 100% things are drawn. Less than the distances change. */
export const dotSize = (k: number) => clamp(Math.sqrt(k), 0.45, 1.9);

export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
/** Follows less and less past the edge. */
const soften = (v: number, lo: number, hi: number) => {
  const over = v < lo ? v - lo : v > hi ? v - hi : 0;
  return clamp(v, lo, hi) + (over * 60 * 0.55) / (60 + 0.55 * Math.abs(over));
};

/**
 * The motion of the stars and the camera. Knows nothing about the page: `draw` shows the
 * current state and returns true if it wants to be called again. Once everything has settled,
 * no more frames are asked for.
 */
export class Sky {
  bodies = new Map<string, Body>();
  links: (readonly [Body, Body])[] = [];
  view: View = { x: 0, y: 0, k: 1 };
  size = { w: 0, h: 0 };
  held: string | null = null;
  /** Reduced motion: things are where they belong at once. */
  still = false;
  draw: (dt: number) => boolean = () => false;
  private aim: View = { x: 0, y: 0, k: 1 };
  private rate = EASE;
  /** True until the view is moved by hand. A fitted view stays fitted when something changes. */
  private fitted = true;
  private births: { body: Body; from: Body | null; at: number }[] = [];
  private frame = 0;
  private places: Places;

  constructor(places: Places) {
    this.places = places;
  }

  // ---- Stars ----

  show(stars: Star[], links: readonly Link[]) {
    const old = this.bodies;
    this.bodies = new Map(
      stars.map(({ id, links }) => {
        const home = this.places.of(id);
        const body = old.get(id) ?? { id, ...home, vx: 0, vy: 0, home, born: true, links: [], r: 0, weight: 0 };
        body.home = home;
        body.r = isFolder(id) ? FOLDER : radiusOf(links);
        body.weight = links;
        body.links = [];
        return [id, body];
      }),
    );
    this.links = links.flatMap(([from, to]) => {
      const [a, b] = [this.bodies.get(from), this.bodies.get(to)];
      if (!a || !b) return [];
      a.links.push(b);
      b.links.push(a);
      return [[a, b] as const];
    });
    this.births = this.births.filter(birth => this.bodies.get(birth.body.id) === birth.body);
    if (old.size && old.size !== this.bodies.size && this.fitted) this.fit();
    this.wake();
  }

  /** The places changed, perhaps from another dashboard. */
  settle() {
    for (const body of this.bodies.values()) {
      body.home = this.places.of(body.id);
      if (this.still && body.id !== this.held) Object.assign(body, body.home, { vx: 0, vy: 0 });
    }
    this.wake();
  }

  /** Lets the sky grow, each star out of one it links to, starting with the most linked. */
  grow() {
    this.held = null;
    if (this.still) return this.fit();
    const order: { body: Body; from: Body | null }[] = [];
    const seen = new Set<Body>();
    for (const hub of [...this.bodies.values()].sort((a, b) => b.links.length - a.links.length)) {
      if (seen.has(hub)) continue;
      seen.add(hub);
      const start = order.length;
      order.push({ body: hub, from: null });
      for (let i = start; i < order.length; i++) {
        const from = order[i]?.body;
        for (const body of from?.links ?? []) {
          if (seen.has(body)) continue;
          seen.add(body);
          order.push({ body, from: from ?? null });
        }
      }
    }
    const gap = Math.min(90, GROWS_MS / order.length);
    const now = performance.now();
    this.births = order.map((birth, i) => ({ ...birth, at: now + i * gap }));
    for (const { body } of order) body.born = false;
    this.fit();
  }

  private bear(now: number) {
    let done = 0;
    for (const { body, from, at } of this.births) {
      if (at > now) break;
      done++;
      const { x, y } = from ?? body.home;
      const turn = Math.atan2(body.home.y - y, body.home.x - x);
      Object.assign(body, { born: true, x: x + Math.cos(turn) * 10, y: y + Math.sin(turn) * 10, vx: 0, vy: 0 });
    }
    if (done) this.births = this.births.slice(done);
  }

  private step(dt: number) {
    const born = [...this.bodies.values()].filter(b => b.born);
    const force = new Map<Body, Point>();
    const pull = this.held ? LOOSE : HOME;
    for (const b of born)
      force.set(b, { x: pull * (b.home.x - b.x) - DRAG * b.vx, y: pull * (b.home.y - b.y) - DRAG * b.vy });
    const push = (a: Body, b: Body, x: number, y: number) => {
      const [fa, fb] = [force.get(a), force.get(b)];
      if (!fa || !fb) return;
      fa.x += x;
      fa.y += y;
      fb.x -= x;
      fb.y -= y;
    };
    const atRest = (a: Body, b: Body) => Math.hypot(b.home.x - a.home.x, b.home.y - a.home.y);
    for (const [a, b] of this.links) {
      if (!a.born || !b.born) continue;
      // A link wants the length it has at rest, so an untouched sky is already in balance.
      const [dx, dy] = [b.x - a.x, b.y - a.y];
      const d = Math.hypot(dx, dy) || 1;
      // Many links pull no harder than a few. Otherwise they would tear a busy star about.
      const f = (LINK * (d - atRest(a, b))) / d / Math.max(1, Math.max(a.links.length, b.links.length) / 8);
      push(a, b, f * dx, f * dy);
    }
    eachPair(born, NEAR, (a, b, dx, dy, d) => {
      const room = Math.min(NEAR, atRest(a, b));
      if (d >= room) return;
      const f = (PUSH * (room - d)) / (d || 1);
      push(a, b, -f * dx, -f * dy);
    });
    let busy = this.held !== null || this.births.length > 0;
    for (const [b, f] of force) {
      if (b.id === this.held) continue;
      b.vx += f.x * dt;
      b.vy += f.y * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      if (Math.abs(b.vx) + Math.abs(b.vy) > 1.5 || Math.abs(b.x - b.home.x) + Math.abs(b.y - b.home.y) > 0.4)
        busy = true;
    }
    return busy;
  }

  // ---- Time ----

  wake() {
    if (this.frame || !this.size.w) return;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = clamp((now - last) / 1000, 0, 1 / 30);
      last = now;
      this.frame = this.advance(now, dt) ? requestAnimationFrame(tick) : 0;
    };
    this.frame = requestAnimationFrame(tick);
  }
  stop() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  /** Moves everything on by `dt` seconds. Returns false once nothing moves. */
  advance(now: number, dt: number) {
    this.bear(now);
    let busy = false;
    if (!this.still) for (let i = 0; i < 4; i++) busy = this.step(dt / 4);
    if (!busy) for (const b of this.bodies.values()) if (b.id !== this.held) Object.assign(b, b.home, { vx: 0, vy: 0 });
    const [v, a] = [this.view, this.aim];
    const share = this.still ? 1 : 1 - Math.exp(-dt * this.rate);
    // Moving all three by the same share keeps the zoom point still on the way.
    this.view = { x: v.x + (a.x - v.x) * share, y: v.y + (a.y - v.y) * share, k: v.k + (a.k - v.k) * share };
    const moving =
      Math.abs(a.x - this.view.x) + Math.abs(a.y - this.view.y) > 0.2 || Math.abs(a.k / this.view.k - 1) > 0.0005;
    if (!moving) this.view = { ...a };
    return this.draw(dt) || busy || moving;
  }

  // ---- Camera ----

  private bounds(of: Iterable<Body> = this.bodies.values()) {
    return boundsOf([...of].map(body => body.home));
  }

  /** The view that shows every star, or only these. */
  private fitting(of?: Iterable<Body>): View {
    const { w, h } = this.size;
    const { left, right, top, bottom } = this.bounds(of);
    const side = w < NARROW ? 32 : FIT.x;
    const [bw, bh] = [Math.max(40, w - side * 2), Math.max(40, h - FIT.top - FIT.bottom)];
    const k = Math.min(bw / Math.max(1, right - left), bh / Math.max(1, bottom - top), ZOOM.fit);
    return { k, x: w / 2 - ((left + right) / 2) * k, y: FIT.top + bh / 2 - ((top + bottom) / 2) * k };
  }

  private look(view: View, rate = EASE) {
    const { w, h } = this.size;
    const { left, right, top, bottom } = this.bounds();
    const m = 70; // always leaves some stars on screen
    const { k } = view;
    this.aim = {
      k,
      x: clamp(view.x, m - right * k, w - m - left * k),
      y: clamp(view.y, m - bottom * k, h - m - top * k),
    };
    this.rate = rate;
    this.wake();
  }

  fit() {
    this.fitted = true;
    this.look(this.fitting());
  }
  /** Shows a star and those it is linked with. */
  gather(id: string) {
    const body = this.bodies.get(id);
    if (!body) return;
    this.fitted = false;
    this.look(this.fitting([body, ...body.links]));
  }
  /** Zooms around a point, so whatever is under it stays there. */
  zoom(by: number, at: Point = { x: this.size.w / 2, y: this.size.h / 2 }) {
    const a = this.aim;
    // A large vault needs to go further out before it fits.
    const k = clamp(a.k * by, Math.min(ZOOM.min, this.fitting().k), ZOOM.max);
    this.fitted = false;
    this.look({ k, x: at.x - ((at.x - a.x) / a.k) * k, y: at.y - ((at.y - a.y) / a.k) * k });
  }
  pan(x: number, y: number) {
    const { k } = this.view;
    const { w, h } = this.size;
    const { left, right, top, bottom } = this.bounds();
    this.fitted = false;
    this.view = {
      k,
      x: soften(x, 70 - right * k, w - 70 - left * k),
      y: soften(y, 70 - bottom * k, h - 70 - top * k),
    };
    this.aim = { ...this.view };
    this.wake();
  }
  /** Stops a moving view under the pointer. */
  catchView() {
    this.aim = { ...this.view };
  }
  throwView(speed: Point) {
    const { x, y, k } = this.view;
    if (this.still) this.look({ x, y, k });
    else this.look({ k, x: x + speed.x / GLIDE, y: y + speed.y / GLIDE }, GLIDE);
  }
  /** Brings a star into view. */
  reveal(id: string) {
    const body = this.bodies.get(id);
    if (!body) return;
    const { x, y, k } = this.aim;
    const [sx, sy] = [body.home.x * k + x, body.home.y * k + y];
    const tx = clamp(sx, PAD.x, this.size.w - PAD.x);
    const ty = clamp(sy, PAD.top, this.size.h - PAD.bottom);
    if (tx === sx && ty === sy) return;
    this.fitted = false;
    this.look({ k, x: x + tx - sx, y: y + ty - sy });
  }

  /** `start` is where the view comes from the first time. */
  resize(w: number, h: number, start?: View) {
    const old = this.size;
    if (!w || !h || (w === old.w && h === old.h)) return;
    const before = this.fitting();
    this.size = { w, h };
    const after = this.fitting();
    if (!old.w) {
      this.view = start ?? after;
      this.aim = after;
    } else
      for (const v of [this.view, this.aim]) {
        if (this.fitted) {
          v.x += after.x - before.x;
          v.y += after.y - before.y;
          v.k += after.k - before.k;
        } else {
          v.x += (w - old.w) / 2;
          v.y += (h - old.h) / 2;
        }
      }
    this.wake();
  }

  // ---- Hands ----

  /** Where a star is on screen. */
  at(body: Point): Point {
    const { x, y, k } = this.view;
    return { x: body.x * k + x, y: body.y * k + y };
  }
  /** The star under a point on screen. */
  under(at: Point): Body | undefined {
    let best: Body | undefined;
    // Stars that are close together on screen have to share the room.
    let nearest = clamp(this.view.k * 12, 4, 12);
    const dot = dotSize(this.view.k);
    for (const body of this.bodies.values()) {
      if (!body.born) continue;
      const p = this.at(body);
      const d = Math.hypot(p.x - at.x, p.y - at.y) - body.r * dot;
      if (d < nearest) [best, nearest] = [body, d];
    }
    return best;
  }
  /** The next star in a direction, for the arrow keys. */
  beside(id: string | null, dx: number, dy: number): Body | undefined {
    const from = id === null ? undefined : this.bodies.get(id);
    if (!from) return [...this.bodies.values()].reduce<Body | undefined>(busier, undefined);
    let best: Body | undefined;
    let nearest = Infinity;
    for (const body of this.bodies.values()) {
      const [x, y] = [body.home.x - from.home.x, body.home.y - from.home.y];
      const along = x * dx + y * dy;
      const aside = Math.abs(x * dy - y * dx);
      if (body === from || along <= 0 || aside > along * 2) continue;
      const d = along + aside * 1.5;
      if (d < nearest) [best, nearest] = [body, d];
    }
    return best;
  }
  /** Zoomed far out, stars are too close together to pick one up. */
  get reachable() {
    return this.view.k * SPACING >= 8;
  }

  grab(id: string) {
    this.held = id;
    this.wake();
  }
  /** Takes a position on screen. */
  drag(to: Point) {
    const body = this.held === null ? undefined : this.bodies.get(this.held);
    if (!body) return;
    const { x, y, k } = this.view;
    body.x = (soften(to.x, PAD.x, this.size.w - PAD.x) - x) / k;
    body.y = (soften(to.y, PAD.top, this.size.h - PAD.bottom) - y) / k;
    body.vx = body.vy = 0;
    this.wake();
  }
  /** A flick carries on: the star rests where the throw was heading. */
  drop(speed: Point) {
    const body = this.held === null ? undefined : this.bodies.get(this.held);
    this.held = null;
    if (!body) return;
    const { x, y, k } = this.view;
    if (!this.still) Object.assign(body, { vx: speed.x / k, vy: speed.y / k });
    const { w, h } = this.size;
    this.rest(body, {
      x: clamp(body.x + body.vx / GLIDE, (PAD.x - x) / k, (w - PAD.x - x) / k),
      y: clamp(body.y + body.vy / GLIDE, (PAD.top - y) / k, (h - PAD.bottom - y) / k),
    });
  }
  nudge(id: string, dx: number, dy: number) {
    const body = this.bodies.get(id);
    if (!body) return;
    this.rest(body, { x: body.home.x + dx / this.view.k, y: body.home.y + dy / this.view.k });
    this.reveal(id);
  }

  /** Gives a star a new resting place. Its neighbours follow part of the way, and crowded stars make room. */
  private rest(moved: Body, to: Point) {
    const all = [...this.bodies.values()].map(body => {
      const follows = this.still ? 0 : 0.7;
      const { home } = body;
      const x = home.x + (body.x - home.x) * follows;
      const y = home.y + (body.y - home.y) * follows;
      return body === moved ? { body, ...to } : { body, x, y };
    });
    for (let pass = 0; pass < 12; pass++)
      eachPair(all, NEAR, (a, b, dx, dy, d) => {
        const gap = (NEAR - d) / (d || 1);
        const [ka, kb] = a.body === moved ? [0, 1] : b.body === moved ? [1, 0] : [0.5, 0.5];
        const sideways = d ? dx : 1;
        a.x -= sideways * gap * ka;
        a.y -= dy * gap * ka;
        b.x += sideways * gap * kb;
        b.y += dy * gap * kb;
      });
    this.places.move(
      all.map(({ body, x, y }) => [body.id, { x, y }] as const),
      moved.id,
    );
  }
}

const busier = (a: Body | undefined, b: Body) => (a && a.weight >= b.weight ? a : b);
