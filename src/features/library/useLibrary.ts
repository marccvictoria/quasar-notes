import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as ipc from '../../ipc';
import { count, explain } from '../../lib/words';
import type { VaultStore } from '../vault/useVault';
import { stopAudio } from './audio';
import { forgetCover } from './files';
import { type Details, detailsOf, nameOfItem, topicsFor, youtubeId } from './model';
import { ReadingPlaces } from './reading';

const SAVE_AFTER_MS = 400;

/** The Library, shared by every tab and the pane. Changes show at once and are saved shortly after. */
export function useLibrary(store: VaultStore, active: boolean) {
  const { vault, say, removeResources } = store;
  const [items, setItems] = useState<ipc.LibraryItem[] | null>(null);
  const [problem, setProblem] = useState('');
  const [places] = useState(() => new ReadingPlaces());
  const latest = useRef(items);
  latest.current = items;
  /** Changed, but not yet in the database. */
  const unsaved = useRef(new Set<string>());
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const saving = useRef<Promise<boolean>>(Promise.resolve(true));

  const show = useCallback((change: (items: ipc.LibraryItem[]) => ipc.LibraryItem[]) => {
    // Kept in step by hand, because saving can't wait for the next time this is drawn.
    latest.current = change(latest.current ?? []);
    setItems(latest.current);
  }, []);

  const load = useCallback(async () => {
    try {
      const [found, reading] = await Promise.all([ipc.library(), ipc.reading()]);
      places.load(reading);
      const mine = new Map(latest.current?.map(item => [item.id, item]));
      show(() =>
        found.map(item => ({ ...item, ...(unsaved.current.has(item.id) ? detailsOf(mine.get(item.id) ?? item) : {}) })),
      );
      setProblem('');
    } catch (error) {
      setProblem(explain(error));
    }
  }, [show, places]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new revision means that something may have come back from the trash.
  useEffect(() => {
    if (!active) return;
    void load();
    // Files can be put into the Library's folder by other programs.
    addEventListener('focus', load);
    return () => removeEventListener('focus', load);
  }, [active, load, vault.revision]);

  /** Returns false if the latest changes aren't saved. */
  const flush = useCallback(() => {
    clearTimeout(timer.current);
    saving.current = saving.current.then(async () => {
      for (const id of [...unsaved.current]) {
        unsaved.current.delete(id);
        const item = latest.current?.find(i => i.id === id);
        if (!item) continue;
        try {
          await ipc.updateLibraryItem(id, detailsOf(item));
        } catch (error) {
          if (ipc.codeOf(error) === 'not_found') continue;
          unsaved.current.add(id);
          say(`“${item.title}” couldn’t be saved. ${explain(error)}`);
          return false;
        }
      }
      return places.flush();
    });
    return saving.current;
  }, [say, places]);

  const actions = useMemo(() => {
    const update = (id: string, change: Partial<Details>) => {
      show(all => all.map(item => (item.id === id ? { ...item, ...change } : item)));
      unsaved.current.add(id);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), SAVE_AFTER_MS);
    };
    /** Fills in what YouTube knows, unless the title was edited while it answered. */
    const lookUp = (id: string, url: string | null, title: string) => {
      const video = youtubeId(url);
      if (!video) return;
      ipc.videoDetails(video).then(
        found => {
          if (latest.current?.find(item => item.id === id)?.title === title) update(id, found);
        },
        // Without a connection the card keeps its first title.
        () => {},
      );
    };
    const insert = (added: ipc.LibraryItem[]) => {
      const ids = new Set(added.map(item => item.id));
      show(all => [...added, ...all.filter(item => !ids.has(item.id))]);
    };
    return {
      update,
      insert,
      lookUp,
      /** Returns nothing if it couldn't be added. */
      add: async (details: Details) => {
        try {
          const item = await ipc.addToLibrary(details);
          insert([item]);
          lookUp(item.id, item.url, item.title);
          return item;
        } catch (error) {
          say(explain(error));
          return undefined;
        }
      },
      /** Lets the user pick the file of an item that lost it. */
      findFile: async (id: string) => {
        const found = await ipc.findLibraryFile(id);
        if (!found) return;
        forgetCover(id);
        show(all => all.map(item => (item.id === id ? { ...found, ...detailsOf(item) } : item)));
        stopAudio(id);
        // It can be another version of the recording. It is measured again when it plays.
        if (found.kind === 'recording') update(id, { seconds: null, peaks: null });
      },
      /** Puts them all in one topic, or in none. */
      sort: (moving: ipc.LibraryItem[], topic: string | null) => {
        const changed = moving.filter(item => item.topic !== topic);
        const [first] = changed;
        if (!first) return;
        for (const { id } of changed) update(id, { topic });
        const one = changed.length === 1;
        const what = one ? `“${nameOfItem(first)}”` : count(changed.length, 'item');
        say(`${what} ${one ? 'is' : 'are'} now ${topic === null ? 'unsorted' : `in ${topic}`}`, async () => {
          for (const item of changed) update(item.id, { topic: item.topic });
        });
      },
      remove: async (going: ipc.LibraryItem[]) => {
        for (const { id } of going) stopAudio(id);
        // First, or a late save would be refused.
        await flush();
        const ids = new Set(going.map(item => item.id));
        show(all => all.filter(other => !ids.has(other.id)));
        await removeResources(going);
      },
    };
  }, [flush, removeResources, say, show]);

  const topics = useMemo(() => topicsFor(items ?? [], vault), [items, vault]);
  return { items, topics, problem, places, load, flush, ...actions };
}
export type Library = ReturnType<typeof useLibrary>;
