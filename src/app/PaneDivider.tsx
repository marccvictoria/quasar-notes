import type { RefObject } from 'react';

const NARROWEST = 30;
const STEP = 5;
export const HALF = 50;
const within = (share: number) => Math.round(Math.min(100 - NARROWEST, Math.max(NARROWEST, share)));

/** Between two panes. Dragging moves it right away; the new width is only kept when it is let go. */
export function PaneDivider({
  share,
  area,
  onShare,
}: {
  /** How much of the width the left pane has, in percent. */
  share: number;
  area: RefObject<HTMLElement | null>;
  onShare: (share: number) => void;
}) {
  const at = (x: number) => {
    const box = area.current?.getBoundingClientRect();
    return box?.width ? Math.min(100 - NARROWEST, Math.max(NARROWEST, ((x - box.left) / box.width) * 100)) : share;
  };
  // The tabs above follow along, so this belongs to what holds both.
  const show = (part: number) =>
    area.current?.closest<HTMLElement>('.stage')?.style.setProperty('--share', String(part));
  return (
    // biome-ignore lint/a11y/useSemanticElements: a line can't be dragged.
    <div
      className="divider between"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize panes"
      aria-valuenow={share}
      aria-valuemin={NARROWEST}
      aria-valuemax={100 - NARROWEST}
      tabIndex={0}
      onDoubleClick={() => onShare(HALF)}
      onKeyDown={e => {
        if (e.key === 'ArrowLeft') onShare(within(share - STEP));
        if (e.key === 'ArrowRight') onShare(within(share + STEP));
      }}
      onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)}
      onPointerMove={e => e.currentTarget.hasPointerCapture(e.pointerId) && show(at(e.clientX))}
      onPointerUp={e => {
        const next = within(at(e.clientX));
        show(next);
        onShare(next);
      }}
      onPointerCancel={() => show(share)}
    />
  );
}
