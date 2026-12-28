import { AnimatePresence, Reorder } from 'motion/react';
import { type ReactNode, use, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { stem, type Vault } from '../features/vault/model';
import { NoteIcon } from '../features/vault/stages';
import { Icon } from '../ui/Icon';
import { Menu, type MenuEntry } from '../ui/Menu';
import { spring } from '../ui/motion';
import { ShortcutContext, withKeys, written } from './shortcuts';
import { type Side, type Tab, type View, viewOf } from './useTabs';

function describe(vault: Vault, view: View): { title: string; icon: ReactNode } {
  if (view.at === 'home') return { title: 'Dashboard', icon: <Icon name="home" /> };
  if (view.at === 'library') return { title: 'Library', icon: <Icon name="library" /> };
  if (view.at === 'trash') return { title: 'Trash', icon: <Icon name="trash" /> };
  if (view.at === 'block') return { title: view.title || 'Untitled block', icon: <Icon name="grid" /> };
  const note = vault.note(view.path);
  return { title: note?.title ?? stem(view.path), icon: <NoteIcon note={note} /> };
}

/** The tabs of one pane. Dragging one down into the window puts it in the left or right half. */
export function TabStrip({
  vault,
  label,
  tabs,
  active,
  focused,
  onActivate,
  onClose,
  onNew,
  onReorder,
  sideAt,
  onAim,
  onDrop,
  split,
  onUnsplit,
  onDelete,
}: {
  vault: Vault;
  label: string;
  tabs: Tab[];
  /** The one in front in this pane. */
  active: number;
  /** True for the pane in use. */
  focused: boolean;
  onActivate: (id: number) => void;
  onClose: (id: number) => void;
  onNew: () => void;
  onReorder: (tabs: Tab[]) => void;
  /** Where a tab would go if it were let go at this place. Nothing if it would stay. */
  sideAt: (x: number, y: number) => Side | null;
  onAim: (side: Side | null) => void;
  onDrop: (id: number, side: Side) => void;
  /** True while there are two panes. */
  split: boolean;
  onUnsplit: () => void;
  onDelete: (path: string) => void;
}) {
  const keys = use(ShortcutContext);
  const strip = useRef<HTMLDivElement>(null);
  const [lifted, setLifted] = useState<{ id: number; x: number; y: number; side: Side } | null>(null);
  const cancelled = useRef(false);
  const aim = (id: number, x: number, y: number) => {
    const side = cancelled.current ? null : sideAt(x, y);
    setLifted(side === null ? null : { id, x, y, side });
    onAim(side);
  };
  // Escape lets go of a tab without moving it to the other side.
  useEffect(() => {
    if (!lifted) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      cancelled.current = true;
      setLifted(null);
      onAim(null);
    };
    addEventListener('keydown', onKey, { capture: true });
    return () => removeEventListener('keydown', onKey, { capture: true });
  }, [lifted, onAim]);
  const ghost = tabs.find(tab => tab.id === lifted?.id);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a closed or opened tab can push the active one out of view.
  useEffect(() => {
    strip.current?.querySelector(`[data-tab="${active}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active, tabs.length]);

  const [menu, setMenu] = useState<{ id: number; x: number; y: number } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const asked = tabs.find(tab => tab.id === menu?.id);
  const entriesFor = (tab: Tab): MenuEntry[] => {
    const view = viewOf(tab);
    // A shortcut is only shown where it does the same: it acts on the tab in front.
    const inFront = tab.id === active && focused;
    const keysOf = (action: 'closeTab' | 'deleteNote') =>
      inFront && keys[action] ? { keys: written(keys[action]) } : {};
    const others = tabs.filter(other => other.id !== tab.id);
    return [
      ...(split
        ? [
            { name: tab.side ? 'Move to the left' : 'Move to the right', act: () => onDrop(tab.id, tab.side ? 0 : 1) },
            { name: 'Close split view', act: onUnsplit },
          ]
        : [{ name: 'Open in split view', act: () => onDrop(tab.id, 1) }]),
      { line: 'split' },
      { name: 'Close tab', ...keysOf('closeTab'), act: () => onClose(tab.id) },
      ...(others.length
        ? [
            {
              name: 'Close other tabs',
              act: () => {
                onActivate(tab.id);
                for (const other of others) onClose(other.id);
              },
            },
          ]
        : []),
      ...(view.at === 'note' && vault.note(view.path)
        ? [
            { line: 'close' },
            { name: 'Delete note', ...keysOf('deleteNote'), bad: true, act: () => onDelete(view.path) },
          ]
        : []),
    ];
  };

  const move = (from: number, by: number) => {
    const next = tabs[(from + by + tabs.length) % tabs.length];
    if (!next) return;
    onActivate(next.id);
    strip.current?.querySelector<HTMLElement>(`[data-tab="${next.id}"] [role=tab]`)?.focus();
  };
  return (
    <div className="tabs" data-focused={focused}>
      <Reorder.Group
        ref={strip}
        as="div"
        axis="x"
        values={tabs}
        onReorder={onReorder}
        className="tablist"
        role="tablist"
        aria-label={label}
        layoutScroll
        onWheel={e => {
          if (!e.deltaX) e.currentTarget.scrollLeft += e.deltaY;
        }}
      >
        <AnimatePresence initial={false} mode="popLayout">
          {tabs.map((tab, i) => {
            const { title, icon } = describe(vault, viewOf(tab));
            return (
              <Reorder.Item
                key={tab.id}
                value={tab}
                as="div"
                className="tab"
                role="presentation"
                // Only the button inside is a stop for Tab. Motion would add one for this.
                tabIndex={undefined}
                data-tab={tab.id}
                data-active={tab.id === active || undefined}
                data-lifted={tab.id === lifted?.id || undefined}
                initial={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.9, transition: { duration: 0.1 } }}
                transition={spring}
                dragMomentum={false}
                dragElastic={0.08}
                onDragStart={() => {
                  cancelled.current = false;
                  // A video or block under the pointer would keep the movement to itself.
                  document.documentElement.dataset.dragging = '';
                }}
                onDrag={(_, { point }) => aim(tab.id, point.x - scrollX, point.y - scrollY)}
                onDragEnd={() => {
                  delete document.documentElement.dataset.dragging;
                  setLifted(null);
                  onAim(null);
                  if (lifted) onDrop(tab.id, lifted.side);
                }}
                onPointerDown={e => {
                  if (e.button === 0 && !(e.target as Element).closest('.tab-close')) onActivate(tab.id);
                }}
                onMouseDown={e => {
                  if (e.button === 1) e.preventDefault();
                }}
                onAuxClick={e => {
                  if (e.button === 1) onClose(tab.id);
                }}
                onContextMenu={e => {
                  e.preventDefault();
                  const box = e.currentTarget.getBoundingClientRect();
                  // The menu key reports no position.
                  setMenu({ id: tab.id, x: e.clientX || box.x + 12, y: e.clientY || box.bottom });
                }}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab.id === active}
                  aria-controls={`pane-${tab.id}`}
                  aria-keyshortcuts="Delete"
                  aria-haspopup="menu"
                  tabIndex={tab.id === active ? 0 : -1}
                  title={title}
                  onClick={() => onActivate(tab.id)}
                  onKeyDown={e => {
                    const act = {
                      ArrowRight: () => move(i, 1),
                      ArrowLeft: () => move(i, -1),
                      Delete: () => onClose(tab.id),
                    }[e.key];
                    if (!act) return;
                    e.preventDefault();
                    act();
                  }}
                >
                  {icon}
                  <span>{title}</span>
                </button>
                <button
                  type="button"
                  className="tab-close"
                  tabIndex={-1}
                  // A list of tabs may only hold tabs. With the keyboard, Delete closes one.
                  aria-hidden="true"
                  title={`Close ${title}`}
                  onClick={() => onClose(tab.id)}
                >
                  <Icon name="close" />
                </button>
              </Reorder.Item>
            );
          })}
        </AnimatePresence>
      </Reorder.Group>
      <button
        type="button"
        className="tool"
        aria-label="New tab"
        title={withKeys('New tab', keys.newTab)}
        onClick={onNew}
      >
        <Icon name="plus" />
      </button>
      <AnimatePresence>
        {menu && asked && (
          <Menu
            key={`${menu.id} ${menu.x} ${menu.y}`}
            at={menu}
            label={`Actions for ${describe(vault, viewOf(asked)).title}`}
            items={entriesFor(asked)}
            onClose={closeMenu}
          />
        )}
      </AnimatePresence>
      {lifted &&
        ghost &&
        createPortal(
          <div className="ghost-tab" style={{ left: lifted.x, top: lifted.y }} aria-hidden="true">
            {describe(vault, viewOf(ghost)).icon}
            {describe(vault, viewOf(ghost)).title}
          </div>,
          document.body,
        )}
    </div>
  );
}
