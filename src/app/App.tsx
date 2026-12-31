import { MotionConfig } from 'motion/react';
import { useCallback, useEffect, useState } from 'react';
import { usePreferences } from '../features/settings/usePreferences';
import { useUpdates } from '../features/settings/useUpdates';
import { Welcome } from '../features/welcome/Welcome';
import * as ipc from '../ipc';
import { explain } from '../lib/words';
import { CloseFreely } from './closing';
import { Workspace } from './Workspace';

export function App() {
  const [start, setStart] = useState<ipc.Start | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    ipc.start().then(
      found => live && setStart(found),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    // The webview's own menu offers Reload and Back, which make no sense here. Text fields keep it for spelling and paste.
    const onMenu = (e: MouseEvent) => {
      if (!(e.target instanceof Element && e.target.closest('input, textarea, [contenteditable]'))) e.preventDefault();
    };
    document.addEventListener('contextmenu', onMenu);
    return () => document.removeEventListener('contextmenu', onMenu);
  }, []);
  if (failed)
    return (
      <main className="welcome">
        <p role="alert">Quasar couldn’t start properly. Close it and open it again.</p>
      </main>
    );
  return <MotionConfig reducedMotion="user">{start && <Ready start={start} onStart={setStart} />}</MotionConfig>;
}

function Ready({ start, onStart }: { start: ipc.Start; onStart: (start: ipc.Start) => void }) {
  const [problem, setProblem] = useState('');
  const onFailure = useCallback((error: unknown) => setProblem(`Your settings weren’t saved. ${explain(error)}`), []);
  const { preferences, set, theme } = usePreferences(start.preferences, onFailure);
  const updates = useUpdates(preferences.checkUpdates);
  const [vault, setVault] = useState<ipc.VaultView | null>(null);
  const [launching, setLaunching] = useState(true);
  const onSwitch = async () => {
    // The list of recent vaults has changed since the app started.
    onStart(await ipc.start().catch(() => start));
    setLaunching(false);
    setVault(null);
  };
  return (
    <>
      {vault ? (
        <Workspace
          key={vault.path}
          first={vault}
          preferences={preferences}
          set={set}
          theme={theme}
          home={start.home}
          updates={updates}
          onSwitchVault={onSwitch}
        />
      ) : (
        <div className="window">
          <CloseFreely />
          <Welcome start={start} auto={launching} onOpened={setVault} />
        </div>
      )}
      {problem && (
        <div className="toasts" role="alert">
          <p className="toast">
            {problem}{' '}
            <button type="button" onClick={() => setProblem('')}>
              Close
            </button>
          </p>
        </div>
      )}
    </>
  );
}
