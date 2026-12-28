import type { Editor } from '@tiptap/core';
import type { ResolvedPos } from '@tiptap/pm/model';
import { Selection, TextSelection } from '@tiptap/pm/state';
import type { LibraryItem } from '../../ipc';
import { clock } from '../library/model';
import { labelOf, momentLink, type Passage, spotOf } from '../library/passage';
import { relativeLink } from './links';

const isLetter = (text: string | undefined) => /^[\p{L}\p{N}]$/u.test(text ?? '');

/**
 * Opening a link with a click leaves the cursor in the middle of it. Nothing may be put there, or
 * inside a word, so this moves on to the end of both.
 */
function afterWord($at: ResolvedPos): ResolvedPos {
  const { parent, doc } = $at;
  let offset = $at.parentOffset;
  const linkAt = (at: number) => {
    const { node } = parent.childAfter(at);
    return node?.marks.find(mark => mark.type.name === 'webLink' || mark.type.name === 'noteLink');
  };
  const letter = (at: number) => parent.textBetween(at, at + 1, '\n', '\ufffc');
  while (offset > 0 && offset < parent.content.size) {
    const link = linkAt(offset);
    const inLink = link && linkAt(offset - 1)?.eq(link);
    if (!inLink && !(isLetter(letter(offset - 1)) && isLetter(letter(offset)))) break;
    offset++;
  }
  return doc.resolve($at.start() + offset);
}

/**
 * Puts a link to a passage after the cursor, or a quote below the block it is in. `atEnd` is for
 * a note that the user hasn't been in yet.
 */
export function insertPassage(
  editor: Editor,
  path: string,
  passage: Passage,
  color: string,
  quoted: boolean,
  atEnd: boolean,
) {
  const { state } = editor;
  const { schema, doc } = state;
  const href = relativeLink(path, passage.item.file ?? '') + spotOf(passage, color);
  const link = schema.text(labelOf(passage), [schema.mark('webLink', { href })]);
  const selected = (atEnd ? Selection.atEnd(doc) : state.selection).$to;
  const fits = selected.parent.inlineContent && !selected.parent.type.spec.code;
  const $to = fits ? afterWord(selected) : selected;
  const tr = state.tr;
  let at: number;
  if (!quoted && fits) {
    const before = $to.parent.textBetween(0, $to.parentOffset, '\n', '\ufffc');
    const after = $to.parent.textBetween($to.parentOffset, $to.parent.content.size, '\n', '\ufffc');
    // A space goes before a word, and at the end, where the user goes on writing.
    const roomAfter = !after || isLetter([...after][0]);
    at = $to.pos + (before && !/\s$/.test(before) ? 1 : 0);
    const space = schema.text(' ');
    tr.insert($to.pos, [...(at > $to.pos ? [space] : []), link, ...(roomAfter ? [space] : [])]);
    tr.setSelection(TextSelection.create(tr.doc, at + link.nodeSize + (roomAfter || /^\s/.test(after) ? 1 : 0)));
  } else {
    const content = quoted ? [schema.text(passage.words), schema.node('hardBreak'), link] : [link];
    const line = schema.node('paragraph', null, content);
    const block = quoted ? schema.node('blockquote', null, line) : line;
    const { from, to } = lineBelow($to);
    const end = from + block.nodeSize;
    tr.replaceWith(from, to, to === doc.content.size ? [block, schema.node('paragraph')] : block);
    tr.setSelection(Selection.near(tr.doc.resolve(Math.min(end + 1, tr.doc.content.size))));
    at = end - (quoted ? 2 : 1) - link.nodeSize;
  }
  editor.view.dispatch(tr);
  editor.view.focus();

  flash(editor, at + 1);
}

/** An empty line makes way. Otherwise a block goes below the one with the cursor. */
function lineBelow($to: ResolvedPos) {
  const empty = $to.depth === 1 && $to.parent.type.name === 'paragraph' && !$to.parent.content.size;
  const from = empty ? $to.before(1) : $to.depth ? $to.after(1) : $to.pos;
  return { from, to: empty ? $to.after(1) : from };
}

/** Starts a line about a moment in a video, with the cursor ready for the words. */
export function insertMoment(editor: Editor, item: LibraryItem, time: number, atEnd: boolean) {
  const { state } = editor;
  const { schema, doc } = state;
  const link = schema.text(clock(time), [schema.mark('webLink', { href: momentLink(item, time) })]);
  const { from, to } = lineBelow((atEnd ? Selection.atEnd(doc) : state.selection).$to);
  const tr = state.tr.replaceWith(from, to, schema.node('paragraph', null, [link, schema.text(' ')]));
  tr.setSelection(TextSelection.create(tr.doc, from + link.nodeSize + 2));
  editor.view.dispatch(tr);
  editor.view.focus();
  flash(editor, from + 1);
}

/** The eyes are still on the PDF or the video, so this shows where a link went. */
function flash(editor: Editor, at: number) {
  const dom = editor.view.domAtPos(at).node.parentElement?.closest('a.link');
  if (!(dom instanceof HTMLElement)) return;
  dom.scrollIntoView({ block: 'nearest' });
  const accent = getComputedStyle(dom).getPropertyValue('--accent').trim();
  dom.animate?.([{ backgroundColor: `color-mix(in srgb, ${accent || 'orange'} 35%, transparent)` }, {}], {
    duration: 1200,
    easing: 'ease-out',
  });
}
