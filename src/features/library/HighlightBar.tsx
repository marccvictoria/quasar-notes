import { AnimatePresence } from 'motion/react';
import { type RefObject, useCallback, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { opener } from '../../ui/hooks';
import { Swatches } from '../../ui/Swatches';
import { type Highlight, highlightKey, markers } from './marks';
import { PickBar } from './PickBar';
import { useScrolledAway } from './useScrolledAway';

/** Opens over a highlight that was clicked: another color, and the notes it comes from. */
export function HighlightBar({
  pages,
  picked,
  onColor,
  onNote,
  onClose,
}: {
  pages: RefObject<HTMLElement | null>;
  picked: { highlight: Highlight; box: DOMRect } | null;
  onColor: (highlight: Highlight, hex: string) => void;
  onNote: (path: string, inNewTab: boolean) => void;
  onClose: () => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const leave = useCallback(() => close.current(), []);
  const open = picked !== null;
  useScrolledAway(pages, open, leave);
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (!(e.target instanceof Node && bar.current?.contains(e.target))) leave();
    };
    const onKeyDown = (e: KeyboardEvent) => e.key === 'Escape' && leave();
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', onKeyDown);
    addEventListener('resize', leave);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', onKeyDown);
      removeEventListener('resize', leave);
    };
  }, [open, leave]);
  return createPortal(
    <AnimatePresence>
      {picked && (
        <PickBar key={highlightKey(picked.highlight)} ref={bar} label="Highlight" box={picked.box}>
          <Swatches
            label="Highlighter"
            colors={markers}
            value={picked.highlight.color}
            onChange={hex => onColor(picked.highlight, hex)}
          />
          <hr />
          {picked.highlight.notes.map(note => (
            <button
              key={note.path}
              type="button"
              className="open-note"
              {...opener(inNewTab => {
                leave();
                onNote(note.path, inNewTab);
              })}
            >
              Open “{note.title}”
            </button>
          ))}
        </PickBar>
      )}
    </AnimatePresence>,
    document.body,
  );
}
