import { type Editor, Extension } from '@tiptap/core';
import { closeHistory } from '@tiptap/pm/history';
import { type EditorState, Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

/**
 * Shows the `#` signs of the heading the cursor is in, and lets them be changed: `#` in front of
 * the words adds one, Backspace takes one away. The signs are only drawn (see `editor.css`), so
 * looking at a heading never changes the note.
 */

const MOST = 6;
interface Shown {
  /** Where the heading with visible signs starts. */
  at: number | null;
  pressed: boolean;
}
const key = new PluginKey<Shown>('headingSigns');

function headingAt({ selection: { $from, $to } }: EditorState): number | null {
  return $from.parent.type.name === 'heading' && $from.sameParent($to) ? $from.before() : null;
}

/** The heading whose words start at the cursor. */
function headingAhead({ selection }: EditorState) {
  const { $from, empty } = selection;
  if (!empty || $from.parentOffset > 0 || $from.parent.type.name !== 'heading') return null;
  return { at: $from.before(), level: Number($from.parent.attrs.level) };
}

/** Takes signs away. A heading without any is a normal line. */
function lower({ state, view }: Editor, all: boolean): boolean {
  const heading = headingAhead(state);
  if (!heading) return false;
  const { at, level } = heading;
  const { paragraph } = state.schema.nodes;
  const tr = closeHistory(state.tr);
  view.dispatch(
    all || level === 1 ? tr.setNodeMarkup(at, paragraph, {}) : tr.setNodeMarkup(at, undefined, { level: level - 1 }),
  );
  return true;
}

export const HeadingSigns = Extension.create({
  name: 'headingSigns',
  // Before the usual Backspace, which would join the heading to the line above.
  priority: 1000,
  addKeyboardShortcuts() {
    return {
      Backspace: () => lower(this.editor, false),
      'Mod-Backspace': () => lower(this.editor, true),
    };
  },
  addProseMirrorPlugins: () => [
    new Plugin<Shown>({
      key,
      state: {
        init: (_config, state) => ({ at: headingAt(state), pressed: false }),
        apply(tr, old, _before, after) {
          const pressed: boolean = tr.getMeta(key) ?? old.pressed;
          // The signs move the words, and under a pressed button that would select some of them.
          if (!pressed) return { at: headingAt(after), pressed };
          if (old.at === null) return { at: null, pressed };
          const { pos, deleted } = tr.mapping.mapResult(old.at);
          return { at: deleted ? null : pos, pressed };
        },
      },
      props: {
        decorations(state) {
          const at = key.getState(state)?.at ?? null;
          const node = at === null ? null : state.doc.nodeAt(at);
          if (at === null || node?.type.name !== 'heading') return null;
          const signs = `${'#'.repeat(Number(node.attrs.level))} `;
          return DecorationSet.create(state.doc, [Decoration.node(at, at + node.nodeSize, { 'data-signs': signs })]);
        },
        handleTextInput(view, _from, _to, text) {
          const heading = headingAhead(view.state);
          if (!heading || view.composing) return false;
          // The space after the signs is there already.
          if (text === ' ') return true;
          if (text !== '#') return false;
          const { at, level } = heading;
          if (level < MOST)
            view.dispatch(closeHistory(view.state.tr).setNodeMarkup(at, undefined, { level: level + 1 }));
          return true;
        },
        handleDOMEvents: {
          mousedown(view, e) {
            if (e.button === 0) view.dispatch(view.state.tr.setMeta(key, true));
            return false;
          },
        },
      },
      view(view) {
        const release = () => {
          if (key.getState(view.state)?.pressed) view.dispatch(view.state.tr.setMeta(key, false));
        };
        // The button can come up anywhere, and after dragging text only `dragend` says so.
        const events = ['mouseup', 'dragend', 'blur'] as const;
        for (const name of events) window.addEventListener(name, release);
        return {
          destroy: () => {
            for (const name of events) window.removeEventListener(name, release);
          },
        };
      },
    }),
  ],
});
