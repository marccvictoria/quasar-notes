import { createContext, type RefObject } from 'react';
import type { LibraryItem } from '../../ipc';
import { clock, nameOfItem, youtubeId } from './model';

/** Words the user selected in a PDF. */
export interface Passage {
  item: LibraryItem;
  page: number;
  /** All of them, for a quote in a note. */
  words: string;
  /** What finds them again: their beginning, on the page where they start. */
  quote: string;
}
/** Where to go in an item. A new object means that it was asked for again. */
export interface Spot {
  page?: number | null;
  quote?: string | null;
  /** A moment in a video, in seconds. */
  time?: number | null;
}
/** Puts something from the Library into the open note. */
export interface Writer {
  /** `color` is the highlighter's. */
  passage: (passage: Passage, color: string, quoted: boolean) => void;
  moment: (item: LibraryItem, time: number) => void;
}

export interface Desk {
  items: LibraryItem[];
  /** Opens a place in the Library beside the notes. */
  open: (place: Spot & { id: string }) => void;
  /** The note being written, if there is one. */
  writer: RefObject<Writer | null>;
}
/** What notes need from the Library. */
export const DeskContext = createContext<Desk>({ items: [], open: () => {}, writer: { current: null } });

const LONGEST_QUOTE = 240;

/** Joins lines, and words that were split between them. */
const inOneLine = (text: string) =>
  text
    .replace(/(\p{L})[-\u00ad\u2010]\s*\n\s*(?=\p{Ll})/gu, '$1')
    .replace(/\s+/g, ' ')
    .trim();

/** Long links are hard to read in other editors, and the first words are enough to find the rest. */
function shortened(words: string) {
  if (words.length <= LONGEST_QUOTE) return words;
  const cut = words.slice(0, LONGEST_QUOTE);
  return cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : undefined);
}

/** Reads the selection inside `pages`, if there is one. */
export function readSelection(pages: HTMLElement, item: LibraryItem): { passage: Passage; box: DOMRect } | null {
  const selection = getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  const start = range.startContainer.parentElement?.closest<HTMLElement>('[data-page]');
  if (!start || !pages.contains(start) || !pages.contains(range.endContainer)) return null;
  const words = inOneLine(selection.toString());
  if (!words) return null;
  const end = range.endContainer.parentElement?.closest('[data-page]');
  const text = start.querySelector('.pdf-text');
  let onPage = words;
  if (end !== start && text) {
    const first = range.cloneRange();
    first.setEnd(text, text.childNodes.length);
    onPage = inOneLine(first.toString()) || words;
  }
  return {
    passage: { item, page: Number(start.dataset.page), words, quote: shortened(onPage) },
    box: range.getBoundingClientRect(),
  };
}

export const labelOf = ({ item, page }: Passage) => `${nameOfItem(item)}, p. ${page}`;
/** The part of a link that leads to the passage and colors it. Other programs use the page. */
export const spotOf = ({ page, quote }: Passage, color: string) =>
  `#page=${page}&quote=${encode(quote)}&color=${color.replace('#', '')}`;
const encode = (text: string) =>
  encodeURIComponent(text).replace(/[()'*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** For the clipboard. The path starts at the top of the vault, because the note it goes to isn't known. */
export const linkText = (passage: Passage, color: string) => {
  const path = (passage.item.file ?? '').split('/').map(encode).join('/');
  return `[${labelOf(passage).replace(/[\\[\]]/g, '\\$&')}](${path}${spotOf(passage, color)})`;
};

/** A link to a moment in a video. YouTube itself understands it too. */
export const momentLink = (item: LibraryItem, time: number) =>
  `https://www.youtube.com/watch?v=${youtubeId(item.url) ?? ''}&t=${Math.floor(time)}`;
export const momentText = (item: LibraryItem, time: number) => `[${clock(time)}](${momentLink(item, time)})`;
