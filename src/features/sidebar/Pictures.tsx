import { type CSSProperties, type KeyboardEvent, useEffect, useState } from 'react';
import type { Item } from '../../ipc';
import { explain } from '../../lib/words';
import { Dialog } from '../../ui/Dialog';
import { Icon, MoreIcon } from '../../ui/Icon';
import { pictureUrl } from '../library/files';
import { nameOf } from '../vault/model';

/**
 * A picture in the Attachments folder. It has no `data-key`, because it can't be selected or
 * dragged like a note, so nothing can be dropped beside it either.
 */
export function PictureRow({
  path,
  depth,
  onOpen,
  onMenu,
  onKeyDown,
}: {
  path: string;
  depth: number;
  onOpen: (path: string) => void;
  onMenu: (menu: { x: number; y: number; of: Item }) => void;
  onKeyDown: (path: string) => (e: KeyboardEvent<HTMLElement>) => void;
}) {
  const name = nameOf(path);
  const of = { path, isFolder: false };
  return (
    <div className="entry" style={{ '--depth': depth } as CSSProperties}>
      <button
        type="button"
        className="row leaf"
        data-picture={path}
        onClick={() => onOpen(path)}
        onKeyDown={onKeyDown(path)}
        onContextMenu={e => {
          e.preventDefault();
          const box = e.currentTarget.getBoundingClientRect();
          // The menu key reports no position.
          onMenu({ of, x: e.clientX || box.x + 24, y: e.clientY || box.bottom });
        }}
      >
        <Icon name="image" />
        <span>{name}</span>
      </button>
      <button
        type="button"
        className="tool small more"
        tabIndex={-1}
        aria-label={`Actions for ${name}`}
        aria-haspopup="menu"
        onClick={e => {
          const box = e.currentTarget.getBoundingClientRect();
          onMenu({ of, x: box.x, y: box.bottom + 4 });
        }}
      >
        <MoreIcon />
      </button>
    </div>
  );
}

/** Shows a picture at the size that fits the window. */
export function PictureDialog({ path, onClose }: { path: string; onClose: () => void }) {
  const [url, setUrl] = useState('');
  const [problem, setProblem] = useState('');
  const name = nameOf(path);
  useEffect(() => {
    let live = true;
    let made = '';
    pictureUrl(path).then(
      address => {
        if (!live) return URL.revokeObjectURL(address);
        made = address;
        setUrl(address);
      },
      error => live && setProblem(explain(error)),
    );
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [path]);
  return (
    <Dialog className="picture" label={name} onClose={onClose}>
      <header>
        <strong>{name}</strong>
        <button type="button" className="tool" aria-label="Close" onClick={onClose}>
          <Icon name="close" />
        </button>
      </header>
      {problem ? (
        <p role="alert">{problem}</p>
      ) : (
        url && <img src={url} alt={name} onError={() => setProblem('This file isn’t a picture Quasar can read.')} />
      )}
    </Dialog>
  );
}
