import { Extension } from '@tiptap/core';
import type { Node } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { markOf } from './links';

const key = new PluginKey<DecorationSet>('marked');

function marksIn(doc: Node): DecorationSet {
  const found: Decoration[] = [];
  doc.descendants((node, pos) => {
    const link = node.marks.find(mark => mark.type.name === 'webLink');
    const color = link && markOf(String(link.attrs.href));
    if (!color) return;
    const style = `--mark: ${color}`;
    found.push(Decoration.inline(pos, pos + node.nodeSize, { class: 'marked', style }));
    const $pos = doc.resolve(pos);
    for (let depth = $pos.depth; depth > 0; depth--) {
      if ($pos.node(depth).type.name !== 'blockquote') continue;
      found.push(Decoration.node($pos.before(depth), $pos.after(depth), { class: 'marked', style }));
      break;
    }
  });
  return DecorationSet.create(doc, found);
}

/** Shows the highlighter's color: a dot before a link to a passage, and the line beside a quote. */
export const Marked = Extension.create({
  name: 'marked',
  addProseMirrorPlugins: () => [
    new Plugin<DecorationSet>({
      key,
      state: {
        init: (_config, { doc }) => marksIn(doc),
        apply: (tr, old) => (tr.docChanged ? marksIn(tr.doc) : old),
      },
      props: { decorations: state => key.getState(state) },
    }),
  ],
});
