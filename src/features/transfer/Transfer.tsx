import { roomOf } from '../../ipc';
import { explain, fileSize } from '../../lib/words';
import { Dialog } from '../../ui/Dialog';
import type { Vault } from '../vault/model';
import type { VaultStore } from '../vault/useVault';
import { Export } from './Export';
import { Import } from './Import';
import { Restore } from './Restore';
import type { Transfers } from './useTransfers';

interface Props {
  transfers: Transfers;
  vault: Vault;
  store: VaultStore;
  home: string | null;
  /** Folders that aren't offered as a place. */
  hidden: string[];
  /** Saves what the vault doesn't, such as the dashboard. */
  flush: () => Promise<unknown>;
  /** Reads it again after it changed. */
  reload: () => Promise<void>;
  /** Back to the settings. */
  onBack: () => void;
  onClose: () => void;
}

/** The dialog for whatever is being imported, exported or restored. */
export function Transfer({ transfers, vault, store, home, hidden, flush, reload, onBack, onClose }: Props) {
  const { job, open } = transfers;
  const onTrouble = (title: string, error: unknown) => open({ kind: 'trouble', title, error });
  switch (job?.kind) {
    case 'import':
      return (
        <Import
          found={job.found}
          vault={vault}
          home={home}
          hidden={hidden}
          onImport={store.importNotes}
          onTrouble={onTrouble}
          onBack={onBack}
          onClose={onClose}
        />
      );
    case 'export':
      return (
        <Export
          home={home}
          onExport={async (files, history) => {
            await flush();
            return store.exportVault(files, history);
          }}
          onTrouble={onTrouble}
          onBack={onBack}
          onClose={onClose}
        />
      );
    case 'restore':
      return (
        <Restore
          onRestore={async backup => {
            await flush();
            await store.restoreBackup(backup, reload);
          }}
          onTrouble={onTrouble}
          onBack={onBack}
          onClose={onClose}
        />
      );
    case 'trouble':
      return <Trouble title={job.title} error={job.error} onBack={onBack} />;
    default:
      return null;
  }
}

function Trouble({ title, error, onBack }: { title: string; error: unknown; onBack: () => void }) {
  const room = roomOf(error);
  return (
    <Dialog soft className="transfer" role="alertdialog" aria-labelledby="transfer-title" onClose={onBack}>
      <h2 id="transfer-title">{title}</h2>
      {room ? (
        <p>
          It needs <b>{fileSize(room.needed)}</b>, and the disk has <b>{fileSize(room.free)}</b> free. Free up some
          space and try again.
        </p>
      ) : (
        <p>{explain(error)}</p>
      )}
      <div className="buttons">
        <button type="button" className="primary" data-autofocus onClick={onBack}>
          Close
        </button>
      </div>
    </Dialog>
  );
}
