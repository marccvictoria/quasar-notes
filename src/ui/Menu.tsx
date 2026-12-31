import { motion } from 'motion/react';
import { useEffect, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { isTab, useDialogFocus } from './hooks';
import { Icon } from './Icon';
import { spring } from './motion';

export type MenuEntry =
  | {
      name: string /** Where names can repeat. */;
      id?: string;
      act: () => void;
      keys?: string;
      checked?: boolean;
      bad?: boolean;
    }
  | { head: string }
  | { line: string };

/** Opens at the pointer or under its button, and grows from there. */
export function Menu({
  at,
  label,
  items,
  onClose,
}: {
  at: { x: number; y: number };
  label: string;
  items: MenuEntry[];
  onClose: () => void;
}) {
  const ref = useDialogFocus<HTMLDivElement>();
  const [place, setPlace] = useState({ left: at.x, top: at.y, origin: '0 0' });
  useLayoutEffect(() => {
    if (!ref.current) return;
    const { offsetWidth: w, offsetHeight: h } = ref.current;
    const up = at.y + h > innerHeight - 8;
    setPlace({
      left: Math.max(8, Math.min(at.x, innerWidth - w - 8)),
      top: up ? Math.max(8, at.y - h) : at.y,
      origin: up ? '0 100%' : '0 0',
    });
  }, [at, ref]);
  useEffect(() => {
    const away = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    addEventListener('pointerdown', away, true);
    addEventListener('resize', onClose);
    return () => {
      removeEventListener('pointerdown', away, true);
      removeEventListener('resize', onClose);
    };
  }, [onClose, ref]);
  const step = (by: number) => {
    const all = [...(ref.current?.querySelectorAll('button') ?? [])];
    const at = document.activeElement;
    const i = at instanceof HTMLButtonElement ? all.indexOf(at) : -1;
    all[i < 0 ? (by > 0 ? 0 : all.length - 1) : (i + by + all.length) % all.length]?.focus();
  };
  return createPortal(
    <motion.div
      ref={ref}
      className="context floating"
      role="menu"
      aria-label={label}
      tabIndex={-1}
      style={{ left: place.left, top: place.top, transformOrigin: place.origin }}
      initial={{ opacity: 0, scale: 0.94 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.1 } }}
      transition={{ ...spring, duration: 0.22 }}
      onKeyDown={e => {
        // Portals pass events on to the row that opened the menu, which has keys of its own.
        e.stopPropagation();
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          step(e.key === 'ArrowDown' ? 1 : -1);
        } else if (/^[1-9]$/.test(e.key)) {
          const hit = items.find(item => 'keys' in item && item.keys === e.key);
          if (!hit || !('act' in hit)) return;
          e.preventDefault();
          onClose();
          hit.act();
        } else if (e.key === 'Escape' || isTab(e)) {
          e.preventDefault();
          onClose();
        }
      }}
    >
      {items.map(item => {
        if ('line' in item) return <hr key={item.line} />;
        if ('head' in item) return <p key={item.head}>{item.head}</p>;
        const { name, id, act, keys, checked, bad } = item;
        return (
          <button
            key={id ?? name}
            type="button"
            {...(checked === undefined ? { role: 'menuitem' } : { role: 'menuitemcheckbox', 'aria-checked': checked })}
            data-bad={bad}
            onPointerEnter={e => e.currentTarget.focus({ preventScroll: true })}
            onClick={() => {
              onClose();
              act();
            }}
          >
            {checked !== undefined && <i>{checked && <Icon name="check" />}</i>}
            <span>{name}</span>
            {keys && <kbd>{keys}</kbd>}
          </button>
        );
      })}
    </motion.div>,
    document.body,
  );
}
