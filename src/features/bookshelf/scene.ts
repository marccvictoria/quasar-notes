/** The bookcase, drawn on the same grid as everything in it. Sizes are drawn pixels. */
export const INNER = 88;
export const BOARD = 13;
/** Room above the case, for what stands on top of it. */
export const HEAD = 50;
const SIDE = 6;
export interface Shelf {
  x: number;
  y: number;
  w: number;
}
export interface Case {
  w: number;
  h: number;
  /** The case itself, without its feet and the room above. */
  box: { x: number; w: number; bottom: number };
  /** Shelf 0 is the top of the case. */
  shelves: Shelf[];
}

export const widthInside = (width: number) => width - 6 - SIDE * 2 - 2;
export function caseOf(width: number, count: number): Case {
  const x = 3;
  const w = width - 6;
  const shelves = Array.from({ length: count }, (_, i) =>
    i ? { x: x + SIDE + 1, y: HEAD + i * (INNER + BOARD), w: widthInside(width) } : { x: x + 2, y: HEAD, w: w - 4 },
  );
  const bottom = HEAD + (count - 1) * (INNER + BOARD) + BOARD + 7;
  return { w: width, h: bottom + 4, box: { x, w, bottom }, shelves };
}

const oak = {
  line: '#4b2a1d',
  dark: '#7f4a2e',
  mid: '#a8693d',
  base: '#c58750',
  lit: '#e0aa6c',
  back: '#6e4130',
  back2: '#64392b',
  seam: '#522d25',
  deep: '#43241f',
};
const walnut: typeof oak = {
  line: '#25161a',
  dark: '#4a2c28',
  mid: '#623c31',
  base: '#7a4c39',
  lit: '#99654a',
  back: '#3a2427',
  back2: '#332024',
  seam: '#2a1a1f',
  deep: '#21141a',
};
const bayer = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
/** Whether this pixel is filled in a pattern that covers a share `t` of them. */
const covers = (x: number, y: number, t: number) => t * 16 > (bayer[(y & 3) * 4 + (x & 3)] ?? 0) + 0.5;
const PLANKS = [23, 19, 26, 21];

export function drawCase(canvas: HTMLCanvasElement, place: Case, dark: boolean) {
  canvas.width = place.w;
  canvas.height = place.h;
  const c = canvas.getContext('2d');
  if (!c) return;
  const wood = dark ? walnut : oak;
  const box = (x: number, y: number, w: number, h: number, color: string) => {
    c.fillStyle = color;
    c.fillRect(x, y, w, h);
  };
  const { x, w, bottom } = place.box;
  // Grain: short lines that never repeat at the same distance.
  const grain = (gx: number, gy: number, gw: number, seed: number) => {
    let at = 5 + ((seed * 17) % 23);
    for (let i = 0; at < gw - 26; i++) {
      const long = 7 + ((seed * 5 + i * 11) % 16);
      const y = gy + ((seed + i * 2) % 3) * 2;
      box(gx + at, y, long, 1, wood.mid);
      if (i % 4 === 1) box(gx + at + 2, y + 1, 3, 1, wood.dark);
      at += long + 6 + ((seed * 7 + i * 19) % 31);
    }
  };
  const back = HEAD + BOARD;
  box(x, back - 2, w, bottom - back + 2, wood.line);
  for (let i = 0, at = x + SIDE; at < x + w - SIDE; i++) {
    const wide = PLANKS[i % PLANKS.length] ?? 20;
    box(at, back, Math.min(wide, x + w - SIDE - at), bottom - back, i % 2 ? wood.back : wood.back2);
    box(at, back, 1, bottom - back, wood.seam);
    at += wide;
  }
  for (const side of [x, x + w - SIDE]) {
    box(side, back, SIDE, bottom - back, wood.line);
    box(side + 1, back, SIDE - 2, bottom - back, wood.base);
    box(side + 1, back, 1, bottom - back, wood.lit);
    box(side + SIDE - 2, back, 1, bottom - back, wood.mid);
  }
  for (const [i, shelf] of place.shelves.entries()) {
    if (i) {
      // The shelf above throws a shadow that thins out row by row.
      const above = shelf.y - INNER;
      box(shelf.x - 1, above, shelf.w + 2, 5, wood.deep);
      for (let y = 0; y < 6; y++)
        for (let at = 0; at < shelf.w + 2; at++)
          if (covers(at, y, 0.8 - y * 0.13)) box(shelf.x - 1 + at, above + 5 + y, 1, 1, wood.deep);
      for (let y = 0; y < INNER; y++) box(shelf.x - 1, above + y, y % 2 ? 1 : 2, 1, wood.deep);
    }
    const [bx, bw] = i ? [x + 1, w - 2] : [x - 3, w + 6];
    box(bx, shelf.y, bw, BOARD, wood.line);
    box(bx + 1, shelf.y, bw - 2, BOARD - 1, wood.base);
    box(bx + 1, shelf.y, bw - 2, 1, wood.lit);
    box(bx + 1, shelf.y + BOARD - 2, bw - 2, 1, wood.dark);
    grain(bx + 2, shelf.y + 2, bw - 4, i * 3 + 1);
    if (!i) {
      box(x + 1, shelf.y + BOARD - 1, w - 2, 1, wood.dark);
      box(x, shelf.y + BOARD, w, 1, wood.line);
    }
  }
  box(x + 1, bottom - 7, w - 2, 6, wood.mid);
  box(x + 1, bottom - 7, w - 2, 1, wood.dark);
  box(x, bottom - 1, w, 1, wood.line);
  for (const foot of [x + 4, x + w - 16]) {
    box(foot, bottom, 12, 4, wood.line);
    box(foot + 1, bottom, 10, 3, wood.mid);
  }
}

/** How far lamplight goes. */
export const REACH = 74;
// See-through colors, not blend modes: some web views on Linux drop those when anything moves,
// and then the dusk hides the whole case. The board under the lamp catches the most light.
const RINGS = {
  air: ['#ff7d3217', '#ff823a30', '#ff8c424d', '#ff964b69'],
  board: ['#ff783a1c', '#ff7a3e40', '#ff804469', '#ff864a8c'],
};
/** Lamplight in four rings, each thinning into the next. */
export function drawLight(canvas: HTMLCanvasElement, above: number, below: number) {
  canvas.width = REACH * 2;
  canvas.height = above + below;
  const c = canvas.getContext('2d');
  if (!c) return;
  for (let y = 0; y < above + below; y++) {
    const rings = y < above + below - BOARD ? RINGS.air : RINGS.board;
    for (let x = 0; x < REACH * 2; x++) {
      const near = (1 - Math.hypot(x - REACH + 0.5, (y - above) * 1.15) / REACH) * rings.length;
      if (near <= 0) continue;
      const color = rings[Math.min(Math.floor(near) - (covers(x, y, near % 1) ? 0 : 1), rings.length - 1)];
      if (!color) continue;
      c.fillStyle = color;
      c.fillRect(x, y, 1, 1);
    }
  }
}
