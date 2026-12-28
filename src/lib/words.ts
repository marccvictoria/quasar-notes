import { codeOf } from '../ipc';

/** "a", "a and b", "a, b and c". */
export const inWords = (parts: string[]) =>
  parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts.join('');
export const count = (n: number, word: string) => `${n.toLocaleString('en')} ${word}${n === 1 ? '' : 's'}`;

/** What went wrong, for someone who doesn't know how Quasar works inside. */
export function explain(error: unknown): string {
  switch (codeOf(error)) {
    case 'not_found':
      return 'That isn’t there any more. It may have been moved or deleted outside Quasar.';
    case 'already_exists':
      return 'There’s already something with that name.';
    case 'invalid_name':
      return 'Names can’t start with a dot or contain / \\ : * ? " < > |';
    case 'no_permission':
      return 'You don’t have permission to change files there.';
    case 'disk_full':
      return 'The disk is full. Free some space and try again.';
    case 'conflict':
      return 'Another program changed that note at the same moment. Try again.';
    case 'unsafe_edit':
      return 'The properties at the top of that note can’t be changed safely, so Quasar left it alone.';
    case 'not_text':
      return 'That file isn’t plain text, so Quasar can’t change it.';
    case 'outside_vault':
      return 'That leads outside the vault, so Quasar left it alone.';
    case 'unsupported_file':
      return 'That file isn’t what its name says, so Quasar can’t use it.';
    case 'too_large':
      return 'That file is too large.';
    case 'bad_archive':
      return 'That zip is damaged, or packed in a way Quasar can’t read. Nothing was imported.';
    case 'locked_archive':
      return 'That zip needs a password. Unzip it yourself and import the folder.';
    case 'archive_too_large':
      return 'Unpacked, that zip is larger than 4 GB, which is the most Quasar takes from one zip. Nothing was imported. If you trust it, unzip it yourself and import the folder.';
    case 'too_many':
      return 'There are more than 50,000 files in there, or folders more than 32 levels deep. Choose a smaller part of it.';
    case 'nothing_to_import':
      return 'There are no Markdown notes in there, and no PDFs, pictures or recordings either.';
    case 'own_vault':
      return 'That folder is part of this vault, or has the vault inside it. Choose another one.';
    case 'kept_folder':
      return 'Quasar puts new notes in Atomic and pictures in Attachments, so those two folders can’t be moved, renamed or deleted. What’s in them can.';
    case 'no_file_manager':
      return 'No file manager answered.';
    default:
      return 'That didn’t work. If it keeps happening, close Quasar and open it again.';
  }
}

/** "640 KB", "7 MB", "1.4 GB". */
export function fileSize(bytes: number): string {
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1000;
  let at = 0;
  while (value >= 999.5 && at < units.length - 1) {
    value /= 1000;
    at += 1;
  }
  const shown = at > 1 ? Math.round(value * 10) / 10 : Math.max(1, Math.round(value));
  return `${shown.toLocaleString('en')} ${units[at]}`;
}

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

/** "Just now", "Today, 09:12", "Yesterday, 18:20", "17 December, 21:05", "17 December 2025". */
export function when(ms: number, now = new Date()): string {
  const then = new Date(ms);
  if (Math.abs(now.getTime() - ms) < 60_000) return 'Just now';
  const time = then.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  if (sameDay(then, now)) return `Today, ${time}`;
  if (sameDay(then, new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return `Yesterday, ${time}`;
  const day = then.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
  return then.getFullYear() === now.getFullYear() ? `${day}, ${time}` : `${day} ${then.getFullYear()}`;
}

/** How long until a card returns. 0 days is later today. */
export function wait(days: number): string {
  const about = (n: number, word: string) => count(Math.round(n * 10) / 10, word);
  if (days < 1) return 'Today';
  if (days < 30) return count(days, 'day');
  return days < 365 ? about(days / 30.4, 'month') : about(days / 365, 'year');
}

/** Puts a date in the middle of a sentence. Months keep their capital. */
export const inSentence = (date: string) => date.replace(/^(Just|Today|Yesterday)/, word => word.toLowerCase());

/** Shortens the home folder to `~`. Windows writes paths with `\`. */
export const shortPath = (path: string, home: string | null) =>
  home && path.startsWith(home) && /^([/\\]|$)/.test(path.slice(home.length)) ? `~${path.slice(home.length)}` : path;
/** A path outside the vault, the way its system writes it. */
export function inFolder(folder: string, name: string) {
  if (/[/\\]$/.test(folder)) return folder + name;
  return `${folder}${/^([a-z]:|~)?\\/i.test(folder) ? '\\' : '/'}${name}`;
}
