import { motion } from 'motion/react';
import { type Ref, use, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { ShortcutContext, withKeys, written } from '../../app/shortcuts';
import type { View } from '../../app/useTabs';
import type { Preferences } from '../../ipc';
import { Avatar } from '../../ui/Avatar';
import { opener } from '../../ui/hooks';
import { Icon } from '../../ui/Icon';
import { spring } from '../../ui/motion';
import { hiddenFolders } from '../vault/model';
import { Tree, type TreeCommands, type TreeProps } from './Tree';

const WIDTH = 248;
const OPENS_AFTER_MS = 110;
const CLOSES_AFTER_MS = 260;

interface Props extends Omit<TreeProps, 'hidden' | 'current' | 'onBusy' | 'commands'> {
  commands: Ref<TreeCommands>;
  view: View;
  preferences: Preferences;
  docked: boolean;
  /** Cards to review today. */
  due: number;
  go: (view: View, inNewTab: boolean) => void;
  /** There is a newer version of Quasar. */
  hasUpdate: boolean;
  onSearch: () => void;
  onReview: () => void;
  onSettings: () => void;
  onDock: () => void;
}

/** Docked beside the notes, or hidden and floating in when the pointer touches the edge. */
export function Sidebar({
  view,
  preferences,
  docked,
  due,
  hasUpdate,
  go,
  onSearch,
  onReview,
  onSettings,
  onDock,
  commands,
  ...tree
}: Props) {
  const keys = use(ShortcutContext);
  const [peek, setPeek] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const busy = useRef(false);
  const open = docked || peek;
  const treeCommands = useRef<TreeCommands>(null);
  useImperativeHandle(commands, () => ({
    newNote: () => {
      // The name is typed in the sidebar, if the note shows there.
      clearTimeout(timer.current);
      if (!docked && preferences.atomic) setPeek(true);
      treeCommands.current?.newNote();
    },
    move: () => treeCommands.current?.move(),
    stage: () => treeCommands.current?.stage(),
    held: () => treeCommands.current?.held() ?? [],
  }));
  // Keep the last look while sliding away, so the panel doesn't change shape on its way out.
  const look = useRef<'docked' | 'floating'>('docked');
  if (open) look.current = docked ? 'docked' : 'floating';

  const later = useCallback((act: () => void, ms: number) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(act, ms);
  }, []);
  const leave = useCallback(
    () =>
      later(() => {
        if (!busy.current && !panel.current?.querySelector(':focus-visible')) setPeek(false);
      }, CLOSES_AFTER_MS),
    [later],
  );
  const onBusy = useCallback(
    (is: boolean) => {
      busy.current = is;
      if (!is && !panel.current?.matches(':hover')) leave();
    },
    [leave],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: docking or undocking ends the peek.
  useEffect(() => {
    clearTimeout(timer.current);
    setPeek(false);
  }, [docked]);
  useEffect(() => {
    if (!preferences.hover) setPeek(false);
  }, [preferences.hover]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const trash = tree.store.vault.trash;
  return (
    <>
      <motion.div className="dock-space" initial={false} animate={{ width: docked ? WIDTH : 0 }} transition={spring} />
      {!docked && preferences.hover && (
        <div
          className="edge"
          data-peek={peek}
          onPointerEnter={e => {
            if (e.pointerType === 'mouse') later(() => setPeek(true), OPENS_AFTER_MS);
          }}
          onPointerLeave={() => (peek ? leave() : clearTimeout(timer.current))}
        />
      )}
      <motion.nav
        ref={panel}
        className={`sidebar ${look.current}`}
        aria-label="Vault"
        inert={!open}
        initial={false}
        animate={{ x: open ? 0 : -(WIDTH + 24) }}
        transition={spring}
        onPointerEnter={() => clearTimeout(timer.current)}
        onPointerLeave={() => !docked && leave()}
        onBlur={e => {
          if (!docked && !e.currentTarget.contains(e.relatedTarget) && !e.currentTarget.matches(':hover')) leave();
        }}
        onKeyDown={e => {
          if (e.key === 'Escape' && !docked) setPeek(false);
        }}
      >
        <div className="sidebar-inner" data-scroller>
          <div className="top">
            <button type="button" className="searchbox" data-search onClick={onSearch}>
              <Icon name="search" />
              <span>Search</span>
              <kbd>{written(keys.search)}</kbd>
            </button>
            {!docked && look.current === 'floating' && (
              <button
                type="button"
                className="tool"
                aria-label="Keep sidebar open"
                title={withKeys('Keep open', keys.sidebar)}
                onClick={onDock}
              >
                <Icon name="sidebar" />
              </button>
            )}
          </div>
          <button
            type="button"
            className="row"
            aria-current={view.at === 'home' ? 'page' : undefined}
            {...opener(inNewTab => go({ at: 'home' }, inNewTab))}
          >
            <Icon name="home" />
            <span>Dashboard</span>
          </button>
          <button type="button" className="row" title={withKeys('Review', keys.review)} onClick={onReview}>
            <Icon name="cards" />
            <span>Review</span>
            {due > 0 && (
              <b className="count" aria-label={`${due} due`} role="img">
                {due.toLocaleString('en')}
              </b>
            )}
          </button>
          <button
            type="button"
            className="row"
            aria-current={view.at === 'library' ? 'page' : undefined}
            {...opener(inNewTab => go({ at: 'library' }, inNewTab))}
          >
            <Icon name="library" />
            <span>Library</span>
          </button>
          <Tree
            {...tree}
            commands={treeCommands}
            hidden={hiddenFolders(preferences)}
            current={view.at === 'note' ? view.path : null}
            onBusy={onBusy}
          />
        </div>
        <button
          type="button"
          className="row trash-row"
          aria-current={view.at === 'trash' ? 'page' : undefined}
          {...opener(inNewTab => go({ at: 'trash' }, inNewTab))}
        >
          <Icon name="trash" />
          <span>Trash</span>
          {trash > 0 && <small>{trash}</small>}
        </button>
        <button type="button" className="me" onClick={onSettings} title={withKeys('Settings', keys.settings)}>
          {preferences.showAvatar && (
            <Avatar id={preferences.avatar} photo={preferences.photo} light={preferences.avatarLight} size={30} />
          )}
          <span>{preferences.name || 'Settings'}</span>
          {hasUpdate && <i className="news-dot" role="img" aria-label="Update available" />}
          <Icon name="gear" />
        </button>
      </motion.nav>
    </>
  );
}
