import { NodeSelection } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { NodeViewContent, NodeViewWrapper, type ReactNodeViewProps, ReactNodeViewRenderer } from '@tiptap/react';
import { type ComponentType, type KeyboardEvent, use, useEffect, useId, useRef, useState } from 'react';
import { GrowingText } from '../../ui/GrowingText';
import { Block } from '../blocks/Block';
import { type Kind, readInfo } from '../blocks/info';
import { BlockContext } from '../blocks/page';
import { PracticeContext } from '../review/practice';
import { isComplete, type Question as QuestionFields, readFlashcard, readQuestion, withFields } from './cards';
import { EmbedView } from './EmbedView';
import { Formula, MathText } from './Formula';
import { focusAt } from './focus';
import { blocks } from './schema';

// How each block looks and is edited. What it holds is in `schema.ts`.

/** Cards the user just added, which open ready to be filled in. */
export const added = new Set<string>();

/** Puts the cursor behind a block. */
function leave({ editor, getPos, node }: ReactNodeViewProps) {
  const pos = getPos();
  if (pos !== undefined) focusAt(editor, pos + node.nodeSize);
}
/** Removes a block, such as a formula that was left empty. */
function drop({ editor, getPos, node }: ReactNodeViewProps) {
  const pos = getPos();
  if (pos !== undefined && editor.state.doc.nodeAt(pos)?.type === node.type)
    editor.commands.deleteRange({ from: pos, to: pos + node.nodeSize });
}

/**
 * Text inside a block. It keeps what is typed, because the block's source can't hold
 * everything, such as a line break at the very end.
 */
function Field({
  value,
  onChange,
  ...rest
}: { value: string; onChange: (value: string) => void } & Omit<
  React.ComponentProps<typeof GrowingText>,
  'value' | 'onChange'
>) {
  const [typed, setTyped] = useState(value);
  const sent = useRef(value);
  useEffect(() => {
    if (value === sent.current) return;
    sent.current = value;
    setTyped(value);
  }, [value]);
  return (
    <GrowingText
      {...rest}
      value={typed}
      onChange={text => {
        setTyped(text);
        sent.current = text.replace(/\n$/, '');
        onChange(text);
      }}
    />
  );
}

/** Shows formulas in a field's text until it is edited. */
function FormulaField(props: React.ComponentProps<typeof Field>) {
  const [editing, setEditing] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (editing) field.current?.focus({ preventScroll: true });
  }, [editing]);
  if (editing || !/\$[^$]+\$/.test(props.value))
    return <Field {...props} ref={field} onFocus={() => setEditing(true)} onBlur={() => setEditing(false)} />;
  return (
    <button
      type="button"
      className="field-view"
      aria-label={`Edit ${props['aria-label']?.toLowerCase()}`}
      onClick={() => setEditing(true)}
    >
      <MathText text={props.value} />
    </button>
  );
}

// ---- Formulas ----------------------------------------------------------

function MathBlockView(props: ReactNodeViewProps) {
  const { node, updateAttributes, selected } = props;
  const tex: string = node.attrs.tex;
  const [editing, setEditing] = useState(!tex);
  const [problem, setProblem] = useState('');
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (editing) field.current?.focus({ preventScroll: true });
  }, [editing]);
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    const done = e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey));
    const empty = e.key === 'Backspace' && !tex;
    if (!done && !empty) return;
    e.preventDefault();
    e.stopPropagation();
    const pos = props.getPos();
    if (tex.trim()) return leave(props);
    drop(props);
    focusAt(props.editor, pos ?? 'end');
  };
  return (
    <NodeViewWrapper className="block math-block" data-selected={selected} data-editing={editing}>
      {editing && (
        <GrowingText
          ref={field}
          className="tex"
          aria-label="Formula in LaTeX"
          placeholder="LaTeX, such as \int_a^b f(x)\,dx"
          spellCheck={false}
          value={tex}
          onChange={value => updateAttributes({ tex: value })}
          onKeyDown={onKeyDown}
          onBlur={() => (tex.trim() ? setEditing(false) : drop(props))}
        />
      )}
      {tex.trim() && (
        // biome-ignore lint/a11y/useKeyWithClickEvents: Enter opens it through the editor, which holds the focus.
        // biome-ignore lint/a11y/noStaticElementInteractions: see above.
        <div className="math" data-open title={editing ? undefined : 'Edit formula'} onClick={() => setEditing(true)}>
          <Formula tex={tex} display onProblem={setProblem} />
        </div>
      )}
      {problem && <p className="math-problem">This formula has a mistake. {problem}.</p>}
    </NodeViewWrapper>
  );
}

function MathInlineView(props: ReactNodeViewProps) {
  const { node, updateAttributes, selected, editor } = props;
  const { tex, display } = node.attrs as { tex: string; display: boolean };
  const [editing, setEditing] = useState(!tex);
  const [problem, setProblem] = useState('');
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (editing) field.current?.focus({ preventScroll: true });
  }, [editing]);
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    const at = e.currentTarget.selectionStart;
    const before = e.key === 'ArrowLeft' && at === 0 && e.currentTarget.selectionEnd === 0;
    const after = ['Enter', 'Escape'].includes(e.key) || (e.key === 'ArrowRight' && at === tex.length);
    const empty = e.key === 'Backspace' && !tex;
    if (!before && !after && !empty) return;
    e.preventDefault();
    e.stopPropagation();
    const pos = props.getPos();
    if (tex.trim() && !before) return leave(props);
    if (!tex.trim()) drop(props);
    focusAt(editor, pos ?? 'end');
  };
  if (!editing)
    return (
      <NodeViewWrapper as="span" className="math-inline" data-selected={selected}>
        {/* biome-ignore lint/a11y/useKeyWithClickEvents: Enter opens it through the editor, which holds the focus. */}
        {/* biome-ignore lint/a11y/noStaticElementInteractions: see above. */}
        <span data-open title="Edit formula" onClick={() => setEditing(true)}>
          <Formula tex={tex} display={display} />
        </span>
      </NodeViewWrapper>
    );
  return (
    <NodeViewWrapper as="span" className="math-inline" data-editing="true">
      <input
        ref={field}
        className="tex"
        aria-label="Formula in LaTeX"
        spellCheck={false}
        style={{ width: `calc(${Math.max(3, tex.length + 1)}ch + 12px)` }}
        value={tex}
        onChange={e => updateAttributes({ tex: e.target.value })}
        onKeyDown={onKeyDown}
        onBlur={() => (tex.trim() ? setEditing(false) : drop(props))}
      />
      {tex.trim() && (
        <span className="math-preview floating" role="status" data-problem={problem !== ''}>
          <span hidden={problem !== ''}>
            <Formula tex={tex} onProblem={setProblem} />
          </span>
          {problem && `${problem}.`}
        </span>
      )}
    </NodeViewWrapper>
  );
}

// ---- Cards and questions -----------------------------------------------

function Broken({ what, source, onChange }: { what: string; source: string; onChange: (source: string) => void }) {
  return (
    <div className="broken">
      <p>This {what} has a mistake in its YAML, so it can’t be used yet. Nothing has been changed.</p>
      <GrowingText
        className="tex"
        aria-label={`Source of the ${what}`}
        spellCheck={false}
        value={source}
        onChange={onChange}
      />
    </div>
  );
}

function FlashcardView(props: ReactNodeViewProps) {
  const { node, updateAttributes, selected } = props;
  const source: string = node.attrs.source;
  const card = readFlashcard(source);
  const { isDue } = use(PracticeContext);
  const isNew = added.has(source);
  const [open, setOpen] = useState(isNew);
  const answer = useRef<HTMLDivElement>(null);
  const [focusFirst] = useState(isNew);
  if (!card)
    return (
      <NodeViewWrapper className="block cardblock" data-selected={selected}>
        <Broken what="flashcard" source={source} onChange={value => updateAttributes({ source: value })} />
      </NodeViewWrapper>
    );
  const set = (fields: Record<string, string>) => updateAttributes({ source: withFields(source, fields) });
  const keys = (next: () => void) => (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      next();
    } else if (e.key === 'Escape') leave(props);
  };
  const toAnswer = () => {
    setOpen(true);
    setTimeout(() => answer.current?.querySelector<HTMLElement>('textarea, button')?.focus());
  };
  return (
    <NodeViewWrapper className="block cardblock" data-selected={selected}>
      <div className="card-q">
        <FormulaField
          aria-label="Question"
          placeholder="Question"
          autoFocus={focusFirst}
          value={card.question}
          onChange={q => set({ q })}
          onKeyDown={keys(toAnswer)}
        />
        {card.question && isDue(source, card.question, card.answer) && <em>Due today</em>}
        <button type="button" className="quiet" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Hide answer' : 'Show answer'}
        </button>
      </div>
      {open && (
        <div className="card-a" ref={answer}>
          <FormulaField
            aria-label="Answer"
            placeholder="Answer"
            value={card.answer}
            onChange={a => set({ a })}
            onKeyDown={keys(() => leave(props))}
          />
        </div>
      )}
    </NodeViewWrapper>
  );
}

function QuestionView({ node, updateAttributes, selected }: ReactNodeViewProps) {
  const source: string = node.attrs.source;
  const question = readQuestion(source);
  const [editing, setEditing] = useState(question !== null && !question.question);
  const [asked, setAsked] = useState(added.has(source));
  if (!question)
    return (
      <NodeViewWrapper className="block cardblock" data-selected={selected}>
        <Broken what="question" source={source} onChange={value => updateAttributes({ source: value })} />
      </NodeViewWrapper>
    );
  const set = (fields: Parameters<typeof withFields>[1]) => updateAttributes({ source: withFields(source, fields) });
  return (
    <NodeViewWrapper className="block" data-selected={selected}>
      {editing ? (
        <QuestionForm question={question} set={set} autoFocus={asked} onDone={() => setEditing(false)} />
      ) : (
        <div className="question-view">
          <Choices question={question} />
          <button
            type="button"
            className="quiet"
            onClick={() => {
              setAsked(true);
              setEditing(true);
            }}
          >
            Edit question
          </button>
        </div>
      )}
    </NodeViewWrapper>
  );
}

function QuestionForm({
  question: { question, options, answer, why },
  set,
  autoFocus,
  onDone,
}: {
  question: QuestionFields;
  set: (fields: Parameters<typeof withFields>[1]) => void;
  autoFocus: boolean;
  onDone: () => void;
}) {
  const name = useId();
  const ready = question.trim() && options.filter(o => o.trim()).length >= 2 && options[answer]?.trim();
  return (
    <div className="question-edit">
      <input
        // biome-ignore lint/a11y/noAutofocus: the user just asked to edit this.
        autoFocus={autoFocus}
        aria-label="Question"
        placeholder="Question"
        value={question}
        onChange={e => set({ q: e.target.value })}
      />
      {options.map((option, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: an option is its place in the list.
        <label key={i}>
          <input
            type="radio"
            name={name}
            aria-label={`Option ${i + 1} is correct`}
            checked={answer === i}
            onChange={() => set({ answer: i })}
          />
          <input
            aria-label={`Option ${i + 1}`}
            placeholder={`Option ${i + 1}`}
            value={option}
            onChange={e => set({ options: options.with(i, e.target.value) })}
          />
        </label>
      ))}
      <input
        aria-label="Explanation"
        placeholder="Why that’s the answer (optional)"
        value={why}
        onChange={e => set({ why: e.target.value })}
      />
      <div className="actions">
        {options.length < 5 && (
          <button type="button" className="quiet" onClick={() => set({ options: [...options, ''] })}>
            Add option
          </button>
        )}
        <button type="button" className="secondary small" disabled={!ready} onClick={onDone}>
          Done
        </button>
      </div>
    </div>
  );
}

function Choices({ question: asked }: { question: QuestionFields }) {
  const { question, options, answer, why } = asked;
  const practice = use(PracticeContext);
  const picked = practice.picked(asked);
  if (!isComplete(asked))
    return (
      <div className="question">
        <p>
          <strong>{question}</strong>
        </p>
        <p className="why">This question needs at least two options and a correct answer.</p>
      </div>
    );
  const state = (i: number) =>
    picked === null ? undefined : i === answer ? 'right' : picked === i ? 'wrong' : undefined;
  return (
    <fieldset className="question">
      <legend>
        <MathText text={question} />
      </legend>
      {options.map((option, i) => (
        <button
          // biome-ignore lint/suspicious/noArrayIndexKey: an option is its place in the list.
          key={i}
          type="button"
          className="option"
          aria-pressed={picked === i}
          data-state={state(i)}
          onClick={() => practice.pick(asked, i)}
        >
          <span>
            <MathText text={option} />
          </span>
          {picked !== null && i === answer && <span className="verdict">Correct answer</span>}
          {picked === i && i !== answer && <span className="verdict">Your answer</span>}
        </button>
      ))}
      {picked !== null && why && (
        <p className="why" role="status">
          <MathText text={why} />
        </p>
      )}
    </fieldset>
  );
}

// ---- Interactive blocks and callouts -----------------------------------

function InteractiveView(props: ReactNodeViewProps) {
  const { node, updateAttributes, selected, editor, getPos } = props;
  const { kind, info, code } = node.attrs as { kind: Kind; info: string; code: string };
  const { openTab } = use(BlockContext);
  const inTab = openTab && {
    onOpenTab: () => {
      const pos = getPos();
      if (pos === undefined) return;
      let index = 0;
      editor.state.doc.nodesBetween(0, pos, (other, at) => {
        if (other.type === node.type && at < pos) index++;
      });
      openTab({ index, code, title: readInfo(info).title });
    },
  };
  return (
    <NodeViewWrapper className="block" data-selected={selected}>
      <Block kind={kind} info={info} code={code} onChange={updateAttributes} onDelete={() => drop(props)} {...inTab} />
    </NodeViewWrapper>
  );
}

function CalloutView({ node, updateAttributes }: ReactNodeViewProps) {
  const { kind, title } = node.attrs as { kind: string; title: string };
  const name = kind.charAt(0).toUpperCase() + kind.slice(1).toLowerCase();
  const [titled] = useState(title !== '' || kind.toLowerCase() !== 'note');
  return (
    <NodeViewWrapper as="aside" className="callout">
      {titled && (
        <input
          className="callout-title"
          aria-label="Callout title"
          contentEditable={false}
          placeholder={name}
          value={title}
          onChange={e => updateAttributes({ title: e.target.value })}
        />
      )}
      <NodeViewContent />
    </NodeViewWrapper>
  );
}

// ------------------------------------------------------------------------

const views: Partial<Record<keyof typeof blocks, ComponentType<ReactNodeViewProps>>> = {
  MathBlock: MathBlockView,
  MathInline: MathInlineView,
  Embed: EmbedView,
  Flashcard: FlashcardView,
  Question: QuestionView,
  Interactive: InteractiveView,
  Callout: CalloutView,
};

export const blocksWithViews = Object.entries(blocks).map(([name, block]) => {
  const view = views[name as keyof typeof blocks];
  return view ? block.extend({ addNodeView: () => ReactNodeViewRenderer(view) }) : block;
});

/** Opens the selected block, so Enter does what a click does. */
export function openSelected(view: EditorView): boolean {
  const { selection } = view.state;
  if (!(selection instanceof NodeSelection) || !selection.node.isAtom) return false;
  const dom = view.nodeDOM(selection.from);
  if (!(dom instanceof HTMLElement)) return false;
  const formula = dom.querySelector<HTMLElement>('[data-open]');
  if (formula) formula.click();
  else dom.querySelector<HTMLElement>('textarea, input, button')?.focus();
  return true;
}
