import { useCallback, useMemo, useRef, useState } from 'react';
import * as ipc from '../../ipc';

/** What the dialog shows. */
export type Job =
  /** Nothing until Quasar has looked through what was picked. */
  | { kind: 'import'; found: ipc.ImportView | null }
  | { kind: 'export' }
  | { kind: 'restore' }
  | { kind: 'trouble'; title: string; error: unknown };

/** Import, export and restore, each in a dialog that takes the place of the settings. */
export function useTransfers(show: () => void, back: () => void) {
  const [job, setJob] = useState<Job | null>(null);
  const picking = useRef(false);
  const open = useCallback(
    (next: Job) => {
      setJob(next);
      show();
    },
    [show],
  );

  const startImport = useCallback(
    async (from: ipc.ImportFrom) => {
      // The system's picker is up already.
      if (picking.current) return;
      picking.current = true;
      let looking = false;
      const stop = ipc.onTransferProgress(({ total }) => {
        if (total || looking) return;
        looking = true;
        open({ kind: 'import', found: null });
      });
      try {
        const found = await ipc.chooseImport(from);
        if (found) open({ kind: 'import', found });
      } catch (error) {
        if (ipc.codeOf(error) === 'stopped') back();
        else open({ kind: 'trouble', title: importTrouble(error), error });
      } finally {
        stop();
        picking.current = false;
      }
    },
    [open, back],
  );
  const startExport = useCallback(() => open({ kind: 'export' }), [open]);
  const startRestore = useCallback(() => open({ kind: 'restore' }), [open]);
  return useMemo(
    () => ({ job, open, startImport, startExport, startRestore }),
    [job, open, startImport, startExport, startRestore],
  );
}
export type Transfers = ReturnType<typeof useTransfers>;

export const importTrouble = (error: unknown) =>
  ipc.roomOf(error) ? 'There isn’t enough room to import these notes' : 'Quasar can’t import this';
