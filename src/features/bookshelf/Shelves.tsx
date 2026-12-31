import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { Bookshelf, LibraryItem, PetPlace, ThingKind } from '../../ipc';
import type { From } from '../library/Card';
import type { ReadingPlaces } from '../library/reading';
import { Bookcase, type Tray } from './Bookcase';
import { type Book, bookFrom, orders } from './books';
import { arranged, type Layout, reorder, type Stock, without } from './layout';
import { DecoratePanel, PetsPanel } from './panels';
import { loadPictures, picturesReady } from './pictures';
import { P } from './pixels';
import { widthInside } from './scene';
import type { BookshelfStore } from './useBookshelf';
import { useLooks } from './useLooks';

/** Narrower than this, a shelf couldn't hold the widest book and a decoration. */
const NARROWEST = 120;

export interface ShelvesProps {
  /** The PDFs. */
  items: LibraryItem[];
  /** The ones that aren't filtered out. */
  shown: ReadonlySet<string>;
  store: BookshelfStore;
  places: ReadingPlaces;
  active: boolean;
  dark: boolean;
  revision: number;
  say: (text: string, undo?: () => Promise<void>) => void;
  onOpen: (id: string, from: From | null) => void;
  onShow: (item: LibraryItem) => void;
  /** The books that are selected, to be moved together. */
  picked: ReadonlySet<string>;
  /** `among` has the books in the order they stand, for ranges. */
  onPick: (id: string, ranged: boolean, among: string[]) => void;
  onUnpick: () => void;
  onMenu: (id: string, at: { x: number; y: number }) => void;
  /** The other views follow the order of the shelves from now on. Returns what takes that back. */
  onSort: () => () => void;
  /** Draws the page around the shelves. `tools` goes in the bar above them. */
  children: (tools: ReactNode, panel: ReactNode, shelves: ReactNode) => ReactNode;
}

/** The PDFs of the Library on pixel shelves, with pets and decorations. */
export function Shelves({
  items,
  shown,
  store,
  places,
  active,
  dark,
  revision,
  say,
  onOpen,
  onShow,
  picked,
  onPick,
  onUnpick,
  onMenu,
  onSort,
  children,
}: ShelvesProps) {
  const { shelf, problem, load, change } = store;
  const [panel, setPanel] = useState<'pets' | 'decorate' | null>(null);
  const [busy, setBusy] = useState(false);
  const [width, setWidth] = useState(0);
  const [drawn, setDrawn] = useState(picturesReady);
  useEffect(() => void loadPictures().then(() => setDrawn(true)), []);
  const box = useRef<HTMLDivElement>(null);
  const tray = useRef<Tray | null>(null);
  const wasDragged = useRef(false);
  const looks = useLooks(items, active, places);
  const reading = useSyncExternalStore(places.subscribe, places.now);

  // The case is as wide as the page, in whole drawn pixels.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => el.clientWidth && setWidth(Math.max(NARROWEST, Math.floor(el.clientWidth / P)));
    measure();
    const size = new ResizeObserver(measure);
    size.observe(el);
    return () => size.disconnect();
  }, []);

  const things = shelf?.things;
  const stock = useMemo<Stock>(
    () => ({
      books: new Map(items.map(item => [item.id, bookFrom(item, reading.get(item.id))])),
      things: new Map(things?.map(({ id, kind }) => [id, kind])),
    }),
    [items, reading, things],
  );
  const byId = useMemo(() => new Map(items.map(item => [item.id, item])), [items]);
  const inside = widthInside(width);
  const [order, shelves] = [shelf?.order, shelf?.shelves];
  const layout = useMemo(
    () => (drawn && order && shelves && width ? arranged({ order, shelves }, stock, inside) : null),
    [drawn, order, shelves, stock, width, inside],
  );
  const matches = useCallback((book: Book) => shown.has(book.id), [shown]);
  const closePanel = useCallback(() => setPanel(null), []);

  const arrange = (to: Bookshelf['order']) => {
    if (!layout || !shelf) return;
    change(reorder(shelf, to, stock, inside));
    onSort();
  };
  const drop = (next: Layout, id: string, kind?: ThingKind) => {
    if (!shelf) return;
    const { order, shelves, byHand } = shelf;
    const placed = { shelves: next, ...(kind ? { things: [...shelf.things, { id, kind }] } : {}) };
    if (order === 'byHand' || !stock.books.has(id)) return change(placed);
    change({ ...placed, order: 'byHand', byHand: null });
    const unsort = onSort();
    say('Arranged by hand, saved as My order', async () => {
      change({ order, shelves, byHand });
      unsort();
    });
  };
  const add = (kind: ThingKind) => {
    const id = crypto.randomUUID();
    if (layout)
      change(old => ({
        things: [...old.things, { id, kind }],
        shelves: layout.with(0, [...(layout[0] ?? []), { id, gap: 6 }]),
      }));
  };
  const remove = (id: string) => {
    if (layout) change(old => ({ things: old.things.filter(thing => thing.id !== id), shelves: without(layout, id) }));
  };

  /** Pets that don't walk around are found where they were. */
  const settle = (places: ReadonlyMap<string, PetPlace>) =>
    change(({ pets }) => ({
      pets: pets.map(pet => {
        const at = places.get(pet.id);
        return at ? { ...pet, at } : pet;
      }),
    }));

  const toggle = (which: 'pets' | 'decorate') => setPanel(now => (now === which ? null : which));
  const tools = (
    <>
      <select
        aria-label="Arrange"
        value={order ?? 'topic'}
        disabled={!layout}
        onChange={e => arrange(e.target.value as Bookshelf['order'])}
      >
        {orders.map(({ id, name }) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
      <button
        type="button"
        className="select"
        aria-expanded={panel === 'pets'}
        disabled={!layout}
        onClick={() => toggle('pets')}
      >
        Pets
      </button>
      <button
        type="button"
        className="select"
        aria-expanded={panel === 'decorate'}
        disabled={!layout}
        onClick={() => toggle('decorate')}
      >
        Decorate
      </button>
    </>
  );
  return children(
    tools,
    shelf && panel === 'pets' ? (
      <PetsPanel pets={shelf.pets} roam={shelf.roam} change={change} onClose={closePanel} />
    ) : shelf && panel === 'decorate' ? (
      <DecoratePanel dark={dark} busy={busy} tray={tray} wasDragged={wasDragged} onAdd={add} onClose={closePanel} />
    ) : null,
    <div ref={box}>
      {problem && (
        <p className="none empty" role="alert">
          The bookshelf couldn’t be read. {problem}{' '}
          <button type="button" className="textlink" onClick={() => void load()}>
            Try again
          </button>
        </p>
      )}
      {shelf && layout && (
        <Bookcase
          width={width}
          dark={dark}
          layout={layout}
          stock={stock}
          items={byId}
          looks={looks}
          matches={matches}
          pets={shelf.pets}
          roam={shelf.roam}
          revision={revision}
          tray={tray}
          wasDragged={wasDragged}
          onBusy={setBusy}
          onDrop={drop}
          onRemove={remove}
          onSettle={settle}
          onRead={onShow}
          onDetails={onOpen}
          picked={picked}
          onPick={onPick}
          onUnpick={onUnpick}
          onMenu={onMenu}
        />
      )}
    </div>,
  );
}
