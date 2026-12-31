import { motion, useReducedMotion } from 'motion/react';
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { LibraryItem } from '../../ipc';
import { count } from '../../lib/words';
import { spring } from '../../ui/motion';
import type { From } from '../library/Card';
import { useItemLinks } from '../library/useItemLinks';
import { type Book, isReading, progressOf } from './books';

const [WIDTH, HEIGHT, GAP] = [430, 262, 14];

/** A book taken off the shelf: its cover, how far the user got, and a way to go on. */
export function BookCard({
  book,
  item,
  cover,
  box,
  revision,
  onRead,
  onDetails,
  onClose,
}: {
  book: Book;
  item: LibraryItem;
  cover: string | null;
  /** Where its spine is. */
  box: DOMRect;
  /** Changes when notes do. */
  revision: number;
  onRead: () => void;
  onDetails: (from: From) => void;
  onClose: () => void;
}) {
  const el = useRef<HTMLDivElement>(null);
  const still = useReducedMotion();
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    el.current?.focus({ preventScroll: true });
    const leave = () => close.current();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      leave();
    };
    const onPress = (e: PointerEvent) => {
      // Another spine opens its own card, and petting the pet that came to look keeps this one.
      if (!(e.target instanceof Element && e.target.closest('.book-card, .spine, .pet'))) leave();
    };
    const onScroll = (e: Event) => {
      if (!(e.target instanceof Node && el.current?.contains(e.target))) leave();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPress);
    document.addEventListener('scroll', onScroll, true);
    addEventListener('resize', leave);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPress);
      document.removeEventListener('scroll', onScroll, true);
      removeEventListener('resize', leave);
    };
  }, []);
  const notes = new Set(useItemLinks(item, revision).map(link => link.path)).size;
  const right = box.right + GAP + WIDTH < innerWidth - 12;
  const middle = box.top + box.height / 2;
  const x = right ? box.right + GAP : Math.max(12, box.left - GAP - WIDTH);
  const y = Math.max(64, Math.min(innerHeight - HEIGHT - 20, middle - HEIGHT / 2));
  return createPortal(
    <motion.div
      ref={el}
      className="book-card floating"
      role="dialog"
      aria-label={book.title}
      tabIndex={-1}
      style={{ left: x, top: y, width: WIDTH, transformOrigin: `${right ? 0 : 100}% ${middle - y}px` }}
      initial={still ? { opacity: 0 } : { opacity: 0, scale: 0.85 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={spring}
    >
      {cover ? (
        <img src={cover} alt="" draggable={false} />
      ) : (
        <div className="book-plain" aria-hidden="true">
          <b>{book.title}</b>
          <i>{book.author}</i>
        </div>
      )}
      <div>
        <h2>{book.title}</h2>
        {book.author && <p>{book.author}</p>}
        <p className="faint">
          {item.missing ? 'File missing' : `PDF${book.pages ? `, ${count(book.pages, 'page')}` : ''}`}
        </p>
        {book.pages !== null && (
          <div className="how-far" aria-hidden="true">
            <i style={{ width: `${(book.page / book.pages) * 100}%` }} />
          </div>
        )}
        <p className="faint">
          {progressOf(book)}
          {notes > 0 && `, linked from ${count(notes, 'note')}`}
        </p>
        <div className="buttons">
          {!item.missing && (
            <button type="button" className="primary small" onClick={onRead}>
              {isReading(book) ? 'Continue reading' : book.page ? 'Read again' : 'Read'}
            </button>
          )}
          <button
            type="button"
            className="secondary small"
            onClick={() => onDetails({ x: x + WIDTH / 2, y: y + HEIGHT / 2, width: WIDTH })}
          >
            Details
          </button>
        </div>
      </div>
    </motion.div>,
    document.body,
  );
}
