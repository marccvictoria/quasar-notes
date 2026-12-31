import { type CSSProperties, useLayoutEffect, useRef } from 'react';
import { P, type Sheet } from './pixels';

/** A drawing at its true size. */
export function Drawing({ sheet, className = '', shadow = 0 }: { sheet: Sheet; className?: string; shadow?: number }) {
  const el = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => sheet.paint(el.current, false, shadow), [sheet, shadow]);
  const size: CSSProperties = { width: (sheet.w + shadow) * P, height: (sheet.h + shadow) * P };
  return <canvas ref={el} className={`pixels ${className}`} style={size} />;
}
