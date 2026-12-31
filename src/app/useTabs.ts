import { useMemo, useState } from 'react';
import type { BlockPlace } from '../features/blocks/BlockTab';
import { follow } from '../features/vault/model';
import type { GroupColor, Session } from '../ipc';
import { isGroup, type Strip, tabsOf as standing, stripOf } from './strip';

export type View =
  { at: 'home' } | { at: 'library' } | { at: 'trash' } | { at: 'note'; path: string } | ({ at: 'block' } & BlockPlace);
/** The left pane or the right one. Without a split there is only the left. */
export type Side = 0 | 1;
export interface Tab {
  id: number;
  stack: View[];
  i: number;
  side: Side;
  /** It keeps what it shows, and isn't closed by accident. */
  pinned: boolean;
  /** The group it is in. */
  group: string | null;
}
export interface TabGroup {
  id: string;
  name: string;
  color: GroupColor;
  folded: boolean;
}
interface State {
  /** Those on the left come first. On each side pinned tabs lead, and groups stand together. */
  tabs: Tab[];
  groups: TabGroup[];
  /** The tab in front, in the pane that is in use. */
  active: number;
  /** The tab in front in the other pane. Nothing while there is only one. */
  beside: number | null;
  closed: { tab: Tab; at: number; group: TabGroup | null }[];
}

const HOME: View = { at: 'home' };
/** How the Library is remembered among the open notes. No note's path can look like this. */
const LIBRARY = ':library';
export const rememberedAs = (view: View) => (view.at === 'library' ? LIBRARY : 'path' in view ? view.path : null);
const remembered = (path: string | null): View =>
  path === null ? HOME : path === LIBRARY ? { at: 'library' } : { at: 'note', path };
export const viewOf = (tab: Tab): View => tab.stack[tab.i] ?? HOME;
/** A block isn't known by its code or title, which change while it is edited. */
const keyOf = (view: View) => JSON.stringify([view.at, 'path' in view && view.path, view.at === 'block' && view.index]);
const same = (a: View, b: View) => keyOf(a) === keyOf(b);

let nextId = 1;
export const newGroupId = () => crypto.randomUUID();
const newTab = (view: View = HOME, side: Side = 0): Tab => ({
  id: nextId++,
  stack: [view],
  i: 0,
  side,
  pinned: false,
  group: null,
});

/** The tabs of one side: pinned ones first, and those of a group together. */
const inOrder = (s: State, side: Side) => {
  const mine = s.tabs.filter(t => t.side === side);
  return standing(stripOf(mine, s.groups, s.active));
};

/** Puts the tabs in order, forgets empty groups, and closes a pane that has no tabs left. */
function settle(s: State): State {
  const side = activeOf(s)?.side ?? 0;
  const others = s.tabs.filter(t => t.side !== side);
  const last = others.at(-1);
  const flat = last ? s : { ...s, tabs: s.tabs.map(t => (t.side ? { ...t, side: 0 as const } : t)) };
  // A group is on the side of its first tab.
  const homes = new Map<string | null, Side>();
  for (const { group, side } of flat.tabs) if (!homes.has(group)) homes.set(group, side);
  const tabs = flat.tabs.map(t =>
    t.group !== null && (t.pinned || homes.get(t.group) !== t.side || !s.groups.some(g => g.id === t.group))
      ? { ...t, group: null }
      : t,
  );
  const known = { ...flat, tabs, groups: s.groups.filter(g => tabs.some(t => t.group === g.id)) };
  return {
    ...known,
    beside: last ? (others.some(t => t.id === s.beside) ? s.beside : last.id) : null,
    tabs: [...inOrder(known, 0), ...inOrder(known, 1)],
  };
}

type Remembered = Pick<Session, 'tabs' | 'active'> & Partial<Pick<Session, 'split' | 'pinned' | 'groups'>>;

function restore({ tabs: paths, active, split, pinned = [], groups: saved = [] }: Remembered): State {
  const groups = saved.map(({ name, color, folded }) => ({ id: newGroupId(), name, color, folded }));
  const tabs = paths.map((path, i) => {
    const group = saved.findIndex(({ tabs }) => tabs.includes(i));
    return {
      ...newTab(remembered(path), split && i >= split.left ? 1 : 0),
      pinned: pinned.includes(i),
      group: groups[group]?.id ?? null,
    };
  });
  const first = tabs[0] ?? newTab();
  return settle({
    tabs: tabs.length ? tabs : [first],
    groups,
    active: (tabs[active] ?? first).id,
    beside: (split && tabs[split.beside]?.id) ?? null,
    closed: [],
  });
}

/** The pinned tabs and the groups, by the places of their tabs, for the next launch. */
export const groupingOf = (tabs: Tab[], groups: TabGroup[]): Pick<Session, 'pinned' | 'groups'> => {
  const places = (which: (tab: Tab) => boolean) => tabs.flatMap((tab, i) => (which(tab) ? [i] : []));
  return {
    pinned: places(tab => tab.pinned),
    groups: groups.map(({ id, name, color, folded }) => ({ name, color, folded, tabs: places(t => t.group === id) })),
  };
};

const changeActive = (s: State, change: (tab: Tab) => Tab): State => ({
  ...s,
  tabs: s.tabs.map(tab => (tab.id === s.active ? change(tab) : tab)),
});

const activeOf = (s: State) => s.tabs.find(t => t.id === s.active);
/** The tabs of the pane in use that can be seen: a folded group hides its own. */
const inView = (s: State) =>
  s.tabs.filter(
    t => t.side === activeOf(s)?.side && (t.id === s.active || !s.groups.some(g => g.id === t.group && g.folded)),
  );

/** Brings a tab to the front. Its pane is then the one in use. */
function activate(s: State, id: number): State {
  const tab = s.tabs.find(t => t.id === id);
  if (!tab || s.active === id) return s;
  return { ...s, active: id, beside: tab.side === activeOf(s)?.side ? s.beside : s.active };
}

/** A new tab belongs to the pane in use. */
function insert(s: State, tab: Tab, at: number): State {
  const side = activeOf(s)?.side ?? 0;
  return settle({ ...s, tabs: s.tabs.toSpliced(at, 0, { ...tab, side }), active: tab.id });
}
const insertNext = (s: State, tab: Tab) => insert(s, tab, s.tabs.findIndex(t => t.id === s.active) + 1);
/** Something opened from a tab in a group belongs to the group too. */
const insertBeside = (s: State, tab: Tab) => insertNext(s, { ...tab, group: activeOf(s)?.group ?? null });

function reopen(s: State, id: number): State {
  const last = s.closed.findLast(({ tab }) => tab.id === id);
  if (!last) return s;
  const { tab, at, group } = last;
  const side = s.beside === null ? 0 : tab.side;
  const front = s.tabs.find(t => t.side === side && (t.id === s.active || t.id === s.beside));
  return insert(
    {
      ...(front ? activate(s, front.id) : s),
      groups: group && !s.groups.some(g => g.id === group.id) ? [...s.groups, group] : s.groups,
      closed: s.closed.filter(entry => entry !== last),
    },
    tab,
    at,
  );
}

function close(s: State, id: number, spare: Tab): State {
  const at = s.tabs.findIndex(t => t.id === id);
  const tab = s.tabs[at];
  if (!tab) return s;
  const closed = [...s.closed, { tab, at, group: s.groups.find(g => g.id === tab.group) ?? null }];
  // The last tab turns into a dashboard, so there is always somewhere to be.
  if (s.tabs.length === 1)
    return viewOf(tab).at === 'home' && !tab.pinned
      ? s
      : { tabs: [spare], groups: [], active: spare.id, beside: null, closed };
  const mine = s.tabs.filter(t => t.side === tab.side);
  const left = mine.filter(t => t !== tab);
  const next = left[Math.min(mine.indexOf(tab), left.length - 1)]?.id;
  const instead = (front: number) => (front === id ? next : front);
  return settle({
    ...s,
    tabs: s.tabs.filter(t => t !== tab),
    // Without a next one the pane closes, and the other one takes over.
    active: instead(s.active) ?? s.beside ?? s.active,
    beside: s.beside === null ? null : (instead(s.beside) ?? null),
    closed,
  });
}

/** Moves a tab to one side. If it is the only one, that side gets a second tab with the same view. */
function moveTo(s: State, id: number, side: Side, copy: (view: View) => Tab): State {
  const tab = s.tabs.find(t => t.id === id);
  if (!tab) return s;
  const split = s.beside !== null;
  if (split && tab.side === side) return activate(s, id);
  const other: Side = side ? 0 : 1;
  if (!split && s.tabs.length === 1) {
    const second = { ...copy(viewOf(tab)), side };
    return settle({ ...s, tabs: [{ ...tab, side: other }, second], active: second.id, beside: tab.id });
  }
  const mine = s.tabs.filter(t => t.side === tab.side);
  const rest = mine.filter(t => t !== tab);
  const front = activeOf(s)?.side === tab.side ? s.active : s.beside;
  const next = front === id ? rest[Math.min(mine.indexOf(tab), rest.length - 1)]?.id : front;
  return settle({
    ...s,
    tabs: s.tabs.map(t => (t === tab ? { ...t, side, group: null } : split ? t : { ...t, side: other })),
    active: id,
    beside: next ?? null,
  });
}

/** Puts the tabs of both panes in one, without showing anything twice. */
function merge(s: State): State {
  const front = activeOf(s);
  const tabs: Tab[] = [];
  for (const tab of s.tabs) {
    const twin = tabs.findIndex(t => same(viewOf(t), viewOf(tab)) && t.side !== tab.side);
    if (twin < 0) tabs.push(tab);
    else if (tab === front) {
      const { pinned = false, group = null } = tabs[twin] ?? {};
      tabs[twin] = { ...tab, pinned: tab.pinned || pinned, group };
    }
  }
  return settle({ ...s, beside: null, tabs: tabs.map(t => ({ ...t, side: 0 })) });
}

const moveTab = (tab: Tab, from: string, to: string): Tab => ({
  ...tab,
  stack: tab.stack.map(view => ('path' in view ? { ...view, path: follow(view.path, from, to) } : view)),
});

/** Tabs, each with its own back and forward history. */
export function useTabs(session: Remembered) {
  const [state, setState] = useState(() => restore(session));
  const actions = useMemo(
    () => ({
      activate: (id: number) => setState(s => activate(s, id)),
      /** Takes the tabs of one pane as they stand in its strip now, with their groups. */
      arrange: (strip: Strip) =>
        setState(s => {
          const known = new Map(s.tabs.map(tab => [tab.id, tab]));
          type Placed = Pick<Tab, 'id' | 'pinned' | 'group'>;
          const placed: Placed[] = [
            ...strip.pinned.map(({ id }) => ({ id, pinned: true, group: null })),
            ...strip.rest.flatMap((node): Placed[] =>
              isGroup(node)
                ? node.tabs.map(({ id }) => ({ id, pinned: false, group: node.id }))
                : [{ id: node.id, pinned: false, group: null }],
            ),
          ];
          // The strip can be a moment behind, so tabs are looked up here, and new ones stay.
          const tabs = placed.flatMap(({ id, ...part }) => {
            const tab = known.get(id);
            return tab ? [{ ...tab, ...part }] : [];
          });
          const ids = new Set(tabs.map(tab => tab.id));
          const groups = strip.rest
            .filter(isGroup)
            .map(({ id, name, color, folded }): TabGroup => ({ id, name, color, folded }));
          return settle({
            ...s,
            tabs: [...tabs, ...s.tabs.filter(tab => !ids.has(tab.id))],
            groups: [...groups, ...s.groups.filter(g => !groups.some(({ id }) => id === g.id))],
          });
        }),
      moveTo: (id: number, side: Side) => {
        const second = newTab();
        setState(s => moveTo(s, id, side, view => ({ ...second, stack: [view] })));
      },
      /** Opens a second pane with what is in front, or makes one of two. */
      toggleSplit: () => {
        const second = newTab(HOME, 1);
        setState(s => {
          const front = activeOf(s);
          if (!front || s.beside !== null) return merge(s);
          return settle({
            ...s,
            tabs: [...s.tabs, { ...second, stack: [viewOf(front)] }],
            active: second.id,
            beside: front.id,
          });
        });
      },
      open: (view?: View) => {
        const tab = newTab(view);
        setState(s => (view ? insertBeside(s, tab) : insertNext(s, tab)));
      },
      /** Opens an empty tab at the end of a group. */
      openIn: (group: string) => {
        const tab = { ...newTab(), group };
        setState(s => {
          const last = s.tabs.findLast(t => t.group === group);
          return last ? insert(activate(s, last.id), tab, s.tabs.indexOf(last) + 1) : s;
        });
      },
      /** Opens a tab, unless one shows this already. */
      openOnce: (view: View) => {
        const tab = newTab(view);
        setState(s => {
          const open = s.tabs.find(t => same(viewOf(t), view));
          return open ? activate(s, open.id) : insertBeside(s, tab);
        });
      },
      /** Changes what a tab shows now, without a step in its history. */
      replace: (id: number, view: View) =>
        setState(s => ({
          ...s,
          tabs: s.tabs.map(tab => (tab.id === id ? { ...tab, stack: tab.stack.with(tab.i, view) } : tab)),
        })),
      close: (id: number) => {
        const spare = newTab();
        setState(s => close(s, id, spare));
      },
      /** Closes several at once, unless they are pinned. */
      closeAll: (ids: number[]) => {
        const spares = ids.map(() => newTab());
        setState(s =>
          ids.reduce((now, id, i) => {
            const spare = spares[i];
            return spare && !now.tabs.some(t => t.id === id && t.pinned) ? close(now, id, spare) : now;
          }, s),
        );
      },
      /** Opens the one that was closed last. */
      reopen: () =>
        setState(s => {
          const last = s.closed.at(-1);
          return last ? reopen(s, last.tab.id) : s;
        }),
      /** Takes back that these were closed, and brings `front` to the front again. */
      reopenAll: (ids: number[], front: number) => setState(s => activate(ids.toReversed().reduce(reopen, s), front)),
      /** Opens a tab again that was closed. If that has been done already, goes to where `view` is. */
      reopenOr: (id: number, view: View) => {
        const tab = newTab(view);
        setState(s => {
          if (s.closed.some(entry => entry.tab.id === id)) return reopen(s, id);
          const open = s.tabs.find(t => same(viewOf(t), view));
          return open ? activate(s, open.id) : insertNext(s, tab);
        });
      },
      /** Goes to a tab of the pane in use by its place. */
      pick: (n: number) => setState(s => activate(s, inView(s)[n]?.id ?? s.active)),
      /** Goes to the tab after or before, around the ends, in the pane in use. */
      cycle: (by: 1 | -1) =>
        setState(s => {
          const mine = inView(s);
          const at = mine.findIndex(t => t.id === s.active);
          return activate(s, mine[(at + by + mine.length) % mine.length]?.id ?? s.active);
        }),
      /** Shows something in the tab in front. A pinned one keeps what it has, so another tab shows it. */
      go: (view: View) => {
        const other = newTab(view);
        setState(s => {
          const front = activeOf(s);
          if (front?.pinned && !same(viewOf(front), view)) {
            const open = s.tabs.find(t => t.side === front.side && same(viewOf(t), view));
            return open ? activate(s, open.id) : insertNext(s, other);
          }
          return changeActive(s, tab => {
            if (same(viewOf(tab), view)) return tab;
            const stack = [...tab.stack.slice(0, tab.i + 1), view];
            return { ...tab, stack, i: stack.length - 1 };
          });
        });
      },
      step: (by: number) =>
        setState(s =>
          changeActive(s, tab =>
            tab.pinned ? tab : { ...tab, i: Math.max(0, Math.min(tab.stack.length - 1, tab.i + by)) },
          ),
        ),
      /** Keeps tabs on notes that moved or were renamed. */
      follow: (from: string, to: string) =>
        setState(s => ({
          ...s,
          tabs: s.tabs.map(tab => moveTab(tab, from, to)),
          closed: s.closed.map(entry => ({ ...entry, tab: moveTab(entry.tab, from, to) })),
        })),
    }),
    [],
  );
  return { ...state, ...actions };
}
