import { AnimatePresence } from 'motion/react';
import { useEffect, useState } from 'react';
import { type TrashItem, trashed } from '../../ipc';
import { count, explain, inWords, when } from '../../lib/words';
import { Dialog } from '../../ui/Dialog';
import { Icon } from '../../ui/Icon';
import { kinds } from '../library/model';
import { nameOf, parentOf, stem } from '../vault/model';
import type { VaultStore } from '../vault/useVault';

const title = (item: TrashItem) =>
  item.library ? item.library.title || 'Untitled' : item.isFolder ? nameOf(item.path) : stem(item.path);

function detail(item: TrashItem) {
  if (item.library) return `${kinds[item.library.kind].one} from the Library`;
  const from = parentOf(item.path) || 'the top of the vault';
  if (!item.isFolder) return `From ${from}`;
  return `${item.notes ? `Folder with ${count(item.notes, 'note')}` : 'Empty folder'}, from ${from}`;
}

/** Pictures from the Attachments folder come here too. */
const isPicture = (item: TrashItem) => !item.library && !item.isFolder && !/\.md$/i.test(item.path);

export function Trash({ store, active }: { store: VaultStore; active: boolean }) {
  const { revision } = store.vault;
  const [items, setItems] = useState<TrashItem[] | null>(null);
  const [problem, setProblem] = useState('');
  const [asking, setAsking] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new revision means the trash may have changed.
  useEffect(() => {
    if (!active) return;
    let live = true;
    trashed().then(
      found => {
        if (!live) return;
        setItems(found);
        setProblem('');
      },
      error => live && setProblem(explain(error)),
    );
    return () => {
      live = false;
    };
  }, [active, revision]);

  const notes = items?.reduce((n, item) => n + item.notes, 0) ?? 0;
  const kept = items?.filter(item => item.library).length ?? 0;
  const pictures = items?.filter(isPicture).length ?? 0;
  const all = [
    notes && count(notes, 'note'),
    pictures && count(pictures, 'picture'),
    kept && `${count(kept, 'item')} from the Library`,
  ].filter(part => typeof part === 'string');
  return (
    <section className="trash">
      <header>
        <h1>Trash</h1>
        {!!items?.length && (
          <button type="button" className="secondary small" onClick={() => setAsking(true)}>
            Empty trash…
          </button>
        )}
      </header>
      {problem ? (
        <p role="alert">{problem}</p>
      ) : items && !items.length ? (
        <p>The trash is empty. Anything you delete waits here until you empty it.</p>
      ) : (
        items && (
          <>
            <p>Nothing here is deleted until you empty the trash.</p>
            <ul>
              {items.map(item => (
                <li key={item.id}>
                  <Icon name={item.library?.kind ?? (item.isFolder ? 'folder' : isPicture(item) ? 'image' : 'note')} />
                  <div>
                    <strong>{title(item)}</strong>
                    <span>{detail(item)}</span>
                  </div>
                  <time dateTime={new Date(item.at).toISOString()}>{when(item.at)}</time>
                  <button
                    type="button"
                    className="secondary small"
                    aria-label={`Restore ${title(item)}`}
                    onClick={() => store.restore(item)}
                  >
                    Restore
                  </button>
                </li>
              ))}
            </ul>
          </>
        )
      )}
      <AnimatePresence>
        {asking && (
          <Dialog
            className="ask"
            role="alertdialog"
            aria-labelledby="ask-title"
            aria-describedby="ask-text"
            onClose={() => setAsking(false)}
          >
            <h2 id="ask-title">Delete {all.length ? inWords(all) : 'these folders'} for good?</h2>
            <p id="ask-text">You can’t undo this. Your review history is kept.</p>
            <div className="buttons">
              <button type="button" className="secondary" data-autofocus onClick={() => setAsking(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="primary danger"
                onClick={() => {
                  setAsking(false);
                  void store.emptyTrash();
                }}
              >
                Delete
              </button>
            </div>
          </Dialog>
        )}
      </AnimatePresence>
    </section>
  );
}
