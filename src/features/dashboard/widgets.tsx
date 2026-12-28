import { useEffect, useRef, useState } from 'react';
import type { Block, SkyOptions } from '../../ipc';
import { count, when } from '../../lib/words';
import { GrowingText } from '../../ui/GrowingText';
import { opener } from '../../ui/hooks';
import { Icon } from '../../ui/Icon';
import { Constellation } from '../constellation/Constellation';
import type { Places } from '../constellation/layout';
import type { ReviewStore } from '../review/useReviews';
import type { Vault } from '../vault/model';
import { type BlockOf, newId } from './useBoard';

const LISTED = 5;

export interface Shared {
  vault: Vault;
  reviews: ReviewStore;
  /** Folders whose notes the constellation leaves out. */
  hidden: string[];
  /** False if the user turned scheduling off. */
  schedule: boolean;
  constellation: SkyOptions;
  places: Places;
  /** False in a tab that isn't in front. */
  active: boolean;
  openNote: (path: string, inNewTab: boolean) => void;
}

export function Widget({
  block,
  put,
  fresh,
  ...shared
}: Shared & {
  block: Block;
  put: (block: Block) => void;
  /** Just added, so the user probably wants to write in it. */
  fresh: boolean;
}) {
  switch (block.type) {
    case 'constellation':
      return <Constellation {...shared} options={shared.constellation} />;
    case 'rhythm':
      return <Rhythm reviews={shared.reviews} />;
    case 'due':
      return <Due {...shared} />;
    case 'recent':
      return <Recent {...shared} />;
    case 'todo':
      return <Todo block={block} put={put} fresh={fresh} />;
    case 'text':
      return <Sticky block={block} put={put} fresh={fresh} />;
    case 'countdown':
      return <Countdown block={block} put={put} fresh={fresh} />;
  }
}

function Rhythm({ reviews: { history, streak, ready } }: { reviews: ReviewStore }) {
  const last = history.length - 1;
  const ago = (days: number) => (days === 0 ? 'Today' : days === 1 ? 'Yesterday' : `${days} days ago`);
  return (
    <>
      <header>
        <h2>Rhythm</h2>
        {ready && <span>{streak ? `${streak}-day streak` : 'No streak yet'}</span>}
      </header>
      <div
        className="heat"
        role="img"
        aria-label={`Cards reviewed on each of the last ${history.length} days. Current streak: ${count(streak, 'day')}.`}
      >
        {history.map((n, i) => (
          <i
            // biome-ignore lint/suspicious/noArrayIndexKey: the place in the list is the day.
            key={i}
            data-today={i === last || undefined}
            data-level={n === 0 ? 0 : n < 4 ? 1 : n < 8 ? 2 : 3}
            title={`${ago(last - i)}: ${count(n, 'card')}`}
          />
        ))}
      </div>
    </>
  );
}

function Due({ vault, reviews, schedule, openNote }: Shared) {
  const byNote = new Map<string, number>();
  for (const { note } of reviews.due) byNote.set(note, (byNote.get(note) ?? 0) + 1);
  const notes = [...byNote].sort(([, a], [, b]) => b - a);
  return (
    <>
      <header>
        <h2>Due by note</h2>
      </header>
      {reviews.ready && !notes.length && <p className="none">{schedule ? 'Nothing due.' : 'Scheduling is off.'}</p>}
      {notes.slice(0, LISTED).map(([path, due]) => (
        <button key={path} type="button" className="line" {...opener(inNewTab => openNote(path, inNewTab))}>
          <span>{vault.note(path)?.title ?? path}</span>
          <em>{due}</em>
        </button>
      ))}
      {notes.length > LISTED && <p className="none more">and {count(notes.length - LISTED, 'more note')}</p>}
    </>
  );
}

function Recent({ vault, openNote }: Shared) {
  const recent = vault.notes.toSorted((a, b) => b.modified - a.modified).slice(0, LISTED);
  return (
    <>
      <header>
        <h2>Recently edited</h2>
      </header>
      {recent.map(note => (
        <button key={note.path} type="button" className="line" {...opener(inNewTab => openNote(note.path, inNewTab))}>
          <span>{note.title}</span>
          <em>{when(note.modified)}</em>
        </button>
      ))}
      {!recent.length && <p className="none">Notes you write will show up here.</p>}
    </>
  );
}

interface Own<T extends Block['type']> {
  block: BlockOf<T>;
  put: (block: Block) => void;
  fresh: boolean;
}

/** Puts the cursor in a new block's first field. */
function useFresh<T extends HTMLElement>(fresh: boolean) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (fresh) ref.current?.focus({ preventScroll: true });
  }, [fresh]);
  return ref;
}

function Todo({ block, put, fresh }: Own<'todo'>) {
  const { tasks } = block;
  const [focus, setFocus] = useState(fresh ? (tasks[0]?.id ?? null) : null);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focus) root.current?.querySelector<HTMLElement>(`[data-task="${focus}"] textarea`)?.focus();
  }, [focus]);
  const set = (next: typeof tasks) => put({ ...block, tasks: next });
  const change = (id: string, part: Partial<(typeof tasks)[number]>) =>
    set(tasks.map(t => (t.id === id ? { ...t, ...part } : t)));
  const insert = (at: number) => {
    const task = { id: newId(), text: '', done: false };
    set(tasks.toSpliced(at, 0, task));
    setFocus(task.id);
  };
  const done = tasks.filter(t => t.done).length;
  return (
    <div ref={root} className="todo">
      <header>
        <input
          className="widget-title"
          aria-label="List name"
          placeholder="List name"
          value={block.title}
          onChange={e => put({ ...block, title: e.target.value })}
        />
        {done > 0 && (
          <button type="button" className="quiet" onClick={() => set(tasks.filter(t => !t.done))}>
            Clear {done} done
          </button>
        )}
      </header>
      <ul>
        {tasks.map((task, i) => (
          <li key={task.id} data-task={task.id} data-done={task.done || undefined}>
            {/* biome-ignore lint/a11y/useSemanticElements: the check is drawn as an icon. */}
            <button
              type="button"
              role="checkbox"
              aria-checked={task.done}
              aria-label={task.text || 'Empty task'}
              onClick={() => change(task.id, { done: !task.done })}
            >
              <Icon name="check" />
            </button>
            <GrowingText
              aria-label="Task"
              placeholder="New task"
              value={task.text}
              onChange={text => change(task.id, { text: text.replace(/\n/g, ' ') })}
              onKeyDown={e => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (task.text.trim()) insert(i + 1);
                } else if (e.key === 'Backspace' && !task.text) {
                  e.preventDefault();
                  set(tasks.filter(t => t.id !== task.id));
                  setFocus(tasks[i - 1]?.id ?? null);
                }
              }}
            />
          </li>
        ))}
      </ul>
      <button type="button" className="add-task" onClick={() => insert(tasks.length)}>
        <Icon name="plus" />
        Add task
      </button>
    </div>
  );
}

function Sticky({ block, put, fresh }: Own<'text'>) {
  const ref = useFresh<HTMLTextAreaElement>(fresh);
  return (
    <div className="sticky">
      <GrowingText
        ref={ref}
        aria-label="Sticky note"
        placeholder="Write something to keep in view"
        value={block.text}
        onChange={text => put({ ...block, text })}
      />
    </div>
  );
}

/** Whole days from today on the calendar. Nothing without a real date. */
export function daysUntil(date: string, now = new Date()): number | null {
  const [, year, month, day] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date) ?? [];
  if (!year) return null;
  const there = Date.UTC(Number(year), Number(month) - 1, Number(day));
  return Math.round((there - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 864e5);
}

function Countdown({ block, put, fresh }: Own<'countdown'>) {
  const ref = useFresh<HTMLInputElement>(fresh);
  const days = daysUntil(block.date);
  return (
    <div className="countdown">
      <header>
        <input
          ref={ref}
          className="widget-title"
          aria-label="What you’re counting down to"
          placeholder="Exam or deadline"
          value={block.title}
          onChange={e => put({ ...block, title: e.target.value })}
        />
      </header>
      <p>
        {days === null ? (
          <span>Pick a date</span>
        ) : days === 0 ? (
          <strong>Today</strong>
        ) : (
          <>
            <strong>{Math.abs(days).toLocaleString('en')}</strong>
            <span>
              {Math.abs(days) === 1 ? 'day' : 'days'} {days > 0 ? 'to go' : 'ago'}
            </span>
          </>
        )}
      </p>
      <input type="date" aria-label="Date" value={block.date} onChange={e => put({ ...block, date: e.target.value })} />
    </div>
  );
}
