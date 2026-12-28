import { readNote } from './markdown/read';

/** Above this, finding the best match would take too long. Blocks are paired by place then. */
const MOST_PAIRS = 1_000_000;

const blocksIn = (text: string) => readNote(text).pieces.map(piece => piece.raw.replace(/\r\n?/g, '\n').trimEnd());

/** Puts two versions side by side, block by block. A side without a counterpart is empty. */
export function compareBlocks(mine: string, theirs: string): [string, string][] {
  const [a, b] = [blocksIn(mine), blocksIn(theirs)];
  const rows: [string, string][] = [];
  const between = (i: number, iEnd: number, j: number, jEnd: number) => {
    for (let k = 0; k < Math.max(iEnd - i, jEnd - j); k++)
      rows.push([i + k < iEnd ? (a[i + k] ?? '') : '', j + k < jEnd ? (b[j + k] ?? '') : '']);
  };
  let [i, j] = [0, 0];
  for (const [x, y] of common(a, b)) {
    between(i, x, j, y);
    rows.push([a[x] ?? '', b[y] ?? '']);
    [i, j] = [x + 1, y + 1];
  }
  between(i, a.length, j, b.length);
  return rows;
}

/** The longest run of equal blocks in both, as pairs of places. */
function common(a: string[], b: string[]): [number, number][] {
  if (a.length * b.length > MOST_PAIRS) return [];
  const width = b.length + 1;
  const longest = new Uint32Array((a.length + 1) * width);
  const at = (i: number, j: number) => longest[i * width + j] ?? 0;
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      longest[i * width + j] = a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  const pairs: [number, number][] = [];
  let [i, j] = [0, 0];
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) pairs.push([i++, j++]);
    else if (at(i + 1, j) >= at(i, j + 1)) i++;
    else j++;
  }
  return pairs;
}

/** Splits text around the stretch between the first and last words that differ from `other`. */
export function splitChange(text: string, other: string): [string, string, string] {
  if (!other) return ['', text, ''];
  const [x, y] = [text.split(/(\s+)/), other.split(/(\s+)/)];
  const most = Math.min(x.length, y.length);
  let head = 0;
  while (head < most && x[head] === y[head]) head++;
  let tail = 0;
  while (tail < most - head && x.at(-1 - tail) === y.at(-1 - tail)) tail++;
  const end = x.length - tail;
  return [x.slice(0, head).join(''), x.slice(head, end).join(''), x.slice(end).join('')];
}
