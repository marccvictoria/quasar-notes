import type { Bookshelf, OnShelf, ThingKind } from '../../ipc';
import { type Book, type Sort, sorted } from './books';
import { sizeOfBook } from './spines';
import { things } from './things';

/** What stands on each shelf, from left to right. Shelf 0 is the top of the case. Sizes are drawn pixels. */
export type Layout = OnShelf[][];
/** Everything there is to put on the shelves. */
export interface Stock {
  books: ReadonlyMap<string, Book>;
  things: ReadonlyMap<string, ThingKind>;
}
export interface Spot extends OnShelf {
  shelf: number;
  x: number;
  w: number;
  h: number;
}

/** Shelves that are there even when nothing is on them, the top included. */
const FEWEST = 4;
/** Before the first book of a group. */
const GROUP_GAP = 12;
/** Between a decoration and the book before it. */
const THING_GAP = 4;
/** A smaller space than this between books is a slip of the hand. */
const SNAP = 5;

export function sizeOf(id: string, stock: Stock) {
  const book = stock.books.get(id);
  if (book) return sizeOfBook(book);
  const kind = stock.things.get(id);
  return kind ? { w: things[kind].w, h: things[kind].h } : { w: 0, h: 0 };
}

export const spots = (layout: Layout, stock: Stock): Spot[] =>
  layout.flatMap((row, shelf) => {
    let x = 0;
    return row.map((entry, i) => {
      const before = row[i - 1];
      // Neighboring books share one dark line.
      const joined = before && !entry.gap && stock.books.has(before.id) && stock.books.has(entry.id);
      x += entry.gap - (joined ? 1 : 0);
      const spot = { ...entry, shelf, x, ...sizeOf(entry.id, stock) };
      x += spot.w;
      return spot;
    });
  });

const endOf = (row: OnShelf[], stock: Stock) => {
  const last = spots([row], stock).at(-1);
  return last ? last.x + last.w : 0;
};

/** Makes everything fit: first the gaps close, then the last ones move to the next shelf. */
export function pack(layout: Layout, width: number, stock: Stock): Layout {
  const out: Layout = [];
  let carried: OnShelf[] = [];
  for (let i = 0; i < layout.length || carried.length || i < FEWEST; i++) {
    const row = [...carried, ...(layout[i] ?? [])].map(entry => ({ ...entry }));
    carried = [];
    let over = endOf(row, stock) - width;
    for (const entry of row.toReversed()) {
      if (over <= 0) break;
      const less = Math.min(entry.gap, over);
      entry.gap -= less;
      over = less ? endOf(row, stock) - width : over;
    }
    // One wider than the shelf stays, or it would never find a place.
    while (row.length > 1 && endOf(row, stock) > width) {
      const last = row.pop();
      if (last) carried.unshift({ ...last, gap: 0 });
    }
    out.push(row);
  }
  while (out.length > FEWEST && !out.at(-1)?.length) out.pop();
  return out;
}

const labeled = (entry: OnShelf, label: string | undefined): OnShelf => (label ? { ...entry, label } : entry);

/**
 * Names the topics on shelves arranged by hand: at the first book on a shelf, and wherever the topic
 * changes. Worked out from the books, because labels that travel with them get lost on the way.
 */
export const named = (layout: Layout, stock: Stock): Layout =>
  layout.map(row => {
    let topic: string | undefined;
    return row.map(({ id, gap }) => {
      const book = stock.books.get(id);
      const label = book && book.topic !== topic ? book.topic : undefined;
      topic = book?.topic ?? topic;
      return labeled({ id, gap }, label);
    });
  });

/**
 * While books are in the hand they have no label, and the others keep the one they have without them.
 * Otherwise a label would travel with a book, or jump about as it passes.
 */
export function labeledAround(layout: Layout, rest: Layout, inHand: readonly string[]): Layout {
  const labels = new Map(rest.flat().map(entry => [entry.id, entry.label]));
  return layout.map(row =>
    row.map(({ id, gap }) => labeled({ id, gap }, inHand.includes(id) ? undefined : labels.get(id))),
  );
}

/** Leaves some out. The label of one goes to the book after it. */
export const keeping = (layout: Layout, keep: (id: string) => boolean): Layout =>
  layout.map(row => {
    let label: string | undefined;
    return row.flatMap(entry => {
      if (!keep(entry.id)) {
        label ??= entry.label;
        return [];
      }
      const kept = labeled(entry, entry.label ?? label);
      label = undefined;
      return [kept];
    });
  });
export const without = (layout: Layout, ...ids: string[]) => keeping(layout, other => !ids.includes(other));

/**
 * Puts one down at `x`. In a space it stands where it was let go; between books it makes room.
 * The others in `group` stand beside it, in the order given.
 */
export function insert(layout: Layout, id: string, shelf: number, x: number, stock: Stock, group = [id]): Layout {
  const row = layout[shelf] ?? [];
  const [first = { id, gap: 0 }, ...others] = group.map(other => ({ id: other, gap: 0 }));
  const block = spots([[first, ...others]], stock);
  const w = endOf([first, ...others], stock);
  const left = x - (block.find(spot => spot.id === id)?.x ?? 0);
  const middle = x + sizeOf(id, stock).w / 2;
  const all = spots([row], stock);
  const index = all.filter(spot => spot.x + spot.w / 2 < middle).length;
  const [before, after] = [all[index - 1], all[index]];
  const start = before ? before.x + before.w : 0;
  const space = after?.gap ?? 0;
  let gap = Math.max(0, Math.round(left - start));
  if (after && gap + w > space) gap = Math.max(0, Math.min(gap, space - w));
  if (gap < SNAP && stock.books.has(id)) gap = 0;
  const next = [
    ...row.slice(0, index),
    { ...first, gap },
    ...others,
    ...(after ? [labeled({ id: after.id, gap: Math.max(0, space - gap - w) }, after.label)] : []),
    ...row.slice(index + 1),
  ];
  return layout.with(shelf, next);
}

/** Drops what is gone from shelves arranged by hand, and puts what is new at the end. */
export function refresh(layout: Layout, stock: Stock): Layout {
  const known = new Set(layout.flat().map(entry => entry.id));
  const kept = keeping(layout, id => stock.books.has(id) || stock.things.has(id));
  while (kept.length < 2) kept.push([]);
  const fresh = (ids: Iterable<string>, gap: number) => [...ids].filter(id => !known.has(id)).map(id => ({ id, gap }));
  const last = Math.max(
    1,
    kept.findLastIndex(row => row.some(entry => stock.books.has(entry.id))),
  );
  return kept
    .with(last, [...(kept[last] ?? []), ...fresh(stock.books.keys(), 0)])
    .with(0, [...(kept[0] ?? []), ...fresh(stock.things.keys(), THING_GAP)]);
}

/**
 * Sorts the books. Decorations stay where they are: on top, beside the same book, or on a shelf
 * of their own. New ones are spread between the groups.
 */
export function tidy(by: Sort, layout: Layout, stock: Stock, width: number): Layout {
  const isThing = (entry: OnShelf) => stock.things.has(entry.id);
  const isBook = (entry: OnShelf) => stock.books.has(entry.id);
  const beside = { before: new Map<string, OnShelf[]>(), after: new Map<string, OnShelf[]>() };
  const add = (side: 'before' | 'after', book: string, thing: OnShelf) =>
    beside[side].set(book, [...(beside[side].get(book) ?? []), thing]);
  const alone: { thing: OnShelf; shelf: number; x: number }[] = [];
  layout.slice(1).forEach((row, i) => {
    const first = row.find(isBook);
    let last: OnShelf | undefined;
    for (const spot of spots([row.filter(entry => isThing(entry) || isBook(entry))], stock)) {
      const { id, gap } = spot;
      if (isBook(spot)) last = spot;
      else if (last) add('after', last.id, { id, gap });
      else if (first) add('before', first.id, { id, gap });
      else alone.push({ thing: { id, gap }, shelf: i + 1, x: spot.x });
    }
  });
  const placed = new Set(layout.flat().map(entry => entry.id));
  const loose = [...stock.things.keys()].filter(id => !placed.has(id));

  const out: Layout = [(layout[0] ?? []).filter(isThing)];
  let row: OnShelf[] = [];
  let left = 0;
  const open = () => {
    row = [];
    out.push(row);
    left = width;
  };
  open();
  const wide = (entries: OnShelf[]) => entries.reduce((sum, { id, gap }) => sum + gap + sizeOf(id, stock).w, 0);
  const put = (entry: OnShelf) => {
    const { w } = sizeOf(entry.id, stock);
    if (left < w && row.length) open();
    const gap = Math.max(0, Math.min(entry.gap, left - w));
    row.push({ ...entry, gap });
    left -= w + gap;
  };
  const groups = sorted([...stock.books.values()], by);
  const share = Math.ceil(loose.length / Math.max(1, groups.length));
  groups.forEach(([name, books], g) => {
    // A plate needs room, so a group doesn't begin at the very end of a shelf.
    if (row.length && left < Math.min(64, GROUP_GAP + wide(books.map(({ id }) => ({ id, gap: 0 }))))) open();
    let shown: OnShelf[] | null = null;
    for (const [i, { id }] of books.entries()) {
      const before = beside.before.get(id) ?? [];
      const book = { id, gap: i || !row.length || before.length ? 0 : GROUP_GAP };
      if (row.length && left < wide([...before, book])) open();
      for (const thing of before) put(thing);
      if (!row.length) book.gap = 0;
      put(labeled(book, shown === row ? undefined : name));
      shown = row;
      for (const thing of beside.after.get(id) ?? []) put(thing);
    }
    for (const id of loose.slice(g * share, (g + 1) * share)) put({ id, gap: THING_GAP });
  });
  if (!groups.length) for (const id of loose) put({ id, gap: THING_GAP });
  for (const { thing, shelf, x } of alone) {
    while (out.length <= shelf) out.push([]);
    const there = out[shelf] ?? [];
    there.push({ ...thing, gap: Math.max(0, x - endOf(there, stock)) });
  }
  return out;
}

/** What stands where on shelves of this width. Only what the user does is saved. */
export const arranged = ({ order, shelves }: Pick<Bookshelf, 'order' | 'shelves'>, stock: Stock, width: number) =>
  order === 'byHand'
    ? named(pack(refresh(shelves, stock), width, stock), stock)
    : pack(tidy(order, shelves, stock, width), width, stock);

/** Another order. The user's own is kept for when they come back to it. */
export function reorder(shelf: Bookshelf, to: Bookshelf['order'], stock: Stock, width: number): Partial<Bookshelf> {
  if (to === shelf.order) return {};
  const now = arranged(shelf, stock, width);
  if (to === 'byHand') return { order: to, shelves: shelf.byHand ?? now, byHand: null };
  return { order: to, shelves: now, byHand: shelf.order === 'byHand' ? now : shelf.byHand };
}
