import type { MotionStyle } from 'motion/react';
import type { Block } from '../../ipc';
import type { Size } from './useBoard';

/** A row of the dashboard has this many columns. */
export const COLUMNS = 12;
export const NARROWEST = 3;
export const LOWEST = 200;
export const HIGHEST = 900;
const USUAL_HEIGHT = 320;
const spans: Record<Size, number> = { small: 4, medium: 6, large: COLUMNS };

const between = (n: number, least: number, most: number) => Math.min(most, Math.max(least, Math.round(n)));
export const spanOf = ({ width, size }: Block) =>
  width === undefined ? spans[size] : between(width, NARROWEST, COLUMNS);
export const heightOf = ({ height }: Block) => (height === undefined ? USUAL_HEIGHT : between(height, LOWEST, HIGHEST));

/** Read by the stylesheet. In a narrow window nothing is smaller than half a row. */
export const shapeOf = (block: Block) =>
  ({
    '--span': spanOf(block),
    '--narrow': Math.max(COLUMNS / 2, spanOf(block)),
    '--tall': `${heightOf(block)}px`,
  }) as MotionStyle;

/** One of the three sizes, without what was dragged. */
export function sized({ width: _, height: __, ...block }: Block, size: Size): Block {
  return { ...block, size };
}

export function withSpan({ width: _, ...block }: Block, to: number): Block {
  const span = between(to, NARROWEST, COLUMNS);
  const size = span < 5 ? 'small' : span < 9 ? 'medium' : 'large';
  return { ...block, size, ...(span !== spans[size] && { width: span }) };
}

export function withHeight({ height: _, ...block }: Block, to: number): Block {
  const height = between(to, LOWEST, HIGHEST);
  return { ...block, ...(height !== USUAL_HEIGHT && { height }) };
}
