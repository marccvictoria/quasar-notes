import { type PointerEvent, useRef } from 'react';
import type { Block } from '../../ipc';
import { COLUMNS, HIGHEST, heightOf, LOWEST, NARROWEST, spanOf, withHeight, withSpan } from './shape';

const STEP = 20;

/** The sides of a block, for dragging it to any size. Only the constellation can be made taller. */
export function ResizeHandles({ block, put }: { block: Block; put: (block: Block) => void }) {
  const start = useRef<{ x: number; y: number; width: number; height: number; column: number; block: Block } | null>(
    null,
  );
  const drag = (sides: { across?: boolean; down?: boolean }) => ({
    // Kept from the block, which would be picked up and moved.
    onPointerDownCapture: (e: PointerEvent<HTMLElement>) => {
      e.stopPropagation();
      const widget = e.currentTarget.closest<HTMLElement>('.widget');
      const board = widget?.parentElement;
      if (e.button !== 0 || !widget || !board) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      const gap = Number.parseFloat(getComputedStyle(board).columnGap) || 0;
      start.current = {
        x: e.clientX,
        y: e.clientY,
        width: widget.offsetWidth + gap,
        height: heightOf(block),
        column: (board.clientWidth + gap) / COLUMNS,
        block,
      };
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      const from = start.current;
      if (!from) return;
      let next = block;
      if (sides.across) next = withSpan(next, (from.width + e.clientX - from.x) / from.column);
      if (sides.down) next = withHeight(next, from.height + e.clientY - from.y);
      if (spanOf(next) !== spanOf(block) || heightOf(next) !== heightOf(block)) put(next);
    },
    onPointerUp: () => {
      start.current = null;
    },
    onPointerCancel: () => {
      if (start.current) put(start.current.block);
      start.current = null;
    },
  });
  const tall = block.type === 'constellation';
  return (
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: a line can't be dragged. */}
      <div
        className="resize across"
        role="separator"
        aria-orientation="vertical"
        aria-label="Width"
        aria-valuenow={spanOf(block)}
        aria-valuemin={NARROWEST}
        aria-valuemax={COLUMNS}
        tabIndex={0}
        title="Drag to change the width"
        onKeyDown={e => {
          const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
          if (!by) return;
          e.preventDefault();
          put(withSpan(block, spanOf(block) + by));
        }}
        {...drag({ across: true })}
      />
      {tall && (
        <>
          {/* biome-ignore lint/a11y/useSemanticElements: a line can't be dragged. */}
          <div
            className="resize down"
            role="separator"
            aria-orientation="horizontal"
            aria-label="Height"
            aria-valuenow={heightOf(block)}
            aria-valuemin={LOWEST}
            aria-valuemax={HIGHEST}
            tabIndex={0}
            title="Drag to change the height"
            onKeyDown={e => {
              const by = { ArrowUp: -STEP, ArrowDown: STEP }[e.key];
              if (!by) return;
              e.preventDefault();
              put(withHeight(block, heightOf(block) + by));
            }}
            {...drag({ down: true })}
          />
          <div className="resize corner" aria-hidden="true" {...drag({ across: true, down: true })} />
        </>
      )}
    </>
  );
}
