import { expect, test } from 'vitest';
import { count, fileSize, inFolder, inSentence, shortPath, when } from './words';

test('dates read like a person would say them', () => {
  const now = new Date(2026, 0, 1, 10, 0);
  const at = (...parts: [number, number, number, number, number]) => when(new Date(...parts).getTime(), now);
  expect(when(now.getTime() - 5000, now)).toBe('Just now');
  expect(at(2026, 0, 1, 9, 5)).toBe('Today, 09:05');
  expect(at(2025, 11, 31, 23, 59)).toBe('Yesterday, 23:59');
  expect(at(2025, 11, 17, 8, 0)).toBe('17 December 2025');
  expect(inSentence('Today, 09:05')).toBe('today, 09:05');
  expect(inSentence('17 December, 08:00')).toBe('17 December, 08:00');
});

test('small words', () => {
  expect([count(1, 'note'), count(1200, 'note')]).toEqual(['1 note', '1,200 notes']);
  expect(shortPath('/home/ana/Notes', '/home/ana')).toBe('~/Notes');
  expect(shortPath('/home/anabel', '/home/ana')).toBe('/home/anabel');
  expect(shortPath('C:\\Users\\Ana\\Notes', 'C:\\Users\\Ana')).toBe('~\\Notes');
  expect(inFolder('~\\Documents', 'Notes')).toBe('~\\Documents\\Notes');
  expect(inFolder('D:\\', 'Notes')).toBe('D:\\Notes');
  expect(inFolder('~/Documents', 'Notes')).toBe('~/Documents/Notes');
  expect([0, 640_000, 6_900_000, 999_900, 1_440_000_000].map(fileSize)).toEqual([
    '1 KB',
    '640 KB',
    '7 MB',
    '1 MB',
    '1.4 GB',
  ]);
});
