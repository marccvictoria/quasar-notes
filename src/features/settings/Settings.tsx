import { useEffect, useState } from 'react';
import { backups, type Preferences, type SkyOptions } from '../../ipc';
import { count, inSentence, shortPath, when } from '../../lib/words';
import { Avatar, readPhoto } from '../../ui/Avatar';
import { characterOf, characters } from '../../ui/characters';
import { Dialog } from '../../ui/Dialog';
import { Icon } from '../../ui/Icon';
import { Swatches } from '../../ui/Swatches';
import type { Transfers } from '../transfer/useTransfers';
import { stageName, type Vault } from '../vault/model';
import { stageDetails, stageSwatches } from '../vault/stages';
import { About } from './About';
import { Choice, Switch } from './controls';
import { Shortcuts } from './Shortcuts';
import { accents, families, type Theme } from './theme';
import type { SetPreferences } from './usePreferences';
import type { Updates } from './useUpdates';

const sections = [
  'Profile',
  'Appearance',
  'Notes',
  'Sidebar',
  'Constellation',
  'Review',
  'Shortcuts',
  'Celebrations',
  'Vault',
  'About',
] as const;
export type Section = (typeof sections)[number];

const newCardChoices = [5, 10, 20, 50, null];

interface PartProps {
  values: Preferences;
  set: SetPreferences;
}

export function Settings({
  values,
  set,
  theme,
  vault,
  home,
  section,
  onSection,
  onAtomic,
  onAttachments,
  onPreview,
  onSwitchVault,
  transfers,
  updates,
  onInstall,
  onClose,
}: PartProps & {
  theme: Theme;
  vault: Vault;
  home: string | null;
  section: Section;
  onSection: (section: Section) => void;
  onAtomic: (shown: boolean) => void;
  onAttachments: (shown: boolean) => void;
  onPreview: () => void;
  onSwitchVault: () => void;
  transfers: Transfers;
  updates: Updates;
  onInstall: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog soft className="settings floating" label="Settings" onClose={onClose}>
      <nav aria-label="Settings sections">
        <h2>Settings</h2>
        {sections.map(name => (
          <button
            key={name}
            type="button"
            className="row"
            aria-current={name === section ? 'page' : undefined}
            onClick={() => onSection(name)}
          >
            <span>{name}</span>
            {name === 'About' && updates.found && <i className="news-dot" role="img" aria-label="Update available" />}
          </button>
        ))}
      </nav>
      <div className="settings-body" key={section}>
        <div className="bar">
          <h3>{section}</h3>
          <button type="button" className="tool" aria-label="Close settings" onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        {section === 'Profile' && <Profile values={values} set={set} />}
        {section === 'Appearance' && <Appearance values={values} set={set} theme={theme} />}
        {section === 'Notes' && (
          <>
            <Switch
              label="Show “Linked from”"
              detail="Lists the notes that link to the one you’re reading, at the bottom of the page."
              on={values.backlinks}
              onChange={backlinks => set({ backlinks })}
            />
            <Switch
              label="Show the Atomic folder"
              detail="An atomic note is a short note about one idea, concept or claim. It makes sense on its own, so you can link to it, reuse it and combine it with others in any project."
              on={values.atomic}
              onChange={onAtomic}
            />
            <p className="hint under-switch">
              New notes made with a shortcut or from a link go here. While the folder is hidden, you can still reach its
              notes through links and search, and linked ones show in the constellation.
            </p>
            <Switch
              label="Show the Attachments folder"
              detail="Pictures you add to a note are kept there. Notes show them whether you can see the folder or not."
              on={values.attachments}
              onChange={onAttachments}
            />
            <Switch
              label="Show stage colors"
              detail="Colors the icons of notes that have a stage, in the sidebar and in tabs."
              on={values.showStages}
              onChange={showStages => set({ showStages })}
            />
            {values.showStages && (
              <div className="stage-colors">
                {stageDetails.map(({ id, detail }) => (
                  <div key={id}>
                    <div>
                      <strong>{stageName(id)}</strong>
                      <small>{detail}</small>
                    </div>
                    <Swatches
                      label={stageName(id)}
                      colors={stageSwatches}
                      value={values.stageColors[id]}
                      onChange={hex => set({ stageColors: { ...values.stageColors, [id]: hex } })}
                    />
                  </div>
                ))}
              </div>
            )}
          </>
        )}
        {section === 'Sidebar' && (
          <>
            <Switch
              label="Open on hover"
              detail="Move the pointer to the left edge when the sidebar is hidden."
              on={values.hover}
              onChange={hover => set({ hover })}
            />
            <Switch
              label="Glass effect"
              detail="For panels that float over your notes."
              on={values.glass}
              onChange={glass => set({ glass })}
            />
          </>
        )}
        {section === 'Constellation' && <Constellation values={values} set={set} />}
        {section === 'Review' && (
          <>
            <Switch
              label="Schedule cards"
              detail="Quasar works out when you’re about to forget a card and brings it back that day. Turn this off to go through cards freely, as often as you like."
              on={values.schedule}
              onChange={schedule => set({ schedule })}
            />
            {values.schedule ? (
              <>
                <h4>New cards a day</h4>
                <Choice
                  label="New cards a day"
                  value={String(values.newCards)}
                  onChange={id => set({ newCards: id === 'null' ? null : Number(id) })}
                  options={newCardChoices.map(n => ({ id: String(n), name: n === null ? 'No limit' : String(n) }))}
                />
                <p className="hint">
                  Cards you’ve never reviewed wait their turn, in the order of your notes. Cards you’ve seen before
                  always come back on their day.
                </p>
              </>
            ) : (
              <p className="hint">
                Nothing is due, and answers aren’t rated. Your review history is kept for when you turn this on again.
              </p>
            )}
          </>
        )}
        {section === 'Shortcuts' && <Shortcuts changes={values.shortcuts} onChange={shortcuts => set({ shortcuts })} />}
        {section === 'Celebrations' && (
          <>
            <Switch
              label="Celebrate finished reviews and tests"
              detail="A quasar for the day’s last card, meteors for a finished test."
              on={values.celebrate}
              onChange={celebrate => set({ celebrate })}
            />
            <button type="button" className="secondary small" onClick={onPreview}>
              Preview the quasar
            </button>
          </>
        )}
        {section === 'About' && (
          <About
            updates={updates}
            daily={values.checkUpdates}
            onDaily={checkUpdates => set({ checkUpdates })}
            onInstall={onInstall}
          />
        )}
        {section === 'Vault' && (
          <VaultSection vault={vault} home={home} onSwitchVault={onSwitchVault} transfers={transfers} />
        )}
      </div>
    </Dialog>
  );
}

function Constellation({ values: { constellation: sky }, set }: PartProps) {
  const change = (part: Partial<SkyOptions>) => set({ constellation: { ...sky, ...part } });
  return (
    <>
      <Switch
        label="Links between notes"
        detail="Draws a line between two notes when one links to the other."
        on={sky.links}
        onChange={links => change({ links })}
      />
      <Switch
        label="Folders"
        detail="Gives each folder a square mark, with lines to the notes and folders in it. Click the mark to see them up close."
        on={sky.folders}
        onChange={folders => change({ folders })}
      />
      <Switch
        label="Notes without links"
        detail="Shows notes that aren’t linked with any other note. They gather at the edge."
        on={sky.loose}
        onChange={loose => change({ loose })}
      />
      <Switch
        label="Names"
        detail="Shows the names of the most linked notes, and more as you zoom in. When this is off, they appear around the star you point to."
        on={sky.names}
        onChange={names => change({ names })}
      />
      <h4>Star size</h4>
      <Choice
        label="Star size"
        value={sky.size}
        onChange={size => change({ size })}
        options={[
          { id: 'small', name: 'Small' },
          { id: 'medium', name: 'Medium' },
          { id: 'large', name: 'Large' },
        ]}
      />
      <h4>Effects</h4>
      <Switch label="Background stars" on={sky.dust} onChange={dust => change({ dust })} />
      <Switch label="Comets when you click the sky" on={sky.comets} onChange={comets => change({ comets })} />
      <Switch
        label="Opening animation"
        detail="Plays the first time you see the constellation after Quasar starts."
        on={sky.animate}
        onChange={animate => change({ animate })}
      />
    </>
  );
}

function VaultSection({
  vault,
  home,
  onSwitchVault,
  transfers,
}: {
  vault: Vault;
  home: string | null;
  onSwitchVault: () => void;
  transfers: Transfers;
}) {
  const [reviews, setReviews] = useState<number | null>(null);
  useEffect(() => {
    // Only a number to show. Restoring reads the list again and says if it can't.
    backups().then(
      found => setReviews(found.reviews),
      () => {},
    );
  }, []);
  return (
    <div className="facts">
      <div className="fact">
        <div>
          <strong>{vault.name}</strong>
          <span>{shortPath(vault.path, home)}</span>
        </div>
        <button type="button" className="secondary small" onClick={onSwitchVault}>
          Open another…
        </button>
      </div>
      <div className="fact">
        <div>
          <strong>Import notes</strong>
          <span>Copies Markdown notes and the files with them into this vault. The originals stay where they are.</span>
        </div>
        <div className="pair">
          <button type="button" className="secondary small" onClick={() => transfers.startImport('folder')}>
            Folder…
          </button>
          <button type="button" className="secondary small" onClick={() => transfers.startImport('files')}>
            Files or zip…
          </button>
        </div>
      </div>
      <div className="fact">
        <div>
          <strong>Export a copy</strong>
          <span>Saves your notes, Library files and review history as one zip.</span>
        </div>
        <button type="button" className="secondary small" onClick={transfers.startExport}>
          Export…
        </button>
      </div>
      <div className="fact">
        <div>
          <strong>Review history</strong>
          <span>
            {reviews ? `${count(reviews, 'review')}. ` : ''}
            {vault.backup === null
              ? 'No backup yet. Quasar makes the first one after you review.'
              : `Last backup ${inSentence(when(vault.backup))}. Quasar saves one when you close it, and keeps the last of each day.`}
          </span>
        </div>
        <button
          type="button"
          className="secondary small"
          disabled={vault.backup === null}
          onClick={transfers.startRestore}
        >
          Restore…
        </button>
      </div>
    </div>
  );
}

function Profile({ values, set }: PartProps) {
  return (
    <>
      <div className="profile">
        {values.showAvatar && <Avatar id={values.avatar} photo={values.photo} light={values.avatarLight} size={72} />}
        <input
          aria-label="Your name"
          placeholder="Your name"
          value={values.name}
          maxLength={40}
          onChange={e => set({ name: e.target.value })}
        />
      </div>
      <Switch
        label="Show avatar"
        detail="In the sidebar and on the dashboard."
        on={values.showAvatar}
        onChange={showAvatar => set({ showAvatar })}
      />
      {values.showAvatar && <AvatarPicker values={values} set={set} />}
    </>
  );
}

function AvatarPicker({ values, set }: PartProps) {
  const [problem, setProblem] = useState('');
  const pick = async (file: File) => {
    try {
      set({ photo: await readPhoto(file) });
      setProblem('');
    } catch {
      setProblem('That file couldn’t be opened as an image. Try a PNG or JPEG.');
    }
  };
  return (
    <>
      <h4>Avatar</h4>
      <div className="avatars">
        {characters.map(({ id, looks }) => (
          <button
            key={id}
            type="button"
            aria-label={looks}
            aria-pressed={!values.photo && characterOf(values.avatar).id === id}
            onClick={() => set({ avatar: id, photo: null })}
          >
            <Avatar id={id} light={values.avatarLight} size={132} />
          </button>
        ))}
      </div>
      <label className="upload">
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp"
          onChange={e => {
            const file = e.target.files?.[0];
            // Picking the same file again should work.
            e.target.value = '';
            if (file) void pick(file);
          }}
        />
        <span>Use a photo</span>
      </label>
      {problem && (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
      {!values.photo && (
        <>
          <h4>Time of day</h4>
          <Choice
            label="Time of day"
            value={values.avatarLight}
            onChange={avatarLight => set({ avatarLight })}
            options={[
              { id: 'clock', name: 'Automatic' },
              { id: 'morning', name: 'Morning' },
              { id: 'day', name: 'Day' },
              { id: 'evening', name: 'Evening' },
              { id: 'night', name: 'Night' },
            ]}
          />
          <p className="hint">Automatic changes the view behind your avatar with the time on your computer.</p>
        </>
      )}
    </>
  );
}

function Appearance({ values, set, theme }: PartProps & { theme: Theme }) {
  const custom = !accents.some(accent => accent.hex === values.accent);
  return (
    <>
      <Choice
        label="Appearance"
        value={values.appearance}
        onChange={appearance => set({ appearance })}
        options={[
          { id: 'light', name: 'Light' },
          { id: 'dark', name: 'Dark' },
          { id: 'system', name: 'System' },
        ]}
      />
      <h4>Theme</h4>
      <div className="themes">
        {families.map(family => (
          <button
            key={family.id}
            type="button"
            aria-pressed={values.family === family.id}
            onClick={() => set({ family: family.id })}
          >
            <span className="swatch-window" data-family={family.id} data-theme={theme}>
              <i />
              <b>
                <u />
                <u />
                <u />
              </b>
            </span>
            {family.name}
          </button>
        ))}
      </div>
      <h4>Accent color</h4>
      <div className="accents">
        {accents.map(accent => (
          <button
            key={accent.hex}
            type="button"
            aria-label={accent.name}
            title={accent.name}
            aria-pressed={values.accent === accent.hex}
            style={{ background: accent.hex }}
            onClick={() => set({ accent: accent.hex })}
          />
        ))}
        <label
          className="custom"
          title="Custom color"
          data-on={custom}
          style={custom ? { background: values.accent } : undefined}
        >
          <input
            type="color"
            aria-label="Custom accent color"
            value={values.accent}
            onChange={e => set({ accent: e.target.value })}
          />
        </label>
      </div>
    </>
  );
}
