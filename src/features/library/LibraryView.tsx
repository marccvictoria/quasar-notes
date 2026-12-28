import { motion } from 'motion/react';
import { type MouseEvent, type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { addLibraryFiles, type LibraryItem, type Preferences } from '../../ipc';
import { explain } from '../../lib/words';
import { Icon } from '../../ui/Icon';
import { spring } from '../../ui/motion';
import type { SetPreferences } from '../settings/usePreferences';
import { useRecorder } from './audio';
import { Card, type From, Row, type Shelf, Wave } from './Card';
import { clock, type Details, fromText, type Kind, kindOrder, kinds, UNSORTED, usedTopics } from './model';
import type { Library } from './useLibrary';

/** Filters are kept per tab, so opening a note and coming back doesn't lose them. */
interface Filter {
  topic: string | null;
  kind: Kind | null;
  q: string;
}
const NO_FILTER: Filter = { topic: null, kind: null, q: '' };
const filters = new Map<number, Filter>();

const topicOf = (item: LibraryItem) => item.topic ?? UNSORTED;
const pinnedFirst = (list: LibraryItem[]) => [...list.filter(i => i.pinned), ...list.filter(i => !i.pinned)];

function arrange(shown: LibraryItem[], group: Preferences['libraryGroup'], topics: string[]) {
  if (group === 'topic')
    return topics.map(name => ({ name, list: pinnedFirst(shown.filter(i => topicOf(i) === name)) }));
  if (group === 'kind')
    return kindOrder.map(kind => ({ name: kinds[kind].many, list: pinnedFirst(shown.filter(i => i.kind === kind)) }));
  if (!shown.some(i => i.pinned)) return [{ name: null, list: shown }];
  return [
    { name: 'Pinned', list: shown.filter(i => i.pinned) },
    { name: 'Others', list: shown.filter(i => !i.pinned) },
  ];
}

export function LibraryView({
  library,
  tab,
  preferences,
  set,
  onOpen,
  onShow,
}: Shelf & { tab: number; preferences: Preferences; set: SetPreferences }) {
  const [filter, setFilter] = useState<Filter>(() => filters.get(tab) ?? NO_FILTER);
  const change = (part: Partial<Filter>) =>
    setFilter(old => {
      const next = { ...old, ...part };
      filters.set(tab, next);
      return next;
    });
  const { libraryLayout: layout, libraryGroup: group } = preferences;
  const items = library.items ?? [];
  // Folders without anything in them would only be noise here. The details offer them all.
  const used = usedTopics(items);
  const chips = items.some(i => !i.topic) ? [...used, UNSORTED] : used;
  // The last item with a topic can get another one while that filter is on.
  const topic = filter.topic && chips.includes(filter.topic) ? filter.topic : null;
  const q = filter.q.trim().toLowerCase();
  const shown = items.filter(
    item =>
      (!topic || topicOf(item) === topic) &&
      (!filter.kind || item.kind === filter.kind) &&
      (!q || [item.title, item.by, item.note, topicOf(item)].some(text => text.toLowerCase().includes(q))),
  );
  const sections = arrange(shown, group, chips).filter(section => section.list.length);
  const shelf = { library, onOpen, onShow };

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
  /** While selecting, all of a card counts. Before that, Ctrl or Shift starts it. */
  const onPick = (e: MouseEvent<HTMLElement>, id: string) => {
    const ranged = e.shiftKey;
    if (!selecting && !ranged && !e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.querySelector<HTMLElement>('.res-open')?.focus({ preventScroll: true });
    const from = visible.findIndex(item => item.id === anchor.current);
    const to = visible.findIndex(item => item.id === id);
    const next = new Set(chosen.map(item => item.id));
    if (ranged && from >= 0)
      for (const item of visible.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(item.id);
    else {
      if (!next.delete(id)) next.add(id);
      anchor.current = id;
    }
    setSelecting(true);
    setSelected(next);
  };
  const remove = () => {
    if (!chosen.length) return;
    void library.remove(chosen);
    done();
  };

  return (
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
          {[null, ...chips].map(name => (
            <button
              key={name ?? ''}
              type="button"
              aria-pressed={topic === name}
              onClick={() => change({ topic: name })}
            >
              {name ?? 'All'}
              <span>{(name ? items.filter(i => topicOf(i) === name) : items).length}</span>
            </button>
          ))}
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
          <select
            aria-label="Group"
            value={group}
            onChange={e => set({ libraryGroup: e.target.value as Preferences['libraryGroup'] })}
          >
            <option value="none">No groups</option>
            <option value="topic">By topic</option>
            <option value="kind">By type</option>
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
          {/* biome-ignore lint/a11y/useSemanticElements: see above. */}
          <div className="segmented" role="group" aria-label="View">
            <button
              type="button"
              aria-pressed={layout === 'grid'}
              aria-label="Cards"
              title="Cards"
              onClick={() => set({ libraryLayout: 'grid' })}
            >
              <Icon name="grid" />
            </button>
            <button
              type="button"
              aria-pressed={layout === 'list'}
              aria-label="List"
              title="List"
              onClick={() => set({ libraryLayout: 'list' })}
            >
              <Icon name="list" />
            </button>
          </div>
        </div>
      </div>

      {selecting && (
        <div className="select-bar" role="toolbar" aria-label="Selection">
          <span role="status">{chosen.length ? `${chosen.length} selected` : 'Nothing selected'}</span>
          <button
            type="button"
            className="textlink"
            onClick={() => setSelected(new Set(chosen.length < visible.length ? visible.map(item => item.id) : []))}
          >
            {chosen.length && chosen.length === visible.length ? 'Select none' : 'Select all'}
          </button>
          <button type="button" className="secondary small" disabled={!chosen.length} onClick={remove}>
            Move to Trash
          </button>
          <button type="button" className="primary small" onClick={done}>
            Done
          </button>
        </div>
      )}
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
            <Cell key={item.id} id={item.id} packed={layout === 'grid'} onPick={onPick}>
              {layout === 'grid' ? (
                <Card item={item} {...shelf} picked={selecting ? selected.has(item.id) : undefined} />
              ) : (
                <Row item={item} {...shelf} picked={selecting ? selected.has(item.id) : undefined} />
              )}
            </Cell>
          )),
        ])}
      </div>
      {library.problem ? (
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
          <p className="none empty">Nothing here yet. Paste a link, add a file or record something above.</p>
        ) : (
          <p className="none empty">
            Nothing matches these filters.{' '}
            <button type="button" className="textlink" onClick={() => change(NO_FILTER)}>
              Show everything
            </button>
          </p>
        ))
      )}
    </div>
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
  children,
}: {
  id: string;
  packed: boolean;
  onPick: (e: MouseEvent<HTMLElement>, id: string) => void;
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
