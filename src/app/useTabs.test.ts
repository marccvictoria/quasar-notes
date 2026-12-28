import { act, renderHook } from '@testing-library/react';
import { expect, test } from 'vitest';
import type { Split } from '../ipc';
import { type Tab, useTabs, viewOf } from './useTabs';

const open = (tabs: (string | null)[] = [], active = 0, split: Split | null = null) => {
  const { result } = renderHook(() => useTabs({ tabs, active, split }));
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
