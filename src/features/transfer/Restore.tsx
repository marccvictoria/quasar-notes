import { useEffect, useRef, useState } from 'react';
import * as ipc from '../../ipc';
import { count, when } from '../../lib/words';
import { Dialog } from '../../ui/Dialog';

const TITLE = 'Quasar couldn’t restore your review history';

export function Restore({
  onRestore,
  onTrouble,
  onBack,
  onClose,
}: {
  onRestore: (backup: ipc.SnapshotInfo) => Promise<void>;
  onTrouble: (title: string, error: unknown) => void;
  onBack: () => void;
  onClose: () => void;
}) {
  const [found, setFound] = useState<ipc.Backups | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const failed = useRef(onTrouble);
  failed.current = onTrouble;
  useEffect(() => {
    ipc.backups().then(setFound, error => failed.current(TITLE, error));
  }, []);
  const picked = found?.snapshots.find(backup => backup.name === name) ?? found?.snapshots[0];
  const lost = found && picked ? found.reviews - picked.reviews : 0;
  const restore = async () => {
    if (!picked) return;
    setBusy(true);
    try {
      await onRestore(picked);
      onClose();
    } catch (error) {
      onTrouble(TITLE, error);
    }
  };
  return (
    <Dialog soft className="transfer" aria-labelledby="transfer-title" onClose={() => busy || onBack()}>
      <h2 id="transfer-title">Restore review history</h2>
      <p>Go back to how things were when a backup was made. Your notes don’t change.</p>
      {found && !picked && <p className="fine">There are no backups that can be read.</p>}
      {found && picked && (
        <>
          <fieldset className="backups">
            <legend className="sr-only">Backup</legend>
            {found.snapshots.map(backup => (
              <label key={backup.name}>
                <input type="radio" name="backup" checked={picked === backup} onChange={() => setName(backup.name)} />
                <strong>
                  {when(backup.at)}
                  {backup.beforeUpdate && <small>Before an update</small>}
                </strong>
                <span>{count(backup.reviews, 'review')}</span>
              </label>
            ))}
          </fieldset>
          <div className="effect" aria-live="polite">
            <p>
              {lost > 0 && (
                <>
                  The <b>{count(lost, 'review')}</b> you’ve done since then won’t count, and{' '}
                  {lost === 1 ? 'that card comes' : 'those cards come'} back sooner.
                </>
              )}
              {lost === 0 && 'It has as many reviews as you have now.'}
              {lost < 0 && (
                <>
                  It has <b>{count(-lost, 'review')}</b> more than you have now.
                </>
              )}
            </p>
            <p>
              Test results, your Dashboard layout, what blocks saved and Library details go back to that moment too.
              Files you’ve added since stay in the vault.
            </p>
          </div>
          <p className="fine">Quasar backs up what you have now first, so you can come back to it.</p>
        </>
      )}
      <div className="buttons">
        <button type="button" className="secondary" disabled={busy} onClick={onBack}>
          Cancel
        </button>
        <button type="button" className="primary" disabled={!picked || busy} onClick={restore}>
          Restore
        </button>
      </div>
    </Dialog>
  );
}
