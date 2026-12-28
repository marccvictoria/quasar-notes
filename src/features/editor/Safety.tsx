import { AnimatePresence, motion } from 'motion/react';
import { useMemo, useState, useSyncExternalStore } from 'react';
import { codeOf } from '../../ipc';
import { explain, inSentence, when } from '../../lib/words';
import { Dialog } from '../../ui/Dialog';
import { Icon } from '../../ui/Icon';
import { spring } from '../../ui/motion';
import { nameOf, stem } from '../vault/model';
import type { VaultStore } from '../vault/useVault';
import { compareBlocks, splitChange } from './compare';
import type { Draft, Trouble } from './drafts';

type Keep = 'mine' | 'theirs' | 'both';

/** Says above a note that its text and its file differ, and what to do about it. */
export function Safety({
  draft,
  store,
  title,
  modified,
  onClose,
}: {
  draft: Draft;
  store: VaultStore;
  title: string;
  modified: number | undefined;
  onClose: () => void;
}) {
  useSyncExternalStore(draft.subscribe, draft.getVersion);
  const { say, drafts } = store;
  const [comparing, setComparing] = useState(false);
  const [tried, setTried] = useState(false);
  const [copied, setCopied] = useState(false);
  const { trouble } = draft;

  const settle = async (keep: Keep) => {
    setComparing(false);
    try {
      const copy = await draft.settle(keep);
      if (keep === 'mine') say('Your version was saved. The other is in Trash');
      else if (keep === 'theirs') say('The other version was kept. Yours is in Trash');
      else if (copy) say(`Yours was saved next to it as “${stem(nameOf(copy))}”`);
    } catch (error) {
      say(explain(error));
    }
  };
  const putBack = () => store.putBack(draft);
  const retry = async () => {
    if (!(await draft.save())) setTried(true);
  };
  const copy = () =>
    navigator.clipboard.writeText(draft.body()).then(
      () => setCopied(true),
      () => say('The text couldn’t be copied'),
    );

  return (
    <>
      <AnimatePresence initial={false}>
        {trouble && (
          <motion.div
            key={trouble.kind}
            className="trouble"
            role="alert"
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, transition: { duration: 0.1 } }}
            transition={spring}
          >
            {trouble.kind === 'changed' && (
              <>
                <p>
                  <strong>Another program changed this note</strong>
                  You were editing it too, so nothing has been saved over. Choose what to keep.
                </p>
                <button type="button" className="primary small" onClick={() => setComparing(true)}>
                  Compare
                </button>
              </>
            )}
            {trouble.kind === 'gone' && (
              <>
                <p>
                  <strong>This note’s file is gone</strong>
                  It was moved or deleted outside Quasar. Your text is still here.
                </p>
                <button
                  type="button"
                  className="secondary small"
                  onClick={() => {
                    drafts.forget(draft);
                    onClose();
                  }}
                >
                  Close note
                </button>
                <button type="button" className="primary small" onClick={putBack}>
                  Save it again
                </button>
              </>
            )}
            {trouble.kind === 'failed' && (
              <>
                <p>
                  <strong>Your last changes aren’t saved</strong>
                  {whyNot(trouble.error, tried)}
                </p>
                <button type="button" className="secondary small" onClick={copy}>
                  {copied ? 'Copied' : 'Copy text'}
                </button>
                <button type="button" className="primary small" onClick={retry}>
                  Try again
                </button>
              </>
            )}
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {comparing && trouble?.kind === 'changed' && (
          <Compare
            title={title}
            draft={draft}
            trouble={trouble}
            modified={modified}
            onClose={() => setComparing(false)}
            onChoose={settle}
          />
        )}
      </AnimatePresence>
    </>
  );
}

function whyNot(error: unknown, tried: boolean) {
  if (codeOf(error) !== 'disk_full') return explain(error);
  return tried
    ? 'The disk is still full. Free some space and try again.'
    : 'The disk is full. Keep this note open until you’ve made space.';
}

function Compare({
  title,
  draft,
  trouble,
  modified,
  onClose,
  onChoose,
}: {
  title: string;
  draft: Draft;
  trouble: Extract<Trouble, { kind: 'changed' }>;
  modified: number | undefined;
  onClose: () => void;
  onChoose: (keep: Keep) => void;
}) {
  // Only the version the user decided to look at, not what they might still type behind the dialog.
  const [mine] = useState(() => draft.body());
  const rows = useMemo(() => compareBlocks(mine, trouble.theirs.body), [mine, trouble]);
  return (
    <Dialog className="compare" label="Compare versions" onClose={onClose}>
      <header>
        <h2>{title}</h2>
        <button type="button" className="tool" aria-label="Close" onClick={onClose}>
          <Icon name="close" />
        </button>
      </header>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls, so the keyboard has to reach it. */}
      <section className="sides" aria-label="Both versions" tabIndex={0}>
        <div className="side-head">
          <strong>Your version</strong>
          <span>Edited {inSentence(when(draft.editedAt))}, not saved</span>
        </div>
        <div className="side-head">
          <strong>The other version</strong>
          <span>{modified === undefined ? 'Saved by another program' : `Saved ${inSentence(when(modified))}`}</span>
        </div>
        {rows.map(([a, b], i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the rows never change.
          <Pair key={i} a={a} b={b} />
        ))}
      </section>
      <footer>
        <button type="button" className="secondary" onClick={() => onChoose('mine')}>
          Keep yours
        </button>
        <button type="button" className="secondary" onClick={() => onChoose('theirs')}>
          Keep the other
        </button>
        <button type="button" className="primary" onClick={() => onChoose('both')}>
          Keep both
        </button>
      </footer>
    </Dialog>
  );
}

function Pair({ a, b }: { a: string; b: string }) {
  const side = (text: string, other: string) => {
    if (!text) return <p className="absent">Not in this version</p>;
    if (text === other) return <p className="same">{text}</p>;
    const [head, changed, tail] = splitChange(text, other);
    return (
      <p>
        {head}
        {changed && <mark>{changed}</mark>}
        {tail}
      </p>
    );
  };
  return (
    <>
      {side(a, b)}
      {side(b, a)}
    </>
  );
}
