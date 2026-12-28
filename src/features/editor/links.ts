import { momentIn } from '../library/model';
import { ATOMIC, parentOf } from '../vault/model';

/** A link's path from one note to another, for names that `[[ ]]` can't hold, or to a file. */
export function relativeLink(from: string, to: string): string {
  const [base, target] = [parentOf(from).split('/').filter(Boolean), to.split('/')];
  let shared = 0;
  while (shared < Math.min(base.length, target.length - 1) && base[shared] === target[shared]) shared++;
  const path = [...base.slice(shared).map(() => '..'), ...target.slice(shared)];
  return path.map(part => encodeURIComponent(part).replace(/[()]/g, c => (c === '(' ? '%28' : '%29'))).join('/');
}

const OTHER_FILE =
  /\.(?:pdf|png|jpe?g|gif|webp|svg|bmp|avif|mp[34]|m4a|og[ga]|opus|wav|flac|webm|mov|mkv|canvas|base|excalidraw)$/i;

/**
 * The note to create for a `[[link]]` that leads nowhere. A link that names a folder gets its
 * note there, since it would find it nowhere else. Nothing if the link means another kind of file.
 */
export function noteFor(target: string, folders: readonly string[]): { folder: string; title: string } | null {
  // In a table, `|` has to be written `\|`.
  const path = (target.split('#')[0] ?? '').replace(/\\$/, '').trim();
  if (OTHER_FILE.test(path)) return null;
  const parts = path
    .replace(/\.md$/i, '')
    .split('/')
    .map(part => part.trim())
    .filter(part => part && part !== '.');
  const title = parts.pop();
  if (!title || parts.includes('..')) return null;
  if (!parts.length) return { folder: ATOMIC, title };
  const named = parts.join('/');
  const matches = (folder: string) => `/${folder}`.toLowerCase().endsWith(`/${named}`.toLowerCase());
  return { folder: folders.find(folder => folder === named) ?? folders.find(matches) ?? named, title };
}

/** The highlighter's color in a link to a passage. */
export const markOf = (href: string): string | null => {
  const digits = /#(?:.*&)?color=([\da-f]{6})(?:&|$)/i.exec(href)?.[1];
  return digits && href.includes('quote=') ? `#${digits.toLowerCase()}` : null;
};

/** What a link leads to, for its icon. Only for files in the Library and videos. */
export function iconOfLink(href: string): string | null {
  if (/^https:\/\/(www\.youtube\.com\/watch\?|youtu\.be\/)/.test(href))
    return momentIn(href) === null ? 'video' : 'moment';
  const extension = /^(?:\.\.\/)*Library\/[^#?]+\.(\w+)(?:#|$)/.exec(href)?.[1]?.toLowerCase() ?? '';
  if (extension === 'pdf') return 'pdf';
  if (/^(png|jpe?g|gif|webp)$/.test(extension)) return 'image';
  return /^(mp3|m4a|og[ga]|opus|wav|flac|webm)$/.test(extension) ? 'recording' : null;
}
