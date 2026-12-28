import { expect, test } from 'vitest';
import { starsFor } from './stars';

const paths = ['Top.md', 'A/One.md', 'A/B/Two.md', 'C/Three.md'];
const found = [
  ['A/One.md', 'A/B/Two.md'],
  ['Top.md', 'Hidden/Note.md'],
] as const;
const ids = (folders: boolean, loose: boolean) => starsFor(paths, found, { folders, loose }).stars.map(star => star.id);

test('folders get a star with lines to what is in them', () => {
  expect(ids(false, true)).toEqual(paths);
  const { stars, links } = starsFor(paths, found, { folders: true, loose: true });
  expect(stars.slice(paths.length).map(star => star.id)).toEqual(['A/', 'A/B/', 'C/']);
  expect(links.map(link => link.join(' > ')).sort()).toEqual([
    'A/B/ > A/',
    'A/B/Two.md > A/B/',
    'A/One.md > A/',
    'A/One.md > A/B/Two.md',
    'C/Three.md > C/',
  ]);
});

test('being in a folder is no link, and neither is one to a hidden note', () => {
  expect(ids(false, false)).toEqual(['A/One.md', 'A/B/Two.md']);
  expect(ids(true, false)).toEqual(['A/One.md', 'A/B/Two.md', 'A/', 'A/B/']);
});

test('linked notes stay when their folder is hidden, without the folder', () => {
  const notes = ['Atomic/Claim.md', 'Atomic/Alone.md', 'Atomic/Pair.md', 'Maths/Limits.md'];
  const between: [string, string][] = [
    ['Maths/Limits.md', 'Atomic/Claim.md'],
    ['Atomic/Claim.md', 'Atomic/Pair.md'],
  ];
  const { stars, links } = starsFor(notes, between, { folders: true, loose: true, hidden: ['Atomic'] });
  expect(stars.map(star => star.id)).toEqual(['Atomic/Claim.md', 'Atomic/Pair.md', 'Maths/Limits.md', 'Maths/']);
  expect(links).toEqual([...between, ['Maths/Limits.md', 'Maths/']]);
});
