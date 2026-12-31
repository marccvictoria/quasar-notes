import type { GroupColor } from '../ipc';
import type { Tab, TabGroup } from './useTabs';

/** Tabs that belong together, as they stand in a strip. */
export interface Group extends TabGroup {
  tabs: Tab[];
}
export type Node = Tab | Group;
/** Tabs have numbers, groups have text. */
export type Id = Node['id'];
/** The tabs of one pane: pinned ones first, then loose tabs and groups in any order. */
export interface Strip {
  pinned: Tab[];
  rest: Node[];
  /** The tab in front. */
  active: number;
}
/** Where something can stand: among the pinned tabs, in a group, or loose. */
export interface Place {
  in: string | null;
  at: number;
}

export const groupColors: GroupColor[] = ['blue', 'green', 'orange', 'purple', 'red', 'teal', 'yellow', 'gray'];
export const PINS = 'pinned';
export const isGroup = (node: Node): node is Group => 'tabs' in node;
export const samePlace = (a: Place | null, b: Place | null) => a?.in === b?.in && a?.at === b?.at;

export function stripOf(tabs: Tab[], groups: TabGroup[], active: number): Strip {
  const rest: Node[] = [];
  for (const tab of tabs) {
    if (tab.pinned) continue;
    const group = groups.find(g => g.id === tab.group);
    if (!group) {
      rest.push(tab);
      continue;
    }
    const there = rest.find((node): node is Group => node.id === group.id);
    if (there) there.tabs.push(tab);
    else rest.push({ ...group, tabs: [tab] });
  }
  return { pinned: tabs.filter(t => t.pinned), rest, active };
}

export const groupsOf = (s: Strip) => s.rest.filter(isGroup);
export const tabsOf = (s: Strip): Tab[] => [...s.pinned, ...s.rest.flatMap(n => (isGroup(n) ? n.tabs : [n]))];
export const isPinned = (s: Strip, id: Id) => s.pinned.some(t => t.id === id);
export const groupOf = (s: Strip, id: Id) => groupsOf(s).find(g => g.tabs.some(t => t.id === id));
/** A folded group still shows the tab that is in front. */
export const shownIn = (s: Strip, g: Group) => (g.folded ? g.tabs.filter(t => t.id === s.active) : g.tabs);
export const shownTabs = (s: Strip): Tab[] => [...s.pinned, ...s.rest.flatMap(n => (isGroup(n) ? shownIn(s, n) : [n]))];
export const nodeOf = (s: Strip, id: Id): Node | undefined =>
  s.rest.find(n => n.id === id) ?? tabsOf(s).find(t => t.id === id);

/** Without the groups that are empty. */
export const tidy = (s: Strip): Strip => ({ ...s, rest: s.rest.filter(n => !isGroup(n) || n.tabs.length) });
export const editGroup = (s: Strip, id: string, part: Partial<Group>): Strip => ({
  ...s,
  rest: s.rest.map(n => (isGroup(n) && n.id === id ? { ...n, ...part } : n)),
});

/** Takes some out. An empty group stays until `tidy`, so a dragged tab can go back into it. */
export const without = (s: Strip, ids: Id[]): Strip => ({
  ...s,
  pinned: s.pinned.filter(t => !ids.includes(t.id)),
  rest: s.rest
    .filter(n => !ids.includes(n.id))
    .map(n => (isGroup(n) ? { ...n, tabs: n.tabs.filter(t => !ids.includes(t.id)) } : n)),
});

export function put(s: Strip, node: Node, place: Place): Strip {
  if (place.in === null) return { ...s, rest: s.rest.toSpliced(place.at, 0, node) };
  // There are no groups in groups, nor among the pinned tabs.
  if (isGroup(node)) return s;
  if (place.in === PINS) return { ...s, pinned: s.pinned.toSpliced(place.at, 0, node) };
  const group = groupsOf(s).find(g => g.id === place.in);
  return group ? editGroup(s, group.id, { tabs: group.tabs.toSpliced(place.at, 0, node) }) : s;
}

export function placeOf(s: Strip, id: Id): Place | null {
  const pin = s.pinned.findIndex(t => t.id === id);
  if (pin >= 0) return { in: PINS, at: pin };
  const loose = s.rest.findIndex(n => n.id === id);
  if (loose >= 0) return { in: null, at: loose };
  const group = groupOf(s, id);
  return group ? { in: group.id, at: group.tabs.findIndex(t => t.id === id) } : null;
}

/** Every place for a node that was taken out of `s`, from left to right. Pinned tabs stay among themselves. */
export function placesFor(s: Strip, node: Node, pinned: boolean): Place[] {
  if (pinned) return Array.from({ length: s.pinned.length + 1 }, (_, at) => ({ in: PINS, at }));
  return [
    ...s.rest.flatMap((n, i): Place[] => {
      const before = { in: null, at: i };
      if (!isGroup(n) || isGroup(node)) return [before];
      if (n.folded) return [before, { in: n.id, at: n.tabs.length }];
      return [before, ...Array.from({ length: n.tabs.length + 1 }, (_, at) => ({ in: n.id, at }))];
    }),
    { in: null, at: s.rest.length },
  ];
}

/** Moves a tab or a group by one place. */
export function shift(s: Strip, id: Id, by: 1 | -1): Strip {
  const node = nodeOf(s, id);
  const from = placeOf(s, id);
  if (!node || !from) return s;
  const bare = without(s, [id]);
  const places = placesFor(bare, node, from.in === PINS);
  const to = places[places.findIndex(place => samePlace(place, from)) + by];
  return to ? tidy(put(bare, node, to)) : s;
}

const take = (s: Strip, ids: Id[]) => tabsOf(s).filter(t => ids.includes(t.id));

/** Puts tabs in a new group, where the first of them was. */
export function gather(s: Strip, ids: Id[], id: string): Strip {
  const color = groupColors.find(c => !groupsOf(s).some(g => g.color === c)) ?? 'gray';
  const first = s.rest.findIndex(n => (isGroup(n) ? n.tabs.some(t => ids.includes(t.id)) : ids.includes(n.id)));
  const home = s.rest[first];
  // Tabs from the middle of another group go behind it.
  const behind = home && isGroup(home) && home.tabs.some(t => !ids.includes(t.id)) ? 1 : 0;
  const group: Group = { id, name: '', color, folded: false, tabs: [] };
  const marked = { ...s, rest: s.rest.toSpliced(Math.max(0, first) + behind, 0, group) };
  return tidy(editGroup(without(marked, ids), id, { tabs: take(s, ids) }));
}

/** Puts tabs at the end of a group. */
export function join(s: Strip, ids: Id[], id: string): Strip {
  const bare = without(s, ids);
  const group = groupsOf(bare).find(g => g.id === id);
  return group ? tidy(editGroup(bare, id, { tabs: [...group.tabs, ...take(s, ids)] })) : s;
}

/** Takes tabs out of their groups and puts them right behind. */
export const leave = (s: Strip, ids: Id[]): Strip =>
  tidy({
    ...s,
    rest: s.rest.flatMap(n =>
      isGroup(n)
        ? [{ ...n, tabs: n.tabs.filter(t => !ids.includes(t.id)) }, ...n.tabs.filter(t => ids.includes(t.id))]
        : [n],
    ),
  });

export const ungroup = (s: Strip, id: string): Strip => ({
  ...s,
  rest: s.rest.flatMap(n => (isGroup(n) && n.id === id ? n.tabs : [n])),
});

export function pin(s: Strip, ids: Id[]): Strip {
  const bare = tidy(without(s, ids));
  const held = s.pinned.filter(t => ids.includes(t.id));
  return { ...bare, pinned: [...s.pinned, ...take(s, ids).filter(t => !held.includes(t))] };
}

export const unpin = (s: Strip, ids: Id[]): Strip => ({
  ...s,
  pinned: s.pinned.filter(t => !ids.includes(t.id)),
  rest: [...s.pinned.filter(t => ids.includes(t.id)), ...s.rest],
});
