import type { JSONContent } from '@tiptap/core';
import { noteSchema } from '../schema';
import {
  calloutHead,
  emptiesIn,
  type Layout,
  type NoteText,
  type Piece,
  readBlocks,
  readCell,
  splitLines,
  textOf,
  tidy,
  unpad,
  usualBreaks,
} from './read';
import { type Span, splitRow, toCell } from './rows';

// Turns an edited note back into Markdown. Blocks that weren't edited keep their original text.

interface Context {
  parent: 'note' | 'quote' | 'list' | 'item';
  /** What each new line starts with, for blocks inside list items. */
  pad: string;
  eol: string;
  definitions: string;
  /** How far nested lists are indented in this note, if it has any. */
  step: string | null;
  /** The block stands right below a list, where a list marker in its text would count as one. */
  belowList?: boolean;
}

export function writeNote(doc: JSONContent, original: NoteText): string {
  const { eol, definitions } = original;
  const context: Context = { parent: 'note', pad: '', eol, definitions, step: stepOf(original) };
  return compose(doc.content ?? [], original, context);
}

// ---- Which block came from where ---------------------------------------

const keys = new WeakMap<Piece, string>();
/** Text that is equal for equal blocks. Reading leaves out defaults, which the schema adds. */
function keyOf(piece: Piece): string {
  const known = keys.get(piece);
  if (known !== undefined) return known;
  const key = JSON.stringify(noteSchema.nodeFromJSON(piece.json).toJSON());
  keys.set(piece, key);
  return key;
}

interface Match {
  json: JSONContent;
  /** The original block's place, if this one comes from it. */
  from: number | null;
  same: boolean;
}

/** Pairs blocks with the originals they come from: equal ones first, then edited ones between them. */
function align(blocks: JSONContent[], pieces: Piece[]): Match[] {
  const old = pieces.map(keyOf);
  const matches = blocks.map((json): Match => ({ json, from: null, same: false }));
  const now = blocks.map(json => JSON.stringify(json));
  const pair = (i: number, from: number, same: boolean) => {
    const match = matches[i];
    if (match) Object.assign(match, { from, same });
  };
  let top = 0;
  while (top < Math.min(now.length, old.length) && now[top] === old[top]) pair(top, top++, true);
  let [end, oldEnd] = [now.length, old.length];
  while (end > top && oldEnd > top && now[end - 1] === old[oldEnd - 1]) pair(--end, --oldEnd, true);
  const places = new Map<string, number[]>();
  for (let k = top; k < oldEnd; k++) places.set(old[k] ?? '', [...(places.get(old[k] ?? '') ?? []), k]);
  let last = top;
  for (let i = top; i < end; i++) {
    const place = places.get(now[i] ?? '')?.find(k => k >= last);
    if (place === undefined) continue;
    pair(i, place, true);
    last = place + 1;
  }
  let next = top;
  for (let i = top; i < end; i++) {
    const { from } = matches[i] ?? {};
    if (typeof from === 'number') {
      next = from + 1;
      continue;
    }
    const limit = matches.slice(i, end).find(match => match.from !== null)?.from ?? oldEnd;
    for (let k = next; k < limit; k++) {
      if (pieces[k]?.json.type !== blocks[i]?.type) continue;
      pair(i, k, false);
      next = k + 1;
      break;
    }
  }
  return matches;
}

// ---- Blocks ------------------------------------------------------------

/**
 * Markdown can't express an empty paragraph, except as an empty list item. Between the blocks of a
 * note, `withEmpties` keeps them as further blank lines.
 */
const isEmpty = ({ type, content }: JSONContent) => (type === 'paragraph' || type === 'source') && !content?.length;
const hasBlankLine = (gap: string) => splitLines(gap).length > 2;

/** Gives a gap as many blank lines as there are empty paragraphs. One that fits stays as it is. */
function withEmpties(gap: string, count: number, at: 'edge' | 'between', eol: string): string {
  if (emptiesIn(gap, at) === count) return gap;
  const lines = gap.match(/[^\r\n]*(?:\r\n|\n|\r)/g) ?? [];
  const pad = gap.slice(lines.join('').length);
  const wanted = usualBreaks(at) + count;
  return lines.slice(0, wanted).join('') + eol.repeat(Math.max(0, wanted - lines.length)) + pad;
}

function compose(all: JSONContent[], original: Layout | undefined, context: Context, newLead?: string): string {
  const inItem = context.parent === 'item';
  const blocks = all.filter((block, i) => !isEmpty(block) || (inItem && i === 0));
  const pieces = original?.pieces ?? [];
  const gaps = original?.gaps ?? [];
  const inNote = context.parent === 'note';
  if (!blocks.length) {
    const blank = pieces.some(p => p.raw) ? '' : gaps.join('');
    return inNote ? withEmpties(blank, Math.max(0, all.length - 1), 'edge', context.eol) : blank;
  }
  /** The empty paragraphs above each block, and at the end. */
  const empties = [0];
  for (const block of inNote ? all : [])
    if (isEmpty(block)) empties.push((empties.pop() ?? 0) + 1);
    else empties.push(0);
  const loose = gaps.slice(1, -1).some(hasBlankLine);
  const { eol } = context;
  let out = newLead ?? gaps[0] ?? '';
  if (inNote) out = withEmpties(out, empties[0] ?? 0, 'edge', eol);
  let before: Match | undefined;
  let earlier: Match | undefined;
  /** Whether the block above is a line of its own right below a list. */
  let apart = false;
  for (const [i, match] of align(blocks, pieces).entries()) {
    const piece = match.from === null ? undefined : pieces[match.from];
    let belowList = false;
    if (before) {
      const follows = follow(before, match);
      const kept = follows ? gaps[match.from ?? 0] : undefined;
      const count = empties[i] ?? 0;
      const close = kept !== undefined && !hasBlankLine(kept) && !count;
      const untouched =
        before.same && match.same && (earlier ? earlier.same && follow(earlier, before) : before.from === 0);
      const joins: boolean = close && !untouched && wouldJoin(before.json, match.json, apart);
      const space = context.parent === 'list' ? loose : joins || !inItem || !fitsBelow(before.json, match.json);
      const gap = (joins ? undefined : kept) ?? eol + (space ? eol : '') + (piece?.pad ?? context.pad);
      out += inNote ? withEmpties(gap, count, 'between', eol) : gap;
      belowList = close && !joins && match.json.type === 'paragraph' && endsIn(before.json) === 'paragraph';
    }
    // Text beside a marker and its box continues below the text, not below the box.
    const pad = piece && !(inItem && i === 0) ? piece.pad : context.pad;
    out += match.same && piece ? piece.raw : writeBlock(match.json, piece, { ...context, pad, belowList }, !out);
    earlier = before;
    before = match;
    apart = belowList;
  }
  // A file that was empty gets a final line ending. Otherwise the end stays as it was.
  const tail = (pieces.length ? gaps.at(-1) : inNote ? eol : '') ?? '';
  if (!inNote) return out + tail;
  const last = empties.at(-1) ?? 0;
  // The editor puts an empty line below anything but text, so one there may not be the user's.
  const added = last < 2 && before?.json.type !== 'paragraph' && emptiesIn(tail, 'edge') < 2;
  return out + (added ? tail : withEmpties(tail, last, 'edge', eol));
}

const follow = (above: Match, below: Match) => below.from !== null && above.from === below.from - 1;

/** What a list ends with, inside its last item. */
function endsIn(json: JSONContent): string | undefined {
  if (!json.type?.endsWith('List')) return undefined;
  const last = json.content?.at(-1)?.content?.at(-1);
  if (last?.type?.endsWith('List')) return endsIn(last);
  return last && !isEmpty(last) ? last.type : undefined;
}

/** Whether a block would become part of the one above it without a blank line between them. */
function wouldJoin(above: JSONContent, below: JSONContent, apart: boolean): boolean {
  if (below.type === 'paragraph') return ['blockquote', 'callout'].includes(endsIn(above) ?? '');
  if (above.type !== 'paragraph' || !below.type?.endsWith('List') || apart) return false;
  const first = below.content?.[0]?.content?.[0];
  // Only a list that starts with text, and at 1, can interrupt a paragraph.
  return (below.attrs?.start ?? 1) !== 1 || !first || isEmpty(first);
}

/** Whether a block can follow another in a list item without a blank line, which would space out the list. */
const fitsBelow = (above: JSONContent, below: JSONContent) =>
  above.type === 'paragraph' &&
  (['bulletList', 'codeBlock', 'mathBlock'].includes(below.type ?? '') ||
    (below.type === 'orderedList' && (below.attrs?.start ?? 1) === 1));

function indent(text: string, { pad, eol }: Context): string {
  return splitLines(text)
    .map((line, i) => (i && line ? pad + line : line))
    .join(eol);
}

function writeBlock(json: JSONContent, piece: Piece | undefined, context: Context, first: boolean): string {
  const { attrs = {} } = json;
  switch (json.type) {
    case 'paragraph': {
      const below = /(?:\r\n|\n|\r)([ \t]*)/.exec(piece?.raw ?? '')?.[1];
      return indent(writeInline(json, piece, context), { ...context, pad: below ?? context.pad });
    }
    case 'heading': {
      const text = writeInline(json, piece, context);
      return `${'#'.repeat(attrs.level)}${text && ' '}${text}`;
    }
    case 'horizontalRule':
      // At the top of a note, `---` would start the frontmatter.
      return first ? '***' : '---';
    case 'mathBlock':
      return indent(writeFormula(attrs.tex, piece), context);
    case 'codeBlock':
      return fence(attrs.language ?? '', textOf(json), piece, context);
    case 'flashcard':
      return fence('quasar-card', attrs.source, piece, context);
    case 'question':
      return fence('quasar-question', attrs.source, piece, context);
    case 'interactive':
      return fence(`quasar-${attrs.kind} ${attrs.info}`.trim(), attrs.code, piece, context);
    case 'source':
      return indent(textOf(json), context);
    case 'blockquote':
      return quote(compose(json.content ?? [], piece?.parts, { ...context, parent: 'quote', pad: '' }), context);
    case 'callout':
      return writeCallout(json, piece, context);
    case 'bulletList':
    case 'orderedList':
      return writeList(json, piece, context);
    case 'table':
      return indent(writeTable(json, piece, context), context);
    default:
      return indent(textOf(json), context);
  }
}

function quote(text: string, { pad, eol }: Context): string {
  return splitLines(text)
    .map((line, i) => `${i ? pad : ''}>${line && ' '}${line}`)
    .join(eol);
}

function writeCallout({ attrs = {}, content = [] }: JSONContent, piece: Piece | undefined, context: Context): string {
  const { kind, fold, title } = attrs;
  const old = calloutHead.exec(piece?.head ?? '');
  const kept = old && old[1] === kind && old[2] === fold && old[3]?.trimEnd() === title;
  const head = kept && piece?.head ? piece.head : `[!${kind}]${fold}${title && ` ${title}`}`;
  const body = compose(content, piece?.parts, { ...context, parent: 'quote', pad: '' });
  return quote(body ? head + context.eol + body : head, context);
}

/** Keeps a formula's own dollar signs and last backslash away from the `$$` around it. */
const closable = (tex: string) =>
  tex
    .replace(/\$(?=\$)/g, '$ ')
    .replace(/^\$/, ' $')
    .replace(/[$\\]$/, '$& ');

function writeFormula(tex: string, piece: Piece | undefined): string {
  const safe = closable(tex.trim());
  const oneLine = piece !== undefined && splitLines(piece.raw).length === 1 && !safe.includes('\n');
  return oneLine ? `$$${safe}$$` : `$$\n${safe}\n$$`;
}

function fence(info: string, code: string, piece: Piece | undefined, context: Context): string {
  let mark = /^(?:`{3,}|~{3,})/.exec(piece?.raw ?? '')?.[0] ?? '```';
  if (info.includes('`') && mark.startsWith('`')) mark = '~~~';
  const runs = code.match(mark.startsWith('`') ? /^[ \t]*`{3,}/gm : /^[ \t]*~{3,}/gm) ?? [];
  const longest = Math.max(0, ...runs.map(run => run.trim().length));
  mark = (mark[0] ?? '`').repeat(Math.max(mark.length, longest + 1));
  return indent(`${mark}${info}\n${code && `${code}\n`}${mark}`, context);
}

// ---- Lists -------------------------------------------------------------

const itemLead = /^(?:(\d{1,9})([.)])|([-+*]))([ \t]*)/;
const leadOf = (piece: Piece | undefined) => itemLead.exec(piece?.raw ?? '');

function writeList(json: JSONContent, piece: Piece | undefined, context: Context): string {
  const items = json.content ?? [];
  const old = piece?.parts?.pieces ?? [];
  const [firstLead, secondLead] = [leadOf(old[0]), leadOf(old[1])];
  const ordered = json.type === 'orderedList';
  const start = Number(json.attrs?.start ?? 1);
  const step = firstLead?.[1] && firstLead[1] === secondLead?.[1] ? 0 : 1;
  const renumber = ordered && (items.length !== old.length || String(start) !== firstLead?.[1]);
  const inList: Context = { ...context, parent: 'list' };

  // Items are composed like other blocks, after giving each its number.
  const matches = align(items, old);
  const loose = (piece?.parts?.gaps ?? []).slice(1, -1).some(hasBlankLine);
  let out = '';
  for (const [i, match] of matches.entries()) {
    let from = match.from === null ? undefined : old[match.from];
    const pad = from?.pad ?? context.pad;
    if (i) {
      const follows = match.from !== null && matches[i - 1]?.from === match.from - 1;
      const gap = follows ? piece?.parts?.gaps[match.from ?? 0] : undefined;
      out += gap ?? context.eol + (loose ? context.eol : '') + pad;
    }
    const lead = leadOf(from);
    const bullet = firstLead?.[3] ?? '-';
    const number = renumber || !lead?.[1] ? String(start + i * step) : lead[1];
    const marker = ordered ? number + (firstLead?.[2] ?? '.') : (lead?.[3] ?? bullet);
    if (from && match.same) {
      const oldMarker = `${lead?.[1] ?? ''}${lead?.[2] ?? ''}${lead?.[3] ?? ''}`;
      if (marker.length === oldMarker.length || splitLines(from.raw).length === 1) {
        out += marker + from.raw.slice(oldMarker.length);
        continue;
      }
      // A longer number moves the text, so everything below it has to move too.
      from = undefined;
    }
    out += writeItem(match.json, from, marker, lead?.[4] ?? firstLead?.[4], { ...inList, pad });
  }
  return out + (piece?.parts?.gaps.at(-1) ?? '');
}

const columns = (text: string) => [...text].reduce((at, char) => (char === '\t' ? at + 4 - (at % 4) : at + 1), 0);

function writeItem(
  json: JSONContent,
  piece: Piece | undefined,
  marker: string,
  spaces: string | undefined,
  context: Context,
): string {
  const { checked } = json.attrs ?? {};
  const space = spaces && /^ {1,4}$/.test(spaces) ? spaces : ' ';
  const box = checked === null || checked === undefined ? '' : `[${checked ? 'x' : ' '}] `;
  const kept = piece && (piece.json.attrs?.checked ?? null) === (checked ?? null) && piece.raw.startsWith(marker);
  const oldLead = piece?.parts?.gaps[0] ?? '';
  const lead = kept && piece.parts?.pieces[0]?.raw && !/[\r\n]/.test(oldLead) ? oldLead : undefined;
  // After a tab, the text starts at the next tab stop.
  const width = lead?.includes('\t')
    ? columns(context.pad + lead.slice(0, marker.length + (spaces?.length ?? 0))) - columns(context.pad)
    : marker.length + space.length;
  const pad = context.pad + ' '.repeat(width);
  const inside: Context = { ...context, parent: 'item', pad };
  const text = compose(json.content ?? [], piece?.parts, inside, lead ?? marker + space + box);
  return context.step ? indentLists(text, json, piece, context, pad) : text;
}

/** New nested lists are indented like the ones the note already has. */
function indentLists(text: string, json: JSONContent, piece: Piece | undefined, context: Context, pad: string) {
  const { step } = context;
  const isNew = !piece?.parts?.pieces.some(p => p.json.type?.endsWith('List'));
  const onlyLists = json.content?.slice(1).every(block => block.type?.endsWith('List'));
  if (!step || !isNew || !onlyLists) return text;
  const wide = context.pad + step;
  return splitLines(text)
    .map((line, i) => (i && line.startsWith(pad) ? wide + line.slice(pad.length) : line))
    .join(context.eol);
}

function stepOf(layout: Layout): string | null {
  for (const { json, parts, pad } of layout.pieces) {
    if (!parts) continue;
    if (json.type === 'listItem') {
      const nested = parts.pieces.find((p, i) => i && p.json.type?.endsWith('List'));
      if (nested?.pad.startsWith(pad)) return nested.pad.slice(pad.length) || null;
    }
    const step = stepOf(parts);
    if (step) return step;
  }
  return null;
}

// ---- Tables ------------------------------------------------------------

type Align = 'left' | 'center' | 'right' | null;
const cellsOf = (row: JSONContent | undefined) => row?.content ?? [];
const textIn = (cell: JSONContent | undefined) => cell?.content?.[0]?.content ?? [];
const sameText = (a: JSONContent | undefined, b: JSONContent | undefined) =>
  JSON.stringify(textIn(a)) === JSON.stringify(textIn(b));
const alignsOf = (table: JSONContent): Align[] => cellsOf(table.content?.[0]).map(cell => cell.attrs?.align ?? null);

/** The line below the heading, which says how a column is aligned. */
const dashes = (align: Align, width: number) =>
  (align === 'left' || align === 'center' ? ':' : '-') +
  '-'.repeat(Math.max(1, width - 2)) +
  (align === 'right' || align === 'center' ? ':' : '-');
/** Longer cells don't widen the others, or one long text would fill the file with spaces. */
const WIDEST = 40;

/** Rows that weren't edited keep their line, unless the columns changed. */
function writeTable(json: JSONContent, piece: Piece | undefined, context: Context): string {
  const rows = json.content ?? [];
  const aligns = alignsOf(json);
  const original: JSONContent = piece ? noteSchema.nodeFromJSON(piece.json).toJSON() : {};
  const [head = '', marks = '', ...body] = piece ? unpad(piece.raw, piece.pad).split('\n') : [];
  const old = (original.content ?? []).map((row, i): Piece => ({ json: row, raw: [head, ...body][i] ?? '', pad: '' }));

  // Cells that moved keep how they were written.
  const kept = new Map<string, string>();
  for (const { json: row, raw } of old)
    for (const [i, { from, to }] of splitRow(raw).entries())
      kept.set(JSON.stringify(textIn(cellsOf(row)[i])), raw.slice(from, to));
  const write = (cell: JSONContent) =>
    kept.get(JSON.stringify(textIn(cell))) ?? writeInline({ type: 'tableCell', content: textIn(cell) }, piece, context);
  const texts = rows.map(row => cellsOf(row).map(write));

  const sameColumns = piece !== undefined && JSON.stringify(alignsOf(original)) === JSON.stringify(aligns);
  const oldMarks = sameColumns ? splitRow(marks) : [];
  const widths = aligns.map((_, i) => {
    const before = oldMarks[i];
    if (before) {
      const bare = [before.from - 1, before.to].filter(at => marks[at] !== ' ').length;
      return Math.max(0, before.to - before.from - bare);
    }
    return Math.max(3, ...texts.map(row => row[i]?.length ?? 0).filter(length => length <= WIDEST));
  });
  const newLine = (row: string[]) => `| ${row.map((text, i) => text.padEnd(widths[i] ?? 0)).join(' | ')} |`;
  const [first = [], ...others] = texts;
  if (!sameColumns)
    return [first, aligns.map((align, i) => dashes(align, widths[i] ?? 3)), ...others].map(newLine).join('\n');

  const line = (i: number, from: Piece | undefined) => {
    const text = texts[i] ?? [];
    const spans = splitRow(from?.raw ?? '');
    if (!from || spans.length !== text.length) return newLine(text);
    const same = (k: number) => sameText(cellsOf(rows[i])[k], cellsOf(from.json)[k]);
    return spans.reduceRight((out, span, k) => (same(k) ? out : replaceCell(out, span, text[k] ?? '')), from.raw);
  };
  const matches = align(rows.slice(1), old.slice(1));
  return [
    line(0, old[0]),
    marks,
    ...matches.map(({ from, same }, i) => {
      const before = from === null ? undefined : old[from + 1];
      return same && before ? before.raw : line(i + 1, before);
    }),
  ].join('\n');
}

/** Keeps the next `|` in its place while there is room. */
function replaceCell(line: string, { from, to }: Span, text: string): string {
  const room = /^ */.exec(line.slice(to))?.[0].length ?? 0;
  const rest = line.slice(to + room);
  const spaces = rest ? Math.max(1, room + to - from - text.length) : 0;
  return line.slice(0, from) + text + ' '.repeat(spaces) + rest;
}

// ---- Text --------------------------------------------------------------

type JSONMark = NonNullable<JSONContent['marks']>[number];

interface Style {
  bold: string;
  italic: string;
  slashBreak: boolean;
  inCell: boolean;
  /** 0 writes text as it is, 1 protects what starts a line, 2 protects every special character,
   * and 3 also keeps addresses from becoming links, because backslashes don't work inside those. */
  care: 0 | 1 | 2 | 3;
}

const written = new Map<string, string>();
const MOST_REMEMBERED = 2000;

/**
 * Writes a line of text with as few backslashes as possible. Each attempt is read back, and
 * the first one that means the same is used.
 */
function writeInline(json: JSONContent, piece: Piece | undefined, { definitions, parent, belowList }: Context): string {
  const raw = piece?.raw ?? '';
  const inItem = parent === 'item' || belowList;
  const key = JSON.stringify([json, raw, definitions, inItem]);
  const known = written.get(key);
  if (known !== undefined) return known;

  const inCell = json.type === 'tableCell';
  const content = settle(inCell ? fitCell(json.content ?? []) : (json.content ?? []), json.type === 'heading');
  const like: Style = {
    bold: /__\S/.test(raw) && !/\*\*\S/.test(raw) ? '__' : '**',
    italic: /(?:^|[^\w\\])_[^\s_]/.test(raw) && !/(?:^|[^*\\])\*[^\s*]/.test(raw) ? '_' : '*',
    slashBreak: /\\(?:\r\n|\n|\r)/.test(raw),
    inCell,
    care: 0,
  };
  const usual: Style = { ...like, bold: '**', italic: '*' };
  const prefix = json.type === 'heading' ? '# ' : '';
  // Signs at the end of a heading would count as decoration.
  const write = (nodes: JSONContent[], style: Style) =>
    prefix && style.care ? nest(nodes, style).replace(/#+$/, '\\$&') : nest(nodes, style);
  const wanted = comparable(content);
  const tries = [like, usual, { ...usual, care: 1 }, { ...usual, care: 2 }, { ...usual, care: 3 }] as const;
  const meansTheSame = (text: string) => {
    if (inCell) {
      const cell = toCell(text);
      return splitRow(`| ${cell} |`).length === 1 && comparable(readCell(cell, definitions)) === wanted;
    }
    // Inside a list, or right below one, this would start the next item. By itself it can't interrupt a paragraph.
    if (inItem && /[\r\n][ \t]*(?:[-+*]|\d{1,9}[.)])(?:[ \t\r\n]|$)/.test(text)) return false;
    // These would start or end a block together with the same sign elsewhere in the note.
    if (/^(?!.*(?:\$\$.*\$\$|%%.*%%)).*(?<!\\)(?:\$\$|%%)[ \t]*$/m.test(text)) return false;
    if (/^[ \t]*(?:\$\$(?!.*\$\$)|%%(?!.*%%))/m.test(text)) return false;
    const { pieces } = readBlocks(prefix + text, definitions);
    const [only] = pieces;
    if (!only) return !text;
    return pieces.length === 1 && only.json.type === json.type && comparable(only.json.content ?? []) === wanted;
  };
  let result: string | undefined;
  for (const style of tries) {
    const text = write(content, style);
    if (!meansTheSame(text)) continue;
    result = text;
    break;
  }
  // Some combinations have no Markdown, such as bold that ends inside a word. The words matter most.
  if (result === undefined) {
    const simple = content.map(node => {
      const { marks: _, ...rest } = node;
      const raw = node.marks?.filter(mark => mark.type === 'raw') ?? [];
      return raw.length ? { ...rest, marks: raw } : rest;
    });
    const careful = write(settle(simple, false), { ...usual, care: 3 });
    const withMarks = write(content, { ...usual, care: 3 });
    const reread = inCell
      ? [readCell(toCell(withMarks), definitions)]
      : readBlocks(prefix + withMarks, definitions).pieces.map(p => p.json.content ?? []);
    const sameWords = reread.length === 1 && reread[0]?.map(textOf).join('') === content.map(textOf).join('');
    result = sameWords ? withMarks : careful;
  }
  if (inCell) result = toCell(result);
  if (written.size >= MOST_REMEMBERED) written.clear();
  written.set(key, result);
  return result;
}

/** What a cell can hold: one line, and no `\\|`, which would end it. */
const fitCell = (content: JSONContent[]) =>
  content.map((node): JSONContent => {
    if (node.type === 'hardBreak') return { ...node, attrs: { soft: false } };
    if (node.type !== 'mathInline') return node;
    const tex = String(node.attrs?.tex ?? '').replace(/\\\|/g, '\\Vert ');
    return { ...node, attrs: { ...node.attrs, tex: tex.trim() } };
  });

/** Equal for text that means the same. Bare addresses become links by themselves. */
const comparable = (content: JSONContent[]) =>
  JSON.stringify(
    settle(
      content.map(node => ({
        ...node,
        marks: (node.marks ?? []).filter(mark => mark.type !== 'webLink' || mark.attrs?.form !== 'bare'),
      })),
      false,
    ).map(node => (node.type === 'hardBreak' ? node.attrs?.soft : [node.type, node.text, node.attrs, node.marks])),
  );

/** Moves spaces out of bold and similar marks, where Markdown doesn't allow them, and trims the lines. */
function settle(content: JSONContent[], oneLine: boolean): JSONContent[] {
  const loosened = content.flatMap((node): JSONContent[] => {
    if (node.type === 'hardBreak') {
      if (oneLine) return [{ type: 'text', text: ' ' }];
      return [node];
    }
    if (node.text === undefined || !node.marks?.length) return [node];
    const [, before = '', text = '', after = ''] = /^([ \t]*)([\s\S]*?)([ \t]*)$/.exec(node.text) ?? [];
    const keep = node.marks.some(mark => mark.type === 'raw' || mark.type === 'code');
    if (keep || (!before && !after)) return [node];
    return [before, text, after].flatMap((part, i): JSONContent[] =>
      part ? [i === 1 ? { ...node, text: part } : { ...node, text: part, space: true }] : [],
    );
  });
  const marked = loosened.map((node, i) => {
    if (!('space' in node)) return node;
    // A space between two words with the same mark keeps it.
    const [before, after] = [loosened[i - 1], loosened[i + 1]];
    const shared = (node.marks ?? []).filter(mark => [before, after].every(side => side && hasMark(side, mark)));
    return { type: 'text', text: node.text ?? '', ...(shared.length ? { marks: shared } : {}) };
  });
  const joined = tidy(marked.map(node => (node.marks?.length ? node : without(node, 'marks'))));
  const trimmed = joined.flatMap((node, i): JSONContent[] => {
    if (node.text === undefined || node.marks?.some(mark => mark.type === 'raw' || mark.type === 'code')) return [node];
    const [before, after] = [joined[i - 1], joined[i + 1]];
    let text = node.text;
    if (!before || before.type === 'hardBreak') text = text.replace(/^[ \t]+/, '');
    if (!after || after.type === 'hardBreak') text = text.replace(/[ \t]+$/, '');
    return text ? [{ ...node, text }] : [];
  });
  while (trimmed.at(-1)?.type === 'hardBreak') trimmed.pop();
  while (trimmed[0]?.type === 'hardBreak') trimmed.shift();
  return tidy(trimmed);
}
const without = (node: JSONContent, key: string): JSONContent =>
  Object.fromEntries(Object.entries(node).filter(([name]) => name !== key));
const hasMark = (node: JSONContent, mark: JSONMark) =>
  (node.marks ?? []).some(m => m.type === mark.type && JSON.stringify(m.attrs) === JSON.stringify(mark.attrs));

/** Writes marks around the longest stretch first, so they nest properly. */
function nest(nodes: JSONContent[], style: Style, open: JSONMark[] = [], atStart = true): string {
  let out = '';
  for (let i = 0; i < nodes.length; ) {
    const node = nodes[i] as JSONContent;
    const startsLine = out ? out.endsWith('\n') : atStart;
    const waiting = (node.marks ?? []).filter(mark => !open.some(o => o.type === mark.type));
    const stretch = (mark: JSONMark) => {
      let end = i + 1;
      while (end < nodes.length && hasMark(nodes[end] as JSONContent, mark)) end++;
      return end;
    };
    const widest = waiting
      .map(mark => ({ mark, end: stretch(mark) }))
      .sort((a, b) => b.end - a.end || marksInside.indexOf(a.mark.type) - marksInside.indexOf(b.mark.type))[0];
    if (widest) {
      const run = nodes.slice(i, widest.end);
      out += wrap(widest.mark, run, style, [...open, widest.mark], startsLine);
      i = widest.end;
      continue;
    }
    const after = nodes[i - 1]?.type === 'mathInline';
    out += writeLeaf(node, style, open, startsLine, after);
    i++;
  }
  return out;
}
/** From the outside in, where two marks cover the same text. */
const marksInside = ['noteLink', 'webLink', 'strike', 'bold', 'italic', 'code', 'raw'];

function wrap(mark: JSONMark, run: JSONContent[], style: Style, open: JSONMark[], startsLine: boolean): string {
  const plain = run.map(textOf).join('');
  const inner = () => nest(run, style, open, startsLine);
  switch (mark.type) {
    case 'bold':
      return style.bold + inner() + style.bold;
    case 'italic':
      return style.italic + inner() + style.italic;
    case 'strike':
      return `~~${inner()}~~`;
    case 'code': {
      const longest = Math.max(0, ...(plain.match(/`+/g) ?? []).map(ticks => ticks.length));
      const ticks = '`'.repeat(longest + 1);
      const space = /^`|`$|^ .*\S.* $/.test(plain) ? ' ' : '';
      return ticks + space + plain + space + ticks;
    }
    case 'noteLink': {
      const target = String(mark.attrs?.target ?? '');
      return plain === target ? `[[${target}]]` : `[[${target}|${plain}]]`;
    }
    case 'webLink': {
      const { href = '', title = '', form } = mark.attrs ?? {};
      if (form === 'bare') return plain;
      if (form === 'angle' && (plain === href || `mailto:${plain}` === href)) return `<${plain}>`;
      const address = /^[^\s<>()\\]+$/.test(href) ? href : `<${href.replace(/[<>\\]/g, '\\$&')}>`;
      return `[${inner()}](${address}${title && ` "${title.replace(/["\\]/g, '\\$&')}"`})`;
    }
    default:
      return plain;
  }
}

function writeLeaf(
  node: JSONContent,
  { slashBreak, inCell, care }: Style,
  open: JSONMark[],
  startsLine: boolean,
  afterMath: boolean,
): string {
  if (node.type === 'hardBreak' && inCell) return '<br>';
  if (node.type === 'hardBreak') return node.attrs?.soft ? '\n' : slashBreak ? '\\\n' : '  \n';
  if (node.type === 'embed') return String(node.attrs?.source ?? '');
  if (node.type === 'mathInline') {
    const tex = String(node.attrs?.tex ?? '').replace(/\s*\n\s*/g, ' ');
    if (node.attrs?.display) return `$$${closable(tex)}$$`;
    // Markdown would take an unescaped `$` for the end.
    return `$${tex.replace(/(^|[^\\])\$/g, '$1\\$')}$`;
  }
  let text = node.text ?? '';
  if (open.some(mark => ['raw', 'code'].includes(mark.type))) return text;
  if (care >= 2) text = text.replace(/[\\`*_[\]<>$~|%&]/g, '\\$&');
  if (care === 3) text = text.replace(/:(?=\/\/)|(?<=www)\.|@/gi, '\\$&');
  if (care > 0 && startsLine) text = protectStart(text);
  // "$x$2" would be read as money.
  if (afterMath) text = text.replace(/^\d/, digit => `&#${digit.charCodeAt(0)};`);
  return text;
}

/** Stops text from turning into a heading, list, quote or rule. */
const protectStart = (text: string) =>
  text
    .replace(/^(\d{1,9})([.)])(?=\s|$)/, '$1\\$2')
    .replace(/^(?:#{1,6}(?=\s|$)|[-+*](?=\s|$)|[=>|]|-{2,}|_{2,}|\*{2,}|`{3}|~{3}|<|\$\$|%%|\[)/, '\\$&');
