import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import type { Preferences } from '../../ipc';
import { count } from '../../lib/words';
import { Avatar } from '../../ui/Avatar';
import { Icon } from '../../ui/Icon';
import { spring } from '../../ui/motion';
import type { ReviewStore } from '../review/useReviews';
import type { SetPreferences } from '../settings/usePreferences';
import { hiddenFolders } from '../vault/model';
import { ResizeHandles } from './ResizeHandles';
import { shapeOf, sized } from './shape';
import { TaskDragArea } from './taskDrag';
import { type BlockType, type Board, blockTypes, catalog, isSingle, type Size } from './useBoard';
import { type Shared, Widget } from './widgets';

const UNDO_STAYS_MS = 7000;
const sizes: Record<Size, string> = { small: 'Small', medium: 'Medium', large: 'Large' };

const greeting = () => {
  const hour = new Date().getHours();
  return hour < 5 ? 'Still up' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
};

export function Dashboard({
  board,
  preferences,
  set,
  onReview,
  onAvatar,
  ...shared
}: Omit<Shared, 'hidden' | 'schedule' | 'constellation'> & {
  board: Board;
  preferences: Preferences;
  set: SetPreferences;
  onReview: () => void;
  onAvatar: () => void;
}) {
  const { blocks, undoLabel, forget } = board;
  const { reviews } = shared;
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [fresh, setFresh] = useState<string | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const over = useRef<string | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: every change gives the offer its full time again.
  useEffect(() => {
    if (!undoLabel) return;
    const timer = setTimeout(forget, UNDO_STAYS_MS);
    return () => clearTimeout(timer);
  }, [undoLabel, blocks, forget]);
  useEffect(() => {
    const block = fresh && grid.current?.querySelector(`[data-id="${fresh}"]`);
    if (block) block.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [fresh]);

  // A dragged block takes the place of whichever one the pointer is over. It swaps with that
  // one again only after the pointer has left it.
  const onDrag = (id: string, point: { x: number; y: number }) => {
    const box = grid.current?.getBoundingClientRect();
    if (!box || !blocks) return;
    const [x, y] = [point.x - box.left, point.y - box.top];
    // Measured without the drag and the springs, which `getBoundingClientRect` would include.
    const hit = [...(grid.current?.children ?? [])].find(
      (el): el is HTMLElement =>
        el instanceof HTMLElement &&
        el.dataset.id !== id &&
        x > el.offsetLeft &&
        x < el.offsetLeft + el.offsetWidth &&
        y > el.offsetTop &&
        y < el.offsetTop + el.offsetHeight,
    );
    const target = hit?.dataset.id ?? null;
    if (over.current === target) return;
    over.current = target;
    if (target)
      board.move(
        id,
        blocks.findIndex(b => b.id === target),
      );
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape ends editing wherever the focus is.
    <div
      className="home"
      data-editing={editing || undefined}
      onKeyDown={e => {
        if (e.key !== 'Escape') return;
        if (adding) setAdding(false);
        else setEditing(false);
      }}
    >
      <header className="hello">
        {preferences.showAvatar && (
          <button
            type="button"
            className="avatar-button"
            aria-label="Change avatar"
            title="Change avatar"
            onClick={onAvatar}
          >
            <Avatar id={preferences.avatar} photo={preferences.photo} light={preferences.avatarLight} size={84} />
          </button>
        )}
        <div className="who">
          <p>{greeting()}</p>
          <Name name={preferences.name} onChange={name => set({ name })} />
        </div>
        {reviews.ready && <DueNow reviews={reviews} schedule={preferences.schedule} onReview={onReview} />}
      </header>

      {board.problem && (
        <div className="none empty" role="alert">
          <p>Your dashboard couldn’t be read. {board.problem}</p>
          <button type="button" className="secondary small" onClick={() => void board.load()}>
            Try again
          </button>
        </div>
      )}
      <TaskDragArea area={grid} onMove={board.moveTask}>
        <div className="board" ref={grid}>
          <AnimatePresence initial={false} mode="popLayout">
            {blocks?.map((block, i) => (
              <motion.section
                key={block.id}
                data-id={block.id}
                className={`widget ${block.size}`}
                style={shapeOf(block)}
                layout="position"
                drag={editing}
                dragSnapToOrigin
                dragMomentum={false}
                whileDrag={{ scale: 1.03, zIndex: 5 }}
                onDrag={(_, { point }) => onDrag(block.id, point)}
                onDragEnd={() => {
                  over.current = null;
                }}
                initial={{ opacity: 0, scale: 0.94 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.94, transition: { duration: 0.14 } }}
                transition={spring}
                tabIndex={editing ? 0 : undefined}
                aria-label={editing ? `${catalog[block.type].name}. Arrow keys move it, Delete removes it.` : undefined}
                onKeyDown={e => {
                  if (!editing || e.target !== e.currentTarget) return;
                  const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
                  if (step) {
                    e.preventDefault();
                    board.move(block.id, i + step);
                  } else if (e.key === 'Delete' || e.key === 'Backspace') {
                    e.preventDefault();
                    board.remove(block.id);
                  }
                }}
              >
                {editing && (
                  <div className="widget-tools" onPointerDownCapture={e => e.stopPropagation()}>
                    {/* biome-ignore lint/a11y/useSemanticElements: a fieldset is for forms. */}
                    <div className="segmented" role="group" aria-label="Size">
                      {(['small', 'medium', 'large'] as const).map(size => (
                        <button
                          key={size}
                          type="button"
                          aria-pressed={block.size === size && !block.width && !block.height}
                          aria-label={sizes[size]}
                          title={sizes[size]}
                          onClick={() => board.put(sized(block, size))}
                        >
                          {sizes[size].charAt(0)}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      className="tool"
                      aria-label={`Remove ${catalog[block.type].name}`}
                      title="Remove"
                      onClick={() => board.remove(block.id)}
                    >
                      <Icon name="close" />
                    </button>
                  </div>
                )}
                {editing && <ResizeHandles block={block} put={board.put} />}
                <div inert={editing}>
                  <Widget
                    {...shared}
                    schedule={preferences.schedule}
                    hidden={hiddenFolders(preferences)}
                    constellation={preferences.constellation}
                    block={block}
                    put={board.put}
                    fresh={fresh === block.id}
                  />
                </div>
              </motion.section>
            ))}
          </AnimatePresence>
        </div>
      </TaskDragArea>
      {blocks?.length === 0 && <p className="none empty">Your dashboard is empty. Add a block to get started.</p>}

      {blocks && (
        <div className="board-bar" data-editing={editing || undefined}>
          <AddMenu
            open={adding}
            setOpen={setAdding}
            types={blockTypes.filter(type => !isSingle(type) || !blocks.some(b => b.type === type))}
            onAdd={type => {
              setAdding(false);
              setFresh(board.add(type));
            }}
          />
          <button
            type="button"
            className="secondary small"
            aria-pressed={editing}
            onClick={() => {
              setEditing(!editing);
              setFresh(null);
            }}
          >
            {editing ? 'Done' : 'Edit layout'}
          </button>
          {editing && (
            <button type="button" className="quiet" onClick={board.reset}>
              Reset
            </button>
          )}
          <p role="status">
            {undoLabel && (
              <>
                {undoLabel}.{' '}
                <button type="button" onClick={board.undo}>
                  Undo
                </button>
              </>
            )}
          </p>
        </div>
      )}
    </div>
  );
}

function AddMenu({
  open,
  setOpen,
  types,
  onAdd,
}: {
  open: boolean;
  setOpen: (open: boolean) => void;
  types: BlockType[];
  onAdd: (type: BlockType) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    ref.current?.querySelector<HTMLElement>('.add-menu button')?.focus();
    const outside = (e: PointerEvent) => {
      if (e.target instanceof Node && !ref.current?.contains(e.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open, setOpen]);
  return (
    <div className="add-wrap" ref={ref}>
      <button type="button" className="secondary small" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="plus" />
        Add block
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            className="add-menu"
            role="group"
            aria-label="Add a block"
            initial={{ opacity: 0, scale: 0.94 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.94, transition: { duration: 0.1 } }}
            transition={spring}
            onKeyDown={e => {
              const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
              if (!step) return;
              e.preventDefault();
              const all = [...e.currentTarget.querySelectorAll('button')];
              const at = all.indexOf(document.activeElement as HTMLButtonElement);
              all[(at + step + all.length) % all.length]?.focus();
            }}
          >
            {types.map(type => (
              <button key={type} type="button" onClick={() => onAdd(type)}>
                <strong>{catalog[type].name}</strong>
                <span>{catalog[type].detail}</span>
              </button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function DueNow({
  reviews: { due, reviewed },
  schedule,
  onReview,
}: {
  reviews: ReviewStore;
  schedule: boolean;
  onReview: () => void;
}) {
  if (!schedule)
    return (
      <div className="due">
        <p>
          <strong>Flashcards</strong>
          <span>as often as you like</span>
        </p>
        <button type="button" className="primary" onClick={onReview}>
          Practice
        </button>
      </div>
    );
  const notes = new Set(due.map(card => card.note)).size;
  return (
    <div className="due">
      <p>
        <strong>{due.length ? `${count(due.length, 'card')} due` : 'All caught up'}</strong>
        <span>{due.length ? `in ${count(notes, 'note')}` : `${count(reviewed, 'card')} reviewed today`}</span>
      </p>
      {due.length > 0 && (
        <button type="button" className="primary" onClick={onReview}>
          Start review
        </button>
      )}
    </div>
  );
}

function Name({ name, onChange }: { name: string; onChange: (name: string) => void }) {
  const [editing, setEditing] = useState(false);
  if (!editing)
    return (
      <h1>
        <button type="button" data-empty={!name || undefined} title="Change name" onClick={() => setEditing(true)}>
          {name || 'Add your name'}
        </button>
      </h1>
    );
  return (
    <input
      ref={input => input?.focus()}
      aria-label="Your name"
      placeholder="Your name"
      maxLength={40}
      defaultValue={name}
      onBlur={e => {
        onChange(e.target.value.trim());
        setEditing(false);
      }}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Enter') e.currentTarget.blur();
        // Leaving the field saves it, so put the old name back first.
        if (e.key === 'Escape') {
          e.currentTarget.value = name;
          e.currentTarget.blur();
        }
      }}
    />
  );
}
