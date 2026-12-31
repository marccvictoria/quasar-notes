import type { Editor, JSONContent } from '@tiptap/core';
import type { Transaction } from '@tiptap/pm/state';
import * as ipc from '../../ipc';
import { explain } from '../../lib/words';

// Pictures and PDFs that are pasted, dropped or picked while writing.

const two = (n: number) => String(n).padStart(2, '0');
/** `Pasted image 20300102030406`, as Obsidian names them. */
export const pastedName = (now = new Date()) =>
  `Pasted image ${now.getFullYear()}${[now.getMonth() + 1, now.getDate(), now.getHours(), now.getMinutes(), now.getSeconds()].map(two).join('')}`;

/** The files in what was pasted. Text wins, because some programs add a picture of it. */
export function pastedFiles(data: DataTransfer | null): File[] {
  const files = [...(data?.files ?? [])];
  const text = data?.getData('text/plain').trim() ?? '';
  // Copying a file also copies where it is.
  return !text || /^(?:file:\/\/|\/)/.test(text) ? files : [];
}

/**
 * The web view of some Linux systems, such as Ubuntu 24.04, leaves a copied picture out of the paste.
 * It gives the picture when asked, but only during the paste. `null` if there is nothing to ask for.
 */
export function missingPicture(data: DataTransfer | null): Promise<File[]> | null {
  if (!data || !/Linux/.test(navigator.userAgent) || !navigator.clipboard?.read) return null;
  if (data.files.length || data.getData('text/plain').trim()) return null;
  // Browsers copy a picture together with the HTML that shows it.
  const html = data.getData('text/html');
  if (html ? !/<img\b/i.test(html) : data.types.length) return null;
  return readPicture().catch(() => []);
}

async function readPicture(): Promise<File[]> {
  for (const item of await navigator.clipboard.read()) {
    const type = item.types.find(type => type.startsWith('image/'));
    if (type) return [new File([await item.getType(type)], '', { type })];
  }
  return [];
}

/** A picture that was copied has no name of its own, only the one its program gives all of them. */
const nameOfFile = (file: File, pasted: boolean) =>
  !file.name || (pasted && /^image\.\w+$/i.test(file.name))
    ? `${pastedName()}.${file.type.split('/')[1] ?? ''}`
    : file.name;

const plain = (names: string[]) => names.map(name => `“${name}”`).join(', ');
export const aboutRefused = ({ unsupported, tooLarge }: Pick<ipc.AttachedFiles, 'unsupported' | 'tooLarge'>) =>
  [
    unsupported.length &&
      `${plain(unsupported)} ${unsupported.length === 1 ? 'isn’t' : 'aren’t'} added. Notes take PNG, JPEG, GIF and WebP pictures, and PDFs.`,
    tooLarge.length && `${plain(tooLarge)} ${tooLarge.length === 1 ? 'is' : 'are'} larger than 512 MB.`,
  ]
    .filter(Boolean)
    .join(' ');

/** Copies files into the vault one by one. */
export async function takeIn(note: string, files: File[], pasted: boolean): Promise<ipc.AttachedFiles> {
  const done: ipc.AttachedFiles = { added: [], unsupported: [], tooLarge: [] };
  for (const file of files) {
    const name = nameOfFile(file, pasted);
    try {
      if (file.size > ipc.LARGEST_FILE) done.tooLarge.push(name);
      else done.added.push(await ipc.attach(note, name, await file.arrayBuffer()));
    } catch (error) {
      const code = ipc.codeOf(error);
      if (code === 'unsupported_file') done.unsupported.push(name);
      else if (code === 'too_large') done.tooLarge.push(name);
      else throw error;
    }
  }
  return done;
}

/** Waits for the files, then names them in the note where `at` is by then. */
export async function putIn(
  editor: Editor,
  at: number,
  coming: Promise<ipc.AttachedFiles>,
  say: (text: string) => void,
): Promise<boolean> {
  let pos = at;
  const follow = ({ transaction }: { transaction: Transaction }) => {
    pos = transaction.mapping.map(pos);
  };
  editor.on('transaction', follow);
  try {
    const done = await coming;
    const refused = aboutRefused(done);
    if (refused) say(refused);
    if (!done.added.length || editor.isDestroyed) return false;
    const { doc } = editor.state;
    const $pos = doc.resolve(Math.min(pos, doc.content.size));
    const sources = done.added.map(({ target }) => `![[${target}]]`);
    if ($pos.parent.type.spec.code)
      return editor.commands.insertContentAt(pos, { type: 'text', text: sources.join('\n') });
    const content = sources.flatMap((source, i): JSONContent[] => [
      ...(i ? [{ type: 'text', text: ' ' }] : []),
      { type: 'embed', attrs: { source } },
    ]);
    return editor.commands.insertContentAt(pos, $pos.parent.inlineContent ? content : { type: 'paragraph', content });
  } catch (error) {
    say(explain(error));
    return false;
  } finally {
    editor.off('transaction', follow);
  }
}
