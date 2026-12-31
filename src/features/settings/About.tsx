import { type ComponentProps, useEffect, useState } from 'react';
import icon from '../../../assets/quasar-icon.svg';
import { type About as Facts, openLink, type ReleaseNotes } from '../../ipc';
import { inSentence, when } from '../../lib/words';
import { Icon } from '../../ui/Icon';
import { Choice, Switch } from './controls';
import releases from './releases.json';
import type { Updates } from './useUpdates';

const SOURCE = 'https://github.com/marccvictoria/quasar-notes';
const DOWNLOADS = `${SOURCE}/releases/latest`;
const links = [
  { name: 'Report a problem', url: `${SOURCE}/issues` },
  { name: 'Website', url: 'https://quasarnotes.com' },
  { name: 'Source code', url: SOURCE },
  { name: 'License', url: `${SOURCE}/blob/main/LICENSE` },
];
const open = (url: string) => void openLink(url).catch(() => {});

const parts = [
  { id: 'news', name: 'What’s new' },
  { id: 'features', name: 'Features' },
  { id: 'details', name: 'Details' },
] as const;
type Part = (typeof parts)[number]['id'];

const features: { icon: ComponentProps<typeof Icon>['name']; name: string; detail: string }[] = [
  {
    icon: 'note',
    name: 'Linked notes',
    detail: 'Plain Markdown files in a folder you choose. Type [[ to link them.',
  },
  {
    icon: 'play',
    name: 'Interactive blocks',
    detail: 'Plots, simulations and exercises that run inside a note.',
  },
  {
    icon: 'cards',
    name: 'Flashcards and tests',
    detail: 'Write them in your notes. Quasar brings cards back before you forget them.',
  },
  {
    icon: 'library',
    name: 'Library',
    detail: 'PDFs, videos, pictures and recordings, open beside your notes.',
  },
  {
    icon: 'grid',
    name: 'Dashboard',
    detail: 'To-dos, due cards and a constellation of your notes.',
  },
];

const ways: Record<Facts['way'], string> = {
  installer: 'Windows installer',
  appImage: 'AppImage',
  package: 'Package',
};

/** What this copy of Quasar is, what changed in it, and whether there is a newer one. */
export function About({
  updates,
  daily,
  onDaily,
  onInstall,
}: {
  updates: Updates;
  daily: boolean;
  onDaily: (on: boolean) => void;
  onInstall: () => void;
}) {
  const [part, setPart] = useState<Part>('news');
  const { facts, found } = updates;
  if (!facts) return null;
  return (
    <div className="about">
      <div className="about-name">
        <img src={icon} alt="" width={56} height={56} />
        <div>
          <strong>Quasar</strong>
          <span>Version {facts.version}</span>
        </div>
      </div>
      <Status updates={updates} facts={facts} onInstall={onInstall} />
      <Switch
        label="Check once a day"
        detail="Asks GitHub whether there’s a newer version. Nothing about your notes is sent, and nothing installs until you say so."
        on={daily}
        onChange={onDaily}
      />
      <Choice label="About Quasar" value={part} onChange={setPart} options={[...parts]} />
      {part === 'news' && (
        <>
          {found && <Release notes={found} isNew />}
          {releases.map(notes => (
            <Release key={notes.version} notes={notes} />
          ))}
        </>
      )}
      {part === 'features' && (
        <ul className="about-features">
          {features.map(({ icon, name, detail }) => (
            <li key={name}>
              <Icon name={icon} />
              <div>
                <strong>{name}</strong>
                <span>{detail}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
      {part === 'details' && <Details facts={facts} />}
    </div>
  );
}

interface Message {
  title: string;
  detail: string;
  button: string;
  act: () => void;
  /** The next step is the user's. */
  asks?: boolean;
}

function messageFor({ phase, found, check, download, stop }: Updates, facts: Facts, install: () => void): Message {
  const name = `Quasar ${found?.version ?? ''}`.trim();
  const byHand = { button: 'Open download page', act: () => open(DOWNLOADS) };
  switch (phase.at) {
    case 'checking':
      return { title: 'Checking for updates…', detail: '', button: 'Check for updates', act: () => {} };
    case 'loading':
      return { title: `Downloading ${name}…`, detail: 'You can keep working.', button: 'Cancel', act: stop };
    case 'ready':
      return {
        title: `${name} is ready`,
        detail: 'Quasar saves your notes, then closes and opens again.',
        button: 'Restart Quasar',
        act: install,
        asks: true,
      };
    case 'failed': {
      const why =
        phase.code === 'no_release'
          ? 'GitHub answered, but the newest release has no update information. Try again later.'
          : 'Check your internet connection and try again.';
      if (phase.during === 'check')
        return {
          title: 'Couldn’t check for updates',
          detail: why,
          button: 'Try again',
          act: check,
        };
      if (phase.during === 'install')
        return {
          title: `Couldn’t install ${name}`,
          detail: 'Quasar may not be allowed to change its own file. You can download the new version yourself.',
          ...byHand,
        };
      if (phase.code === 'bad_update')
        return {
          title: `${name} wasn’t installed`,
          detail: 'The file isn’t the one Quasar’s maker signed, so it was thrown away. Try again later.',
          button: 'Try again',
          act: download,
        };
      return {
        title: 'The download didn’t finish',
        detail: why,
        button: 'Try again',
        act: download,
      };
    }
    case 'idle':
      break;
  }
  if (found && facts.way === 'package')
    return {
      title: `${name} is available`,
      detail: 'You installed Quasar as a package, so download the new one and install it the same way.',
      ...byHand,
      asks: true,
    };
  if (found)
    return {
      title: `${name} is available`,
      detail: 'See what’s new below.',
      button: 'Update',
      act: download,
      asks: true,
    };
  if (facts.lastCheck)
    return {
      title: 'Quasar is up to date',
      detail: `Checked ${inSentence(when(facts.lastCheck.at))}.`,
      button: 'Check again',
      act: check,
    };
  return { title: 'Updates', detail: 'Not checked yet.', button: 'Check for updates', act: check };
}

function Status({ updates, facts, onInstall }: { updates: Updates; facts: Facts; onInstall: () => void }) {
  const { phase } = updates;
  const { title, detail, button, act, asks } = messageFor(updates, facts, onInstall);
  const share = phase.at === 'loading' ? phase.share : null;
  return (
    <div className="about-update" data-asks={asks}>
      <div>
        <div role="status">
          <strong>{title}</strong>
          {detail && <span>{detail}</span>}
        </div>
        {phase.at === 'loading' && (
          <div
            className="about-bar"
            role="progressbar"
            aria-label="Download"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={share === null ? undefined : Math.round(share * 100)}
          >
            <i style={{ transform: `scaleX(${share ?? 0})` }} />
          </div>
        )}
      </div>
      <button
        type="button"
        className={`${asks ? 'primary' : 'secondary'} small`}
        // Not `disabled`, which would take the keyboard away from it.
        aria-disabled={phase.at === 'checking'}
        onClick={act}
      >
        {button}
      </button>
    </div>
  );
}

const dayOf = (date: string) =>
  new Date(`${date}T12:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

function Release({ notes, isNew = false }: { notes: ReleaseNotes; isNew?: boolean }) {
  return (
    <section className="about-notes">
      <h4>
        {notes.version}
        {isNew && <em>New</em>}
        {notes.date && <small>{dayOf(notes.date)}</small>}
      </h4>
      <Lines lines={notes.added} />
      {notes.fixed.length > 0 && <h5>Fixed</h5>}
      <Lines lines={notes.fixed} />
    </section>
  );
}

const Lines = ({ lines }: { lines: string[] }) =>
  lines.length > 0 && (
    <ul>
      {[...new Set(lines)].map(line => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );

function Details({ facts }: { facts: Facts }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  const rows = [
    ['Version', facts.version],
    ['Installed with', ways[facts.way]],
    ['System', facts.system],
    ['Web engine', facts.engine],
    ['License', 'AGPL-3.0'],
  ] as const;
  const copy = () =>
    navigator.clipboard.writeText(rows.map(row => row.join(': ')).join('\n')).then(
      () => setCopied(true),
      () => {},
    );
  return (
    <>
      <dl className="about-facts">
        {rows.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <div className="about-links">
        <button type="button" className="secondary small" onClick={copy}>
          {copied ? 'Copied' : 'Copy details'}
        </button>
        {links.map(({ name, url }) => (
          <button key={name} type="button" className="secondary small" onClick={() => open(url)}>
            {name}
          </button>
        ))}
      </div>
      <p className="hint">
        Copy the details when you report a problem. They don’t include your name, your notes or where your vault is.
      </p>
    </>
  );
}
