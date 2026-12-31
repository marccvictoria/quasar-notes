import {
  AnimatePresence,
  animate,
  type MotionStyle,
  type MotionValue,
  motion,
  useMotionValue,
  useReducedMotion,
} from 'motion/react';
import {
  type KeyboardEvent as KeyPress,
  type PointerEvent as Press,
  type ReactNode,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { stem, type Vault } from '../features/vault/model';
import { NoteIcon } from '../features/vault/stages';
import type { GroupColor } from '../ipc';
import { count } from '../lib/words';
import { Icon } from '../ui/Icon';
import { Menu, type MenuEntry } from '../ui/Menu';
import { spring } from '../ui/motion';
import { GroupEditor } from './GroupEditor';
import { ShortcutContext, withKeys, written } from './shortcuts';
import {
  editGroup,
  type Group,
  gather,
  groupOf,
  groupsOf,
  type Id,
  isGroup,
  isPinned,
  join,
  leave,
  type Node,
  nodeOf,
  PINS,
  type Place,
  pin,
  placeOf,
  placesFor,
  put,
  type Strip,
  samePlace,
  shift,
  shownIn,
  shownTabs,
  stripOf,
  tabsOf,
  tidy,
  ungroup,
  unpin,
  without,
} from './strip';
import { newGroupId, type Side, type Tab, type TabGroup, type View, viewOf } from './useTabs';

/** Between two tabs, as in the stylesheet. */
const GAP = 4;
/** Further than this, a press is a drag. */
const SLIP_PX = 5;
/** How long a tab is held over another before they are offered a group. */
const HOLD_MS = 420;

export const nameOf = (group: TabGroup) => group.name.trim() || 'Unnamed group';

function describe(vault: Vault, view: View): { title: string; icon: ReactNode } {
  if (view.at === 'home') return { title: 'Dashboard', icon: <Icon name="home" /> };
  if (view.at === 'library') return { title: 'Library', icon: <Icon name="library" /> };
  if (view.at === 'trash') return { title: 'Trash', icon: <Icon name="trash" /> };
  if (view.at === 'block') return { title: view.title || 'Untitled block', icon: <Icon name="grid" /> };
  const note = vault.note(view.path);
  return { title: note?.title ?? stem(view.path), icon: <NoteIcon note={note} /> };
}

interface Drag {
  ids: Id[];
  /** Where the first of them is, from the left of the toolbar. */
  left: number;
}

/**
 * The tabs of one pane: pinned ones, loose ones and groups. Dragging one down into the window puts
 * it in the left or right half.
 */
export function TabStrip({
  vault,
  label,
  tabs,
  groups,
  active,
  focused,
  onActivate,
  onClose,
  onCloseAll,
  onNew,
  onNewIn,
  onArrange,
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
  groups: TabGroup[];
  /** The one in front in this pane. */
  active: number;
  /** True for the pane in use. */
  focused: boolean;
  onActivate: (id: number) => void;
  onClose: (id: number) => void;
  /** Closes several, with a message that offers to take it back. */
  onCloseAll: (ids: number[], text: string) => void;
  onNew: () => void;
  onNewIn: (group: string) => void;
  onArrange: (strip: Strip) => void;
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
  const settle = useReducedMotion() ? { duration: 0 } : spring;
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  /** How the strip looks during a drag. The tabs themselves only change when it ends. */
  const [draft, setDraft] = useState<Strip | null>(null);
  const strip = draft ?? stripOf(tabs, groups, active);
  const latest = useRef(strip);
  latest.current = strip;

  const offsets = useRef(new Map<string, MotionValue<number>>());
  const lefts = useRef(new Map<string, number>());
  const drag = useRef<Drag | null>(null);
  const wasDragged = useRef(false);
  const letGo = useRef<(() => void) | null>(null);
  const [held, setHeld] = useState<Id[]>([]);
  /** The tab that would share a new group with the one in the hand. */
  const [partner, setPartner] = useState<number | null>(null);
  const [lifted, setLifted] = useState<{ id: number; x: number; y: number } | null>(null);
  const [picks, setPicked] = useState<number[]>([]);
  const [menu, setMenu] = useState<{ ids: number[]; x: number; y: number } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const closeEditor = useCallback(() => setEditing(null), []);

  const el = useCallback((id: Id) => root.current?.querySelector<HTMLElement>(`[data-item="${id}"]`) ?? null, []);
  /** Keeps what is dragged below the pointer, wherever it stands in the strip by now. */
  const hold = useCallback(() => {
    const now = drag.current;
    const first = now?.ids[0] === undefined ? null : el(now.ids[0]);
    if (!now || !first) return;
    for (const id of now.ids) offsets.current.get(String(id))?.set(now.left - first.offsetLeft);
  }, [el]);

  // What changed its place slides there from where it can be seen now, even in the middle of a slide.
  useLayoutEffect(() => {
    const now = new Map<string, number>();
    for (const item of root.current?.querySelectorAll<HTMLElement>('[data-item]') ?? []) {
      const id = item.dataset.item ?? '';
      const before = lefts.current.get(id);
      const x = offsets.current.get(id);
      now.set(id, item.offsetLeft);
      if (before === undefined || before === item.offsetLeft || !x) continue;
      if (drag.current?.ids.some(other => String(other) === id)) continue;
      x.set(before + x.get() - item.offsetLeft);
      animate(x, 0, settle);
    }
    lefts.current = now;
    hold();
  });
  useEffect(() => {
    const measure = () => {
      for (const id of lefts.current.keys()) lefts.current.set(id, el(id)?.offsetLeft ?? 0);
    };
    addEventListener('resize', measure);
    return () => removeEventListener('resize', measure);
  }, [el]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a closed or opened tab can push the active one out of view.
  useEffect(() => {
    if (!drag.current)
      list.current?.querySelector(`[data-item="${active}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active, tabs.length]);
  useEffect(() => () => letGo.current?.(), []);

  const group = (ids: number[], from = latest.current) => {
    const id = newGroupId();
    onArrange(gather(from, ids, id));
    setPicked([]);
    setEditing(id);
  };

  /** Follows the pointer until it is let go. Escape puts everything back. */
  const start = (e: Press, id: Id) => {
    letGo.current?.();
    wasDragged.current = false;
    const node = nodeOf(latest.current, id);
    const item = el(id);
    if (e.button || !node || !item) return;
    const pinned = isPinned(latest.current, id);
    const box = pinned ? item.parentElement : list.current;
    if (!box) return;
    const ids = isGroup(node) ? [id, ...shownIn(latest.current, node).map(t => t.id)] : [id];
    const tail = el(ids.at(-1) ?? id) ?? item;
    const width = tail.offsetLeft + tail.offsetWidth - item.offsetLeft;
    const from = {
      x: e.clientX,
      y: e.clientY,
      left: item.offsetLeft + (offsets.current.get(String(id))?.get() ?? 0),
      scroll: box.scrollLeft,
    };
    let [px, py] = [from.x, from.y];
    let now = latest.current;
    let side: Side | null = null;
    let offered: number | null = null;
    let still = { x: from.x, timer: 0 };
    let frame = 0;

    const offer = (next: number | null) => {
      offered = next;
      setPartner(next);
    };
    const follow = () => {
      const hand = drag.current;
      if (!hand) return;
      const most = Math.max(box.offsetLeft, box.offsetLeft + box.scrollWidth - width);
      const want = from.left + px - from.x + box.scrollLeft - from.scroll;
      // Past an end it follows less, to show that there is nothing further on.
      const past = Math.min(0, want - box.offsetLeft) || Math.max(0, want - most);
      hand.left = want - past * 0.85;
      hold();
      side = isGroup(node) ? null : sideAt(px, py);
      onAim(side);
      setLifted(side === null || isGroup(node) ? null : { id: node.id, x: px, y: py });
      const bare = without(now, [id]);
      const at = placeOf(now, id);
      const spots = lay(bare, node, pinned, box.offsetLeft, other => el(other)?.offsetWidth ?? 0);
      const here = spots.find(spot => samePlace(spot.place, at));
      // By where the pointer wants it, so the last tab of a strip can still leave a group.
      // It takes a little more to leave a place than to stay, or tabs would flicker between two.
      const far = (spot: Spot) => Math.abs(want - spot.left - spot.lean) - (spot === here ? 10 : 0);
      const best = spots.toSorted((a, b) => far(a) - far(b))[0];
      if (best && best !== here) {
        offer(null);
        now = put(bare, node, best.place);
        setDraft(now);
        return;
      }
      if (isGroup(node) || pinned || !here || at?.in !== null) return;
      const by = hand.left - here.left;
      const beside = bare.rest[by < 0 ? at.at - 1 : at.at];
      const next = side === null && Math.abs(by) > width * 0.14 && beside && !isGroup(beside) ? beside.id : null;
      if (offered !== null && offered !== next) offer(null);
      if (still.timer && Math.abs(px - still.x) <= 6 && next !== null) return;
      clearTimeout(still.timer);
      still = { x: px, timer: next === null ? 0 : window.setTimeout(() => offer(next), HOLD_MS) };
    };
    /** Near an end of a strip that is too long, it scrolls. */
    const roll = () => {
      const { left, right } = box.getBoundingClientRect();
      const by = Math.min(0, px - left - 36) || Math.max(0, px - right + 36);
      if (by && side === null && box.scrollWidth > box.clientWidth) {
        const before = box.scrollLeft;
        box.scrollLeft += Math.max(-12, Math.min(12, by / 3));
        if (box.scrollLeft !== before) follow();
      }
      frame = requestAnimationFrame(roll);
    };
    const onMove = (m: PointerEvent) => {
      [px, py] = [m.clientX, m.clientY];
      if (!drag.current) {
        if (Math.hypot(px - from.x, py - from.y) < SLIP_PX) return;
        wasDragged.current = true;
        drag.current = { ids, left: from.left };
        for (const each of ids) offsets.current.get(String(each))?.stop();
        // A video or block under the pointer would keep the movement to itself.
        document.documentElement.dataset.dragging = '';
        setHeld(ids);
        setPicked([]);
        frame = requestAnimationFrame(roll);
      }
      follow();
    };
    const stop = (keep: boolean) => {
      letGo.current = null;
      removeEventListener('pointermove', onMove);
      removeEventListener('pointerup', onUp);
      removeEventListener('pointercancel', cancel);
      removeEventListener('keydown', onKey, true);
      cancelAnimationFrame(frame);
      clearTimeout(still.timer);
      if (!drag.current) return;
      drag.current = null;
      delete document.documentElement.dataset.dragging;
      for (const each of ids) {
        const x = offsets.current.get(String(each));
        if (x) animate(x, 0, settle);
      }
      setHeld([]);
      setPartner(null);
      setLifted(null);
      setDraft(null);
      onAim(null);
      if (!keep) return;
      if (side !== null && !isGroup(node)) onDrop(node.id, side);
      else if (offered !== null && !isGroup(node)) group([node.id, offered], now);
      else onArrange(tidy(now));
    };
    const onUp = () => stop(true);
    const cancel = () => stop(false);
    const onKey = (k: KeyboardEvent) => {
      if (k.key !== 'Escape' || !drag.current) return;
      k.stopPropagation();
      cancel();
    };
    addEventListener('pointermove', onMove);
    addEventListener('pointerup', onUp);
    addEventListener('pointercancel', cancel);
    addEventListener('keydown', onKey, true);
    letGo.current = cancel;
  };

  // Without those that were closed in the meantime.
  const picked = picks.filter(id => tabs.some(tab => tab.id === id));
  const press = (e: Press, id: number) => {
    if (e.button || (e.target as Element).closest('.tab-close')) return;
    if (e.ctrlKey || e.metaKey) {
      const before = picked.length ? picked : [active];
      const others = before.filter(other => other !== id);
      return setPicked(others.length === before.length ? [...before, id] : others);
    }
    if (e.shiftKey) {
      const all = shownTabs(strip).map(t => t.id);
      const [a = 0, b = 0] = [all.indexOf(active), all.indexOf(id)].toSorted((m, n) => m - n);
      return setPicked(all.slice(a, b + 1));
    }
    setPicked([]);
    onActivate(id);
    start(e, id);
  };

  const focusOn = (id: Id) => requestAnimationFrame(() => el(id)?.querySelector('button')?.focus());
  /** Ctrl+Shift with an arrow moves what has the focus. */
  const nudge = (e: KeyPress, id: Id) => {
    const by = ({ ArrowLeft: -1, ArrowRight: 1 } as const)[e.key as 'ArrowLeft'];
    if (!by || !e.shiftKey || !(e.ctrlKey || e.metaKey)) return false;
    e.preventDefault();
    onArrange(shift(strip, id, by));
    focusOn(id);
    return true;
  };
  const onTabKey = (e: KeyPress, id: number) => {
    if (nudge(e, id)) return;
    const all = shownTabs(strip);
    const go = (by: number) => {
      const next = all[(all.findIndex(t => t.id === id) + by + all.length) % all.length];
      if (!next) return;
      onActivate(next.id);
      focusOn(next.id);
    };
    const act = { ArrowRight: () => go(1), ArrowLeft: () => go(-1), Delete: () => onClose(id) }[e.key];
    if (!act) return;
    e.preventDefault();
    act();
  };

  const entriesFor = (ids: number[]): MenuEntry[] => {
    const [first] = ids;
    const tab = ids.length === 1 ? tabs.find(t => t.id === first) : undefined;
    const view = tab && viewOf(tab);
    const some = tab ? 'tab' : `${ids.length} tabs`;
    // A shortcut is only shown where it does the same: it acts on the tab in front.
    const inFront = tab?.id === active && focused;
    const keysOf = (action: 'closeTab' | 'deleteNote') =>
      inFront && keys[action] ? { keys: written(keys[action]) } : {};
    const loose = ids.filter(id => !isPinned(strip, id));
    const others = tabs.filter(other => !other.pinned && !ids.includes(other.id)).map(other => other.id);
    const elsewhere = groupsOf(strip).filter(g => !ids.every(id => g.tabs.some(t => t.id === id)));
    const change = (next: Strip) => {
      onArrange(next);
      setPicked([]);
    };
    const shut = (gone: number[], extra = '') => onCloseAll(gone, `Closed ${count(gone.length, 'tab')}${extra}`);
    return [
      ...(tab
        ? [
            ...(split
              ? [
                  {
                    name: tab.side ? 'Move to the left' : 'Move to the right',
                    act: () => onDrop(tab.id, tab.side ? 0 : 1),
                  },
                  { name: 'Close split view', act: onUnsplit },
                ]
              : [{ name: 'Open in split view', act: () => onDrop(tab.id, 1) }]),
            { line: 'split' },
          ]
        : []),
      loose.length
        ? { name: `Pin ${some}`, act: () => change(pin(strip, ids)) }
        : { name: `Unpin ${some}`, act: () => change(unpin(strip, ids)) },
      { name: tab ? 'New group with this tab' : `Group ${some}`, act: () => group(ids) },
      ...(ids.some(id => groupOf(strip, id))
        ? [{ name: 'Take out of group', act: () => change(leave(strip, ids)) }]
        : []),
      ...(elsewhere.length
        ? [
            { line: 'groups' },
            { head: 'Move to group' },
            ...elsewhere.map(g => ({ id: g.id, name: nameOf(g), act: () => change(join(strip, ids, g.id)) })),
          ]
        : []),
      ...(loose.length || others.length ? [{ line: 'close' }] : []),
      ...(loose.length
        ? [
            {
              name: tab ? 'Close tab' : `Close ${count(loose.length, 'tab')}`,
              ...keysOf('closeTab'),
              act: () => (tab ? onClose(tab.id) : shut(loose)),
            },
          ]
        : []),
      ...(others.length
        ? [
            {
              name: 'Close other tabs',
              act: () => {
                if (first !== undefined && !ids.includes(active)) onActivate(first);
                shut(others, tabs.some(t => t.pinned && !ids.includes(t.id)) ? '. Pinned tabs stayed' : '');
              },
            },
          ]
        : []),
      ...(view?.at === 'note' && vault.note(view.path)
        ? [
            { line: 'delete' },
            { name: 'Delete note', ...keysOf('deleteNote'), bad: true, act: () => onDelete(view.path) },
          ]
        : []),
    ];
  };

  const tabItem = (tab: Tab, within: Group | null, last = false) => {
    const view = viewOf(tab);
    const { title, icon } = describe(vault, view);
    const pinned = isPinned(strip, tab.id);
    // Notes share one icon, so a pinned one keeps its name.
    const bare = pinned && (view.at === 'home' || view.at === 'library' || view.at === 'trash');
    return (
      <Item
        key={tab.id}
        id={tab.id}
        offsets={offsets.current}
        color={within?.color}
        className="tab"
        data-active={tab.id === active || undefined}
        data-pinned={pinned || undefined}
        data-bare={bare || undefined}
        data-picked={picked.includes(tab.id) || undefined}
        data-group={within?.id}
        data-end={(within && last) || undefined}
        data-held={held.includes(tab.id) || undefined}
        data-lifted={tab.id === lifted?.id || undefined}
        data-partner={tab.id === partner || undefined}
        onPointerDown={e => press(e, tab.id)}
        onMouseDown={e => {
          if (e.button === 1) e.preventDefault();
        }}
        onAuxClick={e => {
          if (e.button === 1) onClose(tab.id);
        }}
        onContextMenu={e => {
          e.preventDefault();
          const box = e.currentTarget.getBoundingClientRect();
          const several = picked.length > 1 && picked.includes(tab.id);
          if (!several) setPicked([]);
          setMenu({
            ids: several ? tabsOf(strip).flatMap(t => (picked.includes(t.id) ? [t.id] : [])) : [tab.id],
            // The menu key reports no position.
            x: e.clientX || box.x + 12,
            y: e.clientY || box.bottom,
          });
        }}
      >
        <button
          type="button"
          role="tab"
          id={`tab-${tab.id}`}
          aria-selected={tab.id === active}
          aria-controls={`pane-${tab.id}`}
          aria-keyshortcuts={`${pinned ? '' : 'Delete '}Control+Shift+ArrowLeft Control+Shift+ArrowRight`}
          aria-haspopup="menu"
          aria-label={pinned ? `${title}, pinned` : undefined}
          tabIndex={tab.id === active ? 0 : -1}
          title={title}
          onClick={e => {
            // With the pointer, the press did this already, or selected it.
            if (!e.detail) onActivate(tab.id);
          }}
          onKeyDown={e => onTabKey(e, tab.id)}
        >
          {icon}
          {!bare && <span>{title}</span>}
        </button>
        {!pinned && (
          <button
            type="button"
            className="tab-close"
            tabIndex={-1}
            // With the keyboard, Delete closes a tab.
            aria-hidden="true"
            title={`Close ${title}`}
            onClick={() => onClose(tab.id)}
          >
            <Icon name="close" />
          </button>
        )}
      </Item>
    );
  };
  const groupItems = (g: Group) => {
    const shown = shownIn(strip, g);
    const hidden = g.tabs.length - shown.length;
    return [
      <Item
        key={g.id}
        id={g.id}
        offsets={offsets.current}
        color={g.color}
        className="group-label"
        data-group={g.id}
        data-end={!shown.length || undefined}
        data-held={held.includes(g.id) || undefined}
        onPointerDown={e => start(e, g.id)}
        onContextMenu={e => {
          e.preventDefault();
          setEditing(g.id);
        }}
      >
        <button
          type="button"
          aria-expanded={!g.folded}
          aria-keyshortcuts="F2 Control+Shift+ArrowLeft Control+Shift+ArrowRight"
          aria-label={`${nameOf(g)}, ${count(g.tabs.length, 'tab')}`}
          title={`${g.folded ? 'Unfold' : 'Fold'} ${nameOf(g)}. Right-click to change it.`}
          onClick={() => {
            if (!wasDragged.current) onArrange(editGroup(strip, g.id, { folded: !g.folded }));
            wasDragged.current = false;
          }}
          onKeyDown={e => {
            wasDragged.current = false;
            if (nudge(e, g.id) || e.key !== 'F2') return;
            e.preventDefault();
            setEditing(g.id);
          }}
        >
          {g.name.trim() ? <span>{g.name}</span> : <i />}
          {hidden > 0 && <em>+{hidden}</em>}
        </button>
      </Item>,
      ...shown.map((tab, i) => tabItem(tab, g, i === shown.length - 1)),
    ];
  };

  const ghost = tabs.find(tab => tab.id === lifted?.id);
  const edited = groupsOf(strip).find(g => g.id === editing);
  const asked = menu?.ids.filter(id => tabs.some(tab => tab.id === id)) ?? [];
  const only = asked.length === 1 ? tabs.find(tab => tab.id === asked[0]) : undefined;
  return (
    <div className="tabs" data-focused={focused} ref={root}>
      {/* A list of tabs may only hold tabs, and the names of groups stand between them. */}
      <div
        role="tablist"
        aria-label={label}
        aria-owns={shownTabs(strip)
          .map(tab => `tab-${tab.id}`)
          .join(' ')}
      />
      {strip.pinned.length > 0 && <div className="pins">{strip.pinned.map(tab => tabItem(tab, null))}</div>}
      <div
        ref={list}
        className="tablist"
        onWheel={e => {
          if (!e.deltaX) e.currentTarget.scrollLeft += e.deltaY;
        }}
      >
        {strip.rest.flatMap(node => (isGroup(node) ? groupItems(node) : [tabItem(node, null)]))}
      </div>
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
        {menu && asked.length > 0 && (
          <Menu
            key={`${menu.ids.join()} ${menu.x} ${menu.y}`}
            at={menu}
            label={`Actions for ${only ? describe(vault, viewOf(only)).title : count(asked.length, 'tab')}`}
            items={entriesFor(asked)}
            onClose={closeMenu}
          />
        )}
      </AnimatePresence>
      <AnimatePresence>
        {edited && (
          <GroupEditor
            key={edited.id}
            group={edited}
            anchor={el(edited.id)}
            onChange={part => onArrange(editGroup(latest.current, edited.id, part))}
            onNew={() => onNewIn(edited.id)}
            onUngroup={() => onArrange(ungroup(latest.current, edited.id))}
            onShut={() =>
              onCloseAll(
                edited.tabs.map(tab => tab.id),
                edited.name.trim()
                  ? `Closed “${edited.name.trim()}”, ${count(edited.tabs.length, 'tab')}`
                  : `Closed ${count(edited.tabs.length, 'tab')}`,
              )
            }
            onClose={closeEditor}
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

interface Spot {
  place: Place;
  left: number;
  /** Decides between two places with the same left edge. */
  lean: number;
}

/** Where the left edge of a dragged tab or group would be, at every place it can go. */
function lay(s: Strip, node: Node, pinned: boolean, from: number, widthOf: (id: Id) => number): Spot[] {
  const sum = (ids: Id[]) => ids.reduce<number>((all, id) => all + widthOf(id) + GAP, 0);
  const whole = (n: Node) => (isGroup(n) ? [n.id, ...shownIn(s, n).map(t => t.id)] : [n.id]);
  return placesFor(s, node, pinned).map(place => {
    if (place.in === PINS) return { place, left: from + sum(s.pinned.slice(0, place.at).map(t => t.id)), lean: 0 };
    const index = place.in === null ? place.at : s.rest.findIndex(n => n.id === place.in);
    const left = from + sum(s.rest.slice(0, index).flatMap(whole));
    const group = s.rest[index];
    if (place.in === null || !group || !isGroup(group)) {
      const before = s.rest[index - 1];
      // The end of a group and the place behind it are the same. A bit to the left is in, to the right is out.
      return { place, left, lean: before && isGroup(before) && !isGroup(node) ? 14 : 0 };
    }
    const inside = group.folded ? whole(group) : [group.id, ...group.tabs.slice(0, place.at).map(t => t.id)];
    return { place, left: left + sum(inside), lean: place.at === group.tabs.length ? -14 : 0 };
  });
}

type ItemProps = {
  id: Id;
  offsets: Map<string, MotionValue<number>>;
  color: GroupColor | undefined;
  className: string;
  children: ReactNode;
  onPointerDown: (e: Press<HTMLDivElement>) => void;
} & Pick<React.HTMLAttributes<HTMLDivElement>, 'onMouseDown' | 'onAuxClick' | 'onContextMenu'> & {
    [data: `data-${string}`]: string | boolean | undefined;
  };

/** A tab or the name of a group, which can be moved sideways without drawing the strip again. */
function Item({ id, offsets, color, children, ...rest }: ItemProps) {
  const x = useMotionValue(0);
  useLayoutEffect(() => {
    const key = String(id);
    offsets.set(key, x);
    return () => {
      if (offsets.get(key) === x) offsets.delete(key);
    };
  }, [id, offsets, x]);
  const style: MotionStyle & { '--tone'?: string } = { x, ...(color ? { '--tone': `var(--group-${color})` } : {}) };
  return (
    <motion.div
      role="presentation"
      data-item={id}
      style={style}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.14 }}
      {...rest}
    >
      {children}
    </motion.div>
  );
}
