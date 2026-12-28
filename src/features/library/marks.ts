import type { ItemLink } from '../../ipc';
import type { Swatch } from '../../ui/Swatches';
import { clock } from './model';

export const markers: Swatch[] = [
  { name: 'Yellow', hex: '#ffd84d' },
  { name: 'Green', hex: '#8fe08a' },
  { name: 'Blue', hex: '#8cc8ff' },
  { name: 'Pink', hex: '#ffa3c7' },
  { name: 'Orange', hex: '#ffb45c' },
];
/** For links that were made before highlights had colors, or by hand. */
const USUAL = '#ffd84d';

/** A passage of a PDF that notes link to. */
export interface Highlight {
  page: number;
  quote: string;
  color: string;
  notes: { path: string; title: string }[];
}

const keyOf = (page: number, quote: string) => `${page} ${quote}`;
export const highlightKey = (highlight: Highlight) => keyOf(highlight.page, highlight.quote);

/** Nothing about highlights is stored: there is one wherever a note links to some words. */
export function highlightsOf(links: ItemLink[]): Highlight[] {
  const found = new Map<string, Highlight>();
  for (const { path, title, page, quote, color } of links) {
    if (!quote) continue;
    const key = keyOf(page ?? 1, quote);
    const known = found.get(key);
    if (!known) found.set(key, { page: page ?? 1, quote, color: color ?? USUAL, notes: [{ path, title }] });
    else if (!known.notes.some(note => note.path === path)) known.notes.push({ path, title });
  }
  return [...found.values()];
}

/** A moment of a video that a note links to. */
export interface Moment {
  time: number;
  path: string;
  title: string;
  /** What the note says beside the link. */
  words: string;
}

export function momentsOf(links: ItemLink[]): Moment[] {
  return links
    .flatMap(({ path, title, excerpt, time }) => {
      if (time === null) return [];
      const label = clock(time);
      const words = excerpt.startsWith(label) ? excerpt.slice(label.length).trim() : excerpt;
      return { time, path, title, words };
    })
    .sort((a, b) => a.time - b.time);
}
