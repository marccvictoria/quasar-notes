import { type ReactNode, useEffect, useRef, useState } from 'react';

const CHUNK = 40;
const ROW_PX = 28;
/** How far outside the visible part rows are drawn, so scrolling never shows a gap. */
const MARGIN = '800px 0px';

/**
 * Draws a long list in pieces, and only those near the visible part. Drawing thousands of rows
 * takes seconds. Every row has the same height, so the scrollbar stays right.
 */
export function LongList<T>({
  items,
  keep,
  children,
}: {
  items: T[];
  /** Rows that must exist even out of view, such as one being renamed or dragged. */
  keep: (item: T) => boolean;
  children: (item: T) => ReactNode;
}) {
  if (items.length <= CHUNK) return items.map(children);
  const chunks = Array.from({ length: Math.ceil(items.length / CHUNK) }, (_, i) =>
    items.slice(i * CHUNK, (i + 1) * CHUNK),
  );
  return chunks.map((chunk, i) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: a chunk is a place in the list, whatever is in it.
    <Chunk key={i} rows={chunk.length} keep={chunk.some(keep)}>
      {() => chunk.map(children)}
    </Chunk>
  ));
}

function Chunk({ rows, keep, children }: { rows: number; keep: boolean; children: () => ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (!box.current) return;
    const observer = new IntersectionObserver(entries => setNear(entries.at(-1)?.isIntersecting ?? false), {
      root: box.current.closest('[data-scroller]'),
      rootMargin: MARGIN,
    });
    observer.observe(box.current);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={box} style={{ height: rows * ROW_PX }}>
      {(near || keep) && children()}
    </div>
  );
}
