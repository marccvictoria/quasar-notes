import { useCallback, useEffect, useRef, useState } from 'react';
import { type Preferences, savePreferences } from '../../ipc';
import { accentInk, onAccent, type Theme } from './theme';

const SAVE_AFTER_MS = 300;

/** The user's settings, applied to the page and saved shortly after each change. */
export function usePreferences(start: Preferences, onFailure: (error: unknown) => void) {
  const [preferences, setPreferences] = useState(start);
  const systemDark = useSystemDark();
  const theme: Theme = preferences.appearance === 'system' ? (systemDark ? 'dark' : 'light') : preferences.appearance;
  const { accent, family, glass } = preferences;

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.dataset.family = family;
    root.dataset.glass = String(glass);
    root.style.setProperty('--accent', accent);
    root.style.setProperty('--on-accent', onAccent(accent));
    root.style.setProperty('--accent-ink', accentInk(accent, family, theme));
  }, [accent, family, glass, theme]);

  const saved = useRef(start);
  useEffect(() => {
    if (preferences === saved.current) return;
    const save = () => {
      if (preferences === saved.current) return;
      saved.current = preferences;
      savePreferences(preferences).catch(onFailure);
    };
    const timer = setTimeout(save, SAVE_AFTER_MS);
    // Closing the window right after a change must not lose it.
    addEventListener('pagehide', save);
    return () => {
      clearTimeout(timer);
      removeEventListener('pagehide', save);
    };
  }, [preferences, onFailure]);

  const set = useCallback((change: Partial<Preferences>) => setPreferences(p => ({ ...p, ...change })), []);
  return { preferences, set, theme };
}
export type SetPreferences = ReturnType<typeof usePreferences>['set'];

function useSystemDark() {
  const [query] = useState(() => matchMedia('(prefers-color-scheme: dark)'));
  const [dark, setDark] = useState(query.matches);
  useEffect(() => {
    const on = () => setDark(query.matches);
    query.addEventListener('change', on);
    return () => query.removeEventListener('change', on);
  }, [query]);
  return dark;
}
