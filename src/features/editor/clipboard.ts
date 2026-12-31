import { Fragment, Slice } from '@tiptap/pm/model';
import type { EditorView } from '@tiptap/pm/view';
import { documentOf, readNote } from './markdown/read';
import { writeNote } from './markdown/write';
import { isWebAddress } from './schema';

// Text goes in and out as Markdown.

export function readPasted(text: string, view: EditorView, plain: boolean): Slice {
  const { schema } = view.state;
  if (plain) {
    const lines = text
      .split(/(?:\r\n?|\n)+/)
      .map(line => schema.node('paragraph', null, line ? schema.text(line) : []));
    return new Slice(Fragment.from(lines), 1, 1);
  }
  // Blank lines around what was copied aren't part of it.
  const inside = text.replace(/^(?:[ \t]*(?:\r\n|\n|\r))+/, '').trimEnd();
  const doc = schema.nodeFromJSON(documentOf(readNote(inside)));
  // Words pasted into a sentence join it. Other blocks stay blocks of their own.
  const open = (node: typeof doc.firstChild) => Number(node?.type.name === 'paragraph');
  return new Slice(doc.content, open(doc.firstChild), open(doc.lastChild));
}

export function writeCopied(slice: Slice, view: EditorView): string {
  const { schema } = view.state;
  let { content, openStart } = slice;
  // Words from one cell of a table arrive with the table around them.
  while (openStart > 1 && content.childCount === 1 && content.firstChild?.type.name.startsWith('table')) {
    if (content.firstChild.childCount !== 1) break;
    content = content.firstChild.content;
    openStart--;
  }
  // And several cells without the table.
  if (content.firstChild?.type.name === 'tableRow') content = Fragment.from(schema.node('table', null, content));
  const only = content.childCount === 1 ? content.firstChild : null;
  if (only?.isTextblock) {
    const isPlain = only.children.every(node => node.isText && !node.marks.length);
    // Escapes and fences would only be in the way of a few words.
    if (isPlain && (only.type.name === 'paragraph' || only.type.spec.code) && openStart) return only.textContent;
  }
  if (content.firstChild?.isInline) content = Fragment.from(schema.node('paragraph', null, content));
  // Part of a list arrives without the list around it.
  if (content.firstChild?.type.name === 'listItem') content = Fragment.from(schema.node('bulletList', null, content));
  return writeNote({ type: 'doc', content: content.toJSON() ?? [] }, readNote('')).trimEnd();
}

/** Pasting an address over words turns them into a link. */
export function linkSelection(view: EditorView, event: ClipboardEvent): boolean {
  const address = event.clipboardData?.getData('text/plain').trim() ?? '';
  const { selection, schema, tr } = view.state;
  const { $from, $to, empty, from, to } = selection;
  if (empty || !isWebAddress(address) || !$from.sameParent($to) || !$from.parent.inlineContent) return false;
  const mark = schema.mark('webLink', { href: address });
  if (!$from.parent.type.allowsMarkType(mark.type)) return false;
  view.dispatch(tr.addMark(from, to, mark));
  return true;
}
