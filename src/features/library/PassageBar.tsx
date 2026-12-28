import { AnimatePresence } from 'motion/react';
import { type RefObject, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { LibraryItem } from '../../ipc';
import { Swatches } from '../../ui/Swatches';
import { markers } from './marks';
import { PickBar } from './PickBar';
import { linkText, type Passage, readSelection, type Writer } from './passage';
import { useScrolledAway } from './useScrolledAway';

/** Appears over words selected in a PDF, to take them into a note. */
export function PassageBar({
  pages,
  item,
  note,
  writer,
  marker,
  onMarker,
  onWritten,
  say,
}: {
  pages: RefObject<HTMLElement | null>;
  item: LibraryItem;
  /** The title of the open note, if there is one to write in. */
  note: string | null;
  writer: RefObject<Writer | null>;
  /** The highlighter's color. */
  marker: string;
  onMarker: (hex: string) => void;
  onWritten: () => void;
  say: (text: string) => void;
}) {
  const [picked, setPicked] = useState<{ passage: Passage; box: DOMRect } | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  useScrolledAway(pages, picked, () => setPicked(null));
  const latest = useRef(item);
  latest.current = item;

  useEffect(() => {
    const hide = () => setPicked(null);
    const read = (e: Event) => {
      if (e.target instanceof Node && bar.current?.contains(e.target)) return;
      // The selection is only final once the browser has handled the event itself.
      setTimeout(() => setPicked(pages.current ? readSelection(pages.current, latest.current) : null));
    };
    const gone = () => {
      if (getSelection()?.isCollapsed ?? true) hide();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !bar.current) return;
      getSelection()?.removeAllRanges();
      hide();
    };
    document.addEventListener('pointerup', read);
    document.addEventListener('keyup', read);
    document.addEventListener('selectionchange', gone);
    document.addEventListener('keydown', onKeyDown);
    addEventListener('resize', hide);
    return () => {
      document.removeEventListener('pointerup', read);
      document.removeEventListener('keyup', read);
      document.removeEventListener('selectionchange', gone);
      document.removeEventListener('keydown', onKeyDown);
      removeEventListener('resize', hide);
    };
  }, [pages]);

  const done = () => {
    getSelection()?.removeAllRanges();
    setPicked(null);
  };
  const write = (quoted: boolean) => {
    if (!picked) return;
    const { passage } = picked;
    done();
    writer.current?.passage(passage, marker, quoted);
    onWritten();
  };
  const copy = () => {
    if (!picked) return;
    navigator.clipboard.writeText(linkText(picked.passage, marker)).then(
      () => say('Link copied. Paste it in any note.'),
      () => say('The link couldn’t be copied'),
    );
    done();
  };
  return createPortal(
    <AnimatePresence>
      {picked && (
        <PickBar ref={bar} label="Selected words" box={picked.box}>
          <Swatches label="Highlighter" colors={markers} value={marker} onChange={onMarker} />
          <hr />
          {note !== null && (
            <>
              <button type="button" title={`Add these words and a link in “${note}”`} onClick={() => write(true)}>
                Quote
              </button>
              <button type="button" title={`Add a link in “${note}”, where the cursor is`} onClick={() => write(false)}>
                Link
              </button>
            </>
          )}
          <button type="button" onClick={copy}>
            Copy link
          </button>
        </PickBar>
      )}
    </AnimatePresence>,
    document.body,
  );
}
