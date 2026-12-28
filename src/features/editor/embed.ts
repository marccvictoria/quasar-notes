import { createContext } from 'react';
import { nameOf } from '../vault/model';

/**
 * Pictures and PDFs in a note, written the way Obsidian does: `![[name.png|359]]`. The editor
 * keeps the text as it is in the file and only changes the width in it.
 */

export interface Embed {
  /** What names the file: a name, a path or a web address, with any `#page=3`. */
  target: string;
  /** Written as `![[…]]`. Otherwise it is `![label](address)`. */
  wiki: boolean;
  kind: 'picture' | 'pdf';
  /** On a website. Quasar never loads those. */
  web: boolean;
  width: number | null;
  /** The user's own words for it. */
  label: string;
}

const PICTURE = /\.(?:png|jpe?g|gif|webp)$/i;
const size = /^([1-9]\d{0,4})(?:x\d{1,5})?$/;
const WIKI = /^!\[\[([^[\]\r\n]+)\]\]$/;
const INLINE = /^!\[([^[\]\\\r\n]*)\]\((?:<([^<>\\\r\n]+)>|([^\s<>()\\]+))(?:[ \t]+"[^"\\\r\n]*")?\)$/;

/** Nothing for anything else, such as an embedded note, which stays as it is written. */
export function readEmbed(source: string): Embed | null {
  const wiki = WIKI.exec(source)?.[1];
  const inline = wiki ? null : INLINE.exec(source);
  if (!wiki && !inline) return null;
  const [first = '', ...rest] = wiki
    ? wiki.split('|')
    : [inline?.[2] ?? inline?.[3], ...(inline?.[1] ?? '').split('|')];
  const target = first.trim();
  const last = size.exec(rest.at(-1)?.trim() ?? '');
  const shared = {
    target,
    wiki: !!wiki,
    width: last ? Number(last[1]) : null,
    label: (last ? rest.slice(0, -1) : rest).join('|').trim(),
  };
  if (!wiki && /^https?:\/\//i.test(target)) return { ...shared, kind: 'picture', web: true };
  if (/^[a-z][a-z\d+.-]*:/i.test(target) || target.endsWith('\\')) return null;
  const path = target.split('#')[0] ?? '';
  if (PICTURE.test(path)) return { ...shared, kind: 'picture', web: false };
  return wiki && /\.pdf$/i.test(path) ? { ...shared, kind: 'pdf', web: false } : null;
}

/** The same embed with another width, or without one. Everything else in it stays. */
export function withWidth(source: string, width: number | null): string {
  const embed = readEmbed(source);
  if (!embed) return source;
  const change = (text: string, first: boolean) => {
    const parts = text.split('|');
    const has = size.test(parts.at(-1)?.trim() ?? '') && (first || parts.length > 1);
    if (has) parts.pop();
    if (width) parts.push(String(width));
    return parts.join('|');
  };
  if (embed.wiki) return `![[${change(source.slice(3, -2), false)}]]`;
  const end = source.indexOf('](');
  const label = source.slice(2, end);
  // `![100](a.png)` is a size too, but a first size goes behind the label, even an empty one.
  return `![${label || !width ? change(label, true) : `|${width}`}${source.slice(end)}`;
}

/** What to call it. */
export function nameOfEmbed({ target, kind, label }: Embed): string {
  if (label) return label;
  const [path = '', place = ''] = target.split('#');
  let name = nameOf(path);
  try {
    name = decodeURIComponent(name);
  } catch {
    // A name can contain a percent sign.
  }
  if (kind === 'picture') return name;
  const page = /(?:^|&)page=(\d+)/.exec(place)?.[1];
  return name.replace(/\.pdf$/i, '') + (page ? `, page ${page}` : '');
}

export interface EmbedPlace {
  /** The note, because names are looked up from its folder. */
  note: string;
  /** Goes up when files may have changed. */
  revision: number;
  /** Opens a PDF beside the note. */
  open: (target: string) => void;
}
export const EmbedContext = createContext<EmbedPlace>({ note: '', revision: 0, open: () => {} });
