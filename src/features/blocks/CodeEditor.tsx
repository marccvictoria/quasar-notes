import { type KeyboardEvent, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Kind } from './info';

// Just enough color to read by.
const patterns = {
  html: /(?<c><!--[\s\S]*?-->)|(?<k><\/?[a-zA-Z][\w-]*|\/?>)|(?<s>"[^"]*"|'[^']*')/g,
  css: /(?<c>\/\*[\s\S]*?\*\/)|(?<s>"[^"\n]*"|'[^'\n]*')|(?<k>@[\w-]+|[\w-]+(?=\s*:\s[^{}\n]*;))|(?<n>(?<![\w-])\d[\d.]*[a-z%]*)/g,
  js: /(?<c>\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(?<s>`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|(?<k>\b(?:await|async|break|case|class|const|continue|default|do|else|export|extends|for|from|function|if|import|in|let|new|null|of|return|static|super|switch|this|throw|true|false|try|catch|typeof|undefined|var|while|yield)\b)|(?<n>\b\d[\w.]*)/g,
};

function color(code: string, language: keyof typeof patterns, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const match of code.matchAll(patterns[language])) {
    const kind = Object.entries(match.groups ?? {}).find(([, text]) => text !== undefined)?.[0];
    out.push(
      code.slice(at, match.index),
      <span key={`${key}${match.index}`} className={`tok-${kind}`}>
        {match[0]}
      </span>,
    );
    at = match.index + match[0].length;
  }
  out.push(code.slice(at));
  return out;
}

function highlight(code: string, kind: Kind): ReactNode[] {
  if (kind === 'js') return color(code, 'js', 'j');
  return code.split(/(<(?:script|style)\b[^>]*>[\s\S]*?(?=<\/(?:script|style)))/i).flatMap((part, i) => {
    const [, tag, name, inside] = /^(<(script|style)\b[^>]*>)([\s\S]*)$/i.exec(part) ?? [];
    if (!tag || inside === undefined) return color(part, 'html', `${i}`);
    return [...color(tag, 'html', `${i}h`), ...color(inside, name?.toLowerCase() === 'script' ? 'js' : 'css', `${i}c`)];
  });
}

/** A plain text field over its own colored copy, with line numbers. */
export function CodeEditor({
  value,
  kind,
  badLine,
  label,
  focused,
  onChange,
  onRun,
}: {
  value: string;
  kind: Kind;
  badLine: number | null;
  label: string;
  /** Takes the focus when it appears. */
  focused: boolean;
  onChange: (value: string) => void;
  onRun: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  // Kept here as well, because the note answers too late for the cursor to stay in place.
  const [typed, setTyped] = useState(value);
  const sent = useRef(value);
  useEffect(() => {
    if (value === sent.current) return;
    sent.current = value;
    setTyped(value);
  }, [value]);
  useEffect(() => {
    if (focused) field.current?.focus({ preventScroll: true });
  }, [focused]);
  useLayoutEffect(() => {
    if (!badLine || !box.current) return;
    const line = box.current.querySelector<HTMLElement>('[data-bad]');
    // Scrolls the code only. The note stays where the reader left it.
    if (line) box.current.scrollTop = line.offsetTop - box.current.clientHeight / 2;
  }, [badLine]);
  const colored = useMemo(() => highlight(typed, kind), [typed, kind]);

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    const { selectionStart, selectionEnd } = e.currentTarget;
    // This way the field's own undo knows about it. WebKit has nothing else for that.
    const insert = (text: string) => document.execCommand('insertText', false, text);
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      onRun();
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      e.currentTarget.blur();
    } else if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      insert('  ');
    } else if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      const line = typed.slice(typed.lastIndexOf('\n', selectionStart - 1) + 1, Math.min(selectionStart, selectionEnd));
      const deeper = /[{([]$/.test(line.trimEnd()) ? '  ' : '';
      insert(`\n${/^ */.exec(line)?.[0] ?? ''}${deeper}`);
    }
  };
  return (
    <div className="code" ref={box}>
      <div className="code-lines" aria-hidden="true">
        {typed.split('\n').map((_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a line is its number.
          <span key={i} data-bad={i + 1 === badLine || undefined}>
            {i + 1}
          </span>
        ))}
      </div>
      <div className="code-text">
        <pre aria-hidden="true">
          {colored}
          {'\n'}
        </pre>
        <textarea
          ref={field}
          aria-label={label}
          value={typed}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          wrap="off"
          onChange={e => {
            sent.current = e.target.value;
            setTyped(e.target.value);
            onChange(e.target.value);
          }}
          onKeyDown={onKeyDown}
        />
      </div>
    </div>
  );
}
