import type { Editor, JSONContent } from '@tiptap/core';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { LibraryItem, Note } from '../../ipc';
import { Icon, type IconName } from '../../ui/Icon';
import { justAdded } from '../blocks/added';
import { kinds, nameOfItem } from '../library/model';
import { parentOf } from '../vault/model';
import { added } from './blocks';
import { newFlashcard, newQuestion } from './cards';
import { insertTable, tableActions } from './table';

/** The `/` menu for blocks and the `[[` menu for links. */

export interface Trigger {
  kind: 'slash' | 'link';
  from: number;
  to: number;
  query: string;
  /** The cursor is in a table, where the menu changes the table instead. */
  inTable?: boolean;
}
export interface Choice {
  key: string;
  label: string;
  detail?: string;
  icon?: IconName;
  /** A heading above this choice and the ones after it. */
  heading?: string;
  run: (editor: Editor, at: Trigger) => void;
}

export function findTrigger(editor: Editor): Trigger | null {
  const { $from, empty } = editor.state.selection;
  if (!empty || !$from.parent.isTextblock || $from.parent.type.spec.code) return null;
  const before = $from.parent.textBetween(0, $from.parentOffset, '\n', '\ufffc');
  // After a `!` it is a picture, and those aren't listed here.
  const link = /(?<!!)\[\[([^[\]\n]{0,60})$/.exec(before);
  const match = link ?? /(?:^|\s)\/([a-z ]{0,20})$/i.exec(before);
  if (!match) return null;
  const query = match[1] ?? '';
  const from = $from.pos - query.length - (link ? 2 : 1);
  const inTable = $from.node(-1).type.name.startsWith('table');
  return { kind: link ? 'link' : 'slash', from, to: $from.pos, query, inTable };
}

const start = (editor: Editor, { from, to }: Trigger) => editor.chain().focus().deleteRange({ from, to });
const insert =
  (content: () => JSONContent): Choice['run'] =>
  (editor, at) =>
    start(editor, at).insertContent(content()).run();
const fenced = (type: string, make: () => string) =>
  insert(() => {
    const source = make();
    added.add(source);
    return { type, attrs: { source } };
  });

const blocks: Choice[] = [
  { key: 'heading', label: 'Heading', detail: '#', run: (e, at) => start(e, at).setHeading({ level: 2 }).run() },
  { key: 'list', label: 'List', detail: '-', run: (e, at) => start(e, at).toggleBulletList().run() },
  {
    key: 'table',
    label: 'Table',
    detail: '| |',
    run: (editor, at) => {
      start(editor, at).run();
      insertTable(editor);
    },
  },
  { key: 'code', label: 'Code', detail: '```', run: (e, at) => start(e, at).setCodeBlock().run() },
  { key: 'flashcard', label: 'Flashcard', detail: 'Question and answer', run: fenced('flashcard', newFlashcard) },
  { key: 'question', label: 'Practice question', detail: 'Multiple choice', run: fenced('question', newQuestion) },
  {
    key: 'interactive',
    label: 'Interactive block',
    detail: 'HTML, CSS, JS',
    run: insert(() => {
      justAdded.add('');
      return { type: 'interactive', attrs: { kind: 'html', info: '', code: '' } };
    }),
  },
  { key: 'callout', label: 'Callout', run: (e, at) => start(e, at).wrapIn('callout').run() },
  { key: 'math', label: 'Formula', detail: '$$', run: insert(() => ({ type: 'mathBlock' })) },
];

export interface LinkActions {
  notes: Note[];
  items: LibraryItem[];
  /** The open note, which doesn't need a link to itself. */
  path: string;
  linkTo: (editor: Editor, at: Trigger, note: { path: string; title: string }) => void;
  linkToItem: (editor: Editor, at: Trigger, item: LibraryItem) => void;
  create: (editor: Editor, at: Trigger, title: string) => void;
  /** Lets the user pick pictures and PDFs. */
  attach: (editor: Editor, at: number) => void;
  /** What can be done with the table the cursor is in. */
  table?: ReturnType<typeof tableActions>;
}

/** Other words for a picture. */
const ALSO_FILE = ['image', 'photo', 'gif', 'attachment'];
const MOST_NOTES = 8;
const MOST_ITEMS = 5;

export function choicesFor(
  trigger: Trigger,
  { notes, items, path, linkTo, linkToItem, create, attach, table = [] }: LinkActions,
): Choice[] {
  const title = trigger.query.trim();
  const query = title.toLowerCase();
  if (trigger.kind === 'slash') {
    const file: Choice = {
      key: 'file',
      label: 'Picture or PDF',
      detail: '![[ ]]',
      run: (editor, at) => {
        start(editor, at).run();
        attach(editor, at.from);
      },
    };
    const others = ALSO_FILE.some(word => query.length > 1 && word.startsWith(query)) ? [file] : [];
    const inTable = table.map(
      ({ name }): Choice => ({
        key: name,
        label: name,
        run: (editor, at) => {
          start(editor, at).run();
          // The text of the menu is gone by now, so this has to look at the table again.
          tableActions(editor)
            .find(action => action.name === name)
            ?.act();
        },
      }),
    );
    const found = [...(trigger.inTable ? inTable : blocks), file].filter(({ label }) =>
      label.toLowerCase().includes(query),
    );
    return found.includes(file) ? found : [...found, ...others];
  }
  const matches = notes.filter(note => note.path !== path && note.title.toLowerCase().includes(query));
  // What starts with the query is closer to what the user is typing.
  const starts = (note: Note) => Number(!note.title.toLowerCase().startsWith(query));
  const found = matches
    .sort((a, b) => starts(a) - starts(b) || b.modified - a.modified)
    .slice(0, MOST_NOTES)
    .map(
      (note): Choice => ({
        key: note.path,
        label: note.title,
        detail: parentOf(note.path),
        icon: note.isTest ? 'test' : 'note',
        run: (editor, at) => linkTo(editor, at, note),
      }),
    );
  const shelf = items
    // Without a file or an address there is nothing for other programs to open.
    .filter(item => (item.file || item.url) && `${item.title} ${item.by}`.toLowerCase().includes(query))
    .slice(0, MOST_ITEMS)
    .map(
      (item, i): Choice => ({
        key: item.id,
        label: nameOfItem(item),
        detail: kinds[item.kind].one,
        icon: item.kind,
        ...(i ? {} : { heading: 'Library' }),
        run: (editor, at) => linkToItem(editor, at, item),
      }),
    );
  if (!query || notes.some(note => note.title.toLowerCase() === query)) return [...found, ...shelf];
  const make: Choice = {
    key: 'new',
    label: `New note: ${title}`,
    detail: 'Goes to Atomic',
    icon: 'plus',
    run: (editor, at) => create(editor, at, title),
  };
  // First in line only if nothing else matches, so Enter doesn't create a note by surprise.
  return found.length || !shelf.length ? [...found, make, ...shelf] : [...shelf, { ...make, heading: 'Notes' }];
}

export function InsertMenu({
  id,
  editor,
  trigger,
  choices,
  index,
  onHover,
  onPick,
}: {
  id: string;
  editor: Editor;
  trigger: Trigger;
  choices: Choice[];
  index: number;
  onHover: (i: number) => void;
  onPick: (i: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the height depends on the number of choices.
  useLayoutEffect(() => {
    if (!ref.current) return;
    const at = editor.view.coordsAtPos(Math.min(trigger.from, editor.state.doc.content.size));
    const { offsetWidth: width, offsetHeight: height } = ref.current;
    const above = at.bottom + height + 12 > innerHeight;
    setPlace({
      left: Math.max(8, Math.min(at.left, innerWidth - width - 12)),
      top: above ? Math.max(8, at.top - height - 6) : at.bottom + 6,
    });
  }, [editor, trigger.from, choices.length]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the chosen row changes with the index.
  useEffect(() => {
    ref.current?.querySelector('[data-on=true]')?.scrollIntoView({ block: 'nearest' });
  }, [index]);
  return createPortal(
    <div
      ref={ref}
      id={id}
      className="menu"
      role="listbox"
      tabIndex={-1}
      aria-label={trigger.kind === 'slash' ? 'Insert a block' : 'Link to'}
      style={place ?? { left: 0, top: 0, visibility: 'hidden' }}
      // Keeps the cursor in the note.
      onPointerDown={e => e.preventDefault()}
      onMouseDown={e => e.preventDefault()}
    >
      {choices.map((choice, i) => [
        choice.heading && (
          <h3 key={choice.heading} role="presentation">
            {choice.heading}
          </h3>
        ),
        // biome-ignore lint/a11y/useKeyWithClickEvents: the keys work in the note, which holds the focus.
        // biome-ignore lint/a11y/useFocusableInteractive: see above.
        <div
          key={choice.key}
          id={`${id}-${i}`}
          role="option"
          aria-selected={i === index}
          data-on={i === index}
          onPointerMove={() => onHover(i)}
          onClick={() => onPick(i)}
        >
          {choice.icon && <Icon name={choice.icon} />}
          <strong>{choice.label}</strong>
          {choice.detail && <span>{choice.detail}</span>}
        </div>,
      ])}
    </div>,
    document.body,
  );
}
