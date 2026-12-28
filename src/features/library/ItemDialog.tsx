import { motion } from 'motion/react';
import { useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { codeOf, type LibraryItem, openLink } from '../../ipc';
import { explain } from '../../lib/words';
import { GrowingText } from '../../ui/GrowingText';
import { opener, useDialogFocus } from '../../ui/hooks';
import { Icon } from '../../ui/Icon';
import { spring } from '../../ui/motion';
import { type From, Media, Pin } from './Card';
import { kindOrder, kinds, nameOfItem, opensIn, readLink, type Tint, tints, UNSORTED } from './model';
import { useItemLinks } from './useItemLinks';
import type { Library } from './useLibrary';

const WIDTH = 560;
const colorName = (tint: Tint) => (tint === 'none' ? 'No color' : tint.charAt(0).toUpperCase() + tint.slice(1));
const OPEN = { pdf: 'Read', video: 'Watch', image: 'View', recording: 'Play', book: 'Open', article: 'Open' };

/** Everything about an item. Grows out of the card it came from and shrinks back into it. */
export function ItemDialog({
  item,
  from,
  library,
  onClose,
  onShow,
  onNote,
}: {
  item: LibraryItem;
  from: From | null;
  library: Library;
  onClose: () => void;
  onShow: (item: LibraryItem) => void;
  onNote: (path: string, inNewTab: boolean) => void;
}) {
  const ref = useDialogFocus<HTMLDivElement>();
  const [link, setLink] = useState(item.url ?? '');
  const [problem, setProblem] = useState('');
  // A title on its own was just typed, so the author comes next.
  const fresh = useRef(!item.url && !item.file && !item.by).current;
  const set = (change: Parameters<Library['update']>[1]) => library.update(item.id, change);
  const away = useMemo(
    () =>
      from
        ? {
            opacity: 0,
            x: from.x - innerWidth / 2,
            y: from.y - innerHeight / 2,
            scale: Math.min(1, from.width / WIDTH),
          }
        : { opacity: 0, x: 0, y: 14, scale: 0.95 },
    [from],
  );

  const saveLink = () => {
    const url = readLink(link);
    if (link.trim() && !url) return setProblem('That doesn’t look like a web address.');
    setProblem('');
    if (url === item.url) return;
    setLink(url ?? '');
    set({ url });
    if (!item.title.trim()) library.lookUp(item.id, url, item.title);
  };
  const how = opensIn(item);
  return createPortal(
    <motion.div
      className="scrim soft"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18 }}
      onPointerDown={e => e.target === e.currentTarget && onClose()}
    >
      <motion.div
        ref={ref}
        className="res detail"
        data-tint={item.tint}
        data-kind={item.kind}
        role="dialog"
        aria-modal="true"
        aria-label={nameOfItem(item)}
        tabIndex={-1}
        initial={away}
        animate={{ opacity: 1, x: 0, y: 0, scale: 1 }}
        exit={away}
        transition={spring}
        onKeyDown={e => {
          if (e.key !== 'Escape') return;
          e.stopPropagation();
          onClose();
        }}
      >
        <div className="detail-scroll">
          <Media item={item} library={library} large />
          <div className="detail-text">
            <GrowingText
              className="detail-title"
              aria-label="Title"
              placeholder="Title"
              value={item.title}
              onChange={title => set({ title: title.replace(/\n/g, ' ') })}
            />
            <input
              className="detail-by"
              {...(fresh ? { 'data-autofocus': true } : {})}
              aria-label="Author or source"
              placeholder="Author or source"
              value={item.by}
              onChange={e => set({ by: e.target.value })}
            />
            <GrowingText
              className="detail-note"
              aria-label="Note"
              placeholder="Why is this worth keeping?"
              value={item.note}
              onChange={note => set({ note })}
            />
            {item.missing && <Lost item={item} library={library} />}
            <div className="fields">
              <TopicField item={item} library={library} />
              {/* A file can't become something else or gain a link. */}
              {!item.file && (
                <>
                  <label>
                    Type
                    <select
                      value={item.kind}
                      onChange={e => set({ kind: kindOrder.find(kind => kind === e.target.value) ?? item.kind })}
                    >
                      {kindOrder
                        .filter(kind => kind !== 'recording' && kind !== 'image')
                        .map(kind => (
                          <option key={kind} value={kind}>
                            {kinds[kind].one}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label className="wide-field">
                    Link
                    <input
                      inputMode="url"
                      placeholder="None"
                      value={link}
                      aria-invalid={problem !== ''}
                      onChange={e => setLink(e.target.value)}
                      onBlur={saveLink}
                      onKeyDown={e => {
                        if (e.key === 'Enter') e.currentTarget.blur();
                      }}
                    />
                  </label>
                </>
              )}
            </div>
            {problem && (
              <p className="error" role="alert">
                {problem}
              </p>
            )}
            <LinkedFrom item={item} onNote={onNote} />
          </div>
        </div>
        <footer>
          {/* biome-ignore lint/a11y/useSemanticElements: a fieldset can't be laid out like this everywhere. */}
          <div className="tints" role="group" aria-label="Card color">
            {tints.map(tint => (
              <button
                key={tint}
                type="button"
                data-tint={tint}
                aria-label={colorName(tint)}
                title={colorName(tint)}
                aria-pressed={item.tint === tint}
                onClick={() => set({ tint })}
              />
            ))}
          </div>
          <button
            type="button"
            className="tool"
            aria-label="Move to Trash"
            title="Move to Trash"
            onClick={() => {
              onClose();
              void library.remove([item]);
            }}
          >
            <Icon name="trash" />
          </button>
          <Pin item={item} library={library} />
          {how === 'pane' && (
            <button
              type="button"
              className="secondary small"
              onClick={() => {
                onClose();
                onShow(item);
              }}
            >
              {OPEN[item.kind]} beside notes
            </button>
          )}
          {how === 'browser' && item.url && (
            <button
              type="button"
              className="secondary small"
              onClick={() => item.url && openLink(item.url).catch(error => setProblem(explain(error)))}
            >
              Open link
            </button>
          )}
          <button type="button" className="primary small" onClick={onClose}>
            Done
          </button>
        </footer>
      </motion.div>
    </motion.div>,
    document.body,
  );
}

/** Says that the file is gone and lets the user point to it. */
function Lost({ item, library }: { item: LibraryItem; library: Library }) {
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const find = async () => {
    setBusy(true);
    setProblem('');
    try {
      await library.findFile(item.id);
    } catch (error) {
      setProblem(
        codeOf(error) === 'unsupported_file'
          ? `That isn’t ${{ pdf: 'a PDF', image: 'an image' }[item.kind as string] ?? 'a sound file'}. Pick the file that belongs here.`
          : explain(error),
      );
    }
    setBusy(false);
  };
  const name = item.file?.split('/').pop();
  return (
    <div className="lost">
      <p>
        <strong>The file is missing</strong>“{name}” isn’t in the Library folder any more. What you wrote about it is
        safe.
      </p>
      <button type="button" className="secondary small" disabled={busy} onClick={() => void find()}>
        Find the file…
      </button>
      {problem && (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

/** The notes that link to an item. */
function LinkedFrom({ item, onNote }: { item: LibraryItem; onNote: (path: string, inNewTab: boolean) => void }) {
  const all = useItemLinks(item, 0);
  const links = all.filter((link, i) => all[i - 1]?.path !== link.path);
  if (!links.length) return null;
  return (
    <section className="backlinks">
      <h2>Linked from</h2>
      {links.map(link => (
        <button key={link.path} type="button" {...opener(inNewTab => onNote(link.path, inNewTab))}>
          <strong>{link.title}</strong>
          {link.page !== null && <small>, p. {link.page}</small>}
          <span>{link.excerpt}</span>
        </button>
      ))}
    </section>
  );
}

function TopicField({ item, library }: { item: LibraryItem; library: Library }) {
  const [naming, setNaming] = useState(false);
  const choose = (typed: string) => {
    const name = typed.trim();
    const known = library.topics.find(topic => topic.toLowerCase() === name.toLowerCase());
    if (name) library.update(item.id, { topic: known ?? name });
    setNaming(false);
  };
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: one of the two is always inside.
    <label>
      Topic
      {naming ? (
        <input
          // biome-ignore lint/a11y/noAutofocus: choosing "New topic…" asks for its name.
          autoFocus
          aria-label="New topic"
          placeholder="Topic name"
          maxLength={30}
          onBlur={e => choose(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter') e.currentTarget.blur();
            if (e.key === 'Escape') {
              e.stopPropagation();
              e.currentTarget.value = '';
              e.currentTarget.blur();
            }
          }}
        />
      ) : (
        <select
          value={item.topic ? `t:${item.topic}` : ''}
          onChange={e =>
            e.target.value === 'new'
              ? setNaming(true)
              : library.update(item.id, { topic: e.target.value.slice(2) || null })
          }
        >
          <option value="">{UNSORTED}</option>
          {library.topics.map(topic => (
            <option key={topic} value={`t:${topic}`}>
              {topic}
            </option>
          ))}
          <option value="new">New topic…</option>
        </select>
      )}
    </label>
  );
}
