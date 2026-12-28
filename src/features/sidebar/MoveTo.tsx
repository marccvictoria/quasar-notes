import { useState } from 'react';
import type { Item } from '../../ipc';
import { count } from '../../lib/words';
import { Dialog } from '../../ui/Dialog';
import { useListKeys } from '../../ui/hooks';
import { ATOMIC, ATTACHMENTS, canMove, isHidden, nameOf, parentOf, type Vault, within } from '../vault/model';

export function MoveTo({
  vault,
  items,
  name,
  hidden,
  onMove,
  onClose,
}: {
  vault: Vault;
  items: Item[];
  /** What the prompt calls them. */
  name: string;
  hidden: string[];
  onMove: (folder: string) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState('');
  const wanted = q.trim().toLowerCase();
  // It has a job in Quasar, so it's offered before it exists. A folder can't be moved into one
  // that isn't there, because only notes create their folder.
  const special = items.some(item => item.isFolder) || vault.folders.includes(ATOMIC) ? [] : [ATOMIC];
  const hits = ['', ...vault.folders, ...special].filter(
    folder =>
      !(within(folder, ATTACHMENTS) && isHidden(folder, hidden)) &&
      items.some(item => canMove(item, folder)) &&
      !items.some(item => item.isFolder && within(folder, item.path)) &&
      (folder || 'top of the vault').toLowerCase().includes(wanted),
  );
  const pick = (i: number) => {
    const folder = hits[i];
    onClose();
    if (folder !== undefined) onMove(folder);
  };
  const keys = useListKeys(hits.length, pick, onClose);
  const prompt = `Move ${name} to`;
  return (
    <Dialog soft className="palette move" label={`Move ${name}`} onClose={onClose} onKeyDown={keys.onKeyDown}>
      <input
        {...keys.field}
        data-autofocus
        aria-label={prompt}
        placeholder={`${prompt}…`}
        value={q}
        onChange={e => {
          setQ(e.target.value);
          keys.setIndex(0);
        }}
      />
      {!hits.length && <p className="nothing">No folder matches “{q}”.</p>}
      <div className="hits" {...keys.list('Folders')}>
        {hits.map((folder, i) => (
          <button key={folder} {...keys.option(i)} onClick={() => pick(i)}>
            <strong>{folder ? nameOf(folder) : 'Top of the vault'}</strong>
            <span>
              {folder === ATOMIC && isHidden(folder, hidden) ? 'Hidden from the sidebar. ' : ''}
              {parentOf(folder) ? `In ${parentOf(folder)}, ` : ''}
              {count(vault.notesIn(folder).length, 'note')}
            </span>
          </button>
        ))}
      </div>
    </Dialog>
  );
}
