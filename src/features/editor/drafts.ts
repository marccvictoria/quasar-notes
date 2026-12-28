import type { JSONContent } from '@tiptap/core';
import * as ipc from '../../ipc';
import { follow, within } from '../vault/model';
import { documentOf, type NoteText, readNote } from './markdown/read';
import { writeNote } from './markdown/write';

export type Trouble =
  /** Another program changed the file while there were edits here. */
  { kind: 'changed'; theirs: ipc.NoteContent } | { kind: 'gone' } | { kind: 'failed'; error: unknown };

const SAVE_AFTER_MS = 400;

/**
 * An open note: what is on disk, what the editor holds, and what went wrong in between.
 * It lives outside the editor, so closing a tab can't lose an edit that isn't saved yet.
 */
export class Draft {
  path: string;
  trouble: Trouble | null = null;
  /** Goes up with every change, so that an editor can tell whether it shows the latest text. */
  stamp = 0;
  editedAt = 0;
  /** How many views show this note. */
  shown = 0;
  private disk: ipc.NoteContent;
  private original: NoteText;
  private document: JSONContent;
  /** Reads the latest document from the editor that changed it. */
  private latest: (() => JSONContent) | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private saving: Promise<boolean> | null = null;
  private listeners = new Set<() => void>();
  private onSaved: () => void;

  constructor(path: string, disk: ipc.NoteContent, onSaved: () => void) {
    this.path = path;
    this.disk = disk;
    this.original = readNote(disk.body);
    this.document = documentOf(this.original);
    this.onSaved = onSaved;
  }

  /** For `useSyncExternalStore`. */
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private version = 0;
  getVersion = () => this.version;
  private tell() {
    this.version++;
    for (const listener of this.listeners) listener();
  }
  private setTrouble(trouble: Trouble | null) {
    if (this.trouble === trouble) return;
    this.trouble = trouble;
    this.tell();
  }

  doc(): JSONContent {
    if (this.latest) {
      this.document = this.latest();
      this.latest = null;
    }
    return this.document;
  }
  /** The whole file, as it would be saved. */
  text = () => this.disk.head + this.body();
  body = () => (this.editedAt ? writeNote(this.doc(), this.original) : this.disk.body);
  get unsaved() {
    return this.editedAt > 0 && this.body() !== this.disk.body;
  }

  edited(latest: () => JSONContent) {
    this.latest = latest;
    this.stamp++;
    this.editedAt = Date.now();
    // The same note can be open in both panes. The other one has to show this before it is edited,
    // or it would put the old text back.
    if (this.shown > 1) this.tell();
    this.saveSoon();
  }
  private saveSoon() {
    clearTimeout(this.timer);
    if (this.editedAt) this.timer = setTimeout(() => void this.save(), SAVE_AFTER_MS);
  }

  /** Saves what isn't saved yet. Returns false if something is in the way. */
  async save(): Promise<boolean> {
    clearTimeout(this.timer);
    // One at a time. Edits made during a save need another one.
    while (this.saving) await this.saving;
    this.saving = this.write().finally(() => {
      this.saving = null;
    });
    return this.saving;
  }

  private async write(retry = true): Promise<boolean> {
    if (!this.editedAt) return true;
    // The user decides these. Saving over them could lose a version.
    if (this.trouble?.kind === 'changed' || this.trouble?.kind === 'gone') return false;
    const body = this.body();
    if (body === this.disk.body) {
      this.setTrouble(null);
      return true;
    }
    const { head, hash } = this.disk;
    try {
      const saved = await ipc.saveNote(this.path, head + body, hash);
      this.disk = { ...this.disk, body, hash: saved };
      this.setTrouble(null);
      this.onSaved();
      return true;
    } catch (error) {
      if (!['conflict', 'not_found'].includes(ipc.codeOf(error))) {
        this.setTrouble({ kind: 'failed', error });
        return false;
      }
      try {
        this.take(await ipc.readNote(this.path));
      } catch (unread) {
        this.setTrouble(ipc.codeOf(unread) === 'not_found' ? { kind: 'gone' } : { kind: 'failed', error: unread });
      }
      // Only the properties changed, such as the stage. Then the text can still be saved.
      return retry && !this.trouble ? this.write(false) : false;
    }
  }

  /**
   * Compares with the file after something may have changed it.
   * Throws if the file can't be read and nothing here would be lost by saying so.
   */
  async look(): Promise<void> {
    for (;;) {
      while (this.saving) await this.saving;
      const { disk, path } = this;
      let found: ipc.NoteContent | null = null;
      let problem: unknown;
      try {
        found = await ipc.readNote(path);
      } catch (error) {
        problem = error;
      }
      // What was read may be older than a save or a rename that finished meanwhile.
      if (this.saving || this.disk !== disk || this.path !== path) continue;
      if (found) this.take(found);
      else if (ipc.codeOf(problem) === 'not_found') this.setTrouble({ kind: 'gone' });
      else if (this.unsaved) this.setTrouble({ kind: 'failed', error: problem });
      else throw problem;
      return;
    }
  }

  private take(found: ipc.NoteContent) {
    const backlinks = JSON.stringify(found.backlinks) !== JSON.stringify(this.disk.backlinks);
    const old = this.disk;
    if (found.hash === old.hash) {
      this.disk = found;
      if (this.trouble?.kind === 'gone' || this.trouble?.kind === 'changed') {
        this.setTrouble(null);
        this.saveSoon();
      } else if (backlinks) this.tell();
      return;
    }
    const body = this.body();
    if (found.body === old.body || found.body === body) {
      this.disk = found;
      if (this.trouble?.kind !== 'failed') this.trouble = null;
      this.saveSoon();
      this.tell();
    } else if (body === old.body) this.load(found);
    else this.setTrouble({ kind: 'changed', theirs: found });
  }

  private load(found: ipc.NoteContent) {
    clearTimeout(this.timer);
    this.disk = found;
    this.original = readNote(found.body);
    this.document = documentOf(this.original);
    this.latest = null;
    this.editedAt = 0;
    this.trouble = null;
    this.stamp++;
    this.tell();
  }

  /** Ends a conflict. Returns the path of the user's version if both were kept. */
  async settle(keep: ipc.Keep): Promise<string | null> {
    if (this.trouble?.kind !== 'changed') return null;
    // The user's text goes with the properties as they are now, not with older ones.
    const mine = this.trouble.theirs.head + this.body();
    const copy = await ipc.settleConflict(this.path, mine, keep);
    await this.reload();
    return copy;
  }

  /** Starts over from the file, without keeping anything. */
  async reload() {
    this.load(await ipc.readNote(this.path));
    this.onSaved();
  }

  get backlinks() {
    return this.disk.backlinks;
  }
}

/** Every note that is open or not saved yet. */
export class Drafts {
  private open = new Map<string, Draft>();
  private onSaved: () => void;
  constructor(onSaved: () => void) {
    this.onSaved = onSaved;
  }

  get = (path: string) => this.open.get(path);

  /** Reads a note, or compares it with its file if it is open already. Throws if it can't be read. */
  async load(path: string): Promise<Draft> {
    const known = this.open.get(path);
    if (!known) {
      const content = await ipc.readNote(path);
      // Another tab may have been faster.
      const draft = this.open.get(path) ?? new Draft(path, content, this.onSaved);
      this.open.set(path, draft);
      return draft;
    }
    try {
      await known.look();
      return known;
    } catch (error) {
      this.forget(known);
      throw error;
    }
  }

  /** Keeps a note while a view shows it. Returns what to do when it stops. */
  hold(draft: Draft) {
    draft.shown++;
    return () => {
      draft.shown--;
      void draft.save().then(() => {
        if (!draft.shown && !draft.unsaved) this.forget(draft);
      });
    };
  }
  /** Drops a draft, with any text that isn't saved. */
  forget(draft: Draft) {
    if (this.open.get(draft.path) === draft) this.open.delete(draft.path);
  }

  /** Drops the notes in something that went to the trash, unless they hold text that isn't in the file. */
  leave(path: string) {
    for (const draft of this.open.values()) if (within(draft.path, path) && !draft.unsaved) this.forget(draft);
  }

  /** Writes a note again whose file is gone. Returns its path, which can be a new one. */
  async putBack(draft: Draft): Promise<string> {
    const path = await ipc.putBack(draft.path, draft.text());
    this.follow(draft.path, path);
    await draft.reload();
    return path;
  }

  follow(from: string, to: string) {
    const all = [...this.open.values()];
    this.open.clear();
    for (const draft of all) {
      draft.path = follow(draft.path, from, to);
      this.open.set(draft.path, draft);
    }
  }

  /** Saves everything. Returns the notes that couldn't be saved. */
  async flush(): Promise<Draft[]> {
    const all = [...this.open.values()];
    await Promise.all(all.map(draft => draft.save()));
    return all.filter(draft => draft.unsaved);
  }
}
