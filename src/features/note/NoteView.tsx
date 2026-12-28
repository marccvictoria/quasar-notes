import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { codeOf, type DueCard, type Note } from '../../ipc';
import { explain, inSentence, when } from '../../lib/words';
import { opener } from '../../ui/hooks';
import { Icon } from '../../ui/Icon';
import type { BlockPlace } from '../blocks/BlockTab';
import { BlockContext, type BlockPage } from '../blocks/page';
import type { Draft } from '../editor/drafts';
import { startOnceOpen } from '../editor/focus';
import { type EditorHandle, NoteEditor } from '../editor/NoteEditor';
import { Safety } from '../editor/Safety';
import { Title } from '../editor/Title';
import { PracticeContext, usePractice } from '../review/practice';
import { ATOMIC, parentOf, stageName, stem } from '../vault/model';
import { StageDot } from '../vault/stages';
import type { VaultStore } from '../vault/useVault';

type State = { status: 'loading' } | { status: 'ready'; draft: Draft } | { status: 'failed'; error: unknown };

function label(note: Note) {
  const folder = parentOf(note.path);
  const place =
    folder === ATOMIC
      ? 'Atomic note'
      : note.isTest
        ? 'Practice test'
        : note.stage && folder.toLowerCase() !== stageName(note.stage).toLowerCase()
          ? `${stageName(note.stage)} note${folder ? ` in ${folder}` : ''}`
          : folder;
  const edited = `edited ${inSentence(when(note.modified))}`;
  return place ? `${place}, ${edited}` : edited.replace('e', 'E');
}

/** Opens a note and keeps it in step with its file. */
export function NoteView({
  store,
  path,
  active,
  focused,
  backlinks,
  due,
  openNote,
  openBlock,
  onFinishTest,
  onClose,
}: {
  store: VaultStore;
  path: string;
  active: boolean;
  /** In the pane the user works in. */
  focused: boolean;
  backlinks: boolean;
  due: DueCard[];
  openNote: (path: string, inNewTab: boolean) => void;
  openBlock: (block: BlockPlace) => void;
  onFinishTest: () => void;
  onClose: () => void;
}) {
  const { vault, drafts } = store;
  const note = vault.note(path);
  const [state, setState] = useState<State>({ status: 'loading' });
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new revision means the note or its backlinks may have changed.
  useEffect(() => {
    if (!active) return;
    let live = true;
    drafts.load(path).then(
      draft => live && setState({ status: 'ready', draft }),
      error => live && setState({ status: 'failed', error }),
    );
    return () => {
      live = false;
    };
  }, [active, path, vault.revision, drafts]);
  const draft = state.status === 'ready' ? state.draft : null;
  useEffect(() => (draft ? drafts.hold(draft) : undefined), [draft, drafts]);

  const title = note?.title ?? stem(path);
  if (state.status === 'failed') {
    const code = codeOf(state.error);
    if (!note || code === 'not_found')
      return (
        <Problem title={title} text="This note isn’t here any more. It was moved, renamed or deleted.">
          <button type="button" className="secondary" onClick={onClose}>
            Close tab
          </button>
        </Problem>
      );
    const text =
      code === 'not_text'
        ? 'This file isn’t plain text, so Quasar can’t show it. It may be damaged, or another kind of file with a name ending in .md. Quasar hasn’t changed it.'
        : code === 'too_large'
          ? 'This file is too large to open as a note. Quasar hasn’t changed it.'
          : explain(state.error);
    return (
      <Problem title={title} text={text}>
        <button type="button" className="secondary" onClick={() => store.reveal(path)}>
          Show in folder
        </button>
      </Problem>
    );
  }
  if (!draft) return null;
  return (
    <OpenNote
      // Another draft needs an editor of its own.
      key={keyOf(draft)}
      {...{
        store,
        draft,
        note,
        title,
        active,
        focused,
        backlinks,
        due,
        openNote,
        openBlock,
        onFinishTest,
        onClose,
      }}
    />
  );
}

const keys = new WeakMap<Draft, number>();
let nextKey = 0;
function keyOf(draft: Draft) {
  const key = keys.get(draft) ?? nextKey++;
  keys.set(draft, key);
  return key;
}

function OpenNote({
  store,
  draft,
  note,
  title,
  active,
  focused,
  backlinks,
  due,
  openNote,
  openBlock,
  onFinishTest,
  onClose,
}: {
  store: VaultStore;
  draft: Draft;
  /** Missing while the note's file is. */
  note: Note | undefined;
  title: string;
  active: boolean;
  /** In the pane the user works in. */
  focused: boolean;
  backlinks: boolean;
  due: DueCard[];
  openNote: (path: string, inNewTab: boolean) => void;
  openBlock: (block: BlockPlace) => void;
  onFinishTest: () => void;
  onClose: () => void;
}) {
  useSyncExternalStore(draft.subscribe, draft.getVersion);
  const editor = useRef<EditorHandle>(null);
  const { practice, score } = usePractice({ store, draft, due, isTest: note?.isTest ?? false, onFinishTest });
  const page = useMemo<BlockPage>(
    () => ({ active, save: () => draft.save(), openTab: block => openBlock({ path: draft.path, ...block }) }),
    [active, draft, openBlock],
  );
  return (
    <article className="note">
      <Safety store={store} draft={draft} title={title} modified={note?.modified} onClose={onClose} />
      {note && (
        <p className="stage-label">
          <StageDot note={note} />
          {label(note)}
        </p>
      )}
      {note ? (
        <Title store={store} path={note.path} title={title} onEnter={() => editor.current?.focus('start')} />
      ) : (
        <h1>{title}</h1>
      )}
      <PracticeContext value={practice}>
        <BlockContext value={page}>
          <NoteEditor ref={editor} store={store} draft={draft} active={active} focused={focused} openNote={openNote} />
        </BlockContext>
      </PracticeContext>
      {score && (
        <section className="score" role="status">
          <div>
            <h2>
              {score.correct} of {score.total} correct
            </h2>
            {score.before && (
              <p>
                Last time you got {score.before.correct} of {score.before.total}.
              </p>
            )}
          </div>
          <button type="button" className="secondary" onClick={score.again}>
            Try again
          </button>
        </section>
      )}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: the keyboard reaches the end of the text by itself. */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: see above. */}
      <div className="tail" onClick={() => editor.current?.focus('end')} />
      {backlinks && draft.backlinks.length > 0 && (
        <section className="backlinks">
          <h2>Linked from</h2>
          {draft.backlinks.map(link => (
            <button
              key={link.path}
              type="button"
              {...opener(inNewTab => {
                startOnceOpen(link.path);
                openNote(link.path, inNewTab);
              })}
            >
              <strong>{link.title}</strong>
              <span>{link.excerpt}</span>
            </button>
          ))}
        </section>
      )}
    </article>
  );
}

function Problem({ title, text, children }: { title: string; text: string; children: React.ReactNode }) {
  return (
    <div className="unreadable" role="alert">
      <Icon name="note" />
      <h1>{title}</h1>
      <p>{text}</p>
      {children}
    </div>
  );
}
