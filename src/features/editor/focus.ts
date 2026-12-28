import type { Editor } from '@tiptap/core';
import { Selection } from '@tiptap/pm/state';

let next: string | null = null;
/**
 * The next time this note comes to the front, it gets the keyboard, so typing works at once. The
 * cursor is at the first character, or where the user left it.
 */
export const startOnceOpen = (path: string) => {
  next = path;
};
/** True once for the note that was asked for. */
export const takesStart = (path: string) => {
  if (next !== path) return false;
  next = null;
  return true;
};

/**
 * Puts the cursor somewhere and focuses the note. TipTap's own command focuses before it moves
 * the cursor, and WebKit then reports the old place, where the next words would land.
 */
export function focusAt({ view, isDestroyed }: Editor, at: number | 'start' | 'end') {
  if (isDestroyed) return;
  const { tr, schema } = view.state;
  // Below a table or a formula there has to be a line to write on.
  if (at === 'end' && tr.doc.lastChild?.type.name !== 'paragraph')
    tr.insert(tr.doc.content.size, schema.node('paragraph'));
  const selection =
    at === 'start'
      ? // A picture that comes first would be selected as a whole, and typing would replace it.
        (Selection.findFrom(tr.doc.resolve(0), 1, true) ?? Selection.atStart(tr.doc))
      : at === 'end'
        ? Selection.atEnd(tr.doc)
        : Selection.near(tr.doc.resolve(Math.max(0, Math.min(at, tr.doc.content.size))));
  view.dispatch(tr.setSelection(selection).scrollIntoView());
  view.focus();
}
