import { Fragment, useEffect, useRef, useState } from 'react';
import {
  type Action,
  actionFor,
  actionNames,
  actions,
  caps,
  changesIn,
  defaults,
  isModifier,
  isPlain,
  isUnfinished,
  type Keys,
  keysFrom,
  modifiers,
  pressed,
  refusal,
  written,
} from '../../app/shortcuts';
import { isTab } from '../../ui/hooks';
import { Icon } from '../../ui/Icon';

const groups: { name: string; actions: Action[] }[] = [
  { name: 'Anywhere', actions: ['search', 'settings', 'review', 'sidebar', 'split', 'back', 'forward'] },
  { name: 'Notes', actions: ['newNote', 'moveNote', 'setStage', 'deleteNote', 'openLink'] },
  { name: 'Tabs', actions: ['newTab', 'closeTab', 'reopenTab', 'nextTab', 'previousTab'] },
];
const MESSAGE_STAYS_MS = 8000;

interface Recording {
  action: Action;
  /** Modifiers that are down, shown while the last key is awaited. */
  held: string[];
  wrong?: string;
  clash?: { keys: string; with: Action };
}

/** Lists the shortcuts. Clicking one and pressing keys changes it. */
export function Shortcuts({
  changes,
  onChange,
}: {
  changes: Record<string, string | null>;
  onChange: (changes: Record<string, string | null>) => void;
}) {
  const keys = keysFrom(changes);
  const [recording, setRecording] = useState<Recording | null>(null);
  const [message, setMessage] = useState<{ text: string; before?: Keys } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(null), MESSAGE_STAYS_MS);
    return () => clearTimeout(timer);
  }, [message]);

  const focus = (action: Action) => list.current?.querySelector<HTMLElement>(`[data-action=${action}] .keys`)?.focus();
  const stop = () => {
    if (recording) focus(recording.action);
    setRecording(null);
  };
  const assign = (action: Action, next: string | null, from?: Action) => {
    onChange(changesIn({ ...keys, ...(from && { [from]: null }), [action]: next }));
    setRecording(null);
    focus(action);
    if (from) setMessage({ text: `“${actionNames[from]}” has no shortcut now`, before: keys });
    else if (next && isPlain(next)) setMessage({ text: `${written(next)} works whenever you aren’t writing` });
    else setMessage(null);
  };

  const onKey = (e: KeyboardEvent) => {
    if (!recording) return;
    const onAnswer = e.target instanceof Element && e.target.closest('.clash') !== null;
    const isAlone = !e.ctrlKey && !e.metaKey && !e.altKey;
    if (onAnswer && isAlone && (isTab(e) || ['Enter', ' ', 'Shift'].includes(e.key))) return;
    if (isTab(e) && isAlone) return setRecording(null);
    e.preventDefault();
    // Nothing else may act on these keys: not the dialog on Escape, not the shortcut they belong to now.
    e.stopPropagation();
    const { action } = recording;
    if (e.type === 'keyup' || isModifier(e)) return setRecording({ ...recording, held: modifiers(e) });
    if (e.repeat || isUnfinished(e)) return;
    const next = pressed(e);
    if (next === 'Escape') return stop();
    if (next === 'Backspace' || next === 'Delete') return assign(action, null);
    const wrong = refusal(next);
    if (wrong) return setRecording({ action, held: [], wrong });
    const other = actionFor({ ...keys, [action]: null }, next);
    if (other) return setRecording({ action, held: [], clash: { keys: next, with: other } });
    assign(action, next);
  };
  const latest = useRef(onKey);
  latest.current = onKey;
  useEffect(() => {
    const listen = (e: KeyboardEvent) => latest.current(e);
    // After the click has done its work: the row that closes moves the others. What was clicked may
    // have left the page by now, so this asks for the way the click took.
    const leave = (e: MouseEvent) => {
      const inside = e.composedPath().some(at => at instanceof Element && at.matches('[data-recording], .keys'));
      if (!inside) setRecording(null);
    };
    addEventListener('keydown', listen, true);
    addEventListener('keyup', listen, true);
    document.addEventListener('click', leave);
    return () => {
      removeEventListener('keydown', listen, true);
      removeEventListener('keyup', listen, true);
      document.removeEventListener('click', leave);
    };
  }, []);

  const row = (action: Action) => {
    const name = actionNames[action];
    const current = keys[action];
    const usual = defaults[action];
    const now = recording?.action === action ? recording : null;
    const { clash } = now ?? {};
    const shown = now ? (clash ? caps(clash.keys) : now.held) : current ? caps(current) : [];
    return (
      <li key={action} data-action={action} data-recording={now ? '' : undefined}>
        <div className="shortcut">
          <span>{name}</span>
          {current !== usual && !now && (
            <button
              type="button"
              className="tool"
              aria-label={`Reset ${name}`}
              title={`Back to ${written(usual)}`}
              onClick={() => assign(action, usual, actionFor({ ...keys, [action]: null }, usual))}
            >
              <Icon name="replay" />
            </button>
          )}
          <button
            type="button"
            className="keys"
            aria-label={now ? `Press keys… for ${name}` : `${name}: ${written(current) || 'no shortcut'}. Change`}
            onClick={() => setRecording(now ? null : { action, held: [] })}
          >
            {shown.length > 0 ? (
              // The spaces are for screen readers, which would read the keys as one word.
              shown.map(key => (
                <Fragment key={key}>
                  <kbd>{key}</kbd>{' '}
                </Fragment>
              ))
            ) : (
              <em>{now ? 'Press keys…' : 'None'}</em>
            )}
          </button>
        </div>
        {now && (
          <div className="clash" role="status">
            {clash ? (
              <>
                <p>
                  {written(clash.keys)} is the shortcut for “{actionNames[clash.with]}”.
                </p>
                <button
                  type="button"
                  className="text-button"
                  // biome-ignore lint/a11y/noAutofocus: the question answers what was just pressed.
                  autoFocus
                  onClick={() => assign(action, clash.keys, clash.with)}
                >
                  Use it here instead
                </button>
                <button type="button" className="quiet" onClick={stop}>
                  Cancel
                </button>
              </>
            ) : (
              <p data-wrong={now.wrong ? '' : undefined}>
                {now.wrong ?? (current ? 'Esc keeps the old shortcut. Backspace removes it.' : 'Esc cancels.')}
              </p>
            )}
          </div>
        )}
      </li>
    );
  };
  const isChanged = actions.some(action => keys[action] !== defaults[action]);
  return (
    <>
      <div className="shortcuts" ref={list}>
        <p>Click a shortcut, then press the keys you want.</p>
        {groups.map(group => (
          <section key={group.name} aria-label={group.name}>
            <h4>{group.name}</h4>
            <ul>{group.actions.map(row)}</ul>
          </section>
        ))}
        <p className="hint">Keys for writing and reviewing, such as Ctrl B for bold, stay the same.</p>
        <button
          type="button"
          className="secondary small"
          disabled={!isChanged}
          onClick={() => {
            setMessage({ text: 'Shortcuts reset', before: keys });
            onChange({});
          }}
        >
          Reset all shortcuts
        </button>
      </div>
      <div className="shortcut-message" role="status">
        {message && (
          <p className="toast" data-plain={!message.before}>
            {message.text}{' '}
            {message.before && (
              <button
                type="button"
                onClick={() => {
                  if (message.before) onChange(changesIn(message.before));
                  setMessage(null);
                }}
              >
                Undo
              </button>
            )}
          </p>
        )}
      </div>
    </>
  );
}
