import type { LibraryItem } from '../../ipc';
import { nameOf, type Vault } from '../vault/model';

export type Details = Omit<LibraryItem, 'id' | 'file' | 'missing' | 'added'>;
export type Kind = LibraryItem['kind'];
export type Tint = LibraryItem['tint'];

export const kinds: Record<Kind, { one: string; many: string }> = {
  video: { one: 'Video', many: 'Videos' },
  book: { one: 'Book', many: 'Books' },
  article: { one: 'Article', many: 'Articles' },
  pdf: { one: 'PDF', many: 'PDFs' },
  recording: { one: 'Recording', many: 'Recordings' },
  image: { one: 'Image', many: 'Images' },
};
export const kindOrder = Object.keys(kinds) as Kind[];
export const tints: Tint[] = ['none', 'amber', 'coral', 'rose', 'violet', 'blue', 'green'];
export const UNSORTED = 'Unsorted';
export const nameOfItem = (item: { title: string }) => item.title.trim() || 'Untitled';

export const blank = (kind: Kind, title: string): Details => ({
  kind,
  title,
  by: '',
  topic: null,
  note: '',
  url: null,
  seconds: null,
  peaks: null,
  tint: 'none',
  pinned: false,
});
export const detailsOf = ({ id: _, file: __, missing: ___, added: ____, ...details }: LibraryItem): Details => details;

export function youtubeId(url: string | null): string | null {
  if (!url || !URL.canParse(url)) return null;
  const { hostname, pathname, searchParams } = new URL(url);
  const host = hostname.replace(/^(www|m|music)\./, '');
  const id =
    host === 'youtu.be'
      ? pathname.slice(1)
      : host === 'youtube.com'
        ? (searchParams.get('v') ?? pathname.match(/^\/(?:shorts|live|embed)\/([^/]+)/)?.[1])
        : null;
  return id && /^[\w-]{11}$/.test(id) ? id : null;
}

/** The moment a link to a video leads to, in seconds: `t=134`, `t=134s` or `t=2m14s`. */
export function momentIn(url: string): number | null {
  if (!URL.canParse(url)) return null;
  const { searchParams } = new URL(url);
  const text = searchParams.get('t') ?? searchParams.get('start') ?? '';
  const [, h, m, s] = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(text) ?? [];
  if (!text || (!h && !m && !s)) return null;
  const seconds = Number(h ?? 0) * 3600 + Number(m ?? 0) * 60 + Number(s ?? 0);
  return seconds < 1e7 ? seconds : null;
}

/** Accepts full links and bare ones such as example.com/page. Only http and https get through. */
export function readLink(text: string): string | null {
  const typed = text.trim();
  if (!typed || /\s/.test(typed)) return null;
  const bare = /^[\w-]+(\.[\w-]+)*\.[a-z]{2,}([/?#]|$)/i.test(typed);
  const full = /^https?:\/\//i.test(typed) ? typed : bare ? `https://${typed}` : null;
  return full && URL.canParse(full) ? new URL(full).href : null;
}

/** Works out what was pasted or typed. Anything that isn't a link is taken for a book's title. */
export function fromText(text: string): Details {
  const url = readLink(text);
  if (!url) return blank('book', text.trim());
  if (youtubeId(url)) return { ...blank('video', 'YouTube video'), by: 'YouTube', url };
  const { hostname, pathname } = new URL(url);
  const by = hostname.replace(/^www\./, '');
  let last = pathname.split('/').filter(Boolean).pop() ?? '';
  try {
    last = decodeURIComponent(last);
  } catch {
    // Some sites use a percent sign as it is.
  }
  const words = last
    .replace(/\.\w{2,5}$/, '')
    .replace(/[-_+]+/g, ' ')
    .trim();
  const title = words ? words.charAt(0).toUpperCase() + words.slice(1) : by;
  return { ...blank(/\.pdf$/i.test(pathname) ? 'pdf' : 'article', title), by, url };
}

/** How an item opens: beside the notes, in the browser, as sound, or not at all. */
export function opensIn(item: LibraryItem): 'pane' | 'browser' | 'sound' | null {
  if (item.file) {
    if (item.missing) return null;
    return item.kind === 'recording' ? 'sound' : 'pane';
  }
  if (item.kind === 'video' && youtubeId(item.url)) return 'pane';
  return item.url ? 'browser' : null;
}

/** Topics already in use. */
export const usedTopics = (items: LibraryItem[]) => [...new Set(items.flatMap(item => item.topic ?? []))];
/** Topics to choose from: the ones in use, and the folders at the top of the vault. */
export function topicsFor(items: LibraryItem[], vault: Vault) {
  const own = vault
    .foldersIn('')
    .map(nameOf)
    .filter(name => !['Inbox', 'Atomic', 'Attachments', 'Library', 'Practice tests'].includes(name));
  return [...new Set([...usedTopics(items), ...own])];
}

export function added(at: number, now = new Date()) {
  const start = (date: Date) => new Date(date).setHours(0, 0, 0, 0);
  const days = Math.round((start(now) - start(new Date(at))) / 864e5);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days} days ago`;
  const then = new Date(at);
  return then.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    ...(then.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

/** "0:16", "12:05", "1:02:40". */
export function clock(seconds: number) {
  const [h, m, s] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, Math.floor(seconds % 60)];
  const two = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/** The loudest moment in each of a number of equal parts, as a share of the loudest of all. */
export function toPeaks(levels: ArrayLike<number>, count = 56) {
  const out = Array.from({ length: count }, (_, i) => {
    const from = Math.floor((i * levels.length) / count);
    const to = Math.max(from + 1, Math.floor(((i + 1) * levels.length) / count));
    let top = 0;
    for (let j = from; j < to; j++) top = Math.max(top, Math.abs(levels[j] ?? 0));
    return top;
  });
  const most = Math.max(...out, 0.01);
  return out.map(v => Math.round((v / most) * 100) / 100);
}
