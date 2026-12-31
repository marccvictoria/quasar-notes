import { type MouseEvent, type KeyboardEvent as ReactKeyboardEvent, useEffect, useId, useRef, useState } from 'react';

export const isTyping = (e: Event) =>
  e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable]') !== null;

/** With Shift, WebKit on Linux calls the key “Unidentified” and only its code is right. */
export const isTab = (e: { key: string; code: string }) => e.key === 'Tab' || e.code === 'Tab';

/**
 * Arrow keys, Enter and Escape for a list under a text field. The focus stays in the field, so
 * `field`, `list` and `option` tell screen readers which row the keys are on.
 */
export function useListKeys(count: number, onPick: (i: number) => void, onClose: () => void) {
  const [index, setIndex] = useState(0);
  const at = Math.min(index, Math.max(0, count - 1));
  const id = useId();
  const go = (to: number) => {
    setIndex(to);
    // Only for the keys: under the pointer, the list would run away.
    document.getElementById(`${id}-${to}`)?.scrollIntoView?.({ block: 'nearest' });
  };
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      go(Math.min(count - 1, at + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      go(Math.max(0, at - 1));
    } else if (e.key === 'Enter' && count) {
      e.preventDefault();
      onPick(at);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  };
  const field = {
    role: 'combobox',
    'aria-autocomplete': 'list',
    'aria-expanded': count > 0,
    'aria-controls': count ? id : undefined,
    'aria-activedescendant': count ? `${id}-${at}` : undefined,
  } as const;
  const option = (i: number) =>
    ({
      type: 'button',
      role: 'option',
      id: `${id}-${i}`,
      tabIndex: -1,
      'aria-selected': i === at,
      'data-on': i === at,
      onPointerMove: () => setIndex(i),
    }) as const;
  const list = (label: string) => ({ id, role: 'listbox', 'aria-label': label }) as const;
  return { index: at, setIndex, onKeyDown, field, list, option };
}

/** Focuses the element on mount, keeps Tab inside, and gives focus back on unmount. */
export function useDialogFocus<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const before = document.activeElement;
    (root.querySelector<HTMLElement>('[data-autofocus]') ?? root).focus({ preventScroll: true });
    const trap = (e: KeyboardEvent) => {
      if (!isTab(e)) return;
      const items = root.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input, select, textarea, [tabindex="0"]',
      );
      const [first, last] = [items[0], items[items.length - 1]];
      const at = document.activeElement;
      if (e.shiftKey && (at === first || at === root)) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && at === last) {
        e.preventDefault();
        first?.focus();
      }
    };
    root.addEventListener('keydown', trap);
    return () => {
      root.removeEventListener('keydown', trap);
      // Something the dialog started, such as renaming, may have taken the focus already.
      const at = document.activeElement;
      if (before instanceof HTMLElement && (!at || at === document.body || root.contains(at)))
        before.focus({ preventScroll: true });
    };
  }, []);
  return ref;
}

/** Click opens here. Ctrl+click and middle click open a new tab. */
export const opener = (open: (inNewTab: boolean) => void) => ({
  onClick: (e: MouseEvent) => open(e.metaKey || e.ctrlKey),
  onAuxClick: (e: MouseEvent) => {
    if (e.button === 1) open(true);
  },
  // Stops the webview's own middle-click scrolling and pasting.
  onMouseDown: (e: MouseEvent) => {
    if (e.button === 1) e.preventDefault();
  },
});
