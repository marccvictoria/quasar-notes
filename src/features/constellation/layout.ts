/** A place in the sky, in pixels at 100%. The sky has no edges and its middle is around 0, 0. */
export interface Point {
  x: number;
  y: number;
}
export interface Star {
  id: string;
  folder: string;
  /** How many other notes it is linked with. */
  links: number;
}
/** Two linked notes, by ID. */
export type Link = readonly [string, string];

/** How long a link wants to be. */
const LINK = 34;
/** Between the dots of two notes, however little room there is. */
const GAP = 7;
/** Between notes without links, which form rings around the others. */
const RING = 26;
/** How strongly notes push each other away, and how strongly the middle pulls. */
const PUSH = 52;
const PULL = 0.036;
const FRICTION = 0.62;

/** The size of a note's dot at 100%. The more links, the larger, up to a point. */
export const radiusOf = (links: number) => Math.min(16, 3.2 + 1.5 * Math.sqrt(links));
const LARGEST_DOT = 16;

const GOLDEN = Math.PI * (3 - Math.sqrt(5));
/** Large vaults get fewer steps, so that the window never stops for long. */
const stepsFor = (stars: number) => Math.round(Math.min(400, Math.max(40, 160_000 / stars)));

/** A number from 0 to 1 that is always the same for the same text. */
const chance = (text: string) => {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return ((h >>> 0) % 10007) / 10007;
};

/**
 * Calls back for every two items closer than `reach`. Looks only at neighbouring squares of a
 * grid: comparing everything with everything takes too long with thousands of notes.
 */
export function eachPair<T extends Point>(
  items: readonly T[],
  reach: number,
  visit: (a: T, b: T, dx: number, dy: number, distance: number) => void,
) {
  // Squares share slots by hash. Each slot is a list: its latest item, and for each item the one before.
  const mask = 2 ** Math.ceil(Math.log2(items.length * 2 + 1)) - 1;
  const latest = new Int32Array(mask + 1).fill(-1);
  const before = new Int32Array(items.length);
  // Kept, because `visit` may move things.
  const columns = new Int32Array(items.length);
  const rows = new Int32Array(items.length);
  for (let i = 0; i < items.length; i++) {
    const b = items[i] as T;
    const [column, row] = [Math.floor(b.x / reach), Math.floor(b.y / reach)];
    for (let c = column - 1; c <= column + 1; c++)
      for (let r = row - 1; r <= row + 1; r++)
        for (let j = latest[slot(c, r) & mask] as number; j >= 0; j = before[j] as number) {
          // Another square can have the same slot. Without this, pairs could come twice.
          if (columns[j] !== c || rows[j] !== r) continue;
          const a = items[j] as T;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const d2 = dx * dx + dy * dy;
          if (d2 < reach * reach) visit(a, b, dx, dy, Math.sqrt(d2));
        }
    const own = slot(column, row) & mask;
    columns[i] = column;
    rows[i] = row;
    before[i] = latest[own] as number;
    latest[own] = i;
  }
}
const slot = (column: number, row: number) => Math.imul(column, 73_856_093) ^ Math.imul(row, 19_349_663);

interface Node extends Point {
  id: string;
  vx: number;
  vy: number;
  r: number;
  friends: Node[];
}

/**
 * Gives every star a place: linked notes close to each other in a round middle, and notes
 * without links in rings around it. The same notes always give the same sky, whatever order
 * they come in.
 */
export function arrange(stars: Star[], links: readonly Link[]): Map<string, Point> {
  const sorted = stars.toSorted((a, b) => (a.id < b.id ? -1 : 1));
  const nodes = new Map(
    sorted.map(({ id }): [string, Node] => [id, { id, x: 0, y: 0, vx: 0, vy: 0, r: 0, friends: [] }]),
  );
  const pairs: [Node, Node][] = [];
  for (const [from, to] of links) {
    const [a, b] = [nodes.get(from), nodes.get(to)];
    if (!a || !b || a.friends.includes(b)) continue;
    pairs.push([a, b]);
    a.friends.push(b);
    b.friends.push(a);
  }
  const linked = inBranches([...nodes.values()].filter(node => node.friends.length));
  for (const [i, node] of linked.entries()) {
    const far = 14 * Math.sqrt(i);
    node.r = radiusOf(node.friends.length);
    node.x = Math.cos(i * GOLDEN) * far;
    node.y = Math.sin(i * GOLDEN) * far;
  }
  pullTogether(linked, pairs);
  for (let pass = 0; pass < 120 && !separate(linked); pass++);
  const middle = linked.length ? middleOf(linked) : { x: 0, y: 0 };
  const places = new Map(linked.map(({ id, x, y }) => [id, { x: x - middle.x, y: y - middle.y }]));

  // Notes of a folder sit side by side on their ring.
  const loose = sorted
    .filter(({ id }) => !places.has(id))
    .sort((a, b) => (a.folder === b.folder ? 0 : a.folder < b.folder ? -1 : 1));
  let far = linked.length ? edgeOf(places.values()) + RING * 1.6 : 0;
  for (let i = 0; i < loose.length; far += RING) {
    const room = Math.max(1, Math.floor((2 * Math.PI * far) / RING));
    const ring = loose.slice(i, i + room);
    for (const [j, { id }] of ring.entries()) {
      // A little out of line, because a perfect circle would look like a frame.
      const at = far && far + (chance(id) - 0.5) * RING * 0.35;
      const turn = ((j + (chance(`${id} `) - 0.5) * 0.3) / ring.length) * 2 * Math.PI + far;
      places.set(id, { x: Math.cos(turn) * at, y: Math.sin(turn) * at });
    }
    i += ring.length;
  }
  return places;
}

/** Notes that can be reached from each other come after one another, so they start out close. */
function inBranches(nodes: Node[]): Node[] {
  const order: Node[] = [];
  const seen = new Set<Node>();
  for (const hub of nodes.toSorted((a, b) => b.friends.length - a.friends.length)) {
    if (seen.has(hub)) continue;
    seen.add(hub);
    let next = order.push(hub) - 1;
    for (; next < order.length; next++)
      for (const friend of (order[next] as Node).friends) {
        if (seen.has(friend)) continue;
        seen.add(friend);
        order.push(friend);
      }
  }
  return order;
}

/** Every note pushes the others away and is pulled to the middle, so that all of them settle into a disc. */
function pullTogether(nodes: Node[], pairs: [Node, Node][]) {
  const steps = stepsFor(nodes.length);
  // Without this, the disc of a large vault would have more empty room than notes.
  const toMiddle = PULL * Math.min(4, Math.max(1, Math.sqrt(nodes.length / 150)));
  for (let step = 0; step < steps; step++) {
    const heat = 0.01 ** (step / steps);
    pushApart(nodes, heat * PUSH);
    for (const [a, b] of pairs) {
      const [dx, dy] = [b.x - a.x, b.y - a.y];
      const d = Math.hypot(dx, dy) || 1;
      const [na, nb] = [a.friends.length, b.friends.length];
      const pull = (heat * 0.55 * (d - LINK)) / d / Math.min(na, nb);
      const share = na / (na + nb);
      a.vx += dx * pull * (1 - share);
      a.vy += dy * pull * (1 - share);
      b.vx -= dx * pull * share;
      b.vy -= dy * pull * share;
    }
    for (const node of nodes) {
      node.vx = (node.vx - node.x * toMiddle * heat) * FRICTION;
      node.vy = (node.vy - node.y * toMiddle * heat) * FRICTION;
      node.x += node.vx;
      node.y += node.vy;
    }
  }
}

/**
 * Notes nearby push one by one. Those further away push as a group, from its middle: comparing
 * all with all takes too long with thousands of notes, and from there it looks the same.
 */
function pushApart(nodes: Node[], strength: number) {
  const { left, right, top, bottom } = boundsOf(nodes);
  const size = Math.max(60, Math.max(right - left, bottom - top) / Math.max(1, Math.sqrt(nodes.length) / 2.4));
  const groups = new Map<number, { x: number; y: number; column: number; row: number; nodes: Node[] }>();
  for (const node of nodes) {
    const [column, row] = [Math.floor((node.x - left) / size), Math.floor((node.y - top) / size)];
    const key = column * 4096 + row;
    const group = groups.get(key) ?? { x: 0, y: 0, column, row, nodes: [] };
    if (!group.nodes.length) groups.set(key, group);
    group.x += node.x;
    group.y += node.y;
    group.nodes.push(node);
  }
  const all = [...groups.values()];
  for (const group of all) {
    group.x /= group.nodes.length;
    group.y /= group.nodes.length;
  }
  const push = (node: Node, from: Point, weight: number) => {
    const dx = node.x - from.x || 0.1;
    const dy = node.y - from.y || 0.1;
    const f = (strength * weight) / Math.max(60, dx * dx + dy * dy);
    node.vx += dx * f;
    node.vy += dy * f;
  };
  for (const group of all)
    for (const other of all) {
      const close = Math.abs(group.column - other.column) < 2 && Math.abs(group.row - other.row) < 2;
      for (const node of group.nodes)
        if (!close) push(node, other, other.nodes.length);
        else for (const from of other.nodes) if (from !== node) push(node, from, 1);
    }
}

/** Moves dots that touch apart. Returns true once none do. */
function separate(nodes: Node[]) {
  let apart = true;
  eachPair(nodes, 2 * LARGEST_DOT + GAP, (a, b, dx, dy, d) => {
    const room = a.r + b.r + GAP;
    if (d >= room) return;
    if (d < room * 0.97) apart = false;
    // Two stars in one place part sideways.
    const push = (room - d) / 2 / (d || 1);
    const [px, py] = d ? [dx * push, dy * push] : [push, 0];
    a.x -= px;
    a.y -= py;
    b.x += px;
    b.y += py;
  });
  return apart;
}

export function boundsOf(points: Iterable<Point>) {
  let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const { x, y } of points) {
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  return left <= right ? { left, right, top, bottom } : { left: 0, right: 0, top: 0, bottom: 0 };
}
/** How far the outermost point is from the middle. */
const edgeOf = (points: Iterable<Point>) => {
  let far = 0;
  for (const { x, y } of points) far = Math.max(far, Math.hypot(x, y));
  return far;
};

const middleOf = (points: Point[]): Point => {
  const sum = points.reduce((at, p) => ({ x: at.x + p.x, y: at.y + p.y }), { x: 0, y: 0 });
  return { x: sum.x / points.length, y: sum.y / points.length };
};

/** Finds a free place for a star that came later, close to where it belongs. */
function settle(near: Point, taken: Point[]): Point {
  for (let i = 0; ; i++) {
    const far = 0.5 * RING * Math.sqrt(i);
    const at = { x: near.x + Math.cos(i * GOLDEN) * far, y: near.y + Math.sin(i * GOLDEN) * far };
    const free = taken.every(p => Math.hypot(p.x - at.x, p.y - at.y) >= RING * 0.9);
    if (free) return at;
  }
}

const looseOf = (stars: Star[], links: readonly Link[]) => {
  const linked = new Set(links.flat());
  return new Set(stars.map(star => star.id).filter(id => !linked.has(id)));
};

/** With more newcomers than this, finding a place for each takes longer than starting over. */
const FEW = 40;

/**
 * Where the stars rest. Every dashboard shares one, so moving a star moves it in all of them.
 * Kept until the vault closes.
 */
export class Places {
  private homes = new Map<string, Point>();
  private shown: Star[] = [];
  private last: { stars: Star[]; links: readonly Link[]; homes: Map<string, Point> } | null = null;
  private listeners = new Set<() => void>();
  /** Stars at the edge, because nothing linked to them when they got their place. */
  private loose = new Set<string>();

  of = (id: string): Point => this.homes.get(id) ?? { x: 0, y: 0 };

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** `by` is the star the user moved. It stays there, even once it is linked. */
  move(homes: Iterable<readonly [string, Point]>, by?: string) {
    if (by !== undefined) this.loose.delete(by);
    for (const [id, at] of homes) this.homes.set(id, at);
    for (const listener of this.listeners) listener();
  }

  /** Puts every star back where the layout has it. */
  reset(stars: Star[], links: readonly Link[]) {
    this.shown = stars;
    this.move(this.arranged(stars, links));
    this.loose = looseOf(stars, links);
  }

  /** Worked out once for the same notes, because it can take a moment. */
  private arranged(stars: Star[], links: readonly Link[]) {
    if (this.last?.stars !== stars || this.last.links !== links)
      this.last = { stars, links, homes: arrange(stars, links) };
    return this.last.homes;
  }

  /** Finds a place for stars that have none yet. The others stay where they are. */
  add(stars: Star[], links: readonly Link[]) {
    if (stars === this.shown) return;
    const now = new Set(stars.map(star => star.id));
    const gone = this.shown.filter(star => !now.has(star.id));
    const loose = looseOf(stars, links);
    // A note that got its first link belongs with that note now.
    const fresh = stars.filter(star => !this.homes.has(star.id) || (this.loose.has(star.id) && !loose.has(star.id)));
    this.shown = stars;
    if (!fresh.length) return;
    const only = fresh.length === 1 && gone.length === 1 ? gone[0] : undefined;
    if (fresh[0] && only) {
      // A note's ID is its path, so this one was renamed or moved.
      this.homes.set(fresh[0].id, this.of(only.id));
      if (this.loose.has(only.id)) this.loose.add(fresh[0].id);
      return;
    }
    if (fresh.length > FEW || fresh.length === stars.length) {
      for (const [id, at] of this.arranged(stars, links)) this.homes.set(id, at);
      this.loose = loose;
      return;
    }
    const waiting = new Set(fresh.map(star => star.id));
    const settled = stars.filter(star => !waiting.has(star.id));
    for (const star of fresh) {
      const friends = links.flatMap(([a, b]) => (a === star.id ? [b] : b === star.id ? [a] : []));
      const known = friends.filter(id => now.has(id) && !waiting.has(id));
      const turn = chance(star.id) * 2 * Math.PI;
      const edge = edgeOf(settled.map(s => this.of(s.id))) + RING;
      const near = known.length ? middleOf(known.map(this.of)) : { x: Math.cos(turn) * edge, y: Math.sin(turn) * edge };
      const at = settle(
        near,
        settled.map(s => this.of(s.id)),
      );
      this.homes.set(star.id, at);
      if (loose.has(star.id)) this.loose.add(star.id);
      else this.loose.delete(star.id);
      waiting.delete(star.id);
      settled.push(star);
    }
  }
}
