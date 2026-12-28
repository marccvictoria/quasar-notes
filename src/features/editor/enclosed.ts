import { Extension } from '@tiptap/core';
import { closeHistory } from '@tiptap/pm/history';
import type { Node } from '@tiptap/pm/model';
import { type EditorState, Plugin, PluginKey, type Transaction } from '@tiptap/pm/state';

/**
 * Draws a formula that was written between two dollar signs that were already there. The rule
 * for typing only sees a last `$` being typed, so this one waits until the cursor leaves.
 */

interface Pair {
  from: number;
  to: number;
}
const key = new PluginKey<Pair | null>('enclosed');

/** The dollar signs around a place in the text, if what is between them can be a formula. */
function pairAround(doc: Node, pos: number): Pair | null {
  const $pos = doc.resolve(pos);
  const { parent, parentOffset } = $pos;
  if (!parent.isTextblock || parent.type.spec.code) return null;
  // One character for anything that isn't text, so places in the string match the document.
  const text = parent.textBetween(0, parent.content.size, undefined, '\ufffc');
  const open = text.lastIndexOf('$', parentOffset - 1);
  const close = text.indexOf('$', parentOffset);
  if (parentOffset === 0 || open < 0 || close < 0) return null;
  const size = text[open - 1] === '$' && text[close + 1] === '$' ? 2 : 1;
  const [start, end] = [open - size + 1, close + size];
  // "US$" and "$5 or $6" are money, and a third sign makes it unclear what belongs together.
  if (/[\w$\\]/.test(text[start - 1] ?? '') || /[\d$]/.test(text[end] ?? '')) return null;
  return { from: $pos.start() + start, to: $pos.start() + end };
}

function draw(state: EditorState, { from, to }: Pair): Transaction | null {
  const { doc, schema } = state;
  const $from = doc.resolve(from);
  if (to > $from.end()) return null;
  const text = doc.textBetween(from, to, undefined, '\ufffc');
  const match = /^(\${1,2})([^$\ufffc]+)\1$/.exec(text);
  const tex = match?.[2]?.trim();
  const { code } = schema.marks;
  if (!tex || (code && doc.rangeHasMark(from, to, code))) return null;
  // A step of its own, so undoing it gives back the text and not less.
  const tr = closeHistory(state.tr);
  const display = match?.[1] === '$$';
  const { parent } = $from;
  if (display && parent.type.name === 'paragraph' && parent.content.size === to - from && $from.depth === 1)
    return tr.replaceWith($from.before(), $from.after(), schema.node('mathBlock', { tex }));
  const marks = $from.nodeAfter?.marks ?? [];
  return tr.replaceWith(from, to, schema.node('mathInline', { tex, display }, undefined, marks));
}

export const Enclosed = Extension.create({
  name: 'enclosed',
  addProseMirrorPlugins: () => [
    new Plugin<Pair | null>({
      key,
      state: {
        init: () => null,
        apply(tr, old, _before, after) {
          if (!tr.docChanged) return old;
          // Undo brings back the text on purpose.
          if (tr.getMeta('history$')) return null;
          // Only text that is being written counts. Dollar signs already in a note stay as they are.
          const here = after.selection.empty ? pairAround(tr.doc, after.selection.head) : null;
          if (here || !old) return here;
          const [from, to] = [tr.mapping.mapResult(old.from, 1), tr.mapping.mapResult(old.to, -1)];
          return from.deleted || to.deleted || from.pos >= to.pos ? null : { from: from.pos, to: to.pos };
        },
      },
      appendTransaction(_all, _before, state) {
        const pair = key.getState(state);
        const { from, to } = state.selection;
        if (!pair || (from > pair.from && to < pair.to)) return null;
        return draw(state, pair);
      },
      props: {
        handleDOMEvents: {
          blur(view) {
            const pair = key.getState(view.state);
            // Switching to another window isn't leaving the formula.
            const tr = pair && document.hasFocus() ? draw(view.state, pair) : null;
            if (tr) view.dispatch(tr);
            return false;
          },
        },
      },
    }),
  ],
});
