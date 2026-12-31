import { type Book, isReading } from './books';
import type { Look } from './covers';
import { canWrite, HANG, lengthOf, plain, Sheet, TALL } from './pixels';

/** Cloth for books whose cover isn't known: base, lit edge, shaded edge, lettering, trim. */
const cloths = [
  ['#34506b', '#4f7089', '#23344c', '#f0dfba', '#d9a04e'],
  ['#b04a3a', '#cc6a51', '#7c2f33', '#f8e3bd', '#e8b45c'],
  ['#e6d3a8', '#f7eacb', '#bd9f78', '#4a3226', '#b04a3a'],
  ['#55784f', '#749763', '#375245', '#f0e4bd', '#dfb85f'],
  ['#6a4560', '#8a607a', '#472d47', '#f3dccf', '#d98f8a'],
  ['#d69b3c', '#ebbd62', '#a26730', '#3f2619', '#7c2f33'],
  ['#3f7d80', '#5f9f9a', '#29525f', '#f2e6c3', '#ecc06a'],
  ['#7d5537', '#9d744c', '#553528', '#f3e0b5', '#e0ab54'],
  ['#3c3a50', '#5a566f', '#282538', '#e9dfd0', '#9d8cc9'],
  ['#cf8373', '#e5a691', '#9d5553', '#3f211f', '#fae6c4'],
] as const;
const LINE = '#2a1b1e';
const RIBBON = '#f08c2e';
/** Rows above the book, where a bookmark shows. */
export const PEEK = 4;
/** The longest line of a title, and the height of a book that has one. Shelves are 88 high. */
const ROOM = 65;
const TALLEST = 78;
const USUAL = [65, 70, 60, 67, 62, 72, 58, 68, 63];
/** Until a PDF has been opened, it is as thick as an ordinary book. */
const USUAL_PAGES = 200;

/** The same number for the same book, so it looks the same every time. */
export function numberOf(id: string) {
  let n = 7;
  for (const c of id) n = (Math.imul(n, 31) + c.charCodeAt(0)) >>> 0;
  return n >>> 3;
}
const pick = <T>(list: readonly [T, ...T[]] | readonly T[], n: number): T => list[n % list.length] as T;

// ---- Lettering -------------------------------------------------------------

/** A line of a title. The pixel letters only know Latin; the system's font draws the others. */
interface Line {
  words: string;
  long: number;
  drawn: boolean;
}
const FONT_HIGH = 12;
let brush: CanvasRenderingContext2D | null | undefined;
const getBrush = () => {
  brush ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  return brush;
};
const FONT = '11px system-ui, sans-serif';
const lengthDrawn = (words: string) => {
  const c = getBrush();
  if (!c) return words.length * 6;
  c.font = FONT;
  return Math.ceil(c.measureText(words).width);
};
/** Writes from top to bottom with the system's font, in whole pixels. */
function writeDrawn(sheet: Sheet, words: string, x: number, y: number, color: string) {
  const c = getBrush();
  const w = lengthDrawn(words);
  if (!c || !w) return;
  c.canvas.width = w;
  c.canvas.height = FONT_HIGH;
  c.font = FONT;
  c.textBaseline = 'alphabetic';
  c.fillText(words, 0, FONT_HIGH - 3);
  const { data } = c.getImageData(0, 0, w, FONT_HIGH);
  for (let j = 0; j < FONT_HIGH; j++)
    for (let i = 0; i < w; i++)
      if ((data[(j * w + i) * 4 + 3] ?? 0) > 110) sheet.dot(x + FONT_HIGH - 1 - j, y + i, color);
}

const SMALL_WORDS = '(and|of|in|the|to|a)';
const onlySmall = new RegExp(`^(${SMALL_WORDS} ?)+$`, 'i');
const smallEnd = new RegExp(`( ${SMALL_WORDS})+$`, 'i');

/** Splits a title into up to three lines, without its first article. */
function linesOf(title: string): Line[] {
  const latin = plain(title);
  const drawn = !canWrite(latin);
  const measure = drawn ? lengthDrawn : lengthOf;
  const words = (drawn ? title : latin.replace(/^(The|A|An) (?=.)/, ''))
    .split(/\s+/)
    .filter(Boolean)
    .flatMap(word => {
      // Names of files, and languages without spaces, have words that are too long for a spine.
      const parts: string[] = [];
      let part = '';
      for (const letter of word) {
        if (part && measure(part + letter) > ROOM) {
          parts.push(part);
          part = '';
        }
        part += letter;
      }
      return [...parts, part];
    });
  const room = Math.max(45, ...words.map(measure));
  const lines: string[] = [];
  for (const word of words) {
    const last = lines.at(-1);
    if (last !== undefined && measure(`${last} ${word}`) <= room) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  const kept = lines.slice(0, 3);
  // A title that is cut short doesn't end in "of" or "in the".
  if (lines.length > kept.length) {
    while (kept.length > 1 && onlySmall.test(kept.at(-1) ?? '')) kept.pop();
    kept.push((kept.pop() ?? '').replace(smallEnd, ''));
  }
  return kept.map(line => ({ words: line, long: measure(line), drawn }));
}

// ---- The spine -------------------------------------------------------------

interface Size {
  w: number;
  h: number;
  lines: Line[];
  long: number;
}
const sizes = new Map<string, Size>();
const stepOf = (lines: Line[]) => (lines[0]?.drawn ? FONT_HIGH + 1 : TALL + HANG + 1);

/** How large a book stands on the shelf. It is the same with and without a cover, so nothing jumps when covers arrive. */
export function sizeOfBook(book: Book): Size {
  const pages = Math.min(book.pages ?? USUAL_PAGES, 700);
  const key = `${numberOf(book.id)} ${pages} ${book.title}`;
  const known = sizes.get(key);
  if (known) return known;
  const lines = linesOf(book.title);
  const long = Math.max(0, ...lines.map(line => line.long));
  const usual = pick(USUAL, numberOf(book.id));
  const size = {
    w: Math.max(lines.length * stepOf(lines) + 6, 13 + Math.round(pages / 70)),
    // Room for a strip of the cover's picture below the title, if the title isn't too long.
    h: Math.max(usual, Math.min(TALLEST - 2, long + 32), Math.min(TALLEST, long + 13)),
    lines,
    long,
  };
  sizes.set(key, size);
  return size;
}

const drawings = new Map<string, { look: Look | null; key: string; sheet: Sheet }>();

/** The back of a book, with the colors and a strip of its cover. `PEEK` rows above it are for the bookmark. */
export function spineOf(book: Book, look: Look | null): Sheet {
  const marked = isReading(book);
  const key = `${book.title} ${book.pages} ${marked}`;
  const known = drawings.get(book.id);
  if (known && known.look === look && known.key === key) return known.sheet;
  const n = numberOf(book.id);
  const plainCloth = pick(cloths, n);
  const { base, lit, shade, ink, trim } = look?.cloth ?? {
    base: plainCloth[0],
    lit: plainCloth[1],
    shade: plainCloth[2],
    ink: plainCloth[3],
    trim: plainCloth[4],
  };
  const { w, h, lines, long } = sizeOfBook(book);
  const strip = look ? Math.min(22, h - long - 14) : 0;
  const sheet = new Sheet(w, h + PEEK);
  const y = PEEK;
  sheet
    .box(0, y, w, h, LINE)
    .box(1, y + 1, w - 2, h - 1, base)
    .box(1, y + 1, 1, h - 1, lit)
    .box(w - 3, y + 1, 2, h - 1, shade)
    .box(2, y + 1, w - 5, 1, lit);
  // Rounded shoulders, and now and then a worn corner.
  sheet.cells[y * w] = null;
  sheet.cells[y * w + w - 1] = null;
  sheet.dot(1, y + 1, LINE).dot(w - 2, y + 1, LINE);
  if (n % 4 === 1)
    sheet
      .dot(2, y + 2, lit)
      .dot(3, y + 2, lit)
      .dot(2, y + 3, lit);
  const band = (at: number, high: number, color: string) =>
    sheet.box(1, y + at, w - 2, high, color).box(w - 3, y + at, 2, high, shade);

  const pictured = look && strip > 8 ? look : null;
  // With little space around the title, bands would run through it.
  const roomy = h - long >= 20;
  const design = pictured ? -1 : n % 7;
  if (pictured) {
    const from = h - strip - 1;
    pictured.strip(w - 4, strip).forEach((color, i) => {
      sheet.dot(1 + (i % (w - 4)), y + from + Math.floor(i / (w - 4)), color);
    });
    band(from - 1, 1, trim);
    sheet.box(w - 3, y + from, 2, strip, shade);
    if (h - long - strip > 11) band(3, 1, trim);
  } else if (design === 0 && roomy) {
    band(4, 1, trim);
    band(h - 6, 1, trim);
    band(h - 4, 1, trim);
  } else if (design === 1 && roomy) {
    band(3, 3, trim);
    band(h - 5, 2, trim);
  } else if (design === 2 && roomy) {
    for (const at of [5, h - 8])
      sheet
        .box(1, y + at, w - 2, 1, lit)
        .box(1, y + at + 1, w - 2, 1, base)
        .box(1, y + at + 2, w - 2, 1, shade);
  } else if (design === 3 && roomy) {
    band(4, 1, trim);
    band(h - 5, 1, trim);
    sheet.dot(w >> 1, y + 6, trim).dot(w >> 1, y + h - 8, trim);
  } else if (design !== 6) {
    band(3, 1, trim);
    band(h - 4, 1, trim);
  }
  // A pasted paper label, as libraries use.
  const paper = design === 6;
  const step = stepOf(lines);
  const top = (length: number) => y + 1 + ((h - (pictured ? strip : 0) - length) >> 1);
  if (paper) {
    const from = y + ((h - long) >> 1);
    sheet.box(1, from - 3, w - 4, long + 7, '#f1e3c2').box(1, from + long + 3, w - 4, 1, '#cbb48d');
  }
  const left = Math.max(1, (w - lines.length * step) >> 1);
  for (const [i, line] of lines.entries()) {
    const x = left + (lines.length - 1 - i) * step;
    const color = paper ? '#4a3226' : ink;
    if (line.drawn) writeDrawn(sheet, line.words, x, top(line.long), color);
    else sheet.text(line.words, x + HANG, top(line.long), color, true);
  }
  if (marked) {
    sheet.box(w - 7, 0, 3, PEEK + 1, RIBBON).box(w - 5, 1, 1, PEEK, '#c4642a');
    sheet.cells[w - 6] = null;
  }
  drawings.set(book.id, { look, key, sheet });
  return sheet;
}

/** A small brass plate on the edge of a shelf. A name that is too long for `most` drawn pixels is cut short. */
export function plateOf(name: string, most = Number.POSITIVE_INFINITY): Sheet {
  const whole = plate(name);
  const letters = [...name];
  for (let n = letters.length - 1; whole.w > most && n > 0; n--) {
    const short = plate(`${letters.slice(0, n).join('').trimEnd()}.`);
    if (short.w <= most || n === 1) return short;
  }
  return whole;
}

function plate(name: string): Sheet {
  const latin = plain(name);
  const drawn = !canWrite(latin);
  const words = drawn ? name : latin;
  const long = drawn ? lengthDrawn(words) : lengthOf(words);
  const w = Math.max(12, long + 10);
  const sheet = new Sheet(w, 13)
    .box(0, 0, w, 13, '#4b2a1d')
    .box(1, 1, w - 2, 11, '#e2b864')
    .box(1, 1, w - 2, 1, '#f7dc98')
    .box(1, 11, w - 2, 1, '#a87434')
    .dot(2, 6, '#7c5226')
    .dot(w - 3, 6, '#7c5226');
  if (!drawn) return sheet.text(words, 5, 3, '#3a1f16');
  // Drawn sideways, as on a spine, and turned back.
  const side = new Sheet(FONT_HIGH, long);
  writeDrawn(side, words, 0, 0, '#3a1f16');
  for (let i = 0; i < long; i++)
    for (let j = 0; j < FONT_HIGH; j++) {
      const color = side.at(FONT_HIGH - 1 - j, i);
      if (color) sheet.dot(5 + i, j, color);
    }
  return sheet;
}
