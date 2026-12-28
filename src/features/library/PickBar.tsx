import { motion } from 'motion/react';
import { type ReactNode, type Ref, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { spring } from '../../ui/motion';

const GAP = 8;
/** Below the window's toolbar. */
const TOP = 60;

/** A few actions floating over something in a PDF, or under it where there is no room above. */
export function PickBar({
  label,
  box,
  ref,
  children,
}: {
  label: string;
  /** What it belongs to, on the screen. */
  box: DOMRect;
  ref: Ref<HTMLDivElement>;
  children: ReactNode;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number; below: boolean } | null>(null);
  useImperativeHandle(ref, () => bar.current as HTMLDivElement, []);
  useLayoutEffect(() => {
    if (!bar.current) return;
    const { offsetWidth: width, offsetHeight: height } = bar.current;
    const below = box.top - height - GAP < TOP;
    const left = box.left + box.width / 2 - width / 2;
    setPlace({
      left: Math.max(8, Math.min(left, innerWidth - width - 8)),
      top: below ? Math.min(box.bottom + GAP, innerHeight - height - 8) : box.top - height - GAP,
      below,
    });
  }, [box]);
  return (
    <motion.div
      ref={bar}
      className="pick"
      role="toolbar"
      aria-label={label}
      data-below={place?.below || undefined}
      style={place ? { left: place.left, top: place.top } : { left: 0, top: 0, visibility: 'hidden' }}
      initial={{ opacity: 0, scale: 0.94 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.97 }}
      transition={{ ...spring, duration: 0.22 }}
      // Keeps the words selected. The field for a color of one's own needs its click.
      onPointerDown={e => !(e.target instanceof HTMLInputElement) && e.preventDefault()}
      onMouseDown={e => !(e.target instanceof HTMLInputElement) && e.preventDefault()}
    >
      {children}
    </motion.div>
  );
}
