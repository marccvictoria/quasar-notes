import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type About,
  about,
  checkForUpdate,
  codeOf,
  downloadUpdate,
  installUpdate,
  onUpdateProgress,
  type ReleaseNotes,
  stopUpdate,
} from '../../ipc';

const DAY_MS = 24 * 60 * 60 * 1000;
const LOOK_AGAIN_MS = 60 * 60 * 1000;

export type Phase =
  | { at: 'idle' }
  | { at: 'checking' }
  | { at: 'loading'; share: number | null }
  | { at: 'ready' }
  | { at: 'failed'; during: 'check' | 'download' | 'install'; code: string };

/**
 * What is known about newer versions. It belongs to the window, so that a download goes on while
 * Settings is closed. `daily` asks once a day; without it, only `check` goes online.
 */
export function useUpdates(daily: boolean) {
  const [facts, setFacts] = useState<About | null>(null);
  const [phase, setPhase] = useState<Phase>({ at: 'idle' });
  const busy = useRef(false);

  useEffect(() => {
    let live = true;
    about().then(
      found => live && setFacts(found),
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);
  useEffect(
    () =>
      onUpdateProgress(({ done, total }) =>
        setPhase(phase => (phase.at === 'loading' ? { at: 'loading', share: total ? done / total : null } : phase)),
      ),
    [],
  );

  const ask = useCallback(async (quietly: boolean) => {
    if (busy.current) return;
    busy.current = true;
    if (!quietly) setPhase({ at: 'checking' });
    try {
      const lastCheck = await checkForUpdate();
      setFacts(facts => facts && { ...facts, lastCheck });
      setPhase({ at: 'idle' });
    } catch (error) {
      // Nobody asked for the daily one, and it tries again within the hour.
      if (!quietly) setPhase({ at: 'failed', during: 'check', code: codeOf(error) });
    } finally {
      busy.current = false;
    }
  }, []);

  const known = facts !== null;
  const last = useRef(0);
  last.current = facts?.lastCheck?.at ?? 0;
  const waiting = phase.at === 'ready' || phase.at === 'loading';
  useEffect(() => {
    if (!daily || !known || waiting) return;
    const look = () => {
      // A clock that was set back would otherwise put it off for good.
      if (Math.abs(Date.now() - last.current) >= DAY_MS) void ask(true);
    };
    look();
    const timer = setInterval(look, LOOK_AGAIN_MS);
    return () => clearInterval(timer);
  }, [daily, known, waiting, ask]);

  const download = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setPhase({ at: 'loading', share: 0 });
    try {
      await downloadUpdate();
      setPhase({ at: 'ready' });
    } catch (error) {
      const code = codeOf(error);
      setPhase(code === 'stopped' ? { at: 'idle' } : { at: 'failed', during: 'download', code });
    } finally {
      busy.current = false;
    }
  }, []);
  const install = useCallback(async () => {
    try {
      await installUpdate();
    } catch (error) {
      setPhase({ at: 'failed', during: 'install', code: codeOf(error) });
    }
  }, []);

  const found: ReleaseNotes | null = facts?.lastCheck?.found ?? null;
  return useMemo(
    () => ({
      facts,
      found,
      phase,
      check: () => void ask(false),
      download: () => void download(),
      stop: () => void stopUpdate().catch(() => {}),
      install: () => void install(),
    }),
    [facts, found, phase, ask, download, install],
  );
}
export type Updates = ReturnType<typeof useUpdates>;
