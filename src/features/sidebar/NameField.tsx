import { type ReactNode, useEffect, useRef, useState } from 'react';

/** Enter or clicking away saves. Escape leaves the old name. */
export function NameField({
  value,
  icon,
  onSave,
  onDone,
}: {
  value: string;
  icon: ReactNode;
  /** Returns what is wrong with the name, or nothing. `stay` is false if the user already went elsewhere. */
  onSave: (name: string, stay: boolean) => Promise<string>;
  /** `byKey` is false if the user clicked away, so the focus shouldn't come back here. */
  onDone: (byKey: boolean) => void;
}) {
  const [text, setText] = useState(value);
  const [problem, setProblem] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const save = async (stay: boolean) => {
    if (busy.current) return;
    busy.current = true;
    const wrong = await onSave(text, stay);
    if (wrong && stay) {
      busy.current = false;
      setProblem(wrong);
      input.current?.select();
    } else onDone(stay);
  };
  return (
    <div className="naming">
      {icon}
      <input
        ref={input}
        aria-label="Name"
        value={text}
        maxLength={180}
        spellCheck={false}
        aria-invalid={!!problem}
        onChange={e => {
          setText(e.target.value);
          setProblem('');
        }}
        onBlur={() => save(false)}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') {
            e.preventDefault();
            void save(true);
          } else if (e.key === 'Escape') {
            e.stopPropagation();
            busy.current = true;
            onDone(true);
          }
        }}
      />
      {problem && <p role="alert">{problem}</p>}
    </div>
  );
}
