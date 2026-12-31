import { act, renderHook } from '@testing-library/react';
import { expect, test } from 'vitest';
import type { Session, Split } from '../ipc';
import { gather, groupsOf, join, leave, pin, type Strip, shift, stripOf, unpin } from './strip';
import { groupingOf, type Tab, useTabs, viewOf } from './useTabs';

const open = (tabs: (string | null)[] = [], active = 0, split: Split | null = null, more: Partial<Session> = {}) => {
  const { result } = renderHook(() => useTabs({ tabs, active, split, ...more }));
  const named = (tab: Tab | undefined) => {
    const view = tab && viewOf(tab);
    return view?.at === 'note' ? view.path : (view?.at ?? '');
  };
  return {
    do: (change: (tabs: ReturnType<typeof useTabs>) => void) => act(() => change(result.current)),
    views: () => result.current.tabs.map(named),
    /** The tabs of each pane. A star marks the one in front, and two the one in use. */
    panes: () => {
      const { tabs: all, active: front, beside } = result.current;
      return [0, 1].map(side =>
        all
          .filter(tab => tab.side === side)
          .map(tab => named(tab) + (tab.id === front ? '**' : tab.id === beside ? '*' : ''))
          .join(' '),
      );
    },
    /** How the left pane's strip reads: pinned tabs before a line, groups in brackets. */
    strip: () => {
      const { pinned, rest } = stripOf(
        result.current.tabs.filter(tab => !tab.side),
        result.current.groups,
        result.current.active,
      );
      const names = (list: Tab[]) => list.map(named).join(' ');
      return [names(pinned), '|', ...rest.map(n => ('tabs' in n ? `${n.name}[${names(n.tabs)}]` : named(n)))].join(' ');
    },
    /** Changes the left pane's strip the way its menus do. */
    arrange: (change: (strip: Strip) => Strip) =>
      act(() => {
        const { tabs, groups, active } = result.current;
        result.current.arrange(
          change(
            stripOf(
              tabs.filter(tab => !tab.side),
              groups,
              active,
            ),
          ),
        );
      }),
    saved: () => groupingOf(result.current.tabs, result.current.groups),
    id: (name: string) => result.current.tabs.find(tab => named(tab) === name)?.id ?? -1,
    active: () => result.current.tabs.findIndex(tab => tab.id === result.current.active),
  };
};

test('comes back as it was, even if the saved place makes no sense', () => {
  const tabs = open(['a.md', null, 'b.md'], 2);
  expect([tabs.views(), tabs.active()]).toEqual([['a.md', 'home', 'b.md'], 2]);
  expect(open(['a.md'], 9).active()).toBe(0);
  expect(open().views()).toEqual(['home']);
});

test('each tab has its own history', () => {
  const tabs = open();
  tabs.do(t => t.go({ at: 'note', path: 'a.md' }));
  tabs.do(t => t.go({ at: 'trash' }));
  tabs.do(t => t.step(-1));
  expect(tabs.views()).toEqual(['a.md']);
  tabs.do(t => t.go({ at: 'note', path: 'b.md' }));
  tabs.do(t => t.step(1));
  expect(tabs.views()).toEqual(['b.md']);
  tabs.do(t => t.step(-5));
  expect(tabs.views()).toEqual(['home']);
});

test('closing the last tab leaves a dashboard, and it can be reopened', () => {
  const tabs = open(['a.md']);
  tabs.do(t => t.close(t.active));
  expect(tabs.views()).toEqual(['home']);
  tabs.do(t => t.reopen());
  expect([tabs.views(), tabs.active()]).toEqual([['a.md', 'home'], 0]);
});

test('tabs follow notes that move, closed ones too', () => {
  const tabs = open(['A/x.md', 'A/y.md']);
  tabs.do(t => t.close(t.active));
  tabs.do(t => t.follow('A', 'B'));
  tabs.do(t => t.reopen());
  expect(tabs.views()).toEqual(['B/x.md', 'B/y.md']);
});

test('splits, and puts everything back in one pane without repeating a note', () => {
  const tabs = open(['a.md', 'b.md'], 0);
  tabs.do(t => t.toggleSplit());
  expect(tabs.panes()).toEqual(['a.md* b.md', 'a.md**']);
  tabs.do(t => t.go({ at: 'note', path: 'c.md' }));
  tabs.do(t => t.open({ at: 'note', path: 'b.md' }));
  expect(tabs.panes()).toEqual(['a.md* b.md', 'c.md b.md**']);
  tabs.do(t => t.pick(0));
  expect(tabs.panes()).toEqual(['a.md* b.md', 'c.md** b.md']);
  tabs.do(t => t.toggleSplit());
  expect(tabs.panes()).toEqual(['a.md b.md c.md**', '']);
});

test('a tab can be put on either side', () => {
  const tabs = open(['a.md', 'b.md', 'c.md'], 1);
  tabs.do(t => t.moveTo(tabs.id('b.md'), 0));
  expect(tabs.panes()).toEqual(['b.md**', 'a.md c.md*']);
  tabs.do(t => t.moveTo(tabs.id('a.md'), 0));
  expect(tabs.panes()).toEqual(['b.md a.md**', 'c.md*']);
  // Its last tab takes the pane with it.
  tabs.do(t => t.moveTo(tabs.id('c.md'), 0));
  expect(tabs.panes()).toEqual(['b.md a.md c.md**', '']);

  const alone = open(['a.md']);
  alone.do(t => t.moveTo(alone.id('a.md'), 1));
  expect(alone.panes()).toEqual(['a.md*', 'a.md**']);
});

test('closing the last tab of a pane closes the pane', () => {
  const tabs = open(['a.md', 'b.md', 'c.md'], 1, { left: 1, beside: 0, share: 50 });
  expect(tabs.panes()).toEqual(['a.md*', 'b.md** c.md']);
  tabs.do(t => t.close(tabs.id('b.md')));
  expect(tabs.panes()).toEqual(['a.md*', 'c.md**']);
  tabs.do(t => t.close(tabs.id('a.md')));
  expect(tabs.panes()).toEqual(['c.md**', '']);
  tabs.do(t => t.reopen());
  expect(tabs.panes()).toEqual(['a.md** c.md', '']);
  // The other pane can be in use when one closes.
  const others = open(['a.md', 'b.md'], 1, { left: 1, beside: 0, share: 50 });
  others.do(t => t.close(others.id('b.md')));
  expect(others.panes()).toEqual(['a.md**', '']);
  expect(open(['a.md'], 0, { left: 7, beside: 9, share: 50 }).panes()).toEqual(['a.md**', '']);
});

test('goes around the tabs of the pane in use', () => {
  const tabs = open(['a.md', 'b.md', 'c.md'], 1);
  tabs.do(t => t.cycle(1));
  tabs.do(t => t.cycle(1));
  expect(tabs.panes()).toEqual(['a.md** b.md c.md', '']);
  tabs.do(t => t.cycle(-1));
  expect(tabs.panes()).toEqual(['a.md b.md c.md**', '']);
  tabs.do(t => t.moveTo(tabs.id('a.md'), 1));
  tabs.do(t => t.cycle(1));
  expect(tabs.panes()).toEqual(['b.md c.md*', 'a.md**']);
});

const calculus = { name: 'Calculus', color: 'blue', folded: false, tabs: [1, 2] } as const;
const grouped = (more: Partial<Session> = {}) =>
  open([null, 'a.md', 'b.md', 'c.md'], 3, null, {
    pinned: [0],
    groups: [{ ...calculus, tabs: [...calculus.tabs] }],
    ...more,
  });

test('pins and groups come back, and places that make no sense are ignored', () => {
  const tabs = grouped();
  expect(tabs.strip()).toBe('home | Calculus[a.md b.md] c.md');
  expect(tabs.saved()).toEqual({ pinned: [0], groups: [calculus] });
  const odd = open(['a.md', 'b.md', 'c.md'], 0, null, {
    pinned: [2, 9],
    groups: [
      { ...calculus, tabs: [2, 7] },
      { ...calculus, name: 'Apart', tabs: [0] },
    ],
  });
  expect(odd.strip()).toBe('c.md | Apart[a.md] b.md');
});

test('a pinned tab keeps its note, and what is opened from it gets a tab of its own', () => {
  const tabs = grouped({ active: 0 });
  tabs.do(t => t.activate(tabs.id('home')));
  tabs.do(t => t.go({ at: 'note', path: 'd.md' }));
  expect(tabs.strip()).toBe('home | d.md Calculus[a.md b.md] c.md');
  tabs.do(t => t.activate(tabs.id('home')));
  tabs.do(t => t.go({ at: 'note', path: 'c.md' }));
  expect(tabs.panes()[0]).toBe('home d.md a.md b.md c.md**');
  tabs.arrange(s => pin(s, [tabs.id('d.md')]));
  tabs.do(t => t.closeAll([tabs.id('home'), tabs.id('d.md'), tabs.id('c.md')]));
  expect(tabs.strip()).toBe('home d.md | Calculus[a.md b.md]');
  // Its note can still be deleted.
  tabs.do(t => t.close(tabs.id('d.md')));
  expect(tabs.strip()).toBe('home | Calculus[a.md b.md]');
});

test('new tabs join the group they were opened from, empty ones only when asked', () => {
  const tabs = grouped();
  tabs.do(t => t.activate(tabs.id('a.md')));
  tabs.do(t => t.open({ at: 'note', path: 'x.md' }));
  expect(tabs.strip()).toBe('home | Calculus[a.md x.md b.md] c.md');
  tabs.do(t => t.open());
  expect(tabs.strip()).toBe('home | Calculus[a.md x.md b.md] home c.md');
  tabs.do(t => t.openIn(t.groups[0]?.id ?? ''));
  expect(tabs.strip()).toBe('home | Calculus[a.md x.md b.md home] home c.md');
});

test('a group that was closed comes back whole', () => {
  const tabs = grouped();
  const ids = [tabs.id('a.md'), tabs.id('b.md')];
  const front = tabs.id('c.md');
  tabs.do(t => t.closeAll(ids));
  expect(tabs.strip()).toBe('home | c.md');
  tabs.do(t => t.reopenAll(ids, front));
  expect(tabs.strip()).toBe('home | Calculus[a.md b.md] c.md');
  expect(tabs.active()).toBe(3);
  tabs.do(t => t.close(tabs.id('b.md')));
  tabs.do(t => t.reopen());
  expect(tabs.strip()).toBe('home | Calculus[a.md b.md] c.md');
});

test('the keyboard passes over folded tabs', () => {
  const tabs = grouped({ groups: [{ ...calculus, folded: true, tabs: [1, 2] }] });
  tabs.do(t => t.cycle(-1));
  expect(tabs.active()).toBe(0);
  tabs.do(t => t.pick(1));
  expect(tabs.active()).toBe(3);
});

test('a tab that changes sides leaves its group, and pins stay pins', () => {
  const tabs = grouped();
  tabs.do(t => t.moveTo(tabs.id('a.md'), 1));
  expect(tabs.strip()).toBe('home | Calculus[b.md] c.md');
  expect(tabs.panes()[1]).toBe('a.md**');
  tabs.do(t => t.moveTo(tabs.id('home'), 1));
  expect(tabs.panes()[1]).toBe('home** a.md');
  tabs.do(t => t.toggleSplit());
  expect(tabs.strip()).toBe('home | Calculus[b.md] c.md a.md');
});

test('tabs move in and out of groups one place at a time, and groups past each other', () => {
  const tabs = grouped();
  const c = () => tabs.id('c.md');
  tabs.arrange(s => shift(s, c(), -1));
  expect(tabs.strip()).toBe('home | Calculus[a.md b.md c.md]');
  for (let i = 0; i < 3; i++) tabs.arrange(s => shift(s, c(), -1));
  expect(tabs.strip()).toBe('home | c.md Calculus[a.md b.md]');
  tabs.arrange(s => shift(s, c(), -1));
  tabs.arrange(s => shift(s, tabs.id('home'), 1));
  expect(tabs.strip()).toBe('home | c.md Calculus[a.md b.md]');
  tabs.arrange(s => shift(s, groupsOf(s)[0]?.id ?? '', -1));
  expect(tabs.strip()).toBe('home | Calculus[a.md b.md] c.md');
});

test('menus group, move, take out, pin and unpin', () => {
  const tabs = grouped();
  const ids = (...names: string[]) => names.map(tabs.id);
  tabs.arrange(s => gather(s, ids('b.md', 'c.md'), 'new'));
  expect(tabs.strip()).toBe('home | Calculus[a.md] [b.md c.md]');
  tabs.arrange(s => join(s, ids('a.md', 'home'), 'new'));
  expect(tabs.strip()).toBe(' | [b.md c.md home a.md]');
  tabs.arrange(s => leave(s, ids('c.md')));
  expect(tabs.strip()).toBe(' | [b.md home a.md] c.md');
  tabs.arrange(s => pin(s, ids('home', 'c.md')));
  expect(tabs.strip()).toBe('home c.md | [b.md a.md]');
  tabs.arrange(s => unpin(s, ids('c.md')));
  expect(tabs.strip()).toBe('home | c.md [b.md a.md]');
  tabs.arrange(s => ({ ...s, rest: [] }));
  // A tab the strip didn't know of is never lost.
  expect(tabs.views()).toHaveLength(4);
});
