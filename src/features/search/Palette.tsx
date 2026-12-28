import { motion, useIsPresent } from 'motion/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { type Hit, search } from '../../ipc';
import { explain } from '../../lib/words';
import { useDialogFocus, useListKeys } from '../../ui/hooks';
import { spring } from '../../ui/motion';
import { parentOf, type Vault } from '../vault/model';

const RECENT = 7;

export function Palette({
  vault,
  onClose,
  onOpen,
  onCreate,
}: {
  vault: Vault;
  onClose: () => void;
  onOpen: (path: string, inNewTab: boolean) => void;
  onCreate: (title: string, inNewTab: boolean) => void;
}) {
  const ref = useDialogFocus<HTMLDivElement>();
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Hit[]>([]);
  const [problem, setProblem] = useState('');
  const title = q.trim();
  // Opened again before it finished closing: the same panel comes back, so it has to start over.
  const present = useIsPresent();
  useEffect(() => {
    if (!present) return;
    setQ('');
    ref.current?.querySelector('input')?.focus();
  }, [present, ref]);

  useEffect(() => {
    if (!title) {
      setFound([]);
      setProblem('');
      return;
    }
    // Answers can arrive out of order. Only the last question counts.
    let live = true;
    search(title).then(
      hits => {
        if (!live) return;
        setFound(hits);
        setProblem('');
      },
      error => live && setProblem(explain(error)),
    );
    return () => {
      live = false;
    };
  }, [title]);

  const recent = useMemo(
    () =>
      vault.notes
        .toSorted((a, b) => b.modified - a.modified)
        .slice(0, RECENT)
        .map(({ path, title }) => ({ path, title, excerpt: parentOf(path) || 'Top of the vault' })),
    [vault.notes],
  );
  const hits = title ? found : recent;

  const pick = (i: number, inNewTab = false) => {
    const hit = hits[i];
    // Lets go of the keyboard now, so the note can have it before the panel is gone.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    onClose();
    if (hit) onOpen(hit.path, inNewTab);
    else if (title) onCreate(title, inNewTab);
  };
  const keys = useListKeys(hits.length + (title ? 1 : 0), pick, onClose);

  // Nothing behind the panel is blocked: a click outside closes it and still lands where you aimed.
  const dismiss = useRef(onClose);
  dismiss.current = onClose;
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      const target = e.target as Element;
      if (!ref.current?.contains(target) && !target.closest('[data-search]')) dismiss.current();
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [ref]);
  useEffect(() => {
    ref.current?.querySelector(`[data-hit="${keys.index}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [keys.index, ref]);

  const hitProps = (i: number) => ({
    ...keys.option(i),
    'data-hit': i,
    onClick: (e: React.MouseEvent) => pick(i, e.metaKey || e.ctrlKey),
  });
  return (
    <motion.div
      className="scrim clear"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.12 }}
    >
      <motion.div
        ref={ref}
        className="palette"
        role="dialog"
        aria-label="Search notes"
        initial={{ scale: 0.97, y: -8 }}
        animate={{ scale: 1, y: 0 }}
        exit={{ scale: 0.97, y: -8, transition: { duration: 0.12 } }}
        transition={spring}
        onKeyDown={e => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            pick(keys.index, true);
          } else keys.onKeyDown(e);
        }}
      >
        <input
          {...keys.field}
          data-autofocus
          placeholder="Search notes"
          aria-label="Search notes"
          value={q}
          onChange={e => {
            setQ(e.target.value);
            keys.setIndex(0);
          }}
        />
        {problem && (
          <p className="nothing" role="alert">
            {problem}
          </p>
        )}
        {!title && !hits.length && <p className="nothing">There are no notes yet. Type a title to start one.</p>}
        <div className="hits" {...keys.list('Notes')}>
          {hits.map((hit, i) => (
            <button key={hit.path} {...hitProps(i)}>
              <strong>{hit.title}</strong>
              <span>{hit.excerpt || parentOf(hit.path)}</span>
            </button>
          ))}
          {title && (
            <button {...hitProps(hits.length)}>
              <strong>New note: {title}</strong>
              <span>Goes to the top of the vault</span>
            </button>
          )}
        </div>
      </motion.div>
    </motion.div>
  );
}
