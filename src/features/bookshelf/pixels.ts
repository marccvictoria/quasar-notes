/** Everything on the shelves shares one grid: a drawn pixel is always `P` screen pixels, never half of one. */
export const P = 2;

/**
 * How far below something in the hand its shadow falls. It is part of the drawing, because a CSS
 * filter left pieces of it behind on the way in WebKitGTK.
 */
export const SHADOW = 3;

/** A small drawing: colors in a grid. */
export class Sheet {
  readonly cells: (string | null)[];
  constructor(
    readonly w: number,
    readonly h: number,
  ) {
    this.cells = Array<string | null>(w * h).fill(null);
  }
  at(x: number, y: number) {
    return x < 0 || y < 0 || x >= this.w || y >= this.h ? null : (this.cells[y * this.w + x] ?? null);
  }
  dot(x: number, y: number, color: string) {
    if (x >= 0 && y >= 0 && x < this.w && y < this.h) this.cells[y * this.w + x] = color;
    return this;
  }
  box(x: number, y: number, w: number, h: number, color: string) {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.dot(x + i, y + j, color);
    return this;
  }
  /** Letters 7 pixels high. `down` turns them to read from top to bottom, as on a spine. */
  text(words: string, x: number, y: number, color: string, down = false) {
    let step = 0;
    for (const letter of words) {
      const { w, bits } = glyph(letter);
      for (const [j, line] of bits.entries())
        for (let i = 0; i < w; i++) {
          if (!(line & (1 << (w - 1 - i)))) continue;
          if (down) this.dot(x + TALL - 1 - j, y + step + i, color);
          else this.dot(x + step + i, y + j, color);
        }
      step += w + 1;
    }
    return this;
  }
  /** With a shadow, the canvas is that much larger to the right and below. */
  paint(canvas: HTMLCanvasElement | null, flip = false, shadow = 0) {
    const c = canvas?.getContext('2d');
    if (!canvas || !c) return;
    const [w, h] = [this.w + shadow, this.h + shadow];
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    } else c.clearRect(0, 0, w, h);
    const draw = (by: number, shade?: string) =>
      this.cells.forEach((color, i) => {
        if (!color) return;
        const x = i % this.w;
        c.fillStyle = shade ?? color;
        c.fillRect((flip ? this.w - 1 - x : x) + by, Math.floor(i / this.w) + by, 1, 1);
      });
    if (shadow) draw(shadow, 'rgba(26, 16, 20, 0.36)');
    draw(0);
  }
}

// Each letter: its width, then its rows from the top as binary numbers in base 36. Rows 8 and 9 hang below the line.
const letters: Record<string, string> = {
  A: '4699f999',
  B: '4e99e99e',
  C: '46988896',
  D: '4e99999e',
  E: '4f88e88f',
  F: '4f88e888',
  G: '4698b997',
  H: '4999f999',
  I: '37222227',
  J: '41111996',
  K: '499aca99',
  L: '4888888f',
  M: '5hrllhhh',
  N: '5hpljhhh',
  O: '46999996',
  P: '4e99e888',
  Q: '469999a5',
  R: '4e99ea99',
  S: '4788611e',
  T: '5v444444',
  U: '49999996',
  V: '5hhhhaa4',
  W: '5hhhllrh',
  X: '5hha4ahh',
  Y: '5hha4444',
  Z: '4f11248f',
  a: '40061797',
  b: '488e999e',
  c: '40078887',
  d: '41179997',
  e: '40069f87',
  f: '33464444',
  g: '400799971e',
  h: '488e9999',
  i: '11011111',
  j: '2101111112',
  k: '4889aca9',
  l: '11111111',
  m: '500qllll',
  n: '400e9999',
  o: '40069996',
  p: '400e999e88',
  q: '4007999711',
  r: '30056444',
  s: '4007861e',
  t: '34464443',
  u: '40099997',
  v: '500hhha4',
  w: '500hhlla',
  x: '500ha4ah',
  y: '400999971e',
  z: '400f124f',
  0: '46999996',
  1: '32622227',
  2: '4691248f',
  3: '4e11611e',
  4: '4999f111',
  5: '4f8e1196',
  6: '4688e996',
  7: '4f112244',
  8: '46996996',
  9: '46997116',
  '-': '3000700',
  '.': '10000001',
  "'": '111',
  '&': '5cik8lid',
  ',': '200000112',
  ':': '10010001',
  ';': '200100112',
  '!': '11111101',
  '?': '46912404',
  '(': '21222221',
  ')': '22111112',
  '/': '31122244',
  '+': '30027200',
  '=': '30070700',
  '#': '50avava0',
  '"': '355',
  ' ': '2',
};
const glyph = (letter: string) => {
  const [w = '3', ...bits] = letters[letter] ?? '3';
  return { w: Number(w), bits: bits.map(b => parseInt(b, 36)) };
};
/** Height of a capital, and how far letters like g hang below it. */
export const TALL = 7;
export const HANG = 2;
/** Swaps what the letters lack for what is closest: é for e, a curly quote for a straight one. */
export const plain = (words: string) =>
  words
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[‘’`´]/g, "'")
    .replace(/[“”„«»]/g, '"')
    .replace(/[‐-―−~]/g, '-')
    .replace(/[_|\s]+/g, ' ')
    .replace(/[[{]/g, '(')
    .replace(/[\]}]/g, ')')
    .replace(/ß/g, 'ss')
    .replace(/[øØ]/g, o => (o === 'ø' ? 'o' : 'O'))
    .replace(/[æÆ]/g, a => (a === 'æ' ? 'ae' : 'AE'))
    .replace(/[œŒ]/g, o => (o === 'œ' ? 'oe' : 'OE'))
    .replace(/[łŁ]/g, l => (l === 'ł' ? 'l' : 'L'))
    .trim();
export const canWrite = (words: string) => [...words].every(letter => letter in letters);
export const lengthOf = (words: string) => [...words].reduce((sum, letter) => sum + glyph(letter).w + 1, -1);
