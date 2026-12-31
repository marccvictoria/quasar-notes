import type { JSONContent } from '@tiptap/core';
import type { BlockContent, DefinitionContent, List, ListItem, PhrasingContent, Root, RootContent, Table } from 'mdast';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';
import { readEmbed } from '../embed';
import { noteSchema } from '../schema';
import { fromCell, splitRow } from './rows';
import { syntaxFor, syntaxFromMarkdown } from './syntax';

/**
 * A block with the text it came from. Saving puts that text back wherever the block wasn't
 * edited, so a file only changes where the user changed it.
 */
export interface Piece {
  json: JSONContent;
  raw: string;
  /** What stands before the block on its line, with anything but tabs turned into spaces. */
  pad: string;
  /** The blocks inside, for quotes, lists and their items. */
  parts?: Layout;
  /** A callout's first line. */
  head?: string;
}

/** Blocks and the text between them. `gaps` has one more entry than `pieces`. */
export interface Layout {
  pieces: Piece[];
  gaps: string[];
}

export interface NoteText extends Layout {
  /** Link and footnote definitions, which give meaning to text elsewhere. */
  definitions: string;
  eol: string;
}

type Block = RootContent | BlockContent | DefinitionContent;

/** Longer notes are shown as Markdown source, because parsing them would freeze the window. */
const LONGEST = 200_000;

export const splitLines = (text: string) => text.split(/\r\n|\n|\r/);
export const textOf = (json: JSONContent): string => json.text ?? (json.content ?? []).map(textOf).join('');

const parse = (text: string): Root =>
  fromMarkdown(text, {
    extensions: [gfm({ singleTilde: false }), ...syntaxFor(text)],
    mdastExtensions: [gfmFromMarkdown(), syntaxFromMarkdown],
  });

export function readNote(text: string): NoteText {
  const eol = /\r\n|\n|\r/.exec(text)?.[0] ?? '\n';
  if (text.length <= LONGEST) {
    try {
      const definitions = definitionsIn(text);
      return { ...readBlocks(text, definitions), definitions, eol };
    } catch {
      // Nothing a file contains may keep it from opening. Below, it shows as it is written.
    }
  }
  return { pieces: [piece(source(text), text, '')], gaps: ['', ''], definitions: '', eol };
}

function definitionsIn(text: string): string {
  if (!/^[ \t>]*\[[^\]]+\]:/m.test(text)) return '';
  const found: string[] = [];
  const walk = (node: Root | Block | ListItem) => {
    if (node.type === 'definition' || node.type === 'footnoteDefinition') {
      const label = node.label ?? node.identifier;
      // Only that a definition exists matters, not what it says.
      found.push(node.type === 'definition' ? `[${label}]: x` : `[^${label}]: x`);
    }
    if ('children' in node) for (const child of node.children) if (isBlock(child)) walk(child);
  };
  walk(parse(text));
  return found.map(line => `\n\n${line}`).join('');
}
const isBlock = (node: { type: string }): node is Block | ListItem =>
  ['blockquote', 'list', 'listItem', 'definition', 'footnoteDefinition'].includes(node.type);

export function readBlocks(text: string, definitions: string): Layout {
  const { children } = parse(text + definitions);
  const inside = children.filter(node => startOf(node) < text.length);
  return lay(inside, text, 0, text.length, node => readBlock(node, text, definitions));
}

const startOf = (node: { position?: RootContent['position'] }) => node.position?.start.offset ?? 0;
const endOf = (node: { position?: RootContent['position'] }) => node.position?.end.offset ?? 0;

function lay<T extends Block | ListItem>(
  nodes: T[],
  text: string,
  from: number,
  to: number,
  read: (node: T) => Piece,
): Layout {
  const gaps: string[] = [];
  let at = from;
  const pieces = nodes.map(node => {
    // The parser can count a definition as part of the block below it. That text must not come twice.
    if (node.position && startOf(node) < at)
      node.position.start.offset = at + (/^\s*/.exec(text.slice(at, endOf(node)))?.[0].length ?? 0);
    gaps.push(text.slice(at, startOf(node)));
    at = Math.min(endOf(node), to);
    return read(node);
  });
  gaps.push(text.slice(at, to));
  return { pieces, gaps };
}

const join = ({ pieces, gaps }: Layout) => gaps.map((gap, i) => gap + (pieces[i]?.raw ?? '')).join('');
const piece = (json: JSONContent, raw: string, pad: string, more?: Pick<Piece, 'parts' | 'head'>): Piece => ({
  json,
  raw,
  pad,
  ...more,
});
const text = (value: string): JSONContent[] => (value ? [{ type: 'text', text: value }] : []);
export const source = (value: string): JSONContent => ({ type: 'source', content: text(value) });
const atLeastOne = (content: JSONContent[]) => (content.length ? content : [{ type: 'paragraph' }]);
const contentOf = (layout: Layout) => atLeastOne(layout.pieces.map(p => p.json));

/** More empty lines than anyone types would only slow the note down. */
const MOST_EMPTY = 200;
/** How many line endings a gap has before each further one is an empty line the user made. */
export const usualBreaks = (at: 'edge' | 'between') => (at === 'edge' ? 1 : 2);
/** The empty lines a gap between blocks, or at an edge of the note, shows as. */
export const emptiesIn = (gap: string, at: 'edge' | 'between') =>
  Math.min(MOST_EMPTY, Math.max(0, splitLines(gap).length - 1 - usualBreaks(at)));

function padBefore(text: string, at: number) {
  const line = Math.max(text.lastIndexOf('\n', at - 1), text.lastIndexOf('\r', at - 1)) + 1;
  return text.slice(line, at).replace(/[^\t]/g, ' ');
}
/** Removes a block's indentation from all lines but the first, which starts after it. */
export const unpad = (raw: string, pad: string) =>
  splitLines(raw)
    .map((line, i) => {
      if (i === 0) return line;
      if (line.startsWith(pad)) return line.slice(pad.length);
      return line.slice(Math.min(pad.length, line.length - line.trimStart().length));
    })
    .join('\n');

function readBlock(node: Block, text: string, definitions: string): Piece {
  const start = startOf(node);
  const raw = text.slice(start, Math.min(endOf(node), text.length));
  const pad = padBefore(text, start);
  switch (node.type) {
    case 'paragraph':
      return piece({ type: 'paragraph', content: readInline(node.children, text) }, raw, pad);
    case 'heading':
      return piece(
        { type: 'heading', attrs: { level: node.depth }, content: readInline(node.children, text) },
        raw,
        pad,
      );
    case 'thematicBreak':
      return piece({ type: 'horizontalRule' }, raw, pad);
    case 'math':
      return piece({ type: 'mathBlock', attrs: { tex: splitLines(node.value).join('\n').trim() } }, raw, pad);
    case 'code':
      return piece(readCode(splitLines(node.value).join('\n'), node.lang, node.meta), raw, pad);
    case 'blockquote':
      return readQuote(raw, pad, definitions);
    case 'list':
      return readList(node, text, raw, pad, definitions);
    case 'table':
      return readTable(node, raw, pad, definitions);
    default:
      return piece(source(unpad(raw, pad)), raw, pad);
  }
}

function readCode(code: string, lang?: string | null, meta?: string | null): JSONContent {
  const info = [lang, meta].filter(Boolean).join(' ');
  if (lang === 'quasar-card') return { type: 'flashcard', attrs: { source: code } };
  if (lang === 'quasar-question') return { type: 'question', attrs: { source: code } };
  if (lang === 'quasar-html' || lang === 'quasar-js')
    return { type: 'interactive', attrs: { kind: lang.slice('quasar-'.length), info: meta ?? '', code } };
  return { type: 'codeBlock', attrs: { language: info || null }, content: text(code) };
}
export const calloutHead = /^\[!([^\]\r\n]+)\]([+-]?)[ \t]*(.*)$/;

function readQuote(raw: string, pad: string, definitions: string): Piece {
  const inner = raw.replace(/^[ \t]*>[ ]?/gm, '');
  const end = /\r\n|\n|\r/.exec(inner);
  const head = end ? inner.slice(0, end.index) : inner;
  const callout = calloutHead.exec(head);
  if (!callout) {
    const parts = readBlocks(inner, definitions);
    return piece({ type: 'blockquote', content: contentOf(parts) }, raw, pad, { parts });
  }
  const parts = readBlocks(end ? inner.slice(end.index + end[0].length) : '', definitions);
  const [, kind, fold, title = ''] = callout;
  const json = { type: 'callout', attrs: { kind, fold, title: title.trimEnd() }, content: contentOf(parts) };
  return piece(json, raw, pad, { parts, head });
}

function readList(list: List, text: string, raw: string, pad: string, definitions: string): Piece {
  const read = (item: ListItem): Piece => {
    const [start, end] = [startOf(item), Math.min(endOf(item), text.length)];
    const parts = item.children.length
      ? lay(item.children, text, start, end, node => readBlock(node, text, definitions))
      : { pieces: [piece({ type: 'paragraph' }, '', '')], gaps: [text.slice(start, end), ''] };
    // The parser only counts the box as part of the marker if plain text follows.
    const first = parts.pieces[0];
    const box = typeof item.checked === 'boolean' && first ? /^\[[ xX]\][ \t]?/.exec(first.raw)?.[0] : undefined;
    if (box && first && !parts.gaps[0]?.includes('[')) {
      first.raw = first.raw.slice(box.length);
      parts.gaps[0] += box;
    }
    const json = {
      type: 'listItem',
      attrs: { checked: item.checked ?? null },
      content: parts.pieces.map(p => p.json),
    };
    return piece(json, text.slice(start, end), padBefore(text, start), { parts });
  };
  const start = startOf(list);
  const parts = lay(list.children, text, start, start + raw.length, read);
  const content = parts.pieces.map(p => p.json);
  const json = list.ordered
    ? { type: 'orderedList', attrs: { start: list.start ?? 1 }, content }
    : { type: 'bulletList', content };
  return join(parts) === raw ? piece(json, raw, pad, { parts }) : piece(json, raw, pad);
}

/** A table whose lines don't fit its columns stays as source, so no word in it gets lost. */
function readTable({ align, children }: Table, raw: string, pad: string, definitions: string): Piece {
  const plain = unpad(raw, pad);
  const lines = plain.split('\n');
  const width = children[0]?.children.length ?? 0;
  const rows = lines.map(line => splitRow(line).map(({ from, to }) => line.slice(from, to)));
  const [head, marks, ...rest] = rows;
  const fits =
    lines.length === children.length + 1 &&
    marks?.length === width &&
    [head, ...rest].every((row, i) => row && row.length <= width && row.length === children[i]?.children.length);
  if (!head || !fits) return piece(source(plain), raw, pad);
  const content = [head, ...rest].map((row, i) => ({
    type: 'tableRow',
    // A short row has empty cells at its end.
    content: Array.from({ length: width }, (_, k) => ({
      type: i ? 'tableCell' : 'tableHeader',
      attrs: { align: align?.[k] ?? null },
      content: [{ type: 'paragraph', content: readCell(row[k] ?? '', definitions) }],
    })),
  }));
  return piece({ type: 'table', content }, raw, pad);
}

/** Keeps the text of a cell from being read as a heading, a list or another block. */
const LEAD = 'x ';

export function readCell(raw: string, definitions: string): JSONContent[] {
  if (!raw) return [];
  const [only, ...more] = readBlocks(LEAD + fromCell(raw), definitions).pieces;
  const [first, ...rest] = only?.json.content ?? [];
  if (more.length || !first?.text?.startsWith(LEAD)) return [{ type: 'text', text: raw, marks: [{ type: 'raw' }] }];
  const words = first.text.slice(LEAD.length);
  return [...(words ? [{ ...first, text: words }] : []), ...rest].flatMap((node): JSONContent[] => {
    // The only way to break a line in a cell.
    const breaks = node.marks?.some(mark => mark.type === 'raw') && /^(?:<br ?\/?>)+$/i.test(node.text ?? '');
    if (!breaks) return [node];
    const marks = node.marks?.filter(mark => mark.type !== 'raw');
    return (node.text?.match(/<[^>]+>/g) ?? []).map(() => ({
      type: 'hardBreak',
      attrs: { soft: false },
      ...(marks?.length && { marks }),
    }));
  });
}

/** Indentation and line endings belong to the block, not to this text. */
const asWritten = (raw: string) => raw.replace(/(?:\r\n|\n|\r)[ \t]*/g, '\n');

type JSONMark = NonNullable<JSONContent['marks']>[number];

function readInline(nodes: PhrasingContent[], source: string, marks: JSONMark[] = []): JSONContent[] {
  const plain = (value: string, extra?: JSONMark): JSONContent[] =>
    value ? [{ type: 'text', text: value, marks: extra ? [...marks, extra] : marks }] : [];
  const lines = (value: string) =>
    splitLines(value).flatMap((line, i) => [
      ...(i ? [{ type: 'hardBreak', attrs: { soft: true }, marks }] : []),
      ...plain(line),
    ]);
  const within = (children: PhrasingContent[], mark: JSONMark) => readInline(children, source, [...marks, mark]);
  return tidy(
    nodes.flatMap((node): JSONContent[] => {
      const raw = source.slice(startOf(node), endOf(node));
      switch (node.type) {
        case 'text':
          return lines(node.value);
        case 'strong':
          return within(node.children, { type: 'bold' });
        case 'emphasis':
          return within(node.children, { type: 'italic' });
        case 'delete':
          return within(node.children, { type: 'strike' });
        case 'inlineCode':
          return plain(splitLines(node.value).join(' '), { type: 'code' });
        case 'break':
          return [{ type: 'hardBreak', attrs: { soft: false }, marks }];
        case 'inlineMath': {
          const tex = splitLines(node.value).join('\n').trim();
          return [{ type: 'mathInline', attrs: { tex, display: raw.startsWith('$$') }, marks }];
        }
        case 'wikiLink': {
          const [target = '', ...label] = node.value.split('|');
          const shown = label.length ? label.join('|').trim() : target.trim();
          if (!shown || !target.trim()) return plain(raw, { type: 'raw' });
          return plain(shown, { type: 'noteLink', attrs: { target: target.trim() } });
        }
        case 'link': {
          const form = !node.position || !/^[[<]/.test(raw) ? 'bare' : raw.startsWith('<') ? 'angle' : 'inline';
          if (!node.children.length) return plain(raw, { type: 'raw' });
          return within(node.children, {
            type: 'webLink',
            attrs: { href: node.url, title: node.title ?? '', form },
          });
        }
        case 'image':
        case 'verbatim':
          if (readEmbed(raw)) return [{ type: 'embed', attrs: { source: raw }, marks }];
          return plain(asWritten(raw), { type: 'raw' });
        default:
          return plain(asWritten(raw), { type: 'raw' });
      }
    }),
  );
}

const markOrder = Object.keys(noteSchema.marks);

/** Joins neighboring text with the same marks and sorts marks, as the editor does. */
export function tidy(nodes: JSONContent[]): JSONContent[] {
  const out: JSONContent[] = [];
  for (const node of nodes) {
    const sorted = (node.marks ?? [])
      .filter((mark, i, all) => all.findIndex(m => m.type === mark.type) === i)
      .sort((a, b) => markOrder.indexOf(a.type) - markOrder.indexOf(b.type));
    const { marks: _, ...rest } = node;
    const next = sorted.length ? { ...rest, marks: sorted } : rest;
    const last = out.at(-1);
    if (last?.text !== undefined && next.text !== undefined && sameMarks(last, next)) last.text += next.text;
    else out.push(next);
  }
  return out;
}
const sameMarks = (a: JSONContent, b: JSONContent) => JSON.stringify(a.marks) === JSON.stringify(b.marks);

export function documentOf({ pieces, gaps }: Layout): JSONContent {
  const empties = (i: number) =>
    Array.from({ length: emptiesIn(gaps[i] ?? '', i && i < pieces.length ? 'between' : 'edge') }, () => ({
      type: 'paragraph',
    }));
  // Without blocks, the only gap is the whole note, and its first line is there anyway.
  if (!pieces.length) return { type: 'doc', content: [{ type: 'paragraph' }, ...empties(0)] };
  const content = pieces.flatMap((piece, i) => [...empties(i), piece.json]);
  return { type: 'doc', content: [...content, ...empties(pieces.length)] };
}
