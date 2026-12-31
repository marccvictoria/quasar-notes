import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as ipc from '../../ipc';
import { explain } from '../../lib/words';

const SAVE_AFTER_MS = 400;

const starting = (): ipc.Bookshelf => ({
  order: 'topic',
  shelves: [[{ id: 'first-plant', gap: 22 }]],
  byHand: null,
  things: (['plant', 'david', 'lamp', 'hourglass'] as const).map(kind => ({ id: `first-${kind}`, kind })),
  pets: [
    { id: 'first-cat', kind: 'cat', coat: 0, name: 'Mochi' },
    { id: 'first-corgi', kind: 'corgi', coat: 0, name: 'Biscuit' },
    { id: 'first-duck', kind: 'duck', coat: 0, name: 'Pip' },
  ],
  roam: true,
});

/** How the bookshelf is arranged, shared by every tab that shows it and saved shortly after each change. */
export function useBookshelf(say: (text: string) => void) {
  const [shelf, setShelf] = useState<ipc.Bookshelf | null>(null);
  const [problem, setProblem] = useState('');
  /** What is in the database. Only something else has to be saved. */
  const saved = useRef<ipc.Bookshelf | null>(null);
  const latest = useRef(shelf);
  latest.current = shelf;
  const saving = useRef<Promise<boolean>>(Promise.resolve(true));

  const load = useCallback(async () => {
    try {
      const found = (await ipc.bookshelf()) ?? starting();
      saved.current = found;
      setProblem('');
      setShelf(found);
    } catch (error) {
      // Showing the usual one instead would end in saving it over the user's own.
      setProblem(explain(error));
    }
  }, []);
  useEffect(() => void load(), [load]);

  /** Returns false if the latest changes aren't saved. */
  const flush = useCallback(() => {
    saving.current = saving.current.then(async () => {
      const now = latest.current;
      if (!now || now === saved.current) return true;
      try {
        await ipc.saveBookshelf(now);
        saved.current = now;
        return true;
      } catch (error) {
        say(`Your bookshelf couldn’t be saved. ${explain(error)}`);
        return false;
      }
    });
    return saving.current;
  }, [say]);
  useEffect(() => {
    if (!shelf || shelf === saved.current) return;
    const timer = setTimeout(() => void flush(), SAVE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [shelf, flush]);

  const change = useCallback(
    (part: Partial<ipc.Bookshelf> | ((old: ipc.Bookshelf) => Partial<ipc.Bookshelf>)) =>
      setShelf(old => old && { ...old, ...(typeof part === 'function' ? part(old) : part) }),
    [],
  );
  return useMemo(() => ({ shelf, problem, load, flush, change }), [shelf, problem, load, flush, change]);
}
export type BookshelfStore = ReturnType<typeof useBookshelf>;
