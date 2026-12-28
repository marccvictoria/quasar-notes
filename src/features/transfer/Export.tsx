import { useEffect, useRef, useState } from 'react';
import * as ipc from '../../ipc';
import { count, explain, fileSize, shortPath } from '../../lib/words';
import { Dialog } from '../../ui/Dialog';
import { Switch } from '../settings/controls';
import { Progress } from './Progress';

export function Export({
  home,
  onExport,
  onTrouble,
  onBack,
  onClose,
}: {
  home: string | null;
  onExport: (files: boolean, history: boolean) => Promise<ipc.ExportResult | null>;
  onTrouble: (title: string, error: unknown) => void;
  onBack: () => void;
  onClose: () => void;
}) {
  const [size, setSize] = useState<ipc.ExportSize | null>(null);
  const [files, setFiles] = useState(true);
  const [history, setHistory] = useState(true);
  /** `choosing` while the system asks where to save. */
  const [step, setStep] = useState<'plan' | 'choosing' | 'saving'>('plan');
  const [done, setDone] = useState<ipc.ExportResult | null>(null);
  const [problem, setProblem] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const failed = useRef(onTrouble);
  failed.current = onTrouble;
  useEffect(() => {
    ipc.exportSize().then(setSize, error => failed.current('Quasar couldn’t read your notes', error));
  }, []);
  const screen = done ? 'done' : step === 'saving' ? 'saving' : 'plan';
  // biome-ignore lint/correctness/useExhaustiveDependencies: each step moves the focus to its heading, so it is read out.
  useEffect(() => heading.current?.focus(), [screen]);

  const start = async () => {
    setStep('choosing');
    // The first news comes when a place is chosen.
    const stop = ipc.onTransferProgress(() => setStep('saving'));
    try {
      setDone(await onExport(files, history));
    } catch (error) {
      if (ipc.codeOf(error) !== 'stopped')
        onTrouble(
          ipc.roomOf(error) ? 'There isn’t enough room to export your notes' : 'Quasar couldn’t export your notes',
          error,
        );
    } finally {
      stop();
      setStep('plan');
    }
  };
  // Until it is counted, there probably is some. A new vault has nothing to choose.
  const hasFiles = !size || size.files > 0;
  const hasHistory = !size || size.historySize > 0;
  const total = size && size.notesSize + (files ? size.filesSize : 0) + (history ? size.historySize : 0);
  const leave = () => {
    if (screen === 'saving') void ipc.stopTransfer();
    else if (done) onClose();
    // Nothing can close the system's question from here.
    else if (step === 'plan') onBack();
  };
  return (
    <Dialog soft className="transfer" aria-labelledby="transfer-title" onClose={leave}>
      <h2 ref={heading} id="transfer-title" tabIndex={-1}>
        {{ plan: 'Export a copy', saving: 'Exporting', done: 'Your copy is ready' }[screen]}
      </h2>
      {screen === 'plan' && (
        <>
          <p>
            One zip with {size ? `your ${count(size.notes, 'note')}` : 'your notes'}, in the same folders you see here.
            Any app that reads Markdown can open them.
          </p>
          {(hasFiles || hasHistory) && (
            <div className="group">
              {hasFiles && (
                <Switch
                  label="Library files and attachments"
                  detail={size ? `${count(size.files, 'file')}, ${fileSize(size.filesSize)}` : 'Counting…'}
                  on={files}
                  onChange={setFiles}
                />
              )}
              {hasHistory && (
                <Switch
                  label="Review history"
                  detail={`${size ? count(size.reviews, 'review') : 'Your reviews'} and your test results, in a file you can read without Quasar`}
                  on={history}
                  onChange={setHistory}
                />
              )}
            </div>
          )}
          <p className="fine">
            {!hasHistory
              ? 'To use the copy in Quasar again, unzip it and open the folder.'
              : history
                ? 'To use the copy in Quasar again, unzip it and open the folder. Quasar then offers to bring back your review history.'
                : 'Without review history, flashcards in this copy start from the beginning.'}
          </p>
          <p className="fine">The zip isn’t locked with a password. Anyone who has it can read your notes.</p>
          <div className="buttons">
            <span className="total">{total === null ? '' : `About ${fileSize(total)}`}</span>
            <button type="button" className="secondary" disabled={step === 'choosing'} onClick={onBack}>
              Cancel
            </button>
            <button type="button" className="primary" disabled={!size || step === 'choosing'} onClick={start}>
              Choose where to save…
            </button>
          </div>
        </>
      )}
      {screen === 'saving' && (
        <Progress
          label="Exporting"
          show={(now, all) => (all > 1 ? `${fileSize(now)} of ${fileSize(all)}` : 'Getting ready')}
        />
      )}
      {done && (
        <>
          <p>
            <b>{done.name}</b> is in {shortPath(done.folder, home)}. It’s {fileSize(done.size)}.
          </p>
          {done.skipped.length > 0 && (
            <p className="fine" role="alert">
              {count(done.skipped.length, 'file')} couldn’t be read and {done.skipped.length === 1 ? 'isn’t' : 'aren’t'}{' '}
              in it: {done.skipped.slice(0, 5).join(', ')}
              {done.skipped.length > 5 && ' and others'}
            </p>
          )}
          {problem && (
            <p className="error" role="alert">
              {problem}
            </p>
          )}
          <div className="buttons">
            <button
              type="button"
              className="secondary"
              onClick={() => ipc.showExport().catch(error => setProblem(explain(error)))}
            >
              Show in folder
            </button>
            <button type="button" className="primary" onClick={onClose}>
              Done
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}
