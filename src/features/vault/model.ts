import type { Item, Note, Preferences, VaultView } from '../../ipc';
import { count } from '../../lib/words';

/** Short notes about one idea. Hidden from the sidebar unless the user turns it on. */
export const ATOMIC = 'Atomic';
/** The pictures notes show. Hidden in the same way. */
export const ATTACHMENTS = 'Attachments';
/** The folders the user doesn't want to see. Links and search still reach what is in them. */
export const hiddenFolders = ({ atomic, attachments }: Pick<Preferences, 'atomic' | 'attachments'>) => [
  ...(atomic ? [] : [ATOMIC]),
  ...(attachments ? [] : [ATTACHMENTS]),
];
/** Written in lower case, like other properties. Files may spell them any way. */
export const stages = ['fleeting', 'literature', 'permanent', 'daily'];
/** Fleeting was called Inbox at first. Notes from then keep the word in their file. */
const current = (stage: string) => (stage.toLowerCase() === 'inbox' ? 'fleeting' : stage);
export const stageName = (stage: string) => current(stage).charAt(0).toUpperCase() + current(stage).slice(1);
export const isStage = (stage: string | null | undefined, name: string) =>
  !!stage && current(stage).toLowerCase() === name;

export const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
export const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
export const isHidden = (path: string, hidden: readonly string[]) => hidden.some(folder => within(path, folder));
export const within = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);
export const join = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);
/** A note's file name without `.md`. */
export const stem = (path: string) => nameOf(path).replace(/\.md$/i, '');
export const placeName = (folder: string) => (folder ? nameOf(folder) : 'the top of the vault');

/** Folders end in `/`, as in the saved order, so a folder and a note never share a key. */
export const keyOf = (item: Item) => (item.isFolder ? `${item.path}/` : item.path);
export const itemOf = (key: string): Item =>
  key.endsWith('/') ? { path: key.slice(0, -1), isFolder: true } : { path: key, isFolder: false };
export const orderName = (item: Item) => nameOf(item.path) + (item.isFolder ? '/' : '');

/** Where a path ends up when something moves from `from` to `to`. */
export const follow = (path: string, from: string, to: string) =>
  within(path, from) ? to + path.slice(from.length) : path;

/** Without what is inside a folder that is also among them, because it goes where the folder goes. */
export const topmost = (items: Item[]) =>
  items.filter(item => !items.some(f => f.isFolder && f.path !== item.path && within(item.path, f.path)));
/** A folder can't go into itself, and nothing has to go where it is. */
export const canMove = (item: Item, folder: string) =>
  parentOf(item.path) !== folder && !(item.isFolder && within(folder, item.path));
/** Such as “2 folders and 3 notes”. */
export const describe = (items: Item[]) => {
  const folders = items.filter(item => item.isFolder).length;
  const notes = items.length - folders;
  return [folders && count(folders, 'folder'), notes && count(notes, 'note')].filter(Boolean).join(' and ');
};

/** Where a folder's custom order waits while it's sorted by name. See `order.rs`. */
export const waiting = (folder: string) => `${folder}/`;

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;

/** Rearranged items first, in their order. Anything added since follows by name. */
export function arrange<T>(items: T[], order: string[] | undefined, key: (t: T) => string, name: (t: T) => string) {
  const places = new Map(order?.map((k, i) => [k, i]));
  const place = (t: T) => places.get(key(t)) ?? Number.POSITIVE_INFINITY;
  return items.sort((a, b) => {
    const [x, y] = [place(a), place(b)];
    if (x !== y) return x - y;
    return byName(name(a), name(b));
  });
}

export interface Vault extends VaultView {
  note: (path: string) => Note | undefined;
  /** Direct children, in the order the sidebar shows them. */
  notesIn: (folder: string) => Note[];
  foldersIn: (folder: string) => string[];
  /** Paths of the pictures right in a folder. Only Attachments and what is in it have any. */
  picturesIn: (folder: string) => string[];
  /** Goes up with every refresh, so open notes know when to look again. */
  revision: number;
}

const NONE: never[] = [];

function groupBy<T>(items: T[], key: (t: T) => string) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group) group.push(item);
    else groups.set(key(item), [item]);
  }
  return groups;
}

export function readVault(view: VaultView, revision: number): Vault {
  const notes = new Map(view.notes.map(note => [note.path, note]));
  const inFolder = groupBy(view.notes, note => parentOf(note.path));
  const children = groupBy(view.folders, parentOf);
  const pictures = groupBy(view.pictures, parentOf);
  for (const [folder, list] of inFolder)
    arrange(
      list,
      view.order[folder],
      n => nameOf(n.path),
      n => n.title,
    );
  for (const [folder, list] of children) arrange(list, view.order[folder], f => `${nameOf(f)}/`, nameOf);
  return {
    ...view,
    revision,
    note: path => notes.get(path),
    notesIn: folder => inFolder.get(folder) ?? NONE,
    foldersIn: folder => children.get(folder) ?? NONE,
    picturesIn: folder => pictures.get(folder) ?? NONE,
  };
}

/** Why a folder can't have this name. Notes keep such titles inside the file instead. */
export const folderProblem = (name: string) =>
  name.startsWith('.')
    ? 'A name starting with a dot would hide the folder.'
    : /[/\\:*?"<>|]/.test(name)
      ? 'Folder names can’t contain / \\ : * ? " < > |'
      : '';
