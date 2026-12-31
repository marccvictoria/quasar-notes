import { motion } from 'motion/react';
import { type CSSProperties, useEffect, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { GroupColor } from '../ipc';
import { count } from '../lib/words';
import { useDialogFocus } from '../ui/hooks';
import { spring } from '../ui/motion';
import { type Group, groupColors } from './strip';

const WIDTH = 248;
const names: Record<GroupColor, string> = {
  blue: 'Blue',
  green: 'Green',
  orange: 'Orange',
  purple: 'Purple',
  red: 'Red',
  teal: 'Teal',
  yellow: 'Yellow',
  gray: 'Gray',
};

/** Names and colors a group of tabs, below its name in the strip. */
export function GroupEditor({
  group,
  anchor,
  onChange,
  onNew,
  onUngroup,
  onShut,
  onClose,
}: {
  group: Group;
  anchor: HTMLElement | null;
  onChange: (part: { name?: string; color?: GroupColor }) => void;
  onNew: () => void;
  onUngroup: () => void;
  onShut: () => void;
  onClose: () => void;
}) {
  const box = useDialogFocus<HTMLDivElement>();
  const [place, setPlace] = useState({ left: 0, top: 0 });
  useLayoutEffect(() => {
    const bar = anchor?.offsetParent?.getBoundingClientRect();
    if (!anchor || !bar) return;
    // Where the name will stand, not where it may be sliding from.
    const left = bar.left + anchor.offsetLeft - (anchor.parentElement?.scrollLeft ?? 0);
    setPlace({ left: Math.max(8, Math.min(left, innerWidth - WIDTH - 8)), top: bar.bottom - 2 });
  }, [anchor]);
  useEffect(() => {
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) onClose();
    };
    addEventListener('pointerdown', away, true);
    addEventListener('resize', onClose);
    return () => {
      removeEventListener('pointerdown', away, true);
      removeEventListener('resize', onClose);
    };
  }, [box, onClose]);
  const then = (act: () => void) => () => {
    onClose();
    act();
  };
  return createPortal(
    <motion.div
      ref={box}
      className="group-editor floating"
      role="dialog"
      aria-label="Tab group"
      tabIndex={-1}
      style={{ ...place, width: WIDTH, transformOrigin: '24px 0' }}
      initial={{ opacity: 0, scale: 0.95 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.1 } }}
      transition={{ ...spring, duration: 0.22 }}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.key === 'Escape') onClose();
      }}
    >
      <input
        data-autofocus
        aria-label="Group name"
        placeholder="Name this group"
        maxLength={60}
        value={group.name}
        onChange={e => onChange({ name: e.target.value })}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) onClose();
        }}
      />
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset can't be laid out in a row in every web view. */}
      <div className="group-colors" role="group" aria-label="Color">
        {groupColors.map(color => (
          <button
            key={color}
            type="button"
            aria-label={names[color]}
            title={names[color]}
            aria-pressed={group.color === color}
            style={{ '--tone': `var(--group-${color})` } as CSSProperties}
            onClick={() => onChange({ color })}
          />
        ))}
      </div>
      <hr />
      <button type="button" onClick={then(onNew)}>
        New tab in this group
      </button>
      <button type="button" onClick={then(onUngroup)}>
        Ungroup
      </button>
      <button type="button" onClick={then(onShut)}>
        Close {count(group.tabs.length, 'tab')}
      </button>
    </motion.div>,
    document.body,
  );
}
