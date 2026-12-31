import { animate, motion, useMotionValue, useReducedMotion, useTransform } from 'motion/react';
import { type CSSProperties, type RefObject, useEffect, useRef } from 'react';
import { type LibraryItem, openLink } from '../../ipc';
import { Icon } from '../../ui/Icon';
import { spring } from '../../ui/motion';
import type { VaultStore } from '../vault/useVault';
import { nameOfItem } from './model';
import { PassageBar } from './PassageBar';
import type { Spot, Writer } from './passage';
import type { Library } from './useLibrary';
import { Viewer } from './Viewer';

const NARROWEST = 320;
const STEP = 40;
const widest = () => Math.max(NARROWEST, Math.min(760, innerWidth * 0.45));

/** Something from the Library beside the notes. Dragging it far to the right closes it. */
export function ReferencePane({
  open,
  item,
  spot,
  library,
  store,
  note,
  writer,
  marker,
  onMarker,
  openNote,
  onClose,
}: {
  open: boolean;
  item: LibraryItem | null;
  spot: Spot | null;
  library: Library;
  store: VaultStore;
  /** The title of the open note. Nothing if the tab shows something else. */
  note: string | null;
  writer: RefObject<Writer | null>;
  /** The highlighter's color. */
  marker: string;
  onMarker: (hex: string) => void;
  openNote: (path: string, inNewTab: boolean) => void;
  onClose: () => void;
}) {
  const reduced = useReducedMotion();
  const pages = useRef<HTMLDivElement>(null);
  const width = useMotionValue(0);
  const rest = useRef(Math.round(Math.max(NARROWEST, Math.min(480, innerWidth * 0.36))));
  const inner = useTransform(width, w => Math.max(w, NARROWEST));
  const drag = useRef<{ x: number; width: number; log: { t: number; x: number }[] } | null>(null);

  useEffect(() => {
    const target = open ? rest.current : 0;
    if (reduced) {
      width.set(target);
      return;
    }
    const motion = animate(width, target, spring);
    return () => motion.stop();
  }, [open, reduced, width]);

  const settle = (to: number, velocity = 0) => {
    rest.current = Math.min(widest(), Math.max(NARROWEST, to));
    if (reduced) width.set(rest.current);
    else animate(width, rest.current, { ...spring, velocity });
  };
  return (
    <motion.aside className="refpane" style={{ width }} aria-label="Reference" inert={!open}>
      {/* biome-ignore lint/a11y/useSemanticElements: a line can't be dragged. */}
      <div
        className="divider"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize reference"
        aria-valuenow={rest.current}
        aria-valuemin={NARROWEST}
        aria-valuemax={Math.round(widest())}
        tabIndex={0}
        onKeyDown={e => {
          if (e.key === 'ArrowLeft') settle(rest.current + STEP);
          if (e.key === 'ArrowRight') settle(rest.current - STEP);
        }}
        onPointerDown={e => {
          e.currentTarget.setPointerCapture(e.pointerId);
          width.stop();
          drag.current = { x: e.clientX, width: width.get(), log: [{ t: e.timeStamp, x: e.clientX }] };
        }}
        onPointerMove={e => {
          const now = drag.current;
          if (!now) return;
          now.log = [...now.log.slice(-4), { t: e.timeStamp, x: e.clientX }];
          const want = now.width - (e.clientX - now.x);
          const over = Math.max(0, want - widest());
          // It resists past the limit.
          const soft = (over * 300 * 0.55) / (300 + 0.55 * over);
          width.set(Math.max(0, over ? widest() + soft : want));
        }}
        onPointerUp={() => {
          const log = drag.current?.log ?? [];
          drag.current = null;
          const [a, b] = [log[0], log.at(-1)];
          if (!a || !b) return;
          const velocity = b.t > a.t ? (-(b.x - a.x) / (b.t - a.t)) * 1000 : 0;
          const projected = width.get() + (velocity / 1000) * (0.99 / (1 - 0.99));
          if (projected < NARROWEST * 0.6) onClose();
          else settle(projected, velocity);
        }}
        onPointerCancel={() => {
          drag.current = null;
          settle(width.get());
        }}
      />
      <motion.div className="refbody" style={{ width: inner }}>
        {item && (
          // Not among the pages: scrolling up to close a PDF would lose the page being read.
          <header>
            <div>
              <strong>{nameOfItem(item)}</strong>
              <span>{item.by}</span>
            </div>
            {item.url && (
              <button
                type="button"
                className="secondary small"
                onClick={() => item.url && openLink(item.url).catch(() => {})}
              >
                Open on YouTube
              </button>
            )}
            <button type="button" className="tool" aria-label="Close reference" onClick={onClose}>
              <Icon name="close" />
            </button>
          </header>
        )}
        <div ref={pages} className="refscroll">
          {item && (
            <>
              {/* Closing it stops a video and lets go of a large file. */}
              {open && (
                <div style={{ '--marker': marker } as CSSProperties}>
                  <Viewer {...{ pages, item, spot, library, store, note, writer, openNote }} />
                </div>
              )}
              {open && item.kind === 'pdf' && (
                <PassageBar
                  {...{ pages, item, note, writer, marker, onMarker }}
                  say={store.say}
                  // Saved right away, so the words show their color at once.
                  onWritten={() => void store.sync()}
                />
              )}
            </>
          )}
        </div>
      </motion.div>
    </motion.aside>
  );
}
