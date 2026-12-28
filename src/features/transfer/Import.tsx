import { useEffect, useRef, useState } from 'react';
import * as ipc from '../../ipc';
import { count, explain, shortPath } from '../../lib/words';
import { Dialog } from '../../ui/Dialog';
import { Icon } from '../../ui/Icon';
import { Choice, Switch } from '../settings/controls';
import { isHidden, nameOf, placeName, stem, type Vault } from '../vault/model';
import { Progress } from './Progress';
import { importTrouble } from './useTransfers';

const choices: { id: ipc.ClashChoice; name: string; what: string }[] = [
  { id: 'both', name: 'Keep both', what: 'The imported ones get a number after their name.' },
  { id: 'skip', name: 'Skip', what: 'Yours stay, and the imported ones are left out.' },
  { id: 'replace', name: 'Replace', what: 'The imported ones take their place. Yours move to Trash.' },
];

const reasons: Record<ipc.Left['reason'], string> = {
  unsupported: 'Quasar can’t open this kind of file',
  disguised: 'Isn’t what its name says',
  tooLarge: 'Too large',
  notText: 'Isn’t plain text',
  badName: 'Its name can’t be used',
  link: 'Is a link to another place',
  unreadable: 'Couldn’t be read',
};

/** Stands for a folder that doesn't exist yet. No path in a vault can be this. */
const NEW = '/new';

const isNote = (path: string) => /\.md$/i.test(path);
const shown = (path: string) => (isNote(path) ? stem(path) : nameOf(path));

/** "Limits", "Limits and Sums", "Limits, Sums and 3 others". */
function names(paths: string[]) {
  const [a, b, ...rest] = paths.map(shown);
  if (!b) return a;
  if (!rest.length) return `${a} and ${b}`;
  return `${a}, ${b} and ${rest.length === 1 ? rest[0] : count(rest.length, 'other')}`;
}

/** Says what will happen before anything is copied. */
export function Import({
  found,
  vault,
  home,
  hidden,
  onImport,
  onTrouble,
  onBack,
  onClose,
}: {
  found: ipc.ImportView | null;
  vault: Vault;
  home: string | null;
  hidden: string[];
  onImport: (folder: string | null, clash: ipc.ClashChoice, library: boolean) => Promise<void>;
  onTrouble: (title: string, error: unknown) => void;
  onBack: () => void;
  onClose: () => void;
}) {
  const [copying, setCopying] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const step = copying ? 'copying' : found ? 'review' : 'looking';
  // biome-ignore lint/correctness/useExhaustiveDependencies: each step moves the focus to its heading, so it is read out.
  useEffect(() => heading.current?.focus(), [step]);

  const start = async (folder: string | null, clash: ipc.ClashChoice, library: boolean) => {
    setCopying(true);
    try {
      await onImport(folder, clash, library);
      onClose();
    } catch (error) {
      if (ipc.codeOf(error) === 'stopped') setCopying(false);
      else onTrouble(importTrouble(error), error);
    }
  };
  const leave = () => {
    // The screen before comes back when the work has really stopped.
    if (step !== 'review') return void ipc.stopTransfer();
    void ipc.forgetImport();
    onBack();
  };
  const title =
    step === 'looking'
      ? 'Looking through your files'
      : `${copying ? 'Importing' : 'Import'} “${found?.name}”${copying ? '' : '?'}`;
  return (
    <Dialog soft className="transfer" aria-labelledby="transfer-title" onClose={leave}>
      <h2 ref={heading} id="transfer-title" tabIndex={-1}>
        {title}
      </h2>
      {found && <p className="path">{shortPath(found.from, home)}</p>}
      {step === 'looking' && (
        <div className="buttons">
          <button type="button" className="secondary" onClick={leave}>
            Cancel
          </button>
        </div>
      )}
      {copying && (
        <Progress label="Importing" show={(done, total) => `${done.toLocaleString('en')} of ${count(total, 'file')}`} />
      )}
      {/* Stays while copying, so that stopping brings back what was chosen. */}
      {found && (
        <div hidden={copying}>
          <Plan found={found} vault={vault} hidden={hidden} onImport={start} onCancel={leave} />
        </div>
      )}
    </Dialog>
  );
}

function Plan({
  found,
  vault,
  hidden,
  onImport,
  onCancel,
}: {
  found: ipc.ImportView;
  vault: Vault;
  hidden: string[];
  onImport: (folder: string | null, clash: ipc.ClashChoice, library: boolean) => void;
  onCancel: () => void;
}) {
  const [into, setInto] = useState(() => (found.loose ? '' : NEW));
  const [taken, setTaken] = useState<string[] | null>(into === NEW ? [] : null);
  const [problem, setProblem] = useState('');
  const [clash, setClash] = useState<ipc.ClashChoice>('both');
  const [library, setLibrary] = useState(true);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let live = true;
    setProblem('');
    setTaken(into === NEW ? [] : null);
    if (into !== NEW)
      ipc.importClashes(into).then(
        paths => live && setTaken(paths),
        error => live && setProblem(explain(error)),
      );
    return () => {
      live = false;
    };
  }, [into]);

  const { pdfs, recordings, images } = found;
  const files = pdfs + recordings + images;
  const kinds = [
    pdfs && count(pdfs, 'PDF'),
    recordings && count(recordings, 'recording'),
    images && count(images, 'image'),
  ];
  const folders = ['', ...vault.folders].filter(folder => !isHidden(folder, hidden));
  const left = clash === 'skip' ? (taken ?? []) : [];
  const notes = found.notes - left.filter(isNote).length;
  const rest = files - left.filter(path => !isNote(path)).length;
  const button = notes ? count(notes, 'note') : count(rest, 'file');
  return (
    <>
      <ul className="what">
        {found.notes > 0 && (
          <li>
            <Icon name="note" />
            <strong>{count(found.notes, 'note')}</strong>
            <span>
              {[
                found.folders > 0 && `in ${count(found.folders, 'folder')}`,
                found.cards > 0 && `with ${count(found.cards, 'flashcard')}`,
              ]
                .filter(Boolean)
                .join(', ')}
            </span>
          </li>
        )}
        {files > 0 && (
          <li>
            <Icon name="clip" />
            <strong>{count(files, 'file')}</strong>
            <span>{kinds.filter(Boolean).join(', ')}</span>
          </li>
        )}
      </ul>
      <label className="where-to">
        <span>Put {found.notes + files === 1 ? 'it' : 'them'} in</span>
        <span className="select">
          {' '}
          <select value={into} onChange={e => setInto(e.target.value)}>
            <option value={NEW}>A new folder, “{found.name}”</option>
            {folders.map(folder => (
              <option key={folder} value={folder}>
                {folder || 'The top of the vault'}
              </option>
            ))}
          </select>
          <Icon name="chevron" />
        </span>
      </label>
      {problem && (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
      {taken && taken.length > 0 && (
        <div className="clash">
          <p>
            <b>{names(taken)}</b> {taken.length === 1 ? 'is' : 'are'} already in {placeName(into)}, with different
            contents.
          </p>
          <Choice label="Names that are taken" value={clash} options={choices} onChange={setClash} />
          <p className="fine">{choices.find(choice => choice.id === clash)?.what}</p>
        </div>
      )}
      {pdfs + recordings > 0 && (
        <Switch
          label="Show PDFs and recordings in the Library"
          detail="They stay next to your notes either way, so links to them keep working. PDFs that a note shows with ![[…]] are always in the Library."
          on={library}
          onChange={setLibrary}
        />
      )}
      {images > 0 && (
        <p className="fine">Images go to the Attachments folder, and the notes that show them still do.</p>
      )}
      {found.withBlocks > 0 && (
        <p className="fine">
          {count(found.withBlocks, 'note')} {found.withBlocks === 1 ? 'has' : 'have'} interactive blocks. Ones you
          haven’t run before won’t start until you press Run.
        </p>
      )}
      {found.leftCount > 0 && (
        <>
          <button type="button" className="more" aria-expanded={open} onClick={() => setOpen(!open)}>
            <Icon name="chevron" />
            {count(found.leftCount, 'file')} won’t be imported
          </button>
          {open && (
            <ul className="left">
              {found.left.map(file => (
                <li key={file.name}>
                  <b>{file.name}</b>
                  <span>{reasons[file.reason]}</span>
                </li>
              ))}
              {found.leftCount > found.left.length && <li>and {found.leftCount - found.left.length} more</li>}
            </ul>
          )}
        </>
      )}
      <div className="buttons">
        <button type="button" className="secondary" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="primary"
          disabled={!taken || !(notes + rest)}
          onClick={() => onImport(into === NEW ? null : into, clash, library)}
        >
          Import {button}
        </button>
      </div>
    </>
  );
}
