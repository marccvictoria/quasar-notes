import { useEffect, useRef, useState } from 'react';
import type { LibraryItem } from '../../ipc';
import { coverOf, pagesOf } from '../library/files';
import type { ReadingPlaces } from '../library/reading';
import { type Look, lookOf } from './covers';

/** Kept while the app is open. A cover that changes gets a new address. */
const looks = new Map<string, Look>();
/** Covers arrive one by one, and drawing everything for each would make the shelves flicker. */
const SHOW_AFTER_MS = 200;

/** Reads the covers of books, and the length of those never opened, one after the other. */
export function useLooks(items: LibraryItem[], active: boolean, places: ReadingPlaces): ReadonlyMap<string, Look> {
  const [shown, setShown] = useState<ReadonlyMap<string, Look>>(() => new Map(looks));
  const latest = useRef(items);
  latest.current = items;
  // Titles and notes change while they are typed, and don't matter here.
  const files = items.map(item => `${item.id} ${item.file} ${item.missing}`).join('\n');
  // biome-ignore lint/correctness/useExhaustiveDependencies: `files` stands for the items.
  useEffect(() => {
    if (!active) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const show = () => {
      timer ??= setTimeout(() => {
        timer = undefined;
        setShown(new Map(looks));
      }, SHOW_AFTER_MS);
    };
    const read = async () => {
      for (const item of latest.current) {
        const url = await coverOf(item);
        if (!live) return;
        if (!url || looks.get(item.id)?.url === url) continue;
        const look = await lookOf(url).catch(() => null);
        if (!live) return;
        if (!look) continue;
        looks.set(item.id, look);
        show();
      }
      for (const item of latest.current) {
        if (item.missing || places.all.has(item.id)) continue;
        const pages = await pagesOf(item);
        if (!live) return;
        if (pages && !places.all.has(item.id)) places.to(item.id, 0, pages);
      }
    };
    void read();
    setShown(new Map(looks));
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [files, active, places]);
  return shown;
}
