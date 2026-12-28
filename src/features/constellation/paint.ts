import type { Body, Sky } from './sky';
import { dotSize } from './sky';
import { isFolder } from './stars';

/** What a star says about a note's cards. Folders have none, and a shape of their own. */
export type Glow = 'bright' | 'due' | 'plain' | 'folder';
export interface Look {
  title: string;
  glow: Glow;
}

/** How far the light around a reviewed note, and the ring of one with cards due, reach past its dot. */
const HALO = { bright: 3.5, due: 3 };
/** Notes without links stand back. */
const STRENGTH = { linked: 0.78, loose: 0.4 };
/** Folders stay this large when zoomed far out, because they are what one looks for then. */
const FOLDER_LEAST = 0.75;
const FADE_S = 0.14;
/** Names are placed on a grid of squares this wide, so that none covers another or a star. */
const CELL = 8;
const LINE = 15;
const WIDEST = 190;
/** Zoomed out further than this, only the odd star at the edge would have room for its name. */
const READABLE = 0.28;
/** Of a busy star's neighbours, only this many get their name whatever is in the way. */
const FRIENDS = 14;
/** The notes with the most links show their name even if a dot is in the way. */
const HUBS = 8;
/** So few notes that every name can show from the start. */
const FEW = 30;
/** Names come in with zoom: how many links a note needs to show its own. */
const linksFor = (k: number, stars: number) => (stars <= FEW || k > 2.4 ? 0 : k > 1.7 ? 2 : k > 1.3 ? 3 : 5);

interface Name {
  text: string;
  width: number;
}

/** Draws a sky. Holds what has to fade from one frame to the next. */
export class Painter {
  looks = new Map<string, Look>();
  /** The star under the pointer or chosen with the keyboard. */
  active: string | null = null;
  /** Draws a ring around the active star, for the keyboard. */
  ring = false;
  /** Names wherever there is room, not only around the active star. */
  names = true;
  /** Makes the stars larger or smaller. */
  scale = 1;
  private dim = 0;
  private shown = new Map<string, number>();
  private measured = new Map<string, Name>();
  private font = '';
  private canvas: HTMLCanvasElement;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
  }

  /** Returns true while something still fades. */
  paint(sky: Sky, dt: number): boolean {
    const g = this.canvas.getContext('2d');
    const { w, h } = sky.size;
    if (!g || !w) return false;
    const dpr = Math.min(2, devicePixelRatio || 1);
    const [cw, ch] = [Math.round(w * dpr), Math.round(h * dpr)];
    if (this.canvas.width !== cw || this.canvas.height !== ch) Object.assign(this.canvas, { width: cw, height: ch });
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const style = getComputedStyle(this.canvas);
    const color = (name: string) => style.getPropertyValue(name).trim();
    const [ink, back, accent] = [color('--sky-ink'), color('--sky'), color('--accent')];
    const font = `${style.fontSize} ${style.fontFamily}`;
    if (font !== this.font) {
      this.font = font;
      this.measured.clear();
    }

    const active = this.active === null ? undefined : sky.bodies.get(this.active);
    const step = sky.still ? 1 : dt / FADE_S;
    const toward = (from: number, to: number) => (from < to ? Math.min(to, from + step) : Math.max(to, from - step));
    this.dim = toward(this.dim, active ? 1 : 0);
    let fading = this.dim !== (active ? 1 : 0);
    const near = new Set(active ? [active, ...active.links] : []);
    const quiet = 1 - 0.7 * this.dim;

    // Links
    const { x: vx, y: vy, k } = sky.view;
    const path = (on: boolean, folders: boolean) => {
      g.beginPath();
      for (const [a, b] of sky.links) {
        if (!a.born || !b.born || (a === active || b === active) !== on) continue;
        if ((isFolder(a.id) || isFolder(b.id)) !== folders) continue;
        g.moveTo(a.x * k + vx, a.y * k + vy);
        g.lineTo(b.x * k + vx, b.y * k + vy);
      }
      g.stroke();
    };
    const far = dotSize(k);
    const dot = far * this.scale;
    // Thousands of lines would cover the stars.
    const faint = Math.max(0.5, Math.min(1, Math.sqrt(600 / sky.links.length)));
    g.strokeStyle = ink;
    g.lineWidth = 1;
    // The lines between notes say more than which folder they are in.
    for (const folders of [true, false]) {
      g.globalAlpha = 0.22 * (1 - 0.6 * this.dim) * faint * (folders ? 0.6 : 1);
      path(false, folders);
    }
    if (active) {
      g.strokeStyle = accent;
      for (const folders of [true, false]) {
        g.lineWidth = folders ? 1 : 1.5;
        g.globalAlpha = folders ? 0.55 : 0.9;
        path(true, folders);
      }
    }

    // Stars. All of one kind are drawn in one go, which is much faster than one by one.
    const stars: { body: Body; x: number; y: number; look: Look }[] = [];
    for (const body of sky.bodies.values()) {
      const look = this.looks.get(body.id);
      const [x, y] = [body.x * k + vx, body.y * k + vy];
      if (look && body.born && x > -WIDEST && x < w + WIDEST && y > -40 && y < h + 20) stars.push({ body, x, y, look });
    }
    const sizeOf = (body: Body) => body.r * dot * (body.id === sky.held ? 1.2 : 1);
    const circles = (which: (star: (typeof stars)[number]) => boolean, wider: number) => {
      g.beginPath();
      for (const star of stars) {
        if (star.look.glow === 'folder' || !which(star)) continue;
        const r = sizeOf(star.body) + wider;
        g.moveTo(star.x + r, star.y);
        g.arc(star.x, star.y, r, 0, Math.PI * 2);
      }
    };
    for (const on of [false, true]) {
      const alpha = on ? 1 : quiet;
      const here = (body: Body) => near.has(body) === on;
      // Lines end just before a dot, so that dots stand out where many lines meet.
      g.globalAlpha = 1;
      g.fillStyle = back;
      circles(({ body }) => here(body), 1.5);
      g.fill();
      g.beginPath();
      for (const { body, x, y, look } of stars) {
        if (look.glow !== 'folder' || !here(body)) continue;
        const r = Math.max(sizeOf(body), body.r * FOLDER_LEAST * this.scale);
        g.roundRect(x - r, y - r, 2 * r, 2 * r, r * 0.55);
      }
      g.fill();
      g.globalAlpha = alpha * 0.8;
      g.strokeStyle = ink;
      g.lineWidth = 1.5;
      g.stroke();
      g.fillStyle = g.strokeStyle = accent;
      g.globalAlpha = alpha * 0.42;
      circles(({ body, look }) => here(body) && look.glow === 'bright', HALO.bright * far);
      g.fill();
      for (const [linked, strength] of [
        [false, STRENGTH.loose],
        [true, STRENGTH.linked],
      ] as const) {
        g.fillStyle = ink;
        g.globalAlpha = on ? 1 : alpha * strength;
        circles(({ body }) => here(body) && body !== active && body.weight > 0 === linked, 0);
        g.fill();
      }
      g.globalAlpha = alpha;
      g.lineWidth = Math.min(2, 2 * far);
      circles(({ body, look }) => here(body) && look.glow === 'due', HALO.due * far);
      g.stroke();
    }
    if (active && !isFolder(active.id)) {
      g.globalAlpha = 1;
      g.fillStyle = accent;
      circles(({ body }) => body === active, 0);
      g.fill();
    }
    if (active && this.ring) {
      g.globalAlpha = 1;
      g.strokeStyle = ink;
      g.lineWidth = 2;
      g.beginPath();
      g.arc(active.x * k + vx, active.y * k + vy, active.r * dot + 7, 0, Math.PI * 2);
      g.stroke();
    }

    // Names
    const columns = Math.ceil(w / CELL) + 1;
    const taken = new Uint8Array(columns * (Math.ceil(h / CELL) + 1));
    const STAR = 1;
    const NAME = 2;
    for (const { body, x, y } of stars) {
      const r = body.r * dot;
      for (let row = Math.floor((y - r) / CELL); row <= Math.floor((y + r) / CELL); row++)
        for (let column = Math.floor((x - r) / CELL); column <= Math.floor((x + r) / CELL); column++)
          if (row >= 0 && row * CELL < h && column >= 0 && column < columns) taken[row * columns + column] = STAR;
    }
    const friends = new Set([...near].sort((a, b) => b.r - a.r).slice(0, FRIENDS));
    // Like names on a map: those of the regions come before those of places.
    const rank = ({ body }: { body: Body }) =>
      body === active || body.id === sky.held
        ? 1e9
        : (friends.has(body) ? 1e6 : 0) + (isFolder(body.id) ? 1e5 : 0) + body.weight;
    stars.sort((a, b) => rank(b) - rank(a) || (a.body.id < b.body.id ? -1 : 1));
    const hubs = new Set(
      [...stars]
        .filter(({ body }) => body.weight > 0)
        .sort((a, b) => b.body.weight - a.body.weight || (a.body.id < b.body.id ? -1 : 1))
        .slice(0, HUBS)
        .map(({ body }) => body),
    );
    const wanted = linksFor(k, sky.bodies.size);
    g.textAlign = 'center';
    g.textBaseline = 'top';
    g.lineJoin = 'round';
    g.lineWidth = 3;
    g.strokeStyle = back;
    g.fillStyle = ink;
    const still = new Map<string, number>();
    for (const { body, x, y, look } of stars) {
      const first = body === active || body.id === sky.held;
      const top = y + body.r * dot + 5;
      const name = this.nameOf(g, look.title);
      const free = this.reserve(taken, columns, x - name.width / 2, top, name.width, (found: number) =>
        first
          ? true
          : friends.has(body)
            ? found < NAME
            : // The names around the star one points to are easier to read alone.
              this.names &&
              !active &&
              (hubs.has(body) || isFolder(body.id)
                ? found < NAME
                : found === 0 && k > READABLE && body.weight >= wanted),
      );
      const before = this.shown.get(body.id) ?? 0;
      const now = toward(before, free ? 1 : 0);
      if (now > 0) still.set(body.id, now);
      if (now !== (free ? 1 : 0)) fading = true;
      if (now === 0) continue;
      g.globalAlpha = now * (first ? 1 : 0.85 * (near.has(body) ? 1 : quiet));
      g.font = `${first ? 600 : 500} ${font}`;
      g.strokeText(name.text, x, top);
      g.fillText(name.text, x, top);
    }
    this.shown = still;
    g.globalAlpha = 1;
    return fading;
  }

  /** Takes the squares a name needs. Returns false, and takes none, if one isn't allowed. */
  private reserve(
    taken: Uint8Array,
    columns: number,
    left: number,
    top: number,
    width: number,
    allowed: (found: number) => boolean,
  ) {
    const rows = taken.length / columns;
    const squares: number[] = [];
    for (let row = Math.floor(top / CELL); row <= Math.floor((top + LINE) / CELL); row++)
      for (let column = Math.floor((left - 3) / CELL); column <= Math.floor((left + width + 3) / CELL); column++) {
        if (row < 0 || row >= rows || column < 0 || column >= columns) continue;
        const at = row * columns + column;
        if (!allowed(taken[at] ?? 0)) return false;
        squares.push(at);
      }
    for (const at of squares) taken[at] = 2;
    return true;
  }

  private nameOf(g: CanvasRenderingContext2D, title: string): Name {
    const known = this.measured.get(title);
    if (known) return known;
    g.font = `600 ${this.font}`;
    let text = title;
    let { width } = g.measureText(text);
    if (width > WIDEST) {
      text = `${title.slice(0, Math.max(1, Math.floor((title.length * WIDEST) / width) - 1)).trimEnd()}…`;
      width = g.measureText(text).width;
    }
    const name = { text, width };
    this.measured.set(title, name);
    return name;
  }
}
