import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as ipc from '../../ipc';
import { localTime } from '../../lib/time';
import { explain } from '../../lib/words';
import type { VaultStore } from '../vault/useVault';

const NONE: ipc.Reviews = { due: [], waiting: 0, reviewed: 0, history: [], known: [], streak: 0 };
/** Timers can fire a little early, and yesterday's date would then be used once more. */
const PAST_MIDNIGHT_MS = 1000;

/** Today's cards. Rust works them out again after every answer and every change to the notes. */
export function useReviews({ vault, drafts, say, sync }: VaultStore, newCards: number | null) {
  const [reviews, setReviews] = useState<ipc.Reviews | null>(null);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const found = await ipc.reviews(newCards);
      // An answer given meanwhile knows better.
      if (latest.current === mine) setReviews(found);
    } catch (error) {
      if (latest.current === mine) say(`Today’s cards couldn’t be read. ${explain(error)}`);
    }
  }, [say, newCards]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new revision means the cards may have changed.
  useEffect(() => void load(), [load, vault.revision]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const wait = () => {
      const { now, dayEnds } = localTime();
      timer = setTimeout(
        () => {
          void load();
          wait();
        },
        dayEnds - now + PAST_MIDNIGHT_MS,
      );
    };
    wait();
    // Timers stand still while a computer sleeps.
    const onFocus = () => void load();
    addEventListener('focus', onFocus);
    return () => {
      clearTimeout(timer);
      removeEventListener('focus', onFocus);
    };
  }, [load]);

  /** Saves an answer. Returns what is left, and throws if it wasn't saved. */
  const rate = useCallback(
    async (card: ipc.DueCard, answer: ipc.Answer) => {
      // The card may be in a note with edits that aren't in the file yet.
      await drafts.flush();
      const left = await ipc.reviewCard(card.note, card.key, answer, newCards);
      latest.current++;
      setReviews(left);
      // Its note now has an ID for it, which an open editor has to learn about.
      if (!card.id) void sync();
      return left;
    },
    [drafts, sync, newCards],
  );

  return useMemo(() => ({ ...(reviews ?? NONE), ready: reviews !== null, load, rate }), [reviews, load, rate]);
}
export type ReviewStore = ReturnType<typeof useReviews>;
