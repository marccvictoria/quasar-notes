import { type ReactNode, useEffect, useState } from 'react';
import { onTransferProgress, stopTransfer } from '../../ipc';

/** A bar with a way out. `show` turns the numbers into words. */
export function Progress({ label, show }: { label: string; show: (done: number, total: number) => ReactNode }) {
  const [{ done, total }, setProgress] = useState({ done: 0, total: 0 });
  const [stopping, setStopping] = useState(false);
  useEffect(() => onTransferProgress(setProgress), []);
  return (
    <>
      <p className="counted">{total ? show(done, total) : 'Getting ready'}</p>
      <div
        className="progress"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={total || 1}
        aria-valuenow={done}
      >
        <i style={{ transform: `scaleX(${total ? done / total : 0})` }} />
      </div>
      <div className="buttons">
        <button
          type="button"
          className="secondary"
          data-autofocus
          disabled={stopping}
          onClick={() => {
            setStopping(true);
            void stopTransfer();
          }}
        >
          Stop
        </button>
      </div>
    </>
  );
}
