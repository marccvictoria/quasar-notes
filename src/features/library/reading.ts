import type { PDFDocumentProxy } from 'pdfjs-dist';
import { type RefObject, useLayoutEffect } from 'react';
import { type Reading, saveReading } from '../../ipc';

const SAVE_AFTER_MS = 1000;

/**
 * Where the user stopped in each PDF. It isn't React state, because turning a page would then
 * draw every page of a long book again.
 */
export class ReadingPlaces {
  /** A new map after every change. */
  all: ReadonlyMap<string, Reading> = new Map();
  private unsaved = new Set<string>();
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private saving: Promise<boolean> = Promise.resolve(true);

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  now = () => this.all;
  private show(all: ReadonlyMap<string, Reading>) {
    this.all = all;
    for (const listener of this.listeners) listener();
  }

  /** Takes what the database has, except where it is behind. */
  load(found: Reading[]) {
    const mine = [...this.all].filter(([id]) => this.unsaved.has(id));
    this.show(new Map([...found.map(reading => [reading.id, reading] as const), ...mine]));
  }

  /** `page` is 0 if only the length is known. */
  to(id: string, page: number, pages: number) {
    const known = this.all.get(id);
    const next = { id, page: Math.min(page, pages), pages };
    if (known?.page === next.page && known.pages === pages) return;
    this.show(new Map(this.all).set(id, next));
    this.unsaved.add(id);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), SAVE_AFTER_MS);
  }

  /** Returns false if some places aren't saved. They are tried again with the next change. */
  flush() {
    clearTimeout(this.timer);
    this.saving = this.saving.then(async () => {
      for (const id of [...this.unsaved]) {
        const reading = this.all.get(id);
        this.unsaved.delete(id);
        try {
          if (reading) await saveReading(reading);
        } catch {
          this.unsaved.add(id);
          return false;
        }
      }
      return true;
    });
    return this.saving;
  }
}

/**
 * Where a page stops when it was asked for: below the toolbar and the title. Same as
 * `scroll-padding-top` of `.refscroll`.
 */
export const LINE_PX = 112;
/** Rounding can leave a page a little below the line it was sent to. */
export const NEARLY_PX = 4;
const SETTLED_MS = 250;

/**
 * Goes on where the user stopped, and remembers how far they get. A PDF opened from a link in a
 * note shows that place instead, and looking something up doesn't lose the page being read.
 */
export function useReadingPlace(
  pages: RefObject<HTMLElement | null>,
  doc: PDFDocumentProxy | null,
  id: string,
  isLookup: boolean,
  places: ReadingPlaces,
) {
  // Not a plain effect: closing cleans those up when the pages are gone already.
  useLayoutEffect(() => {
    const scroller = pages.current;
    if (!doc || !scroller) return;
    const count = doc.numPages;
    const start = places.all.get(id)?.page ?? 0;
    places.to(id, start, count);
    if (isLookup) return;
    const sheets = [...scroller.querySelectorAll<HTMLElement>('[data-page]')];
    // A finished book starts again from the front.
    if (start > 1 && start < count) sheets[start - 1]?.scrollIntoView({ block: 'start' });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      timer = undefined;
      const line = scroller.getBoundingClientRect().top + LINE_PX + NEARLY_PX;
      const atEnd = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
      const at = sheets.findLastIndex(sheet => sheet.getBoundingClientRect().top <= line);
      places.to(id, atEnd ? count : Math.max(0, at) + 1, count);
    };
    const onScroll = () => {
      clearTimeout(timer);
      timer = setTimeout(look, SETTLED_MS);
    };
    scroller.addEventListener('scroll', onScroll);
    return () => {
      // Closed right after scrolling: that page counts too.
      const unseen = timer !== undefined;
      clearTimeout(timer);
      if (unseen) look();
      scroller.removeEventListener('scroll', onScroll);
    };
  }, [pages, doc, id, isLookup, places]);
}
