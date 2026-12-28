import { AnimatePresence, motion } from 'motion/react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import icon from '../../../assets/quasar-icon.svg';
import * as ipc from '../../ipc';
import { count, explain, inFolder, shortPath, when } from '../../lib/words';
import { Icon } from '../../ui/Icon';
import { spring } from '../../ui/motion';

type Step =
  | { at: 'choose' }
  | { at: 'create' }
  | { at: 'reading'; path: string }
  | { at: 'backup' | 'damaged'; path: string; snapshots: ipc.SnapshotInfo[] }
  | { at: 'failed'; path: string; error: unknown };

/** Choosing, creating and opening a vault. */
export function Welcome({
  start,
  auto,
  onOpened,
}: {
  start: ipc.Start;
  /** Opens the latest vault straight away. */
  auto: boolean;
  onOpened: (vault: ipc.VaultView) => void;
}) {
  const latest = auto ? start.recent.find((_, i) => i === 0) : undefined;
  const [step, setStep] = useState<Step>(latest?.available ? { at: 'reading', path: latest.path } : { at: 'choose' });
  const [recent, setRecent] = useState(start.recent);
  const [problem, setProblem] = useState('');
  const attempt = useRef(0);

  const open = useCallback(
    async (path: string, history: ipc.HistoryChoice = { use: 'ask' }) => {
      attempt.current += 1;
      const mine = attempt.current;
      setStep({ at: 'reading', path });
      let next: Step | ipc.VaultView;
      try {
        const result = await ipc.openVault(path, history);
        next =
          result.status === 'ready'
            ? await ipc.vault()
            : { at: result.status === 'historyFound' ? 'backup' : 'damaged', path, snapshots: result.snapshots };
      } catch (error) {
        next = { at: 'failed', path, error };
      }
      if (mine !== attempt.current) return;
      if ('at' in next) setStep(next);
      else onOpened(next);
    },
    [onOpened],
  );
  const first = latest?.available ? latest.path : null;
  useEffect(() => {
    if (first) void open(first);
    return () => {
      attempt.current += 1;
    };
  }, [first, open]);

  const pick = async (then: (path: string) => void) => {
    try {
      const path = await ipc.pickFolder();
      setProblem('');
      if (path) then(path);
    } catch (error) {
      setProblem(explain(error));
    }
  };

  const heading = useRef<HTMLHeadingElement>(null);
  const forget = async (path: string) => {
    try {
      await ipc.forgetVault(path);
      setProblem('');
      setRecent(list => list.filter(vault => vault.path !== path));
      // The button that had the keyboard is gone.
      heading.current?.focus();
    } catch (error) {
      setProblem(explain(error));
    }
  };
  const lastStep = useRef(step.at);
  // Announces each new step, and keeps the keyboard where the buttons are.
  useEffect(() => {
    if (lastStep.current !== step.at) heading.current?.focus();
    lastStep.current = step.at;
  }, [step.at]);

  const view = (): { title: string; body: ReactNode } => {
    switch (step.at) {
      case 'choose':
        return {
          title: recent.length ? 'Open a vault' : 'Where are your notes?',
          body: (
            <Choose
              recent={recent}
              home={start.home}
              problem={problem}
              onOpen={open}
              onForget={forget}
              onPick={() => pick(open)}
              onCreate={() => setStep({ at: 'create' })}
            />
          ),
        };
      case 'create':
        return {
          title: 'New vault',
          body: <Create start={start} pick={pick} onBack={() => setStep({ at: 'choose' })} onCreated={open} />,
        };
      case 'reading':
        return { title: 'Reading your notes', body: <Reading /> };
      case 'backup':
        return {
          title: 'This vault has review history',
          body: (
            <Backups
              lead="This computer has no record of your reviews, but the vault contains backups from another one. Restore the latest to carry on where you left off."
              skip="Start without it"
              snapshots={step.snapshots}
              onChoose={history => open(step.path, history)}
            />
          ),
        };
      case 'damaged':
        return {
          title: 'Your review history can’t be read',
          body: (
            <Backups
              lead={
                step.snapshots.length
                  ? 'The file on this computer is damaged. Your notes are fine. Restore a backup, and you only lose the reviews you did after it.'
                  : 'The file on this computer is damaged, and the vault has no backup of it. Your notes are fine. You can start a new history. The damaged file is kept.'
              }
              skip="Start over"
              snapshots={step.snapshots}
              onChoose={history => open(step.path, history)}
            />
          ),
        };
      case 'failed': {
        const { title, text } = explainOpening(step.error, shortPath(step.path, start.home));
        return {
          title,
          body: (
            <>
              <p>{text}</p>
              <div className="buttons">
                <button type="button" className="primary" onClick={() => setStep({ at: 'choose' })}>
                  Choose another folder
                </button>
                <button type="button" className="secondary" onClick={() => open(step.path)}>
                  Try again
                </button>
              </div>
            </>
          ),
        };
      }
    }
  };
  const { title, body } = view();
  return (
    <main className="welcome">
      <div className="welcome-box">
        <img src={icon} width={72} height={72} alt="" />
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={step.at}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, transition: { duration: 0.1 } }}
            transition={spring}
          >
            <h1 ref={heading} tabIndex={-1}>
              {title}
            </h1>
            {body}
          </motion.div>
        </AnimatePresence>
      </div>
    </main>
  );
}

function explainOpening(error: unknown, path: string): { title: string; text: ReactNode } {
  const where = <b>{path}</b>;
  switch (ipc.codeOf(error)) {
    case 'no_permission':
      return {
        title: 'Quasar can’t save in this folder',
        text: (
          <>
            You don’t have permission to change files in {where}. Choose another folder, or change its permissions and
            try again.
          </>
        ),
      };
    case 'not_found':
      return {
        title: 'This folder isn’t there',
        text: <>{where} was moved or deleted, or it’s on a drive that isn’t connected.</>,
      };
    case 'newer_database':
      return {
        title: 'This vault needs a newer Quasar',
        text: 'A later version saved its review history. Update Quasar to open it here. Nothing has been changed.',
      };
    case 'disk_full':
      return {
        title: 'The disk is full',
        text: 'Quasar needs a little space to open a vault. Free some and try again.',
      };
    default:
      return {
        title: 'This vault couldn’t be opened',
        text: <>Something went wrong while opening {where}. Your notes haven’t been changed.</>,
      };
  }
}

function Choose({
  recent,
  home,
  problem,
  onOpen,
  onForget,
  onPick,
  onCreate,
}: {
  recent: ipc.RecentVault[];
  home: string | null;
  problem: string;
  onOpen: (path: string) => void;
  onForget: (path: string) => void;
  onPick: () => void;
  onCreate: () => void;
}) {
  return (
    <>
      <p>Quasar keeps your notes as plain Markdown files in a folder you choose, called a vault.</p>
      {recent.length > 0 && (
        <div className="recent">
          {recent.map(vault => {
            const path = shortPath(vault.path, home);
            return (
              <div key={vault.path}>
                <button type="button" className="vault" disabled={!vault.available} onClick={() => onOpen(vault.path)}>
                  <strong>{vault.name}</strong>
                  <span>{vault.available ? path : `${path} isn’t available. Is the drive connected?`}</span>
                </button>
                <button
                  type="button"
                  className="forget"
                  aria-label={`Remove ${vault.name} from this list`}
                  title="Remove from this list. The folder stays where it is."
                  onClick={() => onForget(vault.path)}
                >
                  <Icon name="close" />
                </button>
              </div>
            );
          })}
        </div>
      )}
      <div className="choices">
        <button type="button" onClick={onPick}>
          <Icon name="folder" />
          <span>
            <strong>Open a folder</strong>Use Markdown notes you already have, such as an Obsidian vault.
          </span>
        </button>
        <button type="button" onClick={onCreate}>
          <Icon name="plus" />
          <span>
            <strong>Create a vault</strong>Start with an empty folder.
          </span>
        </button>
      </div>
      {problem && (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
      <p className="fine">
        Opening a folder doesn’t change your notes. Quasar adds a hidden <code>.quasar</code> folder for backups and the
        trash.
      </p>
    </>
  );
}

function Create({
  start,
  pick,
  onBack,
  onCreated,
}: {
  start: ipc.Start;
  pick: (then: (path: string) => void) => void;
  onBack: () => void;
  onCreated: (path: string) => void;
}) {
  const [name, setName] = useState('Notes');
  const [parent, setParent] = useState(start.defaultFolder);
  const [failure, setFailure] = useState('');
  const title = name.trim();
  const bad = /[/\\:*?"<>|]/.test(title) || title.startsWith('.');
  const problem = bad ? 'Names can’t start with a dot or contain / \\ : * ? " < > |' : failure;
  const where = parent && shortPath(parent, start.home);
  const create = async () => {
    if (!title || bad || !parent) return;
    try {
      onCreated(await ipc.createVault(parent, title));
    } catch (error) {
      setFailure(
        ipc.codeOf(error) === 'already_exists'
          ? `There’s already something called “${title}” there. Choose another name, or go back and open it.`
          : explain(error),
      );
    }
  };
  return (
    <form
      onSubmit={e => {
        e.preventDefault();
        void create();
      }}
    >
      <label className="field">
        Name
        <input
          value={name}
          maxLength={80}
          aria-invalid={!!problem}
          onChange={e => {
            setName(e.target.value);
            setFailure('');
          }}
        />
      </label>
      {problem && (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
      <div className="field">
        Where
        <div className="where">
          <span>{where ?? 'No folder chosen'}</span>
          <button
            type="button"
            className="secondary small"
            onClick={() =>
              pick(path => {
                setParent(path);
                setFailure('');
              })
            }
          >
            Change…
          </button>
        </div>
      </div>
      {where && (
        <p className="fine">
          Your notes will be in <b>{inFolder(where, title || '…')}</b>
        </p>
      )}
      <div className="buttons">
        <button type="submit" className="primary" disabled={!title || bad || !parent}>
          Create vault
        </button>
        <button type="button" className="secondary" onClick={onBack}>
          Back
        </button>
      </div>
    </form>
  );
}

function Reading() {
  const [{ read, total }, setProgress] = useState<ipc.Progress>({ read: 0, total: 0 });
  useEffect(() => ipc.onProgress(setProgress), []);
  return (
    <>
      <p className="counted" role="status">
        {total ? `${read.toLocaleString('en')} of ${count(total, 'note')}` : 'Looking for notes'}
      </p>
      <div
        className="progress"
        role="progressbar"
        aria-label="Reading your notes"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={read}
      >
        <i style={{ transform: `scaleX(${total ? read / total : 0})` }} />
      </div>
      <p className="fine">This is only slow the first time.</p>
    </>
  );
}

function Backups({
  lead,
  skip,
  snapshots,
  onChoose,
}: {
  lead: string;
  skip: string;
  snapshots: ipc.SnapshotInfo[];
  onChoose: (history: ipc.HistoryChoice) => void;
}) {
  const [picked, setPicked] = useState(snapshots[0]?.name);
  return (
    <>
      <p>{lead}</p>
      {snapshots.length > 0 && (
        <fieldset className="backups">
          <legend className="sr-only">Backup</legend>
          {snapshots.map(snapshot => (
            <label key={snapshot.name}>
              <input
                type="radio"
                name="backup"
                checked={picked === snapshot.name}
                onChange={() => setPicked(snapshot.name)}
              />
              <strong>{when(snapshot.at)}</strong>
              <span>{count(snapshot.reviews, 'review')}</span>
            </label>
          ))}
        </fieldset>
      )}
      <div className="buttons">
        {picked && (
          <button type="button" className="primary" onClick={() => onChoose({ use: 'restore', snapshot: picked })}>
            Restore
          </button>
        )}
        <button type="button" className={picked ? 'secondary' : 'primary'} onClick={() => onChoose({ use: 'fresh' })}>
          {skip}
        </button>
      </div>
      {picked && <p className="fine">Either way, nothing is deleted. Backups stay in the vault.</p>}
    </>
  );
}
