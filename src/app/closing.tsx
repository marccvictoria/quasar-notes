import { AnimatePresence } from 'motion/react';
import { useCallback, useEffect, useState } from 'react';
import type { Draft, Drafts } from '../features/editor/drafts';
import { stem } from '../features/vault/model';
import { closeWindow, keepOpen, onClosing } from '../ipc';
import { count } from '../lib/words';
import { Dialog } from '../ui/Dialog';

/** Closes the window when asked to. For screens that have nothing to save. */
export function CloseFreely() {
  useEffect(() => onClosing(() => void closeWindow()), []);
  return null;
}

interface Question {
  unsaved: Draft[];
  /** The dashboard has changes that aren't saved. */
  board: boolean;
  library: boolean;
  leave: () => void;
}

/** "“Limits”", "2 notes", "your dashboard", "2 notes and your dashboard". */
const lost = ({ unsaved, board, library }: Question) => {
  const notes = unsaved.length === 1 ? `“${stem(unsaved[0]?.path ?? '')}”` : count(unsaved.length, 'note');
  return [
    ...(unsaved.length ? [notes] : []),
    ...(board ? ['your dashboard'] : []),
    ...(library ? ['your Library'] : []),
  ].join(' and ');
};

/** Saves everything before the window closes or the vault changes, and asks if that isn't possible. */
export function useLeaving(drafts: Drafts, saveBoard: () => Promise<boolean>, saveLibrary: () => Promise<boolean>) {
  const [question, setQuestion] = useState<Question | null>(null);
  const leave = useCallback(
    async (go: () => void) => {
      const [unsaved, boardSaved, librarySaved] = await Promise.all([drafts.flush(), saveBoard(), saveLibrary()]);
      if (!unsaved.length && boardSaved && librarySaved) return go();
      setQuestion({ unsaved, board: !boardSaved, library: !librarySaved, leave: go });
    },
    [drafts, saveBoard, saveLibrary],
  );
  useEffect(
    () =>
      onClosing(async () => {
        const done = { closed: false };
        await leave(() => {
          done.closed = true;
          void closeWindow();
        });
        // The question stays up. The window can be asked to close again meanwhile.
        if (!done.closed) void keepOpen();
      }),
    [leave],
  );
  const dialog = (
    <AnimatePresence>
      {question && (
        <Dialog
          className="ask"
          role="alertdialog"
          aria-labelledby="leave-title"
          aria-describedby="leave-text"
          onClose={() => setQuestion(null)}
        >
          <h2 id="leave-title">Close without saving?</h2>
          <p id="leave-text">The last changes to {lost(question)} aren’t saved. If you close now, they’re lost.</p>
          <div className="buttons">
            <button type="button" className="secondary" data-autofocus onClick={() => setQuestion(null)}>
              Keep open
            </button>
            <button
              type="button"
              className="primary danger"
              onClick={() => {
                setQuestion(null);
                question.leave();
              }}
            >
              Close anyway
            </button>
          </div>
        </Dialog>
      )}
    </AnimatePresence>
  );
  return { leave, dialog };
}
