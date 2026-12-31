import { AnimatePresence, motion } from 'motion/react';
import {
  type MouseEvent,
  type ReactNode,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { addLibraryFiles, type LibraryItem, type Preferences } from '../../ipc';
import { count, explain } from '../../lib/words';
import { Icon } from '../../ui/Icon';
import { Menu, type MenuEntry } from '../../ui/Menu';
import { spring } from '../../ui/motion';
import { bookFrom, isBook, orders } from '../bookshelf/books';
import { refresh, reorder, type Stock } from '../bookshelf/layout';
import { Shelves } from '../bookshelf/Shelves';
import type { BookshelfStore } from '../bookshelf/useBookshelf';
import type { SetPreferences } from '../settings/usePreferences';
import { arrange, type Grouping, groupingFrom } from './arrange';
import { useRecorder } from './audio';
import { Card, type From, Row, type Shelf, Wave } from './Card';
import { clock, type Details, fromText, type Kind, kindOrder, kinds, nameOfItem, UNSORTED, usedTopics } from './model';
import { TopicPicker } from './TopicPicker';
import type { Library } from './useLibrary';

/** Filters are kept per tab, so opening a note and coming back doesn't lose them. */
interface Filter {
  topic: string | null;
  kind: Kind | null;
  q: string;
}
const NO_FILTER: Filter = { topic: null, kind: null, q: '' };
const filters = new Map<number, Filter>();

const views = [
  { id: 'grid', name: 'Cards', icon: 'grid' },
  { id: 'list', name: 'List', icon: 'list' },
  { id: 'shelf', name: 'Bookshelf', icon: 'library' },
] as const;

/** More topics than this would push the items down the page. */
const MOST_CHIPS = 8;

const topicOf = (item: LibraryItem) => item.topic ?? UNSORTED;
/** Wide enough for any window. Narrower shelves pass on what doesn't fit. */
const SHELF_WIDTH = 560;

export function LibraryView({
  library,
  bookshelf,
  revision,
  say,
  active,
  dark,
  tab,
  preferences,
  set,
  onOpen,
  onShow,
}: Shelf & {
  bookshelf: BookshelfStore;
  /** Changes when notes do. */
  revision: number;
  say: (text: string, undo?: () => Promise<void>) => void;
  active: boolean;
  dark: boolean;
  tab: number;
  preferences: Preferences;
  set: SetPreferences;
}) {
  const [filter, setFilter] = useState<Filter>(() => filters.get(tab) ?? NO_FILTER);
  const change = (part: Partial<Filter>) =>
    setFilter(old => {
      const next = { ...old, ...part };
      filters.set(tab, next);
      return next;
    });
  const { libraryLayout: layout, libraryGroup } = preferences;
  const onShelves = layout === 'shelf';
  const everything = library.items;
  const items = useMemo(() => (onShelves ? everything?.filter(isBook) : everything) ?? [], [onShelves, everything]);
  // Folders without anything in them would only be noise here. The details offer them all.
  const used = usedTopics(items);
  const chips = items.some(i => !i.topic) ? [...used, UNSORTED] : used;
  // The last item with a topic can get another one while that filter is on.
  const topic = filter.topic && chips.includes(filter.topic) ? filter.topic : null;
  const sizes = new Map<string, number>();
  for (const item of items) sizes.set(topicOf(item), (sizes.get(topicOf(item)) ?? 0) + 1);
  const sizeOf = (name: string) => sizes.get(name) ?? 0;
  const isLong = used.length > MOST_CHIPS;
  const largest = used.toSorted((a, b) => sizeOf(b) - sizeOf(a)).slice(0, MOST_CHIPS);
  // The chosen one is always there, so the page says what it shows.
  const others = chips.filter(name => !largest.includes(name) && (name === topic || name === UNSORTED));
  const inRow = isLong ? [...largest, ...others] : chips;
  const [finding, setFinding] = useState(false);
  const q = filter.q.trim().toLowerCase();
  const shown = items.filter(
    item =>
      (!topic || topicOf(item) === topic) &&
      (onShelves || !filter.kind || item.kind === filter.kind) &&
      (!q || [item.title, item.by, item.note, topicOf(item)].some(text => text.toLowerCase().includes(q))),
  );
  const reading = useSyncExternalStore(library.places.subscribe, library.places.now);
  const arrangement = bookshelf.shelf;
  const group = groupingFrom(libraryGroup, arrangement?.order);
  const stock = useMemo<Stock>(
    () => ({
      books: new Map(everything?.filter(isBook).map(item => [item.id, bookFrom(item, reading.get(item.id))])),
      things: new Map(arrangement?.things.map(({ id, kind }) => [id, kind])),
    }),
    [everything, reading, arrangement?.things],
  );
  const standing = useMemo(
    () =>
      group === 'byHand' && arrangement
        ? refresh(arrangement.shelves, stock)
            .flat()
            .map(entry => entry.id)
        : [],
    [group, arrangement, stock],
  );
  const sections = arrange(shown, group, reading, standing);
  const shelf = { library, onOpen, onShow };
  /** Every view is sorted the same way, except where shelves have no such order. */
  const sortBy = (to: Grouping) => {
    if (to === 'none' || to === 'kind') return set({ libraryGroup: to });
    if (arrangement) bookshelf.change(reorder(arrangement, to, stock, SHELF_WIDTH));
    set({ libraryGroup: 'topic' });
  };

  // In the order the page shows them, for ranges.
  const visible = sections.flatMap(section => section.list);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const anchor = useRef<string | null>(null);
  // What was filtered away or deleted can't be seen, so it isn't selected either.
  const chosen = visible.filter(item => selected.has(item.id));
  const done = () => {
    setSelecting(false);
    setSelected(new Set());
    anchor.current = null;
  };
  const pick = (id: string, ranged: boolean, among: string[]) => {
    const [from, to] = [among.indexOf(anchor.current ?? ''), among.indexOf(id)];
    const next = new Set(chosen.map(item => item.id));
    if (ranged && from >= 0)
      for (const other of among.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(other);
    else {
      if (!next.delete(id)) next.add(id);
      anchor.current = id;
    }
    setSelecting(!onShelves || next.size > 0);
    setSelected(next);
  };
  /** While selecting, all of a card counts. Before that, Ctrl or Shift starts it. */
  const onPick = (e: MouseEvent<HTMLElement>, id: string) => {
    const ranged = e.shiftKey;
    if (!selecting && !ranged && !e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.querySelector<HTMLElement>('.res-open')?.focus({ preventScroll: true });
    pick(
      id,
      ranged,
      visible.map(item => item.id),
    );
  };
  const remove = () => {
    if (!chosen.length) return;
    void library.remove(chosen);
    done();
  };

  const [menu, setMenu] = useState<{ x: number; y: number; of: LibraryItem[] } | null>(null);
  const [sorting, setSorting] = useState<LibraryItem[] | null>(null);
  /** One that is selected stands for all of them. */
  const openMenu = (id: string, at: { x: number; y: number }) => {
    const own = items.filter(item => item.id === id);
    setMenu({ ...at, of: chosen.some(item => item.id === id) ? chosen : own });
  };
  const sort = (of: LibraryItem[], to: string | null) => {
    library.sort(of, to);
    done();
  };
  const entriesFor = (of: LibraryItem[]): MenuEntry[] => {
    const [first] = of;
    return [
      ...(first && of.length === 1 ? [{ name: 'Details', act: () => onOpen(first.id, null) }] : []),
      { name: 'Set topic…', act: () => setSorting(of) },
      { line: 'trash' },
      {
        name: 'Move to Trash',
        bad: true,
        act: () => {
          void library.remove(of);
          done();
        },
      },
    ];
  };
  const selectBar = (
    <div className="select-bar" role="toolbar" aria-label="Selection">
      <span role="status">{chosen.length ? `${chosen.length} selected` : 'Nothing selected'}</span>
      <button
        type="button"
        className="textlink"
        onClick={() => setSelected(new Set(chosen.length < visible.length ? visible.map(item => item.id) : []))}
      >
        {chosen.length && chosen.length === visible.length ? 'Select none' : 'Select all'}
      </button>
      <button type="button" className="secondary small" disabled={!chosen.length} onClick={() => setSorting(chosen)}>
        Set topic…
      </button>
      <button type="button" className="secondary small" disabled={!chosen.length} onClick={remove}>
        Move to Trash
      </button>
      <button type="button" className="primary small" onClick={done}>
        Done
      </button>
    </div>
  );

  const nothing = library.problem ? (
    <p className="none empty" role="alert">
      The Library couldn’t be read. {library.problem}{' '}
      <button type="button" className="textlink" onClick={() => void library.load()}>
        Try again
      </button>
    </p>
  ) : (
    library.items &&
    shown.length === 0 &&
    (items.length === 0 ? (
      <p className="none empty">
        {onShelves
          ? 'The bookshelf is for PDFs, and there are none in your Library yet. Add one with the paper clip above.'
          : 'Nothing here yet. Paste a link, add a file or record something above.'}
      </p>
    ) : (
      <p className="none empty">
        Nothing matches these filters.{' '}
        <button type="button" className="textlink" onClick={() => change(NO_FILTER)}>
          Show everything
        </button>
      </p>
    ))
  );

  /** `tools` are the ones of the view that is shown, and `panel` hangs below the bar. */
  const page = (tools: ReactNode, panel: ReactNode, content: ReactNode) => (
    // biome-ignore lint/a11y/noStaticElementInteractions: these keys do what the bar's buttons do.
    <div
      className="library"
      onKeyDown={e => {
        const field = e.target instanceof HTMLElement && e.target.closest('input, select, textarea, [role="dialog"]');
        if (!selecting || field) return;
        const act =
          e.key === 'Escape'
            ? done
            : e.key === 'Delete'
              ? remove
              : e.key === 'a' && (e.ctrlKey || e.metaKey)
                ? () => setSelected(new Set(visible.map(item => item.id)))
                : null;
        if (!act) return;
        e.preventDefault();
        e.stopPropagation();
        act();
      }}
    >
      <h1>Library</h1>
      <Capture
        library={library}
        topic={topic === UNSORTED ? null : topic}
        // So that a new card is never filtered out of sight.
        onAdded={() => change({ kind: null, q: '' })}
        onOpen={onOpen}
      />
      <div className="lib-bar">
        {/* biome-ignore lint/a11y/useSemanticElements: a fieldset can't be laid out like this everywhere. */}
        <div className="chips" role="group" aria-label="Topic">
          {[null, ...inRow].map(name => (
            <button
              key={name ?? ''}
              type="button"
              aria-pressed={topic === name}
              onClick={() => change({ topic: name })}
            >
              {name ?? 'All'}
              <span>{name ? sizeOf(name) : items.length}</span>
            </button>
          ))}
          {isLong && (
            <button type="button" className="more" aria-haspopup="dialog" onClick={() => setFinding(true)}>
              More…
            </button>
          )}
        </div>
        <div className="lib-tools">
          <label className="filterbox">
            <Icon name="search" />
            <input
              type="search"
              aria-label="Filter the library"
              placeholder="Filter"
              value={filter.q}
              onChange={e => change({ q: e.target.value })}
            />
          </label>
          {tools}
          {/* biome-ignore lint/a11y/useSemanticElements: see above. */}
          <div className="segmented" role="group" aria-label="View">
            {views.map(({ id, name, icon }) => (
              <button
                key={id}
                type="button"
                aria-pressed={layout === id}
                aria-label={name}
                title={name}
                onClick={() => set({ libraryLayout: id })}
              >
                <Icon name={icon} />
              </button>
            ))}
          </div>
        </div>
        {onShelves && chosen.length > 0 && selectBar}
        {panel}
      </div>
      {content}
      <AnimatePresence>
        {menu && (
          <Menu
            key={`${menu.x} ${menu.y}`}
            at={menu}
            label={menu.of.length > 1 ? `${menu.of.length} items` : (menu.of[0]?.title ?? '')}
            items={entriesFor(menu.of)}
            onClose={() => setMenu(null)}
          />
        )}
      </AnimatePresence>
      <AnimatePresence>
        {sorting && (
          <TopicPicker
            prompt={`Topic for ${sorting.length === 1 && sorting[0] ? `“${nameOfItem(sorting[0])}”` : count(sorting.length, 'item')}`}
            items={everything ?? []}
            topics={library.topics}
            current={sorting.every(item => item.topic === sorting[0]?.topic) ? sorting[0]?.topic : undefined}
            canAdd
            onClose={() => setSorting(null)}
            onPick={topic => sort(sorting, topic)}
          />
        )}
      </AnimatePresence>
      <AnimatePresence>
        {finding && (
          <TopicPicker
            prompt="Show a topic"
            items={items}
            topics={used}
            current={topic === UNSORTED ? null : (topic ?? undefined)}
            onClose={() => setFinding(false)}
            onPick={name => change({ topic: name ?? UNSORTED })}
          />
        )}
      </AnimatePresence>
    </div>
  );

  if (onShelves)
    return (
      <Shelves
        items={items}
        shown={new Set(shown.map(item => item.id))}
        store={bookshelf}
        places={library.places}
        active={active}
        dark={dark}
        revision={revision}
        say={say}
        onOpen={onOpen}
        onShow={onShow}
        picked={new Set(chosen.map(item => item.id))}
        onPick={pick}
        onUnpick={() => selecting && done()}
        onMenu={openMenu}
        onSort={() => {
          set({ libraryGroup: 'topic' });
          return () => set({ libraryGroup });
        }}
      >
        {(tools, panel, shelves) =>
          page(
            tools,
            panel,
            <>
              {nothing}
              {shelves}
            </>,
          )
        }
      </Shelves>
    );
  return page(
    <>
      <select
        aria-label="Type"
        value={filter.kind ?? ''}
        onChange={e => change({ kind: kindOrder.find(kind => kind === e.target.value) ?? null })}
      >
        <option value="">All types</option>
        {kindOrder.map(kind => (
          <option key={kind} value={kind}>
            {kinds[kind].many}
          </option>
        ))}
      </select>
      <select aria-label="Arrange" value={group} onChange={e => sortBy(e.target.value as Grouping)}>
        <option value="none">No groups</option>
        <option value="kind">By type</option>
        {orders.map(({ id, name }) => (
          // Without the shelves, there is nothing that could keep another order.
          <option key={id} value={id} disabled={!arrangement && id !== 'topic'}>
            {name}
          </option>
        ))}
      </select>
      <button
        type="button"
        className="select"
        aria-pressed={selecting}
        disabled={!selecting && !visible.length}
        onClick={() => (selecting ? done() : setSelecting(true))}
      >
        Select
      </button>
    </>,
    null,
    <>
      {selecting && selectBar}
      <div className="shelf" data-layout={layout} data-selecting={selecting || undefined}>
        {sections.flatMap(({ name, list }) => [
          ...(name
            ? [
                <motion.h2 key={`h-${name}`} layout="position" transition={spring}>
                  {name}
                </motion.h2>,
              ]
            : []),
          ...list.map(item => (
            <Cell key={item.id} id={item.id} packed={layout === 'grid'} onPick={onPick} onMenu={openMenu}>
              {layout === 'grid' ? (
                <Card
                  item={item}
                  {...shelf}
                  level={name ? 3 : 2}
                  picked={selecting ? selected.has(item.id) : undefined}
                />
              ) : (
                <Row
                  item={item}
                  {...shelf}
                  level={name ? 3 : 2}
                  picked={selecting ? selected.has(item.id) : undefined}
                />
              )}
            </Cell>
          )),
        ])}
      </div>
      {nothing}
    </>,
  );
}

// ---- Adding --------------------------------------------------------------

const list = (names: string[]) => names.map(name => `“${name}”`).join(', ');

function Capture({
  library,
  topic,
  onAdded,
  onOpen,
}: {
  library: Library;
  topic: string | null;
  onAdded: () => void;
  onOpen: (id: string, from: From | null) => void;
}) {
  const [text, setText] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLFormElement>(null);
  const recorder = useRecorder(item => {
    library.insert([item]);
    onAdded();
  });

  const add = async (details: Details) => {
    const item = await library.add({ ...details, topic });
    if (!item) return;
    setText('');
    setProblem('');
    onAdded();
    if (item.url) return;
    // A bare title needs a type and an author.
    const at = box.current?.getBoundingClientRect();
    onOpen(item.id, at ? { x: at.x + at.width / 2, y: at.y + at.height / 2, width: at.width } : null);
  };
  const addFiles = async () => {
    setProblem('');
    setBusy(true);
    try {
      const done = await addLibraryFiles(topic);
      library.insert(done.added);
      if (done.added.length) onAdded();
      setProblem(
        [
          done.unsupported.length && `Couldn’t add ${list(done.unsupported)}. PDFs, images and audio files work here.`,
          done.tooLarge.length &&
            `${list(done.tooLarge)} ${done.tooLarge.length === 1 ? 'is' : 'are'} over 512 MB, which is too large.`,
          done.known.length && `Already in the Library: ${list(done.known)}.`,
        ]
          .filter(Boolean)
          .join(' '),
      );
    } catch (error) {
      setProblem(explain(error));
    }
    setBusy(false);
  };
  const record = () => {
    setProblem('');
    const time = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    void recorder.start(`Recording, ${time}`, topic);
  };

  const { live } = recorder;
  return (
    <div className="capture-wrap">
      <form
        ref={box}
        className="capture"
        data-recording={live ? true : undefined}
        onSubmit={e => {
          e.preventDefault();
          if (text.trim()) void add(fromText(text));
        }}
      >
        {live ? (
          <>
            <i className="rec-dot" aria-hidden="true" />
            <span className="rec-time" role="timer" aria-label="Recording length">
              {clock(live.seconds)}
            </span>
            <Wave peaks={[...Array<number>(40 - live.levels.length).fill(0), ...live.levels]} />
            <button type="button" className="quiet" onClick={() => recorder.stop(false)}>
              Discard
            </button>
            {/* biome-ignore lint/a11y/noAutofocus: the button that started the recording is gone. */}
            <button type="button" className="primary small" autoFocus onClick={() => recorder.stop(true)}>
              Save
            </button>
          </>
        ) : (
          <>
            <input
              aria-label="Add to the library"
              placeholder="Paste a link or type a title"
              value={text}
              onChange={e => setText(e.target.value)}
            />
            {text.trim() ? (
              <button type="submit" className="primary small">
                Add
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="tool"
                  aria-label="Record your voice"
                  title="Record your voice"
                  onClick={record}
                >
                  <Icon name="mic" />
                </button>
                <button
                  type="button"
                  className="tool"
                  aria-label="Add a PDF, image or audio file"
                  title="Add a PDF, image or audio file"
                  disabled={busy}
                  onClick={() => void addFiles()}
                >
                  <Icon name="clip" />
                </button>
              </>
            )}
          </>
        )}
      </form>
      {(recorder.error || problem) && (
        <p className="error" role="alert">
          {recorder.error || problem}
        </p>
      )}
      {busy && (
        <p className="none" role="status">
          Adding files…
        </p>
      )}
    </div>
  );
}

// ---- Cells ---------------------------------------------------------------

const heights = new Map<string, number>();
const GAP = 14;

/** Packs cards like sticky notes: each takes as many rows of 1px as it is tall, in reading order. */
function Cell({
  id,
  packed,
  onPick,
  onMenu,
  children,
}: {
  id: string;
  packed: boolean;
  onPick: (e: MouseEvent<HTMLElement>, id: string) => void;
  onMenu: (id: string, at: { x: number; y: number }) => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(heights.get(id) ?? 200);
  useLayoutEffect(() => {
    const inner = ref.current?.firstElementChild;
    if (!packed || !(inner instanceof HTMLElement)) return;
    const measure = () => {
      // Zero while its tab is hidden behind something that takes it out of the layout.
      if (!inner.offsetHeight) return;
      heights.set(id, inner.offsetHeight);
      setHeight(inner.offsetHeight);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(inner);
    return () => observer.disconnect();
  }, [id, packed]);
  return (
    <motion.div
      ref={ref}
      className="cell"
      onClickCapture={e => onPick(e, id)}
      onContextMenu={e => {
        e.preventDefault();
        const box = e.currentTarget.getBoundingClientRect();
        // The menu key reports no position.
        onMenu(id, { x: e.clientX || box.x + 24, y: e.clientY || box.y + 24 });
      }}
      onMouseDown={e => {
        // Shift would stretch the selected text to here.
        if (e.shiftKey) e.preventDefault();
      }}
      layout="position"
      transition={spring}
      style={packed ? { gridRowEnd: `span ${height + GAP}` } : {}}
    >
      {children}
    </motion.div>
  );
}
