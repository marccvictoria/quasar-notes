import { type RefObject, useEffect, useRef } from 'react';

/** WebKit sometimes rounds a scroll position to the next pixel when something opens above it. */
const SLACK_PX = 4;

/** Calls `away` once the user scrolls `pages` while `watching`. Every new value of it starts over. */
export function useScrolledAway(pages: RefObject<HTMLElement | null>, watching: unknown, away: () => void) {
  const latest = useRef(away);
  latest.current = away;
  useEffect(() => {
    const scroller = pages.current;
    if (!watching || !scroller) return;
    const start = scroller.scrollTop;
    const check = () => {
      if (Math.abs(scroller.scrollTop - start) > SLACK_PX) latest.current();
    };
    scroller.addEventListener('scroll', check);
    return () => scroller.removeEventListener('scroll', check);
  }, [pages, watching]);
}
