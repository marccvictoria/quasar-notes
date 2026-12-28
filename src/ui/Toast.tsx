import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useState } from 'react';
import { spring } from './motion';

export interface Notice {
  key: number;
  text: string;
  undo?: () => Promise<void>;
}

const STAYS_MS = 8000;

/** One message at a time. It waits while the pointer or the focus is on it. */
export function Toast({
  notice,
  docked,
  onUndo,
  onDismiss,
}: {
  notice: Notice | null;
  docked: boolean;
  onUndo: () => void;
  onDismiss: () => void;
}) {
  const [held, setHeld] = useState<number | null>(null);
  const key = notice?.key;
  useEffect(() => {
    if (key === undefined || held === key) return;
    const timer = setTimeout(onDismiss, STAYS_MS);
    return () => clearTimeout(timer);
  }, [key, held, onDismiss]);
  return (
    <div className="toasts" role="status" data-docked={docked}>
      <AnimatePresence mode="popLayout">
        {notice && (
          <motion.p
            key={notice.key}
            className="toast"
            data-plain={!notice.undo}
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 20 }}
            transition={spring}
            onPointerEnter={() => setHeld(notice.key)}
            onPointerLeave={() => setHeld(null)}
            onFocus={() => setHeld(notice.key)}
            onBlur={() => setHeld(null)}
          >
            {notice.text}{' '}
            {notice.undo && (
              <button type="button" onClick={onUndo}>
                Undo
              </button>
            )}
          </motion.p>
        )}
      </AnimatePresence>
    </div>
  );
}
