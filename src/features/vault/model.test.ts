import { expect, test } from 'vitest';
import {
  arrange,
  canMove,
  describe,
  folderProblem,
  follow,
  isStage,
  itemOf,
  keyOf,
  parentOf,
  stageName,
  stem,
  topmost,
} from './model';

test('paths', () => {
  expect(parentOf('A/B/c.md')).toBe('A/B');
  expect(parentOf('c.md')).toBe('');
  expect(stem('A/v1.2.md')).toBe('v1.2');
  for (const item of [
    { path: 'A/B', isFolder: true },
    { path: 'A/B.md', isFolder: false },
  ])
    expect(itemOf(keyOf(item))).toEqual(item);
});

test('a moved folder takes its notes along, but not its namesakes', () => {
  expect(follow('A/x.md', 'A', 'B/A')).toBe('B/A/x.md');
  expect(follow('AB/x.md', 'A', 'B')).toBe('AB/x.md');
  expect(follow('A/x.md', 'A/x.md', 'A/y.md')).toBe('A/y.md');
});

test('arranged items come first, then the rest by name', () => {
  const sort = (items: string[], order?: string[]) =>
    arrange(
      items,
      order,
      x => x,
      x => x,
    );
  expect(sort(['Note 10', 'note 2', 'Inbox', 'Área'])).toEqual(['Área', 'Inbox', 'note 2', 'Note 10']);
  expect(sort(['a', 'b', 'c'], ['c', 'gone', 'a'])).toEqual(['c', 'a', 'b']);
});

test('Inbox, the first name for Fleeting, still counts', () => {
  expect(stageName('Inbox')).toBe('Fleeting');
  expect(isStage('inbox', 'fleeting')).toBe(true);
  expect(isStage('Fleeting', 'fleeting')).toBe(true);
  expect(isStage(null, 'fleeting')).toBe(false);
  expect(stageName('reading')).toBe('Reading');
});

test('folder names', () => {
  expect(folderProblem('Week 1')).toBe('');
  expect(folderProblem('.hidden')).not.toBe('');
  expect(folderProblem('a:b')).not.toBe('');
});

test('things that go together are counted once, with their folder', () => {
  const folder = { path: 'A', isFolder: true };
  const inside = { path: 'A/x.md', isFolder: false };
  const beside = { path: 'AB.md', isFolder: false };
  expect(topmost([folder, inside, beside])).toEqual([folder, beside]);
  expect(describe([folder, beside, inside])).toBe('1 folder and 2 notes');
  expect([canMove(folder, 'A/B'), canMove(folder, ''), canMove(inside, 'A'), canMove(inside, '')]).toEqual([
    false,
    false,
    false,
    true,
  ]);
});
