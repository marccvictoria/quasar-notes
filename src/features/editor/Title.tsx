import { useEffect, useRef, useState } from 'react';
import { GrowingText } from '../../ui/GrowingText';
import type { VaultStore } from '../vault/useVault';

let next: string | null = null;
/** The next time this note opens, its title is ready to be typed over. */
export const nameOnceOpen = (path: string) => {
  next = path;
};

/** The title, which is also the file's name. Enter or clicking away renames the note. */
export function Title({
  store,
  path,
  title,
  onEnter,
}: {
  store: VaultStore;
  path: string;
  title: string;
  onEnter: () => void;
}) {
  const [text, setText] = useState(title);
  const [problem, setProblem] = useState('');
  const busy = useRef(false);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (next !== path) return;
    next = null;
    field.current?.focus();
    field.current?.select();
  }, [path]);
  useEffect(() => setText(title), [title]);
  const save = async (next: string) => {
    if (busy.current) return true;
    if (!next.trim() || next.trim() === title) {
      setText(title);
      setProblem('');
      return true;
    }
    busy.current = true;
    const result = await store.rename({ path, isFolder: false }, next);
    busy.current = false;
    setProblem(result.problem);
    return !result.problem;
  };
  return (
    <>
      <h1>
        <GrowingText
          ref={field}
          className="title-edit"
          aria-label="Title"
          aria-invalid={!!problem}
          spellCheck={false}
          maxLength={180}
          value={text}
          onChange={value => {
            setText(value.replace(/[\r\n]+/g, ' '));
            setProblem('');
          }}
          onBlur={() => void save(text)}
          onKeyDown={async e => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              if (await save(text)) onEnter();
            } else if (e.key === 'Escape') {
              e.stopPropagation();
              // Leaving the field would save the text it still has.
              busy.current = true;
              e.currentTarget.blur();
              busy.current = false;
              setText(title);
              setProblem('');
              onEnter();
            }
          }}
        />
      </h1>
      {problem && (
        <p className="error title-problem" role="alert">
          {problem}
        </p>
      )}
    </>
  );
}
