import {
  memo,
  type KeyboardEvent as ReactKey,
  type PointerEvent as ReactPointer,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { LibraryItem, Pet, PetPlace, ThingKind } from '../../ipc';
import { Icon } from '../../ui/Icon';
import type { From } from '../library/Card';
import { BookCard } from './BookCard';
import type { Book } from './books';
import type { Look } from './covers';
import { Drawing } from './Drawing';
import {
  insert,
  type Layout,
  labeledAround,
  named,
  pack,
  type Spot,
  type Stock,
  sizeOf,
  spots,
  without,
} from './layout';
import { P, SHADOW, type Sheet } from './pixels';
import { type Call, type Ground, Roam } from './Roam';
import { BOARD, type Case, caseOf, drawCase, drawLight, HEAD, INNER, REACH, widthInside } from './scene';
import { PEEK, plateOf, spineOf } from './spines';
import { thingSheet, things } from './things';

/** Pets walk past the plant and the lamp, and climb the rest. */
const climbs = (kind: ThingKind | undefined) => kind !== undefined && kind !== 'plant' && kind !== 'lamp';
/** Moving less than this is a click. */
const SLIP_PX = 6;

interface Held {
  id: string;
  /** Everything that moves along, itself included, in the order it stands. */
  group: string[];
  /** Set for something new from the panel. */
  kind: ThingKind | undefined;
  /** Where the left edge of the group is, and what it would stand on. */
  x: number;
  base: number;
  layout: Layout;
}
/** Starts dragging something new. Returns through `onDrop`. */
export type Tray = (e: ReactPointer, kind: ThingKind) => void;

export function Bookcase({
  width,
  dark,
  layout,
  stock,
  items,
  looks,
  matches,
  pets,
  roam,
  revision,
  tray,
  wasDragged,
  onBusy,
  onDrop,
  onRemove,
  onSettle,
  onRead,
  onDetails,
  picked,
  onPick,
  onUnpick,
  onMenu,
}: {
  /** In drawn pixels. */
  width: number;
  dark: boolean;
  layout: Layout;
  stock: Stock;
  items: ReadonlyMap<string, LibraryItem>;
  looks: ReadonlyMap<string, Look>;
  /** Books that don't match the filter fade. */
  matches: (book: Book) => boolean;
  pets: Pet[];
  roam: boolean;
  revision: number;
  tray: RefObject<Tray | null>;
  /** Whether the pointer that was just let go had moved something, so it wasn't a click. */
  wasDragged: RefObject<boolean>;
  onBusy: (busy: boolean) => void;
  onDrop: (next: Layout, id: string, kind?: ThingKind) => void;
  onRemove: (id: string) => void;
  onSettle: (places: ReadonlyMap<string, PetPlace>) => void;
  onRead: (item: LibraryItem) => void;
  onDetails: (id: string, from: From) => void;
  picked: ReadonlySet<string>;
  onPick: (id: string, ranged: boolean, among: string[]) => void;
  onUnpick: () => void;
  onMenu: (id: string, at: { x: number; y: number }) => void;
}) {
  const scene = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLCanvasElement>(null);
  const [held, setHeld] = useState<Held | null>(null);
  const [open, setOpen] = useState<{ id: string; box: DOMRect; byKey: boolean } | null>(null);
  const [call, setCall] = useState<Call | null>(null);

  const { id: heldId, kind: heldKind } = held ?? {};
  const all = useMemo<Stock>(
    () => (heldId && heldKind ? { ...stock, things: new Map(stock.things).set(heldId, heldKind) } : stock),
    [stock, heldId, heldKind],
  );
  const shown = held?.layout ?? layout;
  const place = useMemo(() => caseOf(width, layout.length), [width, layout.length]);
  const put = useMemo(
    () =>
      spots(shown.slice(0, place.shelves.length), all).flatMap(spot => {
        const shelf = place.shelves[spot.shelf];
        return shelf ? [{ ...spot, left: shelf.x + spot.x, base: shelf.y }] : [];
      }),
    [shown, all, place],
  );
  const ground = useMemo<Ground[]>(
    () =>
      place.shelves.map((shelf, i) => ({
        y: shelf.y * P,
        x0: shelf.x * P,
        x1: (shelf.x + shelf.w) * P,
        stands: put
          .filter(spot => spot.shelf === i && (all.books.has(spot.id) || climbs(all.things.get(spot.id))))
          .map(spot => ({ x: spot.left * P, w: spot.w * P, h: spot.h * P })),
      })),
    [place, put, all],
  );
  useLayoutEffect(() => {
    if (back.current) drawCase(back.current, place, dark);
  }, [place, dark]);

  /** The books in the order they stand. */
  const inOrder = () => layout.flatMap(row => row.flatMap(({ id }) => (stock.books.has(id) ? [id] : [])));
  /** What moves when this one does. */
  const groupOf = (id: string) => (picked.has(id) ? inOrder().filter(other => picked.has(other)) : [id]);

  const letGo = useRef<(() => void) | null>(null);
  useEffect(() => () => letGo.current?.(), []);
  /** Follows the pointer until it is let go. Escape puts everything back. */
  const start = (e: ReactPointer, id: string, kind?: ThingKind) => {
    const home = scene.current;
    if (e.button || !home) return;
    // Or it would select text, or drag a picture of the button.
    e.preventDefault();
    if (e.currentTarget instanceof HTMLElement) e.currentTarget.focus({ preventScroll: true });
    letGo.current?.();
    wasDragged.current = false;
    const known: Stock = kind ? { ...stock, things: new Map(stock.things).set(id, kind) } : stock;
    const isBook = known.books.has(id);
    const size = sizeOf(id, known);
    const group = groupOf(id);
    const lead = spots([group.map(other => ({ id: other, gap: 0 }))], known).find(spot => spot.id === id)?.x ?? 0;
    const rest = kind ? layout : without(layout, ...group);
    const [sx, sy] = [e.clientX, e.clientY];
    const from = home.getBoundingClientRect();
    const lies = kind ? undefined : put.find(spot => spot.id === id);
    const grab = lies
      ? { x: lies.left - (sx - from.left) / P, y: lies.base - lies.h - (sy - from.top) / P }
      : { x: -size.w / 2, y: -size.h / 2 };
    const inside = widthInside(width);
    // Moving a book makes this the user's own order, which has the topics as labels.
    const labels = (books: Layout) => (isBook ? named(books, known) : books);
    const others = labels(rest);
    let next: Layout | null = null;
    let [px, py] = [sx, sy];
    const follow = () => {
      if (!wasDragged.current) {
        if (Math.hypot(px - sx, py - sy) < SLIP_PX) return;
        wasDragged.current = true;
        setOpen(null);
        onBusy(true);
      }
      const area = home.getBoundingClientRect();
      const x = Math.round((px - area.left) / P + grab.x);
      const y = Math.round((py - area.top) / P + grab.y);
      const over = place.shelves.findIndex(shelf => y + size.h < shelf.y + INNER * 0.38);
      // Books are too tall for the top of the case.
      const at = Math.max(isBook ? 1 : 0, over < 0 ? place.shelves.length - 1 : over);
      const shelf = place.shelves[at];
      const near =
        shelf && x + size.w > shelf.x - 14 && x < shelf.x + shelf.w + 14 && y > -HEAD && y < place.h ? shelf : null;
      next = near
        ? labels(
            pack(insert(rest, id, at, Math.max(0, Math.min(near.w - size.w, x - near.x)), known, group), inside, known),
          )
        : null;
      setHeld({
        id,
        group,
        kind,
        x: x - lead,
        base: y + size.h,
        layout: next ? labeledAround(next, others, group) : others,
      });
    };
    const onMove = (m: PointerEvent) => {
      [px, py] = [m.clientX, m.clientY];
      follow();
    };
    // The page can scroll below a pointer that holds still.
    const onScroll = () => wasDragged.current && follow();
    const stop = (keep: boolean) => {
      letGo.current = null;
      removeEventListener('pointermove', onMove);
      removeEventListener('pointerup', onUp);
      removeEventListener('pointercancel', cancel);
      removeEventListener('keydown', onKey, true);
      document.removeEventListener('scroll', onScroll, true);
      setHeld(null);
      onBusy(false);
      if (keep && next) onDrop(next, id, kind);
    };
    const onUp = () => stop(true);
    const cancel = () => stop(false);
    const onKey = (k: KeyboardEvent) => {
      if (k.key !== 'Escape') return;
      k.stopPropagation();
      cancel();
    };
    addEventListener('pointermove', onMove);
    addEventListener('pointerup', onUp);
    addEventListener('pointercancel', cancel);
    addEventListener('keydown', onKey, true);
    document.addEventListener('scroll', onScroll, true);
    letGo.current = cancel;
  };
  tray.current = (e, kind) => start(e, crypto.randomUUID(), kind);

  /** Arrow keys: past the neighbor, or to the shelf above or below. */
  const nudge = (id: string, dx: number, dy: number) => {
    const here = put.find(spot => spot.id === id);
    if (!here) return;
    const group = groupOf(id);
    const rest = without(layout, ...group);
    const shelf = here.shelf + dy;
    if (shelf < (stock.books.has(id) ? 1 : 0) || shelf >= layout.length) return;
    const middle = here.x + here.w / 2;
    let x = here.x;
    if (dx) {
      const others = spots(rest, stock).filter(spot => spot.shelf === shelf);
      const next =
        dx < 0
          ? others.findLast(spot => spot.x + spot.w / 2 < middle)
          : others.find(spot => spot.x + spot.w / 2 >= middle);
      if (!next) return;
      // Half a pixel past its middle, which is where `insert` changes sides.
      x = next.x + next.w / 2 - here.w / 2 + dx / 2;
    }
    onDrop(pack(insert(rest, id, shelf, x, stock, group), widthInside(width), stock), id);
  };

  const acts: Acts = {
    press: start,
    key: (e, id) => {
      const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (by) nudge(id, by[0] ?? 0, by[1] ?? 0);
      else if (stock.things.has(id) && (e.key === 'Delete' || e.key === 'Backspace')) onRemove(id);
      else return;
      e.preventDefault();
      e.stopPropagation();
    },
    click: (id, el, { byKey, adds, ranged }) => {
      if (wasDragged.current && !byKey) {
        wasDragged.current = false;
        return;
      }
      const book = stock.books.get(id);
      if (!book) return;
      if (adds || ranged) {
        setOpen(null);
        // What the filter hides can't be selected.
        const seen = inOrder().filter(other => matches(stock.books.get(other) ?? book));
        if (matches(book)) onPick(id, ranged, seen);
        return;
      }
      onUnpick();
      if (open?.id === id) return setOpen(null);
      setOpen({ id, box: el.getBoundingClientRect(), byKey });
      const spot = put.find(s => s.id === id);
      if (spot) setCall({ row: spot.shelf, x: (spot.left + spot.w / 2) * P });
    },
    remove: onRemove,
    menu: (id, at) => {
      setOpen(null);
      onMenu(id, at);
    },
  };
  // Always the latest, without drawing every book again when one of them moves.
  const latest = useRef(acts);
  latest.current = acts;

  const sheetOf = (id: string): Sheet | null => {
    const book = all.books.get(id);
    if (book) return spineOf(book, looks.get(id) ?? null);
    const kind = all.things.get(id);
    // A lamp in the hand is off, and lights the place where it is put down.
    return kind ? thingSheet(kind, dark && id !== held?.id) : null;
  };
  const inHand = held && spots([held.group.map(id => ({ id, gap: 0 }))], all);
  const openBook = open && stock.books.get(open.id);
  const openItem = open && items.get(open.id);
  return (
    <div
      className="bookcase"
      ref={scene}
      data-dragging={held !== null || undefined}
      style={{ width: place.w * P, height: place.h * P }}
    >
      <canvas ref={back} className="pixels bookcase-wood" onPointerDown={onUnpick} />
      {put.map(spot => {
        const sheet = sheetOf(spot.id);
        const book = all.books.get(spot.id);
        const kind = all.things.get(spot.id);
        if (!sheet) return null;
        const middle = spot.left + spot.w / 2;
        return (
          <Stand
            key={spot.id}
            id={spot.id}
            x={spot.left * P}
            y={(spot.base - spot.h - (book ? PEEK : 0)) * P}
            sheet={sheet}
            name={book ? [book.title, book.author].filter(Boolean).join(', ') : kind ? things[kind].name : ''}
            title={book?.title ?? null}
            edge={middle < 90 ? 'left' : middle > place.w - 90 ? 'right' : undefined}
            held={held?.group.includes(spot.id) ?? false}
            picked={book && picked.size ? picked.has(spot.id) : undefined}
            out={open?.id === spot.id && book !== undefined}
            faint={book !== undefined && !matches(book)}
            lit={dark && kind === 'lamp'}
            acts={latest}
          />
        );
      })}
      {put.map((spot, i) => {
        if (!spot.label) return null;
        const next = put.slice(i + 1).find(other => other.shelf === spot.shelf && other.label);
        return (
          <div
            key={`plate-${spot.id}`}
            className="plate"
            style={{ transform: `translate(${(spot.left + 2) * P}px, ${spot.base * P}px)` }}
          >
            <Plate name={spot.label} most={next ? next.left - spot.left - 1 : place.w - spot.left - 10} />
          </div>
        );
      })}
      <Roam pets={pets} ground={ground} roam={roam} call={call} onSettle={onSettle} />
      {dark && (
        <div
          className="dusk"
          style={{
            left: place.box.x * P,
            top: HEAD * P,
            width: place.box.w * P,
            height: (place.box.bottom - HEAD) * P,
          }}
        />
      )}
      {dark &&
        put
          .filter(spot => all.things.get(spot.id) === 'lamp' && spot.id !== held?.id)
          .map(spot => <LampLight key={`light-${spot.id}`} spot={spot} place={place} />)}
      {held && inHand && (
        <div className="in-hand" style={{ transform: `translate(${held.x * P}px, ${held.base * P}px)` }}>
          {inHand.map(({ id, x }) => {
            const sheet = sheetOf(id);
            return (
              sheet && (
                <div key={id} style={{ left: x * P, bottom: -SHADOW * P }}>
                  <Drawing sheet={sheet} shadow={SHADOW} />
                </div>
              )
            );
          })}
        </div>
      )}
      {open && openBook && openItem && (
        <BookCard
          key={open.id}
          book={openBook}
          item={openItem}
          cover={looks.get(open.id)?.url ?? null}
          box={open.box}
          revision={revision}
          onRead={() => {
            setOpen(null);
            onRead(openItem);
          }}
          onDetails={from => {
            setOpen(null);
            onDetails(open.id, from);
          }}
          onClose={() => {
            setOpen(null);
            if (open.byKey)
              scene.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(open.id)}"] button`)?.focus();
          }}
        />
      )}
    </div>
  );
}

interface Acts {
  press: (e: ReactPointer, id: string) => void;
  key: (e: ReactKey, id: string) => void;
  click: (id: string, el: HTMLElement, how: { byKey: boolean; adds: boolean; ranged: boolean }) => void;
  remove: (id: string) => void;
  menu: (id: string, at: { x: number; y: number }) => void;
}

/** A book or a decoration. Only drawn again when it changes, since there can be hundreds. */
const Stand = memo(function Stand({
  id,
  x,
  y,
  sheet,
  name,
  title,
  edge,
  held,
  picked,
  out,
  faint,
  lit,
  acts,
}: {
  id: string;
  x: number;
  y: number;
  sheet: Sheet;
  name: string;
  /** Books only. It shows above the book in ordinary letters. */
  title: string | null;
  edge: 'left' | 'right' | undefined;
  held: boolean;
  /** Undefined while nothing is selected. */
  picked: boolean | undefined;
  out: boolean;
  faint: boolean;
  /** A lamp that is on. */
  lit: boolean;
  acts: RefObject<Acts>;
}) {
  const isBook = title !== null;
  return (
    <div
      className="stand"
      data-id={id}
      data-held={held || undefined}
      data-picked={picked || undefined}
      data-out={out || undefined}
      data-faint={faint || undefined}
      data-lit={lit || undefined}
      style={{ transform: `translate(${x}px, ${y}px)` }}
    >
      <button
        type="button"
        className={isBook ? 'spine' : 'trinket'}
        aria-pressed={picked}
        aria-label={isBook ? name : `${name}. Arrow keys move it, Delete removes it.`}
        onPointerDown={e => acts.current.press(e, id)}
        onKeyDown={e => acts.current.key(e, id)}
        onClick={e =>
          acts.current.click(id, e.currentTarget, {
            byKey: e.detail === 0,
            adds: e.ctrlKey || e.metaKey,
            ranged: e.shiftKey,
          })
        }
        onContextMenu={e => {
          if (!isBook) return;
          e.preventDefault();
          const box = e.currentTarget.getBoundingClientRect();
          // The menu key reports no position.
          acts.current.menu(id, { x: e.clientX || box.right, y: e.clientY || box.y + 12 });
        }}
      >
        <Drawing sheet={sheet} />
      </button>
      {isBook ? (
        <span className="spine-title" data-edge={edge} aria-hidden="true">
          {title}
        </span>
      ) : (
        <button
          type="button"
          className="put-away"
          tabIndex={-1}
          aria-label={`Remove ${name}`}
          onClick={() => acts.current.remove(id)}
        >
          <Icon name="close" />
        </button>
      )}
    </div>
  );
});

function Plate({ name, most }: { name: string; most: number }) {
  const sheet = useMemo(() => plateOf(name, most), [name, most]);
  return <Drawing sheet={sheet} />;
}

/** Drawn pixels from the top of the lamp to its bulb. */
const [BULB_X, BULB_Y] = [8, 6];

/** On top of the case the light fades into the room. Inside, the boards and walls stop it. */
function LampLight({ spot, place }: { spot: Spot & { left: number; base: number }; place: Case }) {
  const [x, y] = [spot.left + BULB_X, spot.base - spot.h + BULB_Y];
  const above = spot.shelf ? INNER - spot.h + BULB_Y : REACH;
  const below = spot.h - BULB_Y + BOARD;
  const [left, right] = spot.shelf
    ? [Math.max(0, place.box.x - (x - REACH)), Math.max(0, x + REACH - place.box.x - place.box.w)]
    : [0, 0];
  const style = {
    width: REACH * 2 * P,
    height: (above + below) * P,
    clipPath: `inset(0 ${right * P}px 0 ${left * P}px)`,
    transform: `translate(${(x - REACH) * P}px, ${(y - above) * P}px)`,
  };
  return (
    <canvas
      ref={el => {
        if (el) drawLight(el, above, below);
      }}
      className="pixels lamplight"
      style={style}
    />
  );
}
