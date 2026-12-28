import type { JSONContent } from '@tiptap/core';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { readBlocks } from './markdown/read';

/**
 * Draws LaTeX. Notes can come from anywhere, so commands that load images, open links or add
 * HTML stay off, and size and repetition have limits.
 */
export function Formula({
  tex,
  display = false,
  onProblem,
}: {
  tex: string;
  display?: boolean;
  onProblem?: (problem: string) => void;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [broken, setBroken] = useState(false);
  const report = useRef(onProblem);
  report.current = onProblem;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let problem = '';
    try {
      katex.render(tex, el, { displayMode: display, trust: false, strict: 'ignore', maxSize: 40, maxExpand: 500 });
    } catch (error) {
      el.textContent = tex;
      problem = error instanceof katex.ParseError ? error.rawMessage : 'It can’t be drawn';
    }
    setBroken(problem !== '');
    report.current?.(problem);
  }, [tex, display]);
  return <span ref={ref} className="formula" data-broken={broken} />;
}

const tags: Record<string, 'strong' | 'em' | 'code' | 's'> = {
  bold: 'strong',
  italic: 'em',
  code: 'code',
  strike: 's',
};

/** Text with formulas and simple formatting, for places that aren't edited as rich text. */
export function MathText({ text }: { text: string }) {
  const blocks = useMemo(() => readBlocks(text, '').pieces.map(piece => piece.json), [text]);
  if (blocks.some(block => block.type !== 'paragraph' && block.type !== 'mathBlock')) return text;
  return blocks.map((block, i) => {
    // biome-ignore lint/suspicious/noArrayIndexKey: the text has no better names for its parts.
    if (block.type === 'mathBlock') return <Formula key={i} tex={block.attrs?.tex ?? ''} display />;
    // biome-ignore lint/suspicious/noArrayIndexKey: see above.
    return <span key={i}>{(block.content ?? []).map(inline)}</span>;
  });
}
function inline(node: JSONContent, key: number) {
  if (node.type === 'mathInline')
    return <Formula key={key} tex={node.attrs?.tex ?? ''} display={node.attrs?.display} />;
  if (node.type === 'hardBreak') return <br key={key} />;
  return (
    <span key={key}>
      {(node.marks ?? []).reduce<React.ReactNode>((inner, mark) => {
        const Tag = tags[mark.type];
        return Tag ? <Tag key={mark.type}>{inner}</Tag> : inner;
      }, node.text)}
    </span>
  );
}
