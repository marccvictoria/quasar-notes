import { motion } from 'motion/react';
import type { HTMLAttributes, KeyboardEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useDialogFocus } from './hooks';
import { spring } from './motion';

/** A panel over a dimmed window. A click outside or Escape closes it. */
export function Dialog({
  className,
  soft = false,
  label,
  role = 'dialog',
  onClose,
  onKeyDown,
  children,
  ...rest
}: {
  className: string;
  soft?: boolean;
  label?: string;
  role?: 'dialog' | 'alertdialog';
  onClose: () => void;
  onKeyDown?: (e: KeyboardEvent) => void;
  children: ReactNode;
} & Pick<HTMLAttributes<HTMLElement>, 'aria-labelledby' | 'aria-describedby'>) {
  const ref = useDialogFocus<HTMLDivElement>();
  return createPortal(
    <motion.div
      className={soft ? 'scrim soft' : 'scrim'}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.16 }}
      onPointerDown={e => e.target === e.currentTarget && onClose()}
    >
      <motion.div
        {...rest}
        ref={ref}
        className={className}
        role={role}
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        initial={{ scale: 0.95, y: 14 }}
        animate={{ scale: 1, y: 0 }}
        exit={{ scale: 0.95, y: 14 }}
        transition={spring}
        onKeyDown={e => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            onClose();
          } else onKeyDown?.(e);
        }}
      >
        {children}
      </motion.div>
    </motion.div>,
    document.body,
  );
}
