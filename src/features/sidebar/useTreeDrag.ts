import { animate } from 'motion/react';
import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from 'react';
import type { Item } from '../../ipc';
import { spring } from '../../ui/motion';
import { canMove, itemOf, keyOf, parentOf, within } from '../vault/model';

/** Where a dragged row would land: inside a folder, or next to another row. */
export type Drop = { into: string } | { beside: Item; folder: string; after: boolean };

const STARTS_AFTER_PX = 6;
const OPENS_AFTER_MS = 650;
/** This much of a folder's row, at the top and bottom, means beside it. The middle means into it. */
const EDGE = 0.28;
/** The last part of an open folder means after the whole folder. Half a row. */
const TAIL_PX = 14;
/** This close to the top or bottom of the sidebar, the list scrolls. */
const SCROLLS_WITHIN_PX = 36;
const SCROLL_PX_PER_FRAME = 9;

interface Drag {
  /** The grabbed one, and all that go with it. */
  item: Item;
  items: Item[];
  row: HTMLElement;
  home: DOMRect;
  from: { x: number; y: number };
  at: { x: number; y: number };
  moving: boolean;
  over: Drop | null;
  opening?: ReturnType<typeof setTimeout>;
  scrolling?: number;
}

/**
 * Dragging rows of the sidebar. The row stays under the pointer where it was grabbed, and goes
 * back where it came from if it's let go over nothing or Escape is pressed.
 */
export function useTreeDrag({
  onLift,
  onDrop,
  onHover,
  siblings,
}: {
  /** Says what goes with a row that is dragged. */
  onLift: (item: Item) => Item[];
  onDrop: (items: Item[], to: Drop) => void;
  onHover: (folder: string) => void;
  /** The paths of a folder's notes or subfolders, from top to bottom. */
  siblings: Siblings;
}) {
  const drag = useRef<Drag | null>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const swallowClick = useRef(false);
  const [lifted, setLifted] = useState<{ item: Item; items: Item[]; home: DOMRect } | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);

  const goHome = (home: DOMRect) => {
    const g = ghost.current;
    if (!g) {
      setLifted(null);
      return;
    }
    const at = new DOMMatrix(getComputedStyle(g).transform);
    animate(0, 1, {
      ...spring,
      onUpdate: t => {
        g.style.transform = `translate(${at.e + (home.x - at.e) * t}px, ${at.f + (home.y - at.f) * t}px)`;
      },
      onComplete: () => setLifted(null),
    });
  };

  const end = (cancel: boolean) => {
    const d = drag.current;
    if (!d) return;
    clearTimeout(d.opening);
    if (d.scrolling) cancelAnimationFrame(d.scrolling);
    drag.current = null;
    setDrop(null);
    if (!d.moving) return;
    // The click that follows letting go must not open anything, even long after Escape.
    swallowClick.current = true;
    const release = () =>
      setTimeout(() => {
        swallowClick.current = false;
      });
    if (cancel) addEventListener('pointerup', release, { once: true });
    else release();
    if (cancel || !d.over) {
      goHome(d.home);
      return;
    }
    setLifted(null);
    onDrop(d.items, d.over);
  };

  const cancel = useRef(() => {});
  cancel.current = () => end(true);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !drag.current?.moving) return;
      e.stopPropagation();
      cancel.current();
    };
    addEventListener('keydown', onKey, true);
    return () => {
      removeEventListener('keydown', onKey, true);
      clearTimeout(drag.current?.opening);
      if (drag.current?.scrolling) cancelAnimationFrame(drag.current.scrolling);
    };
  }, []);

  const aim = (d: Drag) => {
    const over = dropAt(d.items, d.at.x, d.at.y, siblings);
    if (sameDrop(over, d.over)) return;
    d.over = over;
    setDrop(over);
    clearTimeout(d.opening);
    if (over && 'into' in over) d.opening = setTimeout(() => onHover(over.into), OPENS_AFTER_MS);
  };
  const latestAim = useRef(aim);
  latestAim.current = aim;
  /** Runs while something is dragged, because the pointer may rest at the edge. */
  const scroll = (d: Drag) => {
    const list = d.row.closest('[data-scroller]');
    if (list) {
      const { top, bottom } = list.getBoundingClientRect();
      const by = d.at.y < top + SCROLLS_WITHIN_PX ? -1 : d.at.y > bottom - SCROLLS_WITHIN_PX ? 1 : 0;
      const before = list.scrollTop;
      if (by) list.scrollTop += by * SCROLL_PX_PER_FRAME;
      if (list.scrollTop !== before) latestAim.current(d);
    }
    d.scrolling = requestAnimationFrame(() => scroll(d));
  };

  const handlers = (item: Item) => ({
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      const row = e.currentTarget;
      drag.current = {
        item,
        items: [item],
        row,
        home: row.getBoundingClientRect(),
        from: { x: e.clientX, y: e.clientY },
        at: { x: e.clientX, y: e.clientY },
        moving: false,
        over: null,
      };
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      const d = drag.current;
      if (!d) return;
      d.at = { x: e.clientX, y: e.clientY };
      const [dx, dy] = [e.clientX - d.from.x, e.clientY - d.from.y];
      if (!d.moving) {
        if (Math.hypot(dx, dy) < STARTS_AFTER_PX) return;
        d.moving = true;
        d.row.setPointerCapture(e.pointerId);
        d.items = onLift(d.item);
        setLifted({ item: d.item, items: d.items, home: d.home });
        scroll(d);
      }
      if (ghost.current) ghost.current.style.transform = `translate(${d.home.x + dx}px, ${d.home.y + dy}px)`;
      aim(d);
    },
    onPointerUp: () => end(false),
    onPointerCancel: () => end(true),
  });

  return {
    ghost,
    lifted,
    handlers,
    /** True for the click that ends a drag. */
    swallowsClick: () => swallowClick.current,
    /** Which side of a row gets the insertion line. */
    mark: (item: Item) =>
      drop && 'beside' in drop && keyOf(drop.beside) === keyOf(item) ? (drop.after ? 'after' : 'before') : undefined,
    into: (folder: string) => (drop && 'into' in drop && drop.into === folder) || undefined,
  };
}
export type TreeDrag = ReturnType<typeof useTreeDrag>;

const sameDrop = (a: Drop | null, b: Drop | null) => JSON.stringify(a) === JSON.stringify(b);

type Siblings = (folder: string, isFolder: boolean) => string[];

/** Folders stay above notes, so a row can only go beside another of its kind. */
function dropAt(items: Item[], x: number, y: number, siblings: Siblings): Drop | null {
  const under = document.elementsFromPoint(x, y).filter(el => el instanceof HTMLElement);
  const after = afterOpenFolder(items, under, y);
  if (after) return after;
  const row = under.find(el => el.dataset.key);
  const other = row?.dataset.key ? itemOf(row.dataset.key) : null;
  if (row && other) {
    const folder = parentOf(other.path);
    const box = row.getBoundingClientRect();
    const part = (y - box.y) / box.height;
    // Below the name of an open folder comes what is in it, so that isn't beside the folder.
    const isOpen = row.ariaExpanded === 'true';
    const nearEdge = !other.isFolder || part < EDGE || (part > 1 - EDGE && !isOpen);
    if (nearEdge && items.every(item => item.isFolder === other.isFolder && item.path !== other.path))
      return items.some(item => item.isFolder && within(folder, item.path))
        ? null
        : { beside: other, folder, after: part > 0.5 };
  }
  const into = under.find(el => el.dataset.drop !== undefined)?.dataset.drop;
  if (into === undefined || items.some(item => item.isFolder && within(into, item.path))) return null;
  if (items.some(item => canMove(item, into))) return { into };
  // Everything is in this folder already, so here means its end. Not on the folder's own name,
  // and not on a row that is being dragged.
  if (other && (other.path === into || items.some(item => item.path === other.path))) return null;
  return last(items, into, siblings);
}

/** The end of an open folder is also the place after it, for a folder from the same list. */
function afterOpenFolder(items: Item[], under: HTMLElement[], y: number): Drop | null {
  const [first] = items;
  if (!first) return null;
  const home = parentOf(first.path);
  if (!items.every(item => item.isFolder && parentOf(item.path) === home)) return null;
  const branch = under.find(el => el.dataset.drop && parentOf(el.dataset.drop) === home);
  const path = branch?.dataset.drop;
  if (!branch || !path || items.some(item => item.path === path)) return null;
  if (!branch.querySelector('[aria-expanded="true"]') || y < branch.getBoundingClientRect().bottom - TAIL_PX)
    return null;
  return { beside: { path, isFolder: true }, folder: home, after: true };
}

/** After the last of their kind in a folder. Nothing if that is where it is. */
function last(items: Item[], folder: string, siblings: Siblings): Drop | null {
  const [first] = items;
  if (!first || !items.every(item => item.isFolder === first.isFolder)) return null;
  const all = siblings(folder, first.isFolder);
  const path = all.findLast(other => !items.some(item => item.path === other));
  if (!path || all.indexOf(path) === all.length - 1 - items.length) return null;
  return { beside: { path, isFolder: first.isFolder }, folder, after: true };
}
