import { useMemo, useState } from 'react';
import type { BlockPlace } from '../features/blocks/BlockTab';
import { follow } from '../features/vault/model';
import type { Session } from '../ipc';

export type View =
  { at: 'home' } | { at: 'library' } | { at: 'trash' } | { at: 'note'; path: string } | ({ at: 'block' } & BlockPlace);
/** The left pane or the right one. Without a split there is only the left. */
export type Side = 0 | 1;
export interface Tab {
  id: number;
  stack: View[];
  i: number;
  side: Side;
}
interface State {
  /** Those on the left come first. */
  tabs: Tab[];
  /** The tab in front, in the pane that is in use. */
  active: number;
  /** The tab in front in the other pane. Nothing while there is only one. */
  beside: number | null;
  closed: { tab: Tab; at: number }[];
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
const newTab = (view: View = HOME, side: Side = 0): Tab => ({ id: nextId++, stack: [view], i: 0, side });

/** Puts the tabs in order and closes a pane that has none left. */
function settle(s: State): State {
  const side = s.tabs.find(t => t.id === s.active)?.side ?? 0;
  const others = s.tabs.filter(t => t.side !== side);
  const last = others.at(-1);
  if (!last) return { ...s, beside: null, tabs: s.tabs.map(t => (t.side ? { ...t, side: 0 } : t)) };
  return {
    ...s,
    beside: others.some(t => t.id === s.beside) ? s.beside : last.id,
    tabs: [...s.tabs.filter(t => !t.side), ...s.tabs.filter(t => t.side)],
  };
}

type Remembered = Pick<Session, 'tabs' | 'active'> & { split?: Session['split'] };

function restore({ tabs: paths, active, split }: Remembered): State {
  const tabs = paths.map((path, i) => newTab(remembered(path), split && i >= split.left ? 1 : 0));
  const first = tabs[0] ?? newTab();
  return settle({
    tabs: tabs.length ? tabs : [first],
    active: (tabs[active] ?? first).id,
    beside: (split && tabs[split.beside]?.id) ?? null,
    closed: [],
  });
}

const changeActive = (s: State, change: (tab: Tab) => Tab): State => ({
  ...s,
  tabs: s.tabs.map(tab => (tab.id === s.active ? change(tab) : tab)),
});

const activeOf = (s: State) => s.tabs.find(t => t.id === s.active);

/** Brings a tab to the front. Its pane is then the one in use. */
function activate(s: State, id: number): State {
  const tab = s.tabs.find(t => t.id === id);
  if (!tab || s.active === id) return s;
  return { ...s, active: id, beside: tab.side === activeOf(s)?.side ? s.beside : s.active };
}

/** A new tab belongs to the pane in use. */
function insert(s: State, tab: Tab, at: number, closed = s.closed): State {
  const side = activeOf(s)?.side ?? 0;
  return settle({ ...s, tabs: s.tabs.toSpliced(at, 0, { ...tab, side }), active: tab.id, closed });
}
const insertNext = (s: State, tab: Tab) => insert(s, tab, s.tabs.findIndex(t => t.id === s.active) + 1);

function close(s: State, id: number, spare: Tab): State {
  const at = s.tabs.findIndex(t => t.id === id);
  const tab = s.tabs[at];
  if (!tab) return s;
  const closed = [...s.closed, { tab, at }];
  // The last tab turns into a dashboard, so there is always somewhere to be.
  if (s.tabs.length === 1)
    return viewOf(tab).at === 'home' ? s : { tabs: [spare], active: spare.id, beside: null, closed };
  const mine = s.tabs.filter(t => t.side === tab.side);
  const left = mine.filter(t => t !== tab);
  const next = left[Math.min(mine.indexOf(tab), left.length - 1)]?.id;
  const instead = (front: number) => (front === id ? next : front);
  return settle({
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
    tabs: s.tabs.map(t => (t === tab ? { ...t, side } : split ? t : { ...t, side: other })),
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
    else if (tab === front) tabs[twin] = tab;
  }
  return { ...s, beside: null, tabs: tabs.map(t => ({ ...t, side: 0 })) };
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
      /** Takes the tabs of one pane in their new order. */
      reorder: (side: Side, tabs: Tab[]) =>
        setState(s => {
          const others = s.tabs.filter(t => t.side !== side);
          return { ...s, tabs: side ? [...others, ...tabs] : [...tabs, ...others] };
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
          return {
            ...s,
            tabs: [...s.tabs, { ...second, stack: [viewOf(front)] }],
            active: second.id,
            beside: front.id,
          };
        });
      },
      open: (view?: View) => {
        const tab = newTab(view);
        setState(s => insertNext(s, tab));
      },
      /** Opens a tab, unless one shows this already. */
      openOnce: (view: View) => {
        const tab = newTab(view);
        setState(s => {
          const open = s.tabs.find(t => same(viewOf(t), view));
          return open ? activate(s, open.id) : insertNext(s, tab);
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
      reopen: () =>
        setState(s => {
          const last = s.closed.at(-1);
          return last ? insert(s, last.tab, last.at, s.closed.slice(0, -1)) : s;
        }),
      /** Goes to a tab of the pane in use by its place. */
      pick: (n: number) =>
        setState(s => activate(s, s.tabs.filter(t => t.side === activeOf(s)?.side)[n]?.id ?? s.active)),
      /** Goes to the tab after or before, around the ends, in the pane in use. */
      cycle: (by: 1 | -1) =>
        setState(s => {
          const mine = s.tabs.filter(t => t.side === activeOf(s)?.side);
          const at = mine.findIndex(t => t.id === s.active);
          return activate(s, mine[(at + by + mine.length) % mine.length]?.id ?? s.active);
        }),
      go: (view: View) =>
        setState(s =>
          changeActive(s, tab => {
            if (same(viewOf(tab), view)) return tab;
            const stack = [...tab.stack.slice(0, tab.i + 1), view];
            return { ...tab, stack, i: stack.length - 1 };
          }),
        ),
      step: (by: number) =>
        setState(s => changeActive(s, tab => ({ ...tab, i: Math.max(0, Math.min(tab.stack.length - 1, tab.i + by)) }))),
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
