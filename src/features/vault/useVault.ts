import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as ipc from '../../ipc';
import { count, explain, inSentence, when } from '../../lib/words';
import type { Notice } from '../../ui/Toast';
import { type Draft, Drafts } from '../editor/drafts';
import {
  canMove,
  describe,
  folderProblem,
  isStage,
  join,
  nameOf,
  orderName,
  parentOf,
  placeName,
  readVault,
  stageName,
  stem,
  topmost,
  waiting,
} from './model';

type Undo = () => Promise<void>;

/** Saving a note changes titles, links and dates elsewhere. They can wait for a pause in typing. */
const REFRESH_AFTER_MS = 1200;

/** Tells the rest of the window that a note or folder has a new path. */
export type OnMoved = (from: string, to: string) => void;

const aboutLinks = ({ updated, failed }: ipc.MoveResult) =>
  (updated ? `, and updated links in ${count(updated, 'note')}` : '') +
  (failed.length ? `. ${count(failed.length, 'note')} still ${failed.length === 1 ? 'has' : 'have'} the old link` : '');

/**
 * The open vault and everything the user can do to it. The files are the truth: each action
 * asks Rust to change them, then reads the vault again.
 */
export function useVault(first: ipc.VaultView, onPathChanged: OnMoved) {
  const [state, setState] = useState({ view: first, revision: 0 });
  const [notice, setNotice] = useState<Notice | null>(null);
  const vault = useMemo(() => readVault(state.view, state.revision), [state]);
  const latest = useRef(vault);
  const nextKey = useRef(0);
  const line = useRef(Promise.resolve());
  const afterSave = useRef(() => {});
  const [drafts] = useState(() => new Drafts(() => afterSave.current()));
  const onMoved = useCallback(
    (from: string, to: string) => {
      drafts.follow(from, to);
      onPathChanged(from, to);
    },
    [drafts, onPathChanged],
  );

  const say = useCallback((text: string, undo?: Undo) => {
    nextKey.current += 1;
    setNotice(undo ? { key: nextKey.current, text, undo } : { key: nextKey.current, text });
  }, []);

  const refresh = useCallback(async () => {
    const view = await ipc.vault();
    latest.current = readVault(view, latest.current.revision + 1);
    setState({ view, revision: latest.current.revision });
  }, []);

  /** One thing at a time, so an undo can't overtake the action it undoes. */
  const inTurn = useCallback(
    <T>(work: () => Promise<T>): Promise<T> => {
      const turn = line.current.then(async () => {
        try {
          // Renaming reads and changes files, so they have to be up to date.
          await drafts.flush();
          return await work();
        } finally {
          await refresh();
        }
      });
      line.current = turn.then(
        () => {},
        () => {},
      );
      return turn;
    },
    [drafts, refresh],
  );
  /** For actions without a place of their own to show a problem. */
  const act = useCallback(
    <T>(work: () => Promise<T>): Promise<T | undefined> =>
      inTurn(work).catch(error => {
        say(explain(error));
        return undefined;
      }),
    [inTurn, say],
  );

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    afterSave.current = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void act(async () => {}), REFRESH_AFTER_MS);
    };
    return () => {
      clearTimeout(timer);
      afterSave.current = () => {};
    };
  }, [act]);
  useEffect(() => ipc.onVaultChanged(() => void act(async () => {})), [act]);

  const actions = useMemo(() => {
    const move = async (item: ipc.Item, to: string) => {
      const result = item.isFolder ? await ipc.renameFolder(item.path, to) : await ipc.renameNote(item.path, to);
      onMoved(item.path, result.to);
      return result;
    };
    /** Moves something and returns its new place, with a way back that also restores the order. */
    const moveInto = async (item: ipc.Item, folder: string) => {
      const from = parentOf(item.path);
      const orders = [from, folder].map(f => [f, latest.current.order[f] ?? []] as const);
      const result = item.isFolder
        ? await ipc.renameFolder(item.path, join(folder, nameOf(item.path)))
        : await ipc.moveNote(item.path, folder);
      onMoved(item.path, result.to);
      const undo = async () => {
        await move({ ...item, path: result.to }, item.path);
        for (const [f, names] of orders) await ipc.setOrder(f, names);
      };
      return { result, undo };
    };
    const explainMove = (item: ipc.Item, folder: string, error: unknown) =>
      item.isFolder && ipc.codeOf(error) === 'already_exists'
        ? `${folder ? nameOf(folder) : 'The top of the vault'} already has a folder called “${nameOf(item.path)}”`
        : explain(error);
    /** Moves as many as it can. `problem` is about the last one that couldn't. */
    const moveAll = async (items: ipc.Item[], folder: string) => {
      const moved: (ipc.Item & { to: string })[] = [];
      const undos: Undo[] = [];
      let problem = '';
      for (const item of items)
        try {
          const { result, undo } = await moveInto(item, folder);
          moved.push({ ...item, to: result.to });
          undos.unshift(undo);
        } catch (error) {
          problem = explainMove(item, folder, error);
        }
      const undo = async () => {
        for (const back of undos) await back();
      };
      return { moved, undo, problem };
    };
    /** Folders come first, then notes: the same list the sidebar shows. */
    const namesIn = (folder: string) => [
      ...latest.current.foldersIn(folder).map(f => `${nameOf(f)}/`),
      ...latest.current.notesIn(folder).map(n => nameOf(n.path)),
    ];

    return {
      /** Saves open notes and reads the vault again. */
      sync: () => act(async () => {}),
      /** Returns the new note's path. Nothing if it couldn't be created. */
      create: (folder: string, title = 'Untitled') => act(() => ipc.createNote(folder, title)),
      createTest: (folder: string) => act(() => ipc.createNote(folder, 'Untitled test', true)),
      /** For notes made by name, such as from search. */
      createByName: (title: string) => act(() => ipc.createNote('', title)),
      createFolder: (parent: string, name = 'New folder') => act(() => ipc.createFolder(parent, name)),

      /** Returns the new path, or why it can't have this name. */
      rename: async (item: ipc.Item, name: string): Promise<{ path: string; problem: string }> => {
        let path = item.path;
        const refuse = (problem: string) => ({ path, problem });
        const title = name.split(/\s+/).filter(Boolean).join(' ');
        const old = item.isFolder ? nameOf(item.path) : latest.current.note(item.path)?.title;
        if (!title || title === old || old === undefined) return refuse('');
        const parent = parentOf(item.path);
        if (item.isFolder) {
          const problem = folderProblem(title);
          if (problem) return refuse(problem);
        }
        try {
          await inTurn(async () => {
            if (item.isFolder) {
              const { to } = await move(item, join(parent, title));
              path = to;
              say('Folder renamed', () => move({ ...item, path: to }, item.path).then(() => {}));
            } else {
              const result = await ipc.retitleNote(item.path, title);
              path = result.to;
              onMoved(item.path, result.to);
              say(`Renamed${aboutLinks(result)}`, async () => {
                const back = await ipc.retitleNote(result.to, old);
                // The file's name can differ from the title.
                if (back.to !== item.path) await ipc.renameNote(back.to, item.path);
                onMoved(result.to, item.path);
              });
            }
          });
          return { path, problem: '' };
        } catch (error) {
          if (ipc.codeOf(error) !== 'already_exists') return refuse(explain(error));
          return refuse(
            item.isFolder
              ? `There’s already a folder called “${title}” here.`
              : `${parent ? nameOf(parent) : 'This vault'} already has a note called “${title}”.`,
          );
        }
      },

      /** `null` takes the stage away. */
      setStage: (paths: string[], stage: string | null) => {
        const going = paths
          .map(path => ({ path, old: latest.current.note(path)?.stage ?? null }))
          .filter(({ old }) => (stage === null ? old !== null : !isStage(old, stage)));
        if (!going.length) return Promise.resolve();
        return act(async () => {
          const done: typeof going = [];
          let problem = '';
          for (const note of going)
            try {
              await ipc.setStage(note.path, stage);
              done.push(note);
            } catch (error) {
              problem = explain(error);
            }
          if (!done.length) return say(problem);
          const what = stage === null ? 'Stage removed' : `Stage changed to ${stageName(stage)}`;
          const text = paths.length > 1 ? `${what} for ${count(done.length, 'note')}` : what;
          say(problem ? `${text}. ${problem}` : text, async () => {
            for (const { path, old } of done) await ipc.setStage(path, old);
          });
        });
      },

      /** Moves things into a folder. Those that can't go stay, and the message says why. */
      move: (items: ipc.Item[], folder: string, hidden = false) => {
        const going = topmost(items).filter(item => canMove(item, folder));
        const [only, ...more] = going;
        if (!only) return Promise.resolve();
        if (more.length)
          return act(async () => {
            const { moved, undo, problem } = await moveAll(going, folder);
            const hint = hidden ? '. That folder is hidden, but links and search still find the notes' : '';
            if (!moved.length) return say(problem);
            const text = `${describe(moved)} moved to ${placeName(folder)}${hint}`;
            say(problem ? `${text}. ${problem}` : text, undo);
          });
        return inTurn(async () => {
          const { result, undo } = await moveInto(only, folder);
          const where = placeName(folder);
          const numbered = nameOf(result.to) !== nameOf(only.path);
          const text = numbered
            ? `Moved to ${where} as “${stem(result.to)}”, because the name was taken`
            : hidden
              ? `Moved to ${where}. That folder is hidden, but links and search still find the note`
              : `Moved to ${where}`;
          say(text, undo);
        }).catch(error => say(explainMove(only, folder, error)));
      },

      /** Puts things before or after a neighbor, moving them there first if needed. */
      place: (items: ipc.Item[], folder: string, beside: string, after: boolean) => {
        const going = topmost(items);
        return act(async () => {
          const names = namesIn(folder);
          const { moved, undo, problem } = await moveAll(
            going.filter(item => parentOf(item.path) !== folder),
            folder,
          );
          const placed = [
            ...going.filter(item => parentOf(item.path) === folder),
            ...moved.map(item => ({ ...item, path: item.to })),
          ].map(orderName);
          const next = names.filter(name => !placed.includes(name));
          next.splice(next.indexOf(beside) + Number(after), 0, ...placed);
          if (placed.length) await ipc.setOrder(folder, next);
          // A row that only changed places shows what happened by itself.
          const text = `${moved.length > 1 ? `${describe(moved)} moved` : 'Moved'} to ${placeName(folder)}`;
          if (moved.length) say(problem ? `${text}. ${problem}` : text, undo);
          else if (problem) say(problem);
          else setNotice(null);
        });
      },

      /** Sorts a folder by name, or the way the user arranged it. */
      sort: (folder: string, custom: boolean) => {
        const { order } = latest.current;
        const [now, before] = [order[folder] ?? [], order[waiting(folder)] ?? []];
        if (custom === now.length > 0) return Promise.resolve();
        return act(async () => {
          // Without an earlier order, what is there now is where the user starts.
          await ipc.setOrder(folder, custom ? (before.length ? before : namesIn(folder)) : []);
          if (!custom) await ipc.setOrder(waiting(folder), now);
          say(custom ? 'Custom order. Drag notes and folders to arrange them' : 'Sorted by name', async () => {
            await ipc.setOrder(folder, now);
            await ipc.setOrder(waiting(folder), before);
          });
        });
      },

      /** `onBack` runs after an undo. Returns what went to the trash. */
      remove: (items: ipc.Item[], onBack?: () => void): Promise<ipc.Item[] | undefined> => {
        const going = topmost(items);
        const [only] = going;
        if (!only) return Promise.resolve([]);
        const title = only.isFolder ? nameOf(only.path) : (latest.current.note(only.path)?.title ?? stem(only.path));
        return act(async () => {
          const gone: ipc.TrashItem[] = [];
          const removed: ipc.Item[] = [];
          let problem = '';
          for (const item of going)
            try {
              gone.push(await ipc.trash(item));
              removed.push(item);
              drafts.leave(item.path);
            } catch (error) {
              problem = explain(error);
            }
          if (!removed.length) {
            say(problem);
            return removed;
          }
          const inside = gone.reduce((sum, { notes }, i) => sum + (removed[i]?.isFolder ? notes : 0), 0);
          const what =
            going.length > 1
              ? describe(removed) + (inside ? `, with ${count(inside, 'note')} inside,` : '')
              : `“${title}”${inside ? ` and ${count(inside, 'note')}` : ''}`;
          const text = `${what} moved to Trash`;
          say(problem ? `${text}. ${problem}` : text, async () => {
            for (const { id } of gone.toReversed()) await ipc.restore(id);
            onBack?.();
          });
          return removed;
        });
      },
      /** Gives a highlight in a PDF another color, in every note that links to it. */
      colorPassage: (id: string, page: number, quote: string, color: string) =>
        act(() => ipc.colorPassage(id, page, quote, color)),
      /** Moves things from the Library to the trash, with their files. */
      removeResources: (items: { id: string; title: string }[]) =>
        act(async () => {
          const gone: string[] = [];
          let problem = '';
          for (const { id } of items)
            try {
              gone.push(await ipc.removeFromLibrary(id));
            } catch (error) {
              problem = explain(error);
            }
          if (!gone.length) return say(problem);
          const what = items.length > 1 ? count(gone.length, 'item') : `“${items[0]?.title || 'Untitled'}”`;
          const text = `${what} moved to Trash`;
          say(problem ? `${text}. ${problem}` : text, async () => {
            for (const id of gone) await ipc.restore(id);
          });
        }),
      restore: (gone: ipc.TrashItem) =>
        act(async () => {
          if (gone.library) {
            await ipc.restore(gone.id);
            return say(`“${gone.library.title || 'Untitled'}” is back in the Library`);
          }
          const back = await ipc.restore(gone.id);
          say(`“${back.isFolder ? nameOf(back.path) : stem(back.path)}” restored`, async () => {
            await ipc.trash(back);
          });
        }),
      emptyTrash: () =>
        act(async () => {
          await ipc.emptyTrash();
          say('Trash emptied');
        }),
      /** Imports what the user picked. Fails if it can't, so that the dialog can say why. */
      importNotes: (folder: string | null, clash: ipc.ClashChoice, library: boolean) =>
        inTurn(async () => {
          const done = await ipc.importNotes(folder, clash, library);
          const { notes, files } = done;
          if (!notes && !files) return say('Nothing was imported, because all of it is here already');
          const what = [notes && count(notes, 'note'), files && count(files, 'file')].filter(Boolean).join(' and ');
          say(`${what} imported into ${placeName(done.folder)}`, async () => {
            await ipc.undoImport();
            if (folder === null) drafts.leave(done.folder);
            say('Import undone. What it added is in Trash.');
          });
        }),
      /** Goes back to a backup of the review history. `reload` is for what isn't read with the vault. */
      restoreBackup: (backup: ipc.SnapshotInfo, reload: () => Promise<void>) =>
        inTurn(async () => {
          const now = await ipc.restoreBackup(backup.name);
          await reload();
          say(`Review history restored from ${inSentence(when(backup.at))}`, async () => {
            await ipc.restoreBackup(now);
            await reload();
            say('Your review history is back as it was');
          });
        }),
      /** Saves open notes, then exports. Returns nothing if the user doesn't choose a place. */
      exportVault: (files: boolean, history: boolean) => inTurn(() => ipc.exportVault(files, history)),
      /** Writes a note again whose file is gone. */
      putBack: (draft: Draft) =>
        act(async () => {
          const old = draft.path;
          const path = await drafts.putBack(draft);
          onPathChanged(old, path);
          say(path === old ? 'Saved again' : `Saved again as “${stem(path)}”`);
        }),
      reveal: (path: string) => ipc.reveal(path).catch(error => say(explain(error))),
    };
  }, [act, drafts, inTurn, onMoved, onPathChanged, say]);

  const undo = useCallback(() => {
    const back = notice?.undo;
    setNotice(null);
    if (back) void act(back);
  }, [act, notice]);
  const dismiss = useCallback(() => setNotice(null), []);
  return { vault, drafts, notice, say, undo, dismiss, ...actions };
}

export type VaultStore = ReturnType<typeof useVault>;
