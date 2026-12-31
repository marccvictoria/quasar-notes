import { createContext } from 'react';
import { isTab } from '../ui/hooks';

/** Every shortcut that works anywhere in the window, in one place. The user can change them in Settings. */
export const defaults = {
  search: 'Ctrl+K',
  settings: 'Ctrl+,',
  review: 'R',
  newNote: 'Ctrl+N',
  moveNote: 'Ctrl+Shift+M',
  setStage: 'Ctrl+Shift+E',
  deleteNote: 'Ctrl+Shift+D',
  openLink: 'Ctrl+Shift+Enter',
  sidebar: 'Ctrl+\\',
  split: 'Ctrl+Shift+\\',
  back: 'Ctrl+[',
  forward: 'Ctrl+]',
  newTab: 'Ctrl+T',
  closeTab: 'Ctrl+W',
  reopenTab: 'Ctrl+Shift+T',
  nextTab: 'Ctrl+Tab',
  previousTab: 'Ctrl+Shift+Tab',
} as const;
export type Action = keyof typeof defaults;
/** The keys of each action. Null: it has none. */
export type Keys = Readonly<Record<Action, string | null>>;

export const actionNames: Record<Action, string> = {
  search: 'Search',
  settings: 'Settings',
  review: 'Review',
  newNote: 'New note',
  moveNote: 'Move note',
  setStage: 'Set stage',
  deleteNote: 'Delete note',
  openLink: 'Open link in new tab',
  sidebar: 'Show or hide the sidebar',
  split: 'Split view',
  back: 'Back',
  forward: 'Forward',
  newTab: 'New tab',
  closeTab: 'Close tab',
  reopenTab: 'Reopen closed tab',
  nextTab: 'Next tab',
  previousTab: 'Previous tab',
};
export const actions = Object.keys(defaults) as Action[];

export const ShortcutContext = createContext<Keys>(defaults);

/** The shortcut's keys, one by one. */
export const caps = (keys: string) => keys.split('+');
/** How a shortcut is written beside what it does. */
export const written = (keys: string | null) => (keys ? caps(keys).join(' ') : '');
/** A name with its shortcut after it, if it has one. */
export const withKeys = (name: string, keys: string | null) => (keys ? `${name} (${written(keys)})` : name);

type Press = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;

/** With Shift, a key arrives as the other sign on it. */
const unshifted: Record<string, string> = {
  '|': '\\',
  '{': '[',
  '}': ']',
  '<': ',',
  '>': '.',
  '?': '/',
  ':': ';',
  '"': "'",
};

export const modifiers = (e: Press): string[] => [
  ...(e.ctrlKey || e.metaKey ? ['Ctrl'] : []),
  ...(e.altKey ? ['Alt'] : []),
  ...(e.shiftKey ? ['Shift'] : []),
];
export const isModifier = (e: Press) =>
  ['Control', 'Meta', 'Alt', 'Shift', 'AltGraph', 'CapsLock', 'NumLock', 'Super', 'Hyper', 'Fn'].includes(e.key);
/** An accent waiting for its letter, or something an input method is still writing. */
export const isUnfinished = (e: KeyboardEvent) =>
  e.isComposing || (!isTab(e) && ['Dead', 'Process', 'Unidentified', 'Compose'].includes(e.key));

/** The keys being pressed, written like the shortcuts above. */
export function pressed(e: Press): string {
  const digit = e.shiftKey ? /^Digit(\d)$/.exec(e.code)?.[1] : undefined;
  const key =
    (isTab(e) ? 'Tab' : digit) ??
    (e.shiftKey ? unshifted[e.key] : undefined) ??
    { '+': 'Plus', ' ': 'Space' }[e.key] ??
    e.key;
  return [...modifiers(e), key.length === 1 ? key.toUpperCase() : key.replace('Arrow', '')].join('+');
}

export const actionFor = (all: Keys, keys: string) => actions.find(action => all[action] === keys);
export const isTabNumber = (keys: string) => /^Ctrl\+[1-9]$/.test(keys);
/** Keys that would be text while something is being written. */
export const isPlain = (keys: string) => !/^(Ctrl|Alt)\+/.test(keys) && !/^(Shift\+)?F\d+$/.test(keys);

/** Keys with a job of their own, which they keep. A test compares this with the editor's. */
const taken: Record<string, string> = {
  'Ctrl+C': 'copies',
  'Ctrl+V': 'pastes',
  'Ctrl+Shift+V': 'pastes plain text',
  'Ctrl+X': 'cuts',
  'Ctrl+A': 'selects everything',
  'Ctrl+Z': 'undoes the last change',
  'Ctrl+Shift+Z': 'brings an undone change back',
  'Ctrl+Y': 'brings an undone change back',
  'Ctrl+S': 'saves the note',
  'Ctrl+B': 'makes text bold',
  'Ctrl+I': 'makes text italic',
  'Ctrl+E': 'marks text as code',
  'Ctrl+Shift+S': 'strikes text through',
  'Ctrl+Shift+B': 'makes a quote',
  'Ctrl+Shift+7': 'makes a numbered list',
  'Ctrl+Shift+8': 'makes a list',
  'Ctrl+Alt+C': 'makes a code block',
  'Ctrl+Alt+0': 'makes plain text',
  'Alt+Up': 'moves things up in the sidebar and in to-do lists',
  'Alt+Down': 'moves things down in the sidebar and in to-do lists',
  'Ctrl+Shift+Left': 'moves tabs to the left',
  'Ctrl+Shift+Right': 'moves tabs to the right',
  F2: 'renames things in the sidebar',
  M: 'moves things in the sidebar',
};

/** Why these keys can't be a shortcut, or null if they can. */
export function refusal(keys: string): string | null {
  const job = taken[keys] ?? (/^Ctrl\+Alt\+[1-6]$/.test(keys) ? 'makes a heading' : undefined);
  if (job) return `${written(keys)} ${job}, so it can’t be used here.`;
  if (isTabNumber(keys)) return 'Ctrl with a number goes to that tab, so it can’t be used here.';
  const last = caps(keys).at(-1) ?? '';
  const isNamed = last.length > 1 && !/^(F\d+|Plus|Space)$/.test(last);
  const isFree =
    /^Alt\+(Left|Right|Home|End|PageUp|PageDown)$|^Ctrl\+(Shift\+)?(Tab|PageUp|PageDown)$|^Ctrl\+Shift\+Enter$/.test(
      keys,
    );
  if (isNamed && !isFree) return `${last} is needed for writing and moving around, so it can’t be used here.`;
  if (!isPlain(keys)) return null;
  if (last === 'Space') return 'Space is needed for writing and pressing buttons. Add Ctrl or Alt to it.';
  if (/^\d$/.test(last)) return 'Numbers rate cards in a review. Add Alt, or pick a letter.';
  if (['Plus', '=', '-'].includes(last)) return 'This key zooms the constellation. Add Ctrl or Alt to it.';
  return null;
}

/**
 * The shortcuts with the user's changes. The file they come from may have been edited by hand or
 * written by another version, so a change that can't work is left out, and no keys do two things.
 */
export function keysFrom(changes: Record<string, string | null>): Keys {
  const used = new Set<string>();
  const chosen = new Map<Action, string | null>();
  for (const action of actions) {
    const keys = Object.hasOwn(changes, action) ? changes[action] : undefined;
    if (keys === undefined || (keys !== null && (refusal(keys) || used.has(keys)))) continue;
    chosen.set(action, keys);
    if (keys) used.add(keys);
  }
  const keysOf = (action: Action) => {
    const keys = chosen.get(action);
    return keys !== undefined ? keys : used.has(defaults[action]) ? null : defaults[action];
  };
  return Object.fromEntries(actions.map(action => [action, keysOf(action)])) as Record<Action, string | null>;
}

/** What to save: only what differs, so that everyone else gets better defaults later. */
export const changesIn = (keys: Keys): Record<string, string | null> =>
  Object.fromEntries(actions.filter(action => keys[action] !== defaults[action]).map(action => [action, keys[action]]));
