import { AnimatePresence } from 'motion/react';
import { type CSSProperties, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type BlockPlace, BlockTab } from '../features/blocks/BlockTab';
import { useBookshelf } from '../features/bookshelf/useBookshelf';
import { Places } from '../features/constellation/layout';
import { Dashboard } from '../features/dashboard/Dashboard';
import { useBoard } from '../features/dashboard/useBoard';
import { startOnceOpen } from '../features/editor/focus';
import { stopAudio } from '../features/library/audio';
import type { From } from '../features/library/Card';
import { ItemDialog } from '../features/library/ItemDialog';
import { LibraryView } from '../features/library/LibraryView';
import { type Desk, DeskContext, type Spot, type Writer } from '../features/library/passage';
import { ReferencePane } from '../features/library/ReferencePane';
import { useLibrary } from '../features/library/useLibrary';
import { NoteView } from '../features/note/NoteView';
import { Meteors, ReviewDone } from '../features/review/Celebration';
import { Review } from '../features/review/Review';
import { useReviews } from '../features/review/useReviews';
import { Palette } from '../features/search/Palette';
import { type Section, Settings } from '../features/settings/Settings';
import type { Theme } from '../features/settings/theme';
import type { SetPreferences } from '../features/settings/usePreferences';
import type { Updates } from '../features/settings/useUpdates';
import { Sidebar } from '../features/sidebar/Sidebar';
import type { TreeCommands } from '../features/sidebar/Tree';
import { Transfer } from '../features/transfer/Transfer';
import { useTransfers } from '../features/transfer/useTransfers';
import { Trash } from '../features/trash/Trash';
import { ATOMIC, ATTACHMENTS, follow, hiddenFolders, within } from '../features/vault/model';
import { StageContext, stageColorsOf } from '../features/vault/stages';
import { useVault } from '../features/vault/useVault';
import { type Item, type Preferences, type Reviews, type Session, saveSession, type VaultView } from '../ipc';
import { count } from '../lib/words';
import { isTyping } from '../ui/hooks';
import { Icon } from '../ui/Icon';
import { Toast } from '../ui/Toast';
import { useLeaving } from './closing';
import { HALF, PaneDivider } from './PaneDivider';
import {
  type Action,
  actionFor,
  isPlain,
  isTabNumber,
  keysFrom,
  pressed,
  ShortcutContext,
  withKeys,
} from './shortcuts';
import { TabStrip } from './TabStrip';
import { groupingOf, rememberedAs, type Side, type Tab, useTabs, type View, viewOf } from './useTabs';

const SAVE_SESSION_AFTER_MS = 400;
/** A new vault with more notes than this starts with its folders closed. */
const MANY_NOTES = 200;
/** Its height, which the panes start behind. */
const TOOLBAR = 52;

interface Props {
  first: VaultView;
  preferences: Preferences;
  set: SetPreferences;
  theme: Theme;
  home: string | null;
  updates: Updates;
  onSwitchVault: () => void;
}

/** Gives the keyboard to the note in a tab. The cursor is where it was. */
const writeIn = (tab: number) => document.querySelector<HTMLElement>(`#pane-${tab} .ProseMirror`)?.focus();

/** The window with a vault open: sidebar, tabs, and whatever the tabs show. */
export function Workspace({ first, preferences, set, theme, home, updates, onSwitchVault }: Props) {
  const tabs = useTabs(first.session);
  const { go, step, open, close: closeTab, reopen, pick, follow: followTabs, openOnce } = tabs;
  const latestTabs = useRef(tabs.tabs);
  latestTabs.current = tabs.tabs;
  const [closed, setClosed] = useState(() =>
    first.session.tabs.length || first.notes.length <= MANY_NOTES ? first.session.closed : first.folders,
  );
  const onMoved = useCallback(
    (from: string, to: string) => {
      followTabs(from, to);
      setClosed(list => list.map(folder => follow(folder, from, to)));
    },
    [followTabs],
  );
  const store = useVault(first, onMoved);
  const { vault, drafts, notice, undo } = store;
  const allReviews = useReviews(store, preferences.newCards);
  const { schedule } = preferences;
  const shortcuts = useMemo(() => keysFrom(preferences.shortcuts), [preferences.shortcuts]);
  // Without a schedule nothing is due, anywhere in the window.
  const reviews = useMemo(
    () => (schedule ? allReviews : { ...allReviews, due: [], waiting: 0 }),
    [allReviews, schedule],
  );
  const board = useBoard(store.say);
  const [places] = useState(() => new Places());
  const [shown, setShown] = useState<{ id: string; spot: Spot | null } | null>(null);
  const [beside, setBeside] = useState(false);
  const library = useLibrary(store, beside || tabs.tabs.some(tab => ['library', 'note'].includes(viewOf(tab).at)));
  const bookshelf = useBookshelf(store.say);
  // Both belong to the Library for someone who is asked about unsaved changes.
  const { flush: flushItems } = library;
  const { flush: flushShelf } = bookshelf;
  const flushLibrary = useCallback(
    async () => (await Promise.all([flushItems(), flushShelf()])).every(Boolean),
    [flushItems, flushShelf],
  );
  const { leave, dialog } = useLeaving(drafts, board.flush, flushLibrary);
  const [docked, setDocked] = useState(true);
  // One overlay at a time. Opening one while another is up lets the first leave before the next arrives.
  const [overlay, setOverlay] = useState<'palette' | 'review' | 'settings' | 'item' | 'transfer' | null>(null);
  const [picked, setPicked] = useState<{ id: string; from: From | null } | null>(null);
  const [space, setSpace] = useState<{ detail: string } | null>(null);
  const [shower, setShower] = useState(0);
  const [section, setSection] = useState<Section>('Appearance');
  const closeOverlay = useCallback(() => setOverlay(null), []);
  const openSettings = useCallback((to: Section = 'Appearance') => {
    setSection(to);
    setOverlay('settings');
  }, []);
  const backToVault = useCallback(() => openSettings('Vault'), [openSettings]);
  const showTransfer = useCallback(() => setOverlay('transfer'), []);
  const transfers = useTransfers(showTransfer, backToVault);
  const togglePalette = useCallback(() => setOverlay(o => (o === 'palette' ? null : 'palette')), []);

  const openItem = useCallback((id: string, from: From | null) => {
    setPicked({ id, from });
    setOverlay('item');
  }, []);
  const showItem = useCallback((id: string, spot: Spot | null) => {
    stopAudio();
    setShown({ id, spot });
    setBeside(true);
  }, []);
  const openPlace = useCallback<Desk['open']>(({ id, ...spot }) => showItem(id, spot), [showItem]);
  const writer = useRef<Writer>(null);
  const desk = useMemo<Desk>(
    () => ({ items: library.items ?? [], open: openPlace, writer }),
    [library.items, openPlace],
  );
  const closePane = useCallback(() => setBeside(false), []);
  const item = library.items?.find(i => i.id === shown?.id) ?? null;
  const pickedItem = library.items?.find(i => i.id === picked?.id);

  const [today, setToday] = useState(false);
  const openReview = useCallback((straightToToday = false) => {
    setToday(straightToToday);
    setOverlay('review');
  }, []);
  const onReviewed = ({ reviewed, streak }: Reviews) => {
    if (!preferences.celebrate) return;
    setOverlay(null);
    setSpace({ detail: `${count(reviewed, 'card')} reviewed${streak > 1 ? `, ${streak} days in a row` : ''}` });
  };
  const onFinishTest = useCallback(() => {
    if (preferences.celebrate) setShower(n => n + 1);
  }, [preferences.celebrate]);

  const show = useCallback((view: View, inNewTab = false) => (inNewTab ? open(view) : go(view)), [go, open]);
  const openNote = useCallback((path: string, inNewTab = false) => show({ at: 'note', path }, inNewTab), [show]);
  /** From search, which is there for the keyboard, so the keyboard goes on into the note. */
  const openFound = (path: string, inNewTab: boolean) => {
    const front = tabs.tabs.find(tab => tab.id === tabs.active);
    const view = front && viewOf(front);
    if (!inNewTab && view?.at === 'note' && view.path === path) return writeIn(tabs.active);
    startOnceOpen(path);
    openNote(path, inNewTab);
  };
  const openBlock = useCallback((block: BlockPlace) => openOnce({ at: 'block', ...block }), [openOnce]);
  const createNote = async (title: string, inNewTab: boolean) => {
    const path = await store.createByName(title);
    if (path) openNote(path, inNewTab);
  };
  /** Deletes something and closes the tabs that show it. Undo opens the one in front again. */
  const remove = async (items: Item[]) => {
    const shows = (tab: Tab, gone: Item[]) => {
      const view = viewOf(tab);
      return 'path' in view && gone.some(item => within(view.path, item.path));
    };
    const front = tabs.tabs.find(tab => tab.id === tabs.active);
    const again = front && shows(front, items) ? viewOf(front) : null;
    const gone = (await store.remove(items, () => front && again && tabs.reopenOr(front.id, again))) ?? [];
    for (const tab of latestTabs.current) if (shows(tab, gone)) closeTab(tab.id);
  };
  const { closeAll, reopenAll } = tabs;
  /** Closes a tab the user asked to close. Quasar itself also closes pinned ones, when their note is gone. */
  const closeByHand = (id: number) => {
    if (latestTabs.current.some(tab => tab.id === id && tab.pinned))
      store.say('Pinned tabs stay open. Right-click it to unpin it.');
    else closeTab(id);
  };
  const setAtomic = (atomic: boolean) => {
    set({ atomic });
    // Turning it on should show something, even before the first note is in it.
    if (atomic && !vault.folders.includes(ATOMIC)) void store.createFolder('', ATOMIC);
  };
  const setAttachments = (attachments: boolean) => {
    set({ attachments });
    if (attachments && !vault.folders.includes(ATTACHMENTS)) void store.createFolder('', ATTACHMENTS);
  };

  const isSplit = tabs.beside !== null;
  const [share, setShare] = useState(() => {
    const saved = first.session.split?.share ?? HALF;
    return saved >= 30 && saved <= 70 ? saved : HALF;
  });
  const placeOf = (id: number | null) =>
    Math.max(
      0,
      tabs.tabs.findIndex(t => t.id === id),
    );
  useSession({
    // The trash isn't a place to start the day in, so it comes back as a dashboard. A block comes back as its note.
    tabs: tabs.tabs.map(tab => rememberedAs(viewOf(tab))),
    active: placeOf(tabs.active),
    closed,
    split: isSplit ? { left: tabs.tabs.filter(t => !t.side).length, beside: placeOf(tabs.beside), share } : null,
    ...groupingOf(tabs.tabs, tabs.groups),
  });

  const sidebar = useRef<TreeCommands>(null);
  const panes = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  // The tabs of the right pane start above it, wherever the panes end.
  useLayoutEffect(() => {
    const area = panes.current;
    if (!area || !isSplit) return;
    const size = new ResizeObserver(() => stage.current?.style.setProperty('--panes', `${area.clientWidth}px`));
    size.observe(area);
    return () => size.disconnect();
  }, [isSplit]);
  const [aim, setAim] = useState<Side | null>(null);
  const sideAt = (from: Side) => (x: number, y: number) => {
    const box = panes.current?.getBoundingClientRect();
    if (!box || x < box.left || x > box.right || y > box.bottom) return null;
    const side = x > box.left + (box.width * (isSplit ? share : HALF)) / 100 ? 1 : 0;
    const overTabs = y < box.top + TOOLBAR;
    return isSplit ? (side === from ? null : side) : overTabs ? null : side;
  };

  const front = tabs.tabs.find(tab => tab.id === tabs.active);
  /** A shortcut is changing what is in front, so the keyboard goes along. */
  const withKeyboard = useRef(false);
  const moving = (move: () => void) => () => {
    withKeyboard.current = true;
    move();
  };
  // Before the note's own effects, which look for this.
  // biome-ignore lint/correctness/useExhaustiveDependencies: these say that something else is in front.
  useLayoutEffect(() => {
    if (!withKeyboard.current) return;
    withKeyboard.current = false;
    const view = front && viewOf(front);
    if (view?.at === 'note') startOnceOpen(view.path);
  }, [front?.id, front?.i]);

  const onKey = (e: KeyboardEvent) => {
    withKeyboard.current = false;
    const keys = pressed(e);
    const action = actionFor(shortcuts, keys);
    const blocked = overlay !== null || document.querySelector('[aria-modal="true"]') !== null;
    // Letters alone are text while something is being written.
    if (isPlain(keys) && (e.repeat || isTyping(e))) return;
    // The celebration covers everything, so nothing should open behind it.
    if (space) return;
    const always: Partial<Record<Action, () => void>> = {
      // An import or export goes on while its dialog is gone, so nothing may replace it.
      search: () => overlay !== 'transfer' && togglePalette(),
      settings: () => overlay !== 'transfer' && (overlay === 'settings' ? closeOverlay() : openSettings()),
    };
    // A dialog inside a page, such as the one for emptying the trash, keeps the keys to itself.
    const alone: Partial<Record<Action, () => void>> = {
      review: () => openReview(),
      newNote: () => !e.repeat && sidebar.current?.newNote(),
      moveNote: () => sidebar.current?.move(),
      setStage: () => sidebar.current?.stage(),
      deleteNote: () => {
        if (e.repeat) return;
        const held = sidebar.current?.held() ?? [];
        const front = tabs.tabs.map(viewOf)[placeOf(tabs.active)];
        if (held.length) void remove(held);
        else if (front?.at === 'note' && vault.note(front.path)) void remove([{ path: front.path, isFolder: false }]);
      },
      sidebar: () => setDocked(d => !d),
      split: tabs.toggleSplit,
      back: moving(() => step(-1)),
      forward: moving(() => step(1)),
      newTab: () => open(),
      closeTab: moving(() => closeByHand(tabs.active)),
      reopenTab: moving(reopen),
      nextTab: moving(() => tabs.cycle(1)),
      previousTab: moving(() => tabs.cycle(-1)),
    };
    const fixed: Record<string, () => void> = {
      // Notes save themselves. This is for people whose fingers do it anyway.
      'Ctrl+S': () => void drafts.flush(),
    };
    if (!blocked && notice?.undo && !isTyping(e)) fixed['Ctrl+Z'] = undo;
    if (isTabNumber(keys) && !blocked) fixed[keys] = moving(() => pick(Number(keys.at(-1)) - 1));
    const act = (action && (always[action] ?? (blocked ? undefined : alone[action]))) ?? fixed[keys];
    if (!act) return;
    e.preventDefault();
    act();
  };
  const latestOnKey = useRef(onKey);
  latestOnKey.current = onKey;
  useEffect(() => {
    const listener = (e: KeyboardEvent) => latestOnKey.current(e);
    addEventListener('keydown', listener);
    return () => removeEventListener('keydown', listener);
  }, []);

  const current = tabs.tabs.find(t => t.id === tabs.active);
  if (!current) return null;
  const currentView = viewOf(current);
  const openTitle = currentView.at === 'note' ? (vault.note(currentView.path)?.title ?? null) : null;
  const toggleName = `${docked ? 'Hide' : 'Show'} sidebar`;
  const strip = (side: Side) => {
    const mine = tabs.tabs.filter(tab => tab.side === side);
    const focused = current.side === side;
    const front = focused ? tabs.active : (tabs.beside ?? tabs.active);
    return (
      <TabStrip
        vault={vault}
        label={isSplit ? `Open tabs on the ${side ? 'right' : 'left'}` : 'Open tabs'}
        tabs={mine}
        groups={tabs.groups.filter(group => mine.some(tab => tab.group === group.id))}
        active={front}
        focused={focused || !isSplit}
        onActivate={tabs.activate}
        onClose={closeByHand}
        onCloseAll={(ids, text) => {
          closeAll(ids);
          store.say(text, async () => reopenAll(ids, front));
        }}
        onNewIn={tabs.openIn}
        onNew={() => {
          tabs.activate(front);
          open();
        }}
        onArrange={tabs.arrange}
        sideAt={sideAt(side)}
        onAim={setAim}
        onDrop={tabs.moveTo}
        split={isSplit}
        onUnsplit={tabs.toggleSplit}
        onDelete={path => void remove([{ path, isFolder: false }])}
      />
    );
  };
  const widthOf = (side: Side) => `${isSplit ? (side ? 100 - share : share) : HALF}%`;
  return (
    <StageContext value={stageColorsOf(preferences)}>
      <ShortcutContext value={shortcuts}>
        <DeskContext value={desk}>
          <div className="window">
            <Sidebar
              store={store}
              view={viewOf(current)}
              preferences={preferences}
              docked={docked}
              due={reviews.due.length}
              hasUpdate={updates.found !== null}
              closed={closed}
              setClosed={setClosed}
              go={show}
              openNote={openNote}
              commands={sidebar}
              onNamed={() => writeIn(tabs.active)}
              onSearch={togglePalette}
              onReview={() => openReview()}
              onSettings={() => openSettings(updates.found ? 'About' : undefined)}
              onDock={() => setDocked(true)}
            />
            <div className="stage" ref={stage} style={{ '--share': share } as CSSProperties}>
              <header className="toolbar" data-split={isSplit || undefined}>
                <div className="toolbar-left">
                  <button
                    type="button"
                    className="tool"
                    aria-label={toggleName}
                    aria-pressed={docked}
                    title={withKeys(toggleName, shortcuts.sidebar)}
                    onClick={() => setDocked(!docked)}
                  >
                    <Icon name="sidebar" />
                  </button>
                  <button
                    type="button"
                    className="tool"
                    aria-label="Back"
                    title={withKeys('Back', shortcuts.back)}
                    disabled={current.pinned || current.i === 0}
                    onClick={() => step(-1)}
                  >
                    <Icon name="back" />
                  </button>
                  <button
                    type="button"
                    className="tool"
                    aria-label="Forward"
                    title={withKeys('Forward', shortcuts.forward)}
                    disabled={current.pinned || current.i === current.stack.length - 1}
                    onClick={() => step(1)}
                  >
                    <Icon name="forward" />
                  </button>
                  {strip(0)}
                </div>
                {isSplit && strip(1)}
                {item && (
                  <button
                    type="button"
                    className="tool"
                    aria-label="Reference"
                    aria-pressed={beside}
                    title={beside ? 'Hide reference' : 'Show reference'}
                    onClick={() => setBeside(!beside)}
                  >
                    <Icon name="book" />
                  </button>
                )}
              </header>
              <div className="split">
                <main className="panes" ref={panes} data-split={isSplit || undefined}>
                  {shower > 0 && <Meteors key={shower} onEnd={() => setShower(0)} />}
                  {/* Every tab stays mounted, so its scroll position survives switching. */}
                  {panesOf(tabs.tabs).map(tab => {
                    const view = viewOf(tab);
                    const focused = tab.id === tabs.active;
                    const active = focused || tab.id === tabs.beside;
                    return (
                      <div
                        key={tab.id}
                        id={`pane-${tab.id}`}
                        role="tabpanel"
                        className="pane"
                        data-active={active}
                        data-side={isSplit ? tab.side : undefined}
                        inert={!active}
                        // Links and passages go to the pane that was used last.
                        onPointerDownCapture={() => tabs.activate(tab.id)}
                        onFocusCapture={() => tabs.activate(tab.id)}
                      >
                        {/* Keyed by place in the history, so renaming the open note doesn't reload it. */}
                        {view.at === 'block' ? (
                          <BlockTab
                            key={`${tab.i}-block`}
                            store={store}
                            place={view}
                            active={active}
                            onPlace={place => tabs.replace(tab.id, { at: 'block', ...place })}
                            onClose={() => closeTab(tab.id)}
                          />
                        ) : (
                          <div className="content" key={`${tab.i}-${view.at}`}>
                            {view.at === 'note' && (
                              <NoteView
                                store={store}
                                path={view.path}
                                active={active}
                                focused={focused}
                                backlinks={preferences.backlinks}
                                due={reviews.due}
                                openNote={openNote}
                                openBlock={openBlock}
                                onFinishTest={onFinishTest}
                                onClose={() => closeTab(tab.id)}
                              />
                            )}
                            {view.at === 'library' && (
                              <LibraryView
                                library={library}
                                bookshelf={bookshelf}
                                revision={vault.revision}
                                say={store.say}
                                active={active}
                                dark={theme === 'dark'}
                                tab={tab.id}
                                preferences={preferences}
                                set={set}
                                onOpen={openItem}
                                onShow={i => showItem(i.id, null)}
                              />
                            )}
                            {view.at === 'trash' && <Trash store={store} active={active} />}
                            {view.at === 'home' && (
                              <Dashboard
                                vault={vault}
                                reviews={reviews}
                                board={board}
                                places={places}
                                active={active}
                                preferences={preferences}
                                set={set}
                                openNote={openNote}
                                onReview={() => openReview(true)}
                                onAvatar={() => openSettings('Profile')}
                              />
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {isSplit && <PaneDivider share={share} area={panes} onShare={setShare} />}
                  {aim !== null && (
                    <div
                      className="drop"
                      style={{ width: widthOf(aim), left: aim ? widthOf(0) : 0 }}
                      aria-hidden="true"
                    />
                  )}
                </main>
                {/* Removing the open item closes the pane with it. */}
                <ReferencePane
                  open={beside && item !== null}
                  item={item}
                  spot={shown?.spot ?? null}
                  library={library}
                  store={store}
                  note={openTitle}
                  writer={writer}
                  marker={preferences.marker}
                  onMarker={marker => set({ marker })}
                  openNote={openNote}
                  onClose={closePane}
                />
              </div>
            </div>
            {dialog}
            <Toast notice={notice} docked={docked} onUndo={undo} onDismiss={store.dismiss} />
            <AnimatePresence mode="wait">
              {overlay === 'palette' && (
                <Palette key="palette" vault={vault} onClose={closeOverlay} onOpen={openFound} onCreate={createNote} />
              )}
              {overlay === 'review' && (
                <Review
                  key="review"
                  vault={vault}
                  reviews={reviews}
                  schedule={schedule}
                  today={today}
                  sync={store.sync}
                  onClose={closeOverlay}
                  onSource={path => {
                    closeOverlay();
                    openNote(path);
                  }}
                  onFinish={onReviewed}
                />
              )}
              {overlay === 'item' && pickedItem && (
                <ItemDialog
                  key={pickedItem.id}
                  item={pickedItem}
                  from={picked?.from ?? null}
                  library={library}
                  onClose={closeOverlay}
                  onShow={i => showItem(i.id, null)}
                  onNote={(path, inNewTab) => {
                    closeOverlay();
                    openNote(path, inNewTab);
                  }}
                />
              )}
              {overlay === 'settings' && (
                <Settings
                  key="settings"
                  values={preferences}
                  set={set}
                  theme={theme}
                  vault={vault}
                  home={home}
                  section={section}
                  onSection={setSection}
                  onAtomic={setAtomic}
                  onAttachments={setAttachments}
                  onPreview={() => setSpace({ detail: 'This plays when you finish the day’s cards.' })}
                  onSwitchVault={() => void leave(onSwitchVault)}
                  transfers={transfers}
                  updates={updates}
                  onInstall={() => void leave(updates.install)}
                  onClose={closeOverlay}
                />
              )}
              {overlay === 'transfer' && (
                <Transfer
                  key="transfer"
                  transfers={transfers}
                  vault={vault}
                  store={store}
                  home={home}
                  hidden={hiddenFolders(preferences)}
                  flush={() => Promise.all([board.flush(), flushLibrary()])}
                  reload={async () => {
                    await Promise.all([board.load(), bookshelf.load()]);
                  }}
                  onBack={backToVault}
                  onClose={closeOverlay}
                />
              )}
            </AnimatePresence>
            <AnimatePresence>
              {space && <ReviewDone title="Done for today" detail={space.detail} onClose={() => setSpace(null)} />}
            </AnimatePresence>
          </div>
        </DeskContext>
      </ShortcutContext>
    </StageContext>
  );
}

/** In an order of their own: moving a tab in its strip would otherwise reload the blocks and videos in its pane. */
const panesOf = (tabs: Tab[]) => tabs.toSorted((a, b) => a.side - b.side || a.id - b.id);

/** Remembers open tabs and closed folders for the next launch. */
function useSession(now: Session) {
  const session = JSON.stringify(now);
  useEffect(() => {
    const timer = setTimeout(() => {
      // Losing this is harmless, and Rust logs why it failed.
      saveSession(JSON.parse(session)).catch(() => {});
    }, SAVE_SESSION_AFTER_MS);
    return () => clearTimeout(timer);
  }, [session]);
}
