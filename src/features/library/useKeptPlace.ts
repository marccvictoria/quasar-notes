import { type RefObject, useLayoutEffect } from 'react';
import { NEARLY_PX } from './reading';

/** Where a page stops when it was asked for: below the toolbar. Same as `scroll-padding-top`. */
const LINE_PX = 60;

/**
 * Keeps the page being read in place when pages change size, such as while the pane opens or is
 * dragged. A pixel per page is enough to lose it in a long book, and WebKit doesn't do this itself.
 */
export function useKeptPlace(pages: RefObject<HTMLElement | null>, doc: unknown) {
  // In the same step as `useReadingPlace`: the pane may grow before a plain effect runs.
  useLayoutEffect(() => {
    const scroller = pages.current;
    const sheets = [...(scroller?.querySelectorAll<HTMLElement>('[data-page]') ?? [])];
    const content = sheets[0]?.parentElement;
    if (!doc || !scroller || !content) return;
    const below = (sheet: HTMLElement) =>
      sheet.getBoundingClientRect().top - scroller.getBoundingClientRect().top - LINE_PX;

    /** The page at the line, and how far down it the line is, as a share of its height. */
    let place: { sheet: HTMLElement; share: number } | null = null;
    let restored: number | null = null;
    const remember = () => {
      // Remembering its own, rounded, correction would let the place drift with every step.
      if (restored !== null && Math.abs(scroller.scrollTop - restored) <= 1) return;
      restored = null;
      let [from, to] = [0, sheets.length];
      while (from < to) {
        const middle = (from + to) >> 1;
        const sheet = sheets[middle];
        if (sheet && below(sheet) <= NEARLY_PX) from = middle + 1;
        else to = middle;
      }
      const sheet = sheets[from - 1];
      const height = sheet?.getBoundingClientRect().height;
      place = sheet && height ? { sheet, share: -below(sheet) / height } : null;
    };
    const restore = () => {
      if (!place) return;
      const off = below(place.sheet) + place.share * place.sheet.getBoundingClientRect().height;
      if (Math.abs(off) <= 1) return;
      scroller.scrollTop += off;
      restored = scroller.scrollTop;
    };
    remember();
    const size = new ResizeObserver(restore);
    size.observe(content);
    scroller.addEventListener('scroll', remember);
    return () => {
      size.disconnect();
      scroller.removeEventListener('scroll', remember);
    };
  }, [pages, doc]);
}
