import { AnimatePresence } from 'motion/react';
import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type Ref,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import type { Item } from '../../ipc';
import { opener } from '../../ui/hooks';
import { Icon, type IconName, MoreIcon } from '../../ui/Icon';
import { Menu, type MenuEntry } from '../../ui/Menu';
import { nameOnceOpen } from '../editor/Title';
import {
  ATOMIC,
  ATTACHMENTS,
  describe,
  isHidden,
  isStage,
  itemOf,
  keyOf,
  nameOf,
  orderName,
  parentOf,
  stageName,
  stages,
  stem,
  topmost,
  type Vault,
  within,
} from '../vault/model';
import { NoteIcon } from '../vault/stages';
import type { VaultStore } from '../vault/useVault';
import { LongList } from './LongList';
import { MoveTo } from './MoveTo';
import { NameField } from './NameField';
import { PictureDialog, PictureRow } from './Pictures';
import { useTreeDrag } from './useTreeDrag';

/** What shortcuts ask of the sidebar, whether it's open or not. */
export interface TreeCommands {
  newNote: () => void;
  /** Moves what is selected, or else the open note. */
  move: () => void;
  /** Asks for the stage of what is selected, or else of the open note. */
  stage: () => void;
  /** What the keyboard is on here, if it is. Otherwise the open note is meant. */
  held: () => Item[];
}

export interface TreeProps {
  store: VaultStore;
  /** Folders the user turned off. */
  hidden: string[];
  /** The note in front. */
  current: string | null;
  closed: string[];
  setClosed: (change: (closed: string[]) => string[]) => void;
  openNote: (path: string, inNewTab?: boolean) => void;
  commands: Ref<TreeCommands>;
  /** The new note has its name, and can be written. */
  onNamed: () => void;
  /** True while a menu, a name field or a drag needs the sidebar to stay open. */
  onBusy: (busy: boolean) => void;
}

const exists = (vault: Vault, item: Item) =>
  item.isFolder ? vault.folders.includes(item.path) : vault.note(item.path) !== undefined;

const depthOf = (depth: number) => ({ '--depth': depth }) as CSSProperties;

export function Tree({ store, hidden, current, closed, setClosed, openNote, commands, onNamed, onBusy }: TreeProps) {
  const { vault } = store;
  const [naming, setNaming] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; of: Item } | null>(null);
  /** The picture that is open over the window. */
  const [seeing, setSeeing] = useState<string | null>(null);
  const [sorting, setSorting] = useState<{ x: number; y: number } | null>(null);
  const [moving, setMoving] = useState<Item[] | null>(null);
  const [staging, setStaging] = useState<{ x: number; y: number; paths: string[] } | null>(null);
  const tree = useRef<HTMLDivElement>(null);
  const focusNext = useRef<string | null>(null);
  /** A renamed row has a new key. */
  const renamed = useRef<string | null>(null);
  /** The new note was asked for with a shortcut, so the keyboard goes on to its text. */
  const thenWrites = useRef(false);

  const visibleFolders = (parent: string) => vault.foldersIn(parent).filter(folder => !hidden.includes(folder));
  /** Every row from top to bottom. Long lists only draw a part of theirs, so the page can't say. */
  const rowsIn = (folder: string): Item[] => [
    ...visibleFolders(folder).flatMap(path => [
      { path, isFolder: true },
      ...(closed.includes(path) ? [] : rowsIn(path)),
    ]),
    ...vault.notesIn(folder).map(note => ({ path: note.path, isFolder: false })),
  ];
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  /** Where a selection with Shift starts. */
  const anchor = useRef<string | null>(null);
  // What was moved, deleted or folded away can't be seen, so it isn't selected either.
  const chosen = selected.size ? rowsIn('').filter(item => selected.has(keyOf(item))) : [];
  const chosenKeys = new Set(chosen.map(keyOf));
  const isChosen = (item: Item) => chosenKeys.has(keyOf(item));
  const clear = () => setSelected(old => (old.size ? new Set() : old));
  const toggle = (item: Item) => {
    const next = new Set(chosenKeys);
    if (!next.delete(keyOf(item))) next.add(keyOf(item));
    anchor.current = keyOf(item);
    setSelected(next);
  };
  const extendTo = (item: Item) => {
    const all = rowsIn('').map(keyOf);
    const to = all.indexOf(keyOf(item));
    const from = all.indexOf(anchor.current ?? current ?? '');
    if (from < 0) anchor.current = keyOf(item);
    setSelected(new Set(from < 0 ? [keyOf(item)] : all.slice(Math.min(from, to), Math.max(from, to) + 1)));
  };
  /** Handles a click that selects. Any other click starts over. */
  const selects = (e: ReactMouseEvent<HTMLElement>, item: Item) => {
    if (e.shiftKey) extendTo(item);
    else if (e.ctrlKey || e.metaKey) toggle(item);
    else {
      anchor.current = keyOf(item);
      clear();
      return false;
    }
    e.currentTarget.focus();
    return true;
  };
  /** What the keys act on: the selection, or the row they were pressed on. */
  const targets = (item: Item) => (chosen.length ? topmost(chosen) : [item]);

  const reveal = (folder: string) => setClosed(list => list.filter(f => !within(folder, f)));
  const drag = useTreeDrag({
    onHover: reveal,
    siblings: (folder, isFolder) => (isFolder ? visibleFolders(folder) : vault.notesIn(folder).map(note => note.path)),
    onLift: item => {
      if (isChosen(item)) return topmost(chosen);
      clear();
      return [item];
    },
    onDrop: (items, to) => {
      if ('into' in to) {
        reveal(to.into);
        void store.move(items, to.into);
      } else void store.place(items, to.folder, orderName(to.beside), to.after);
    },
  });

  // Another program can take away what is being renamed.
  const lost = naming !== null && !exists(vault, itemOf(naming));
  useEffect(() => {
    if (lost) setNaming(null);
  }, [lost]);

  const busy = !!(naming || menu || seeing || sorting || moving || staging || drag.lifted);
  useEffect(() => onBusy(busy), [busy, onBusy]);
  // Once a name is saved its row is back, and so the keyboard can carry on from there.
  useEffect(() => {
    if (naming || !focusNext.current) return;
    rows()
      .find(row => row.dataset.key === focusNext.current)
      ?.focus();
    focusNext.current = null;
  });

  const rows = () => [...(tree.current?.querySelectorAll<HTMLElement>('[data-key], [data-picture]') ?? [])];
  const neighbor = (row: HTMLElement, by: number) => {
    const all = rows();
    return all[all.indexOf(row) + by];
  };

  const titleOf = (item: Item) =>
    item.isFolder ? nameOf(item.path) : (vault.note(item.path)?.title ?? stem(item.path));
  const labelOf = (items: Item[]) => (items.length === 1 && items[0] ? `“${titleOf(items[0])}”` : describe(items));

  const newNote = async (folder: string, isTest = false) => {
    reveal(folder);
    const path = await (isTest ? store.createTest(folder) : store.create(folder));
    if (!path) return;
    // Its row can't be named while its folder is hidden, so its title is instead.
    const unseen = isHidden(path, hidden);
    if (unseen) {
      thenWrites.current = false;
      nameOnceOpen(path);
    }
    openNote(path);
    if (!unseen) setNaming(path);
  };
  /** The selected notes that can have a stage. A folder's notes only count if they are selected too. */
  const stageable = (items: Item[]) =>
    items.filter(item => !item.isFolder && vault.note(item.path)?.isTest === false).map(item => item.path);
  const stageEntries = (paths: string[], numbered = false): MenuEntry[] =>
    stages.map((name, i) => {
      const all = paths.every(path => isStage(vault.note(path)?.stage, name));
      return {
        name: stageName(name),
        checked: all,
        ...(numbered && { keys: String(i + 1) }),
        // Picking the current one again takes it away.
        act: () => void store.setStage(paths, all ? null : name),
      };
    });
  useImperativeHandle(commands, () => ({
    newNote: () => {
      thenWrites.current = true;
      void newNote(ATOMIC);
    },
    move: () => {
      const items = chosen.length ? topmost(chosen) : current ? [{ path: current, isFolder: false }] : [];
      if (items.length) setMoving(items);
    },
    held: () => {
      const key = document.activeElement?.closest<HTMLElement>('[data-key]')?.dataset.key;
      return key && tree.current?.contains(document.activeElement) ? targets(itemOf(key)) : [];
    },
    stage: () => {
      const paths = stageable(chosen.length ? chosen : current ? [{ path: current, isFolder: false }] : []);
      if (!paths.length) return;
      const row = chosen.length ? rows().find(el => el.dataset.key === paths[0]) : null;
      const near = row ?? document.querySelector('.pane[data-active="true"] .note :is(.stage-label, h1)');
      const box = near?.getBoundingClientRect();
      setStaging({ x: (box?.x ?? innerWidth / 2) + (row ? 24 : 0), y: (box?.bottom ?? innerHeight / 3) + 4, paths });
    },
  }));
  const newFolder = async (parent: string) => {
    reveal(parent);
    const path = await store.createFolder(parent);
    if (path) setNaming(keyOf({ path, isFolder: true }));
  };

  const orders = (folder: string): MenuEntry[] => {
    const custom = vault.order[folder] !== undefined;
    return [
      { name: 'Sort by name', checked: !custom, act: () => void store.sort(folder, false) },
      { name: 'Custom order', checked: custom, act: () => void store.sort(folder, true) },
    ];
  };

  const entriesFor = (item: Item): MenuEntry[] => {
    const all = targets(item);
    if (all.length > 1) {
      const staged = stageable(chosen);
      return [
        { name: 'Move to…', keys: 'M', act: () => setMoving(all) },
        ...(staged.length ? [{ line: 'manage' }, { head: 'Stage' }, ...stageEntries(staged)] : []),
        { line: 'stage' },
        {
          name: 'Move to Trash',
          keys: 'Del',
          bad: true,
          act: () => {
            void store.remove(all);
            clear();
          },
        },
      ];
    }
    const manage: MenuEntry[] = [
      { name: 'Rename', keys: 'F2', act: () => setNaming(keyOf(item)) },
      { name: 'Move to…', keys: 'M', act: () => setMoving([item]) },
      { line: 'manage' },
    ];
    const remove: MenuEntry = { name: 'Move to Trash', keys: 'Del', bad: true, act: () => void store.remove([item]) };
    if (item.isFolder) {
      const stays = item.path === ATOMIC || item.path === ATTACHMENTS;
      return [
        { name: 'New note', act: () => void newNote(item.path) },
        { name: 'New practice test', act: () => void newNote(item.path, true) },
        { name: 'New folder', act: () => void newFolder(item.path) },
        { line: 'new' },
        ...orders(item.path),
        ...(stays ? [] : [{ line: 'order' }, ...manage, remove]),
      ];
    }
    const note = vault.note(item.path);
    if (!note) return [{ name: 'Open', act: () => setSeeing(item.path) }, { line: 'open' }, remove];
    return [
      { name: 'Open in new tab', act: () => openNote(item.path, true) },
      { line: 'open' },
      ...manage,
      ...(note.isTest ? [] : [{ head: 'Stage' }, ...stageEntries([item.path]), { line: 'stage' }]),
      remove,
    ];
  };

  const shift = (item: Item, down: boolean) => {
    const folder = parentOf(item.path);
    const all = item.isFolder
      ? visibleFolders(folder).map(f => `${nameOf(f)}/`)
      : vault.notesIn(folder).map(n => nameOf(n.path));
    const beside = all[all.indexOf(orderName(item)) + (down ? 1 : -1)];
    if (beside) void store.place([item], folder, beside, down);
  };
  const setOpen = (folder: string, open: boolean) =>
    setClosed(list => (open ? list.filter(f => f !== folder) : list.includes(folder) ? list : [...list, folder]));

  const onKeyDown = (item: Item) => (e: ReactKeyboardEvent<HTMLElement>) => {
    const hit = (act: () => void) => {
      e.preventDefault();
      act();
    };
    const vertical = e.key === 'ArrowDown' || e.key === 'ArrowUp';
    if (e.key === 'F2') hit(() => setNaming(keyOf(item)));
    else if (e.key === 'Delete')
      hit(() => {
        (neighbor(e.currentTarget, 1) ?? neighbor(e.currentTarget, -1))?.focus();
        void store.remove(targets(item));
        clear();
      });
    else if (e.key === 'm' && !e.ctrlKey && !e.metaKey && !e.altKey) hit(() => setMoving(targets(item)));
    else if (vertical && e.altKey) hit(() => shift(item, e.key === 'ArrowDown'));
    else if (vertical)
      hit(() => {
        const next = neighbor(e.currentTarget, e.key === 'ArrowDown' ? 1 : -1);
        if (!next) return;
        next.focus();
        if (!e.shiftKey) return clear();
        if (!chosen.length) anchor.current = keyOf(item);
        if (next.dataset.key) extendTo(itemOf(next.dataset.key));
      });
    else if (e.key === 'Escape' && chosen.length) {
      // Only the selection goes. A sidebar that floats stays open.
      e.stopPropagation();
      hit(clear);
    } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !item.isFolder) hit(() => openNote(item.path, true));
    else if (item.isFolder && e.key === 'ArrowRight') setOpen(item.path, true);
    else if (item.isFolder && e.key === 'ArrowLeft') setOpen(item.path, false);
  };

  const onPictureKey = (path: string) => (e: ReactKeyboardEvent<HTMLElement>) => {
    const by = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (e.altKey || e.ctrlKey || e.metaKey || (!by && e.key !== 'Delete')) return;
    e.preventDefault();
    const row = e.currentTarget;
    if (by) return neighbor(row, by)?.focus();
    (neighbor(row, 1) ?? neighbor(row, -1))?.focus();
    void store.remove([{ path, isFolder: false }]);
  };

  /** After an open folder is below everything in it, so its whole branch gets the line. */
  const endsBelow = (item: Item, mark: ReturnType<typeof drag.mark>) =>
    mark === 'after' && item.isFolder && !closed.includes(item.path);

  const row = (item: Item, depth: number, icon: ReactNode, button: ReactNode) => {
    const key = keyOf(item);
    const named = naming === key;
    const mark = drag.mark(item);
    return (
      <div
        className="entry"
        data-mark={endsBelow(item, mark) ? undefined : mark}
        data-naming={named || undefined}
        style={depthOf(depth)}
      >
        {named ? (
          <NameField
            value={titleOf(item)}
            icon={icon}
            onSave={async (name, stay) => {
              const { path, problem } = await store.rename(item, name);
              if (problem && !stay) store.say(problem);
              renamed.current = keyOf({ ...item, path });
              return problem;
            }}
            onDone={byKey => {
              if (byKey && thenWrites.current) onNamed();
              else if (byKey) focusNext.current = renamed.current ?? key;
              thenWrites.current = false;
              renamed.current = null;
              setNaming(current => (current === key ? null : current));
            }}
          />
        ) : (
          <>
            {button}
            <button
              type="button"
              className="tool small more"
              tabIndex={-1}
              aria-label={`Actions for ${titleOf(item)}`}
              aria-haspopup="menu"
              onClick={e => {
                const box = e.currentTarget.getBoundingClientRect();
                if (!isChosen(item)) clear();
                setMenu({ of: item, x: box.x, y: box.bottom + 4 });
              }}
            >
              <MoreIcon />
            </button>
          </>
        )}
      </div>
    );
  };
  const rowProps = (item: Item) => ({
    type: 'button' as const,
    'data-key': keyOf(item),
    'data-lifted': drag.lifted?.items.some(other => keyOf(other) === keyOf(item)) || undefined,
    // Only while something is selected: otherwise every row would be read as a switch.
    'aria-pressed': chosen.length ? isChosen(item) : undefined,
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      if (!isChosen(item)) clear();
      const box = e.currentTarget.getBoundingClientRect();
      // The menu key reports no position.
      setMenu({ of: item, x: e.clientX || box.x + 24, y: e.clientY || box.bottom });
    },
    onMouseDown: (e: ReactMouseEvent) => {
      // Shift would stretch the selected text to here, and the middle button scroll or paste.
      if (e.shiftKey || e.button === 1) e.preventDefault();
    },
    onKeyDown: onKeyDown(item),
    ...drag.handlers(item),
  });

  const lifted = drag.lifted?.item.path;
  const level = (folder: string, depth: number): ReactNode => (
    <>
      {visibleFolders(folder).map(path => {
        const item = { path, isFolder: true };
        const open = !closed.includes(path);
        const chevron = (
          <span className="chev" data-open={open}>
            <Icon name="chevron" />
          </span>
        );
        const empty = !(vault.notesIn(path).length || vault.foldersIn(path).length || vault.picturesIn(path).length);
        const mark = drag.mark(item);
        return (
          <div
            key={path}
            data-drop={path}
            className="branch"
            data-over={drag.into(path)}
            data-mark={endsBelow(item, mark) ? mark : undefined}
            style={depthOf(depth)}
          >
            {row(
              item,
              depth,
              chevron,
              <button
                {...rowProps(item)}
                className="row folder"
                aria-expanded={open}
                onClick={e => {
                  if (!drag.swallowsClick() && !selects(e, item)) setOpen(path, !open);
                }}
              >
                {chevron}
                <span>{nameOf(path)}</span>
              </button>,
            )}
            {open &&
              (empty ? (
                <p className="nothing" style={depthOf(depth + 1)}>
                  Empty
                </p>
              ) : (
                level(path, depth + 1)
              ))}
          </div>
        );
      })}
      <LongList items={vault.notesIn(folder)} keep={note => note.path === naming || note.path === lifted}>
        {note => {
          const item = { path: note.path, isFolder: false };
          const icon = <NoteIcon note={note} />;
          return (
            <div key={note.path}>
              {row(
                item,
                depth,
                icon,
                <button
                  {...opener(inNewTab => openNote(note.path, inNewTab))}
                  {...rowProps(item)}
                  onClick={e => {
                    if (!drag.swallowsClick() && !selects(e, item)) openNote(note.path);
                  }}
                  className="row leaf"
                  aria-current={current === note.path ? 'page' : undefined}
                >
                  {icon}
                  <span>{note.title}</span>
                </button>,
              )}
            </div>
          );
        }}
      </LongList>
      <LongList items={vault.picturesIn(folder)} keep={() => false}>
        {path => (
          <PictureRow
            key={path}
            path={path}
            depth={depth}
            onOpen={setSeeing}
            onMenu={menu => {
              clear();
              setMenu(menu);
            }}
            onKeyDown={onPictureKey}
          />
        )}
      </LongList>
    </>
  );

  const ghostIcon: IconName = drag.lifted?.item.isFolder ? 'chevron' : 'note';
  return (
    <>
      {/* biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: Escape does the same. */}
      <div
        ref={tree}
        onClick={e => e.target === e.currentTarget && clear()}
        className="tree"
        data-drop=""
        data-over={drag.into('')}
      >
        <div className="tree-head">
          <span role="status">{chosen.length ? `${chosen.length} selected` : 'Notes'}</span>
          <span className="pair">
            <button
              type="button"
              className="tool small"
              aria-label="Sort"
              title="Sort"
              aria-haspopup="menu"
              onClick={e => {
                const box = e.currentTarget.getBoundingClientRect();
                setSorting({ x: box.x, y: box.bottom + 4 });
              }}
            >
              <Icon name="sort" />
            </button>
            <HeadButton name="New folder" icon="newFolder" onClick={() => void newFolder('')} />
            <HeadButton name="New note" icon="plus" onClick={() => void newNote('')} />
          </span>
        </div>
        {level('', 0)}
      </div>
      {drag.lifted &&
        createPortal(
          <div
            ref={drag.ghost}
            className="ghost"
            style={{
              width: drag.lifted.home.width,
              transform: `translate(${drag.lifted.home.x}px, ${drag.lifted.home.y}px)`,
            }}
            aria-hidden="true"
          >
            <Icon name={ghostIcon} />
            <span>{titleOf(drag.lifted.item)}</span>
            {drag.lifted.items.length > 1 && <b className="count">{drag.lifted.items.length}</b>}
          </div>,
          document.body,
        )}
      <AnimatePresence>
        {menu && (
          <Menu
            key={keyOf(menu.of)}
            at={menu}
            label={labelOf(targets(menu.of))}
            items={entriesFor(menu.of)}
            onClose={() => setMenu(null)}
          />
        )}
      </AnimatePresence>
      <AnimatePresence>
        {seeing && <PictureDialog key={seeing} path={seeing} onClose={() => setSeeing(null)} />}
      </AnimatePresence>
      <AnimatePresence>
        {sorting && <Menu key="sort" at={sorting} label="Sort" items={orders('')} onClose={() => setSorting(null)} />}
      </AnimatePresence>
      <AnimatePresence>
        {staging && (
          <Menu
            key="stage"
            at={staging}
            label="Set stage"
            items={[{ head: 'Stage' }, ...stageEntries(staging.paths, true)]}
            onClose={() => setStaging(null)}
          />
        )}
      </AnimatePresence>
      <AnimatePresence>
        {moving && (
          <MoveTo
            vault={vault}
            items={moving}
            name={labelOf(moving)}
            hidden={hidden}
            onMove={folder => {
              void store.move(moving, folder, isHidden(folder, hidden));
              clear();
            }}
            onClose={() => setMoving(null)}
          />
        )}
      </AnimatePresence>
    </>
  );
}

const HeadButton = ({ name, icon, onClick }: { name: string; icon: IconName; onClick: () => void }) => (
  <button type="button" className="tool small" aria-label={name} title={name} onClick={onClick}>
    <Icon name={icon} />
  </button>
);
