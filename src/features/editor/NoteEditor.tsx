import type { Editor } from '@tiptap/core';
import { Placeholder } from '@tiptap/extensions';
import type { Mark } from '@tiptap/pm/model';
import { EditorState, Selection } from '@tiptap/pm/state';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { AnimatePresence } from 'motion/react';
import {
  type Ref,
  use,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { actionFor, isPlain, pressed, ShortcutContext } from '../../app/shortcuts';
import * as ipc from '../../ipc';
import { Menu, type MenuEntry } from '../../ui/Menu';
import { momentIn, nameOfItem, opensIn, youtubeId } from '../library/model';
import { DeskContext } from '../library/passage';
import { ATOMIC, nameOf, stem } from '../vault/model';
import type { VaultStore } from '../vault/useVault';
import { missingPicture, pastedFiles, putIn, takeIn } from './attach';
import { blocksWithViews, openSelected } from './blocks';
import { linkSelection, readPasted, writeCopied } from './clipboard';
import { CodeColors } from './code';
import type { Draft } from './drafts';
import { EmbedContext, type EmbedPlace } from './embed';
import { Enclosed } from './enclosed';
import { focusAt, startOnceOpen, takesStart } from './focus';
import { HeadingSigns } from './heading';
import { choicesFor, findTrigger, InsertMenu, type Trigger } from './InsertMenu';
import { noteFor, relativeLink } from './links';
import { Marked } from './marked';
import { insertMoment, insertPassage } from './passage';
import { isWebAddress, marks, starterOptions, Typing } from './schema';
import { TABLE_MENU, type TableMenuEvent, tableActions } from './table';

const placeholder = Placeholder.configure({
  includeChildren: true,
  showOnlyCurrent: false,
  placeholder: ({ node }) => {
    if (node.type.name === 'heading') return 'Heading';
    // Empty paragraphs say nothing. Callouts have their own words in the stylesheet.
    return node.type.name === 'codeBlock' ? 'Code' : '';
  },
});

export const extensions = [
  StarterKit.configure({ ...starterOptions, trailingNode: { node: 'paragraph' } }),
  ...marks,
  ...blocksWithViews,
  placeholder,
  Typing,
  Enclosed,
  HeadingSigns,
  Marked,
  CodeColors,
];

const isLink = (mark: Mark) => mark.type.name === 'noteLink' || mark.type.name === 'webLink';
const plainName = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();

export interface EditorHandle {
  focus: (at: 'start' | 'end') => void;
}

export function NoteEditor({
  draft,
  store,
  active,
  focused = active,
  openNote,
  ref,
}: {
  draft: Draft;
  store: VaultStore;
  active: boolean;
  /** In the pane the user works in. What comes from the Library goes there. */
  focused?: boolean;
  openNote: (path: string, inNewTab: boolean) => void;
  ref?: Ref<EditorHandle>;
}) {
  const { vault, say, create, sync } = store;
  const desk = use(DeskContext);
  const shortcuts = use(ShortcutContext);
  const version = useSyncExternalStore(draft.subscribe, draft.getVersion);
  const [trigger, setTrigger] = useState<Trigger | null>(null);
  const [index, setIndex] = useState(0);
  const menuId = useId();
  const dismissed = useRef<number | null>(null);
  const seen = useRef(draft.stamp);
  const [tableMenu, setTableMenu] = useState<{ x: number; y: number } | null>(null);
  const closeTableMenu = useCallback(() => setTableMenu(null), []);
  /** The cursor is somewhere the user put it. */
  const visited = useRef(false);

  /** Opens something from the Library. Returns false if the link leads to nothing there. */
  const openFile = async (target: string, wiki: boolean) => {
    const place = await ipc.followLibraryLink(draft.path, target, wiki);
    if (!place) return false;
    desk.open(place);
    // Naming a PDF in a note puts it in the Library, which may not show it yet.
    if (!desk.items.some(item => item.id === place.id)) void sync();
    return true;
  };
  const openPdf = async (target: string) => {
    try {
      if (!(await openFile(target, true))) say(`“${target.split('#')[0]}” isn’t in this vault`);
    } catch {
      say('That PDF couldn’t be opened');
    }
  };

  /** Opens a note from this one, ready to be written in. */
  const goTo = (path: string, editor: Editor, inNewTab: boolean) => {
    if (path === draft.path && !inNewTab) return focusAt(editor, 'start');
    startOnceOpen(path);
    openNote(path, inNewTab);
  };
  const creating = useRef(false);
  /** Creates the note a link asks for and opens it. Returns false if the link means something else. */
  const createFor = async (mark: Mark, editor: Editor, inNewTab: boolean) => {
    const target = String(mark.attrs.target);
    const wanted = noteFor(target, vault.folders);
    if (!wanted) return false;
    // A second click would create a second note.
    if (creating.current) return true;
    creating.current = true;
    try {
      const path = await create(wanted.folder, wanted.title);
      if (!path) return true;
      // Names of files can't hold every character, and then the link has to use the name it got.
      if ((await ipc.followLink(draft.path, target, true)) !== path) {
        const name = await ipc.nameForLink(draft.path, path);
        if (name && !editor.isDestroyed) retarget(editor, mark, name);
      }
      say(`“${wanted.title}” created in ${nameOf(wanted.folder)}`);
      goTo(path, editor, inNewTab);
      return true;
    } finally {
      creating.current = false;
    }
  };

  const follow = async (mark: Mark, editor: Editor, inNewTab: boolean) => {
    const wiki = mark.type.name === 'noteLink';
    const target = String(wiki ? mark.attrs.target : mark.attrs.href);
    try {
      if (!wiki && isWebAddress(target)) {
        // A video from the Library plays beside the note.
        const video = youtubeId(target);
        const known = desk.items.find(
          item => opensIn(item) === 'pane' && (item.url === target || (video && youtubeId(item.url) === video)),
        );
        return known ? desk.open({ id: known.id, time: momentIn(target) }) : await ipc.openLink(target);
      }
      if (target.startsWith('#')) return scrollToHeading(editor, target, say);
      if (!wiki && /^[a-z][a-z\d+.-]*:/i.test(target)) return say('Quasar only opens links to notes and web pages');
      const path = await ipc.followLink(draft.path, target, wiki);
      if (path) return goTo(path, editor, inNewTab);
      if (await openFile(target, wiki)) return;
      if (wiki && (await createFor(mark, editor, inNewTab))) return;
      say(wiki ? `“${target}” isn’t in this vault` : 'There’s no note at the end of that link');
    } catch {
      say('That link couldn’t be opened');
    }
  };

  const putLink = (editor: Editor, at: Trigger, text: string, mark: Mark) => {
    const { state } = editor;
    const { schema, doc } = state;
    const space = doc.textBetween(at.to, Math.min(at.to + 1, doc.content.size)) === ' ' ? [] : [schema.text(' ')];
    editor.view.dispatch(state.tr.replaceWith(at.from, at.to, [schema.text(text, [mark]), ...space]).scrollIntoView());
  };
  /** Finding the right name takes a moment, so this checks that the text is still the same. */
  const linkTo = async (editor: Editor, at: Trigger, { path, title }: { path: string; title: string }) => {
    const typed = editor.state.doc.textBetween(at.from, at.to);
    const name = await ipc.nameForLink(draft.path, path).catch(() => stem(path));
    if (editor.isDestroyed) return;
    const { state } = editor;
    if (at.to > state.doc.content.size || state.doc.textBetween(at.from, at.to) !== typed) return;
    const { schema } = state;
    const mark = name
      ? schema.mark('noteLink', { target: name })
      : schema.mark('webLink', { href: relativeLink(draft.path, path) });
    putLink(editor, at, title, mark);
  };
  const linkToItem = (editor: Editor, at: Trigger, item: ipc.LibraryItem) => {
    const href = item.file ? relativeLink(draft.path, item.file) : (item.url ?? '');
    putLink(editor, at, nameOfItem(item), editor.schema.mark('webLink', { href }));
  };
  const linkToItemLatest = useRef(linkToItem);
  linkToItemLatest.current = linkToItem;
  const editorRef = useRef<Editor | null>(null);
  const choices = useMemo(
    () =>
      trigger
        ? choicesFor(trigger, {
            notes: vault.notes,
            items: desk.items,
            path: draft.path,
            linkToItem: (editor, at, item) => linkToItemLatest.current(editor, at, item),
            linkTo: (editor, at, note) => void linkToLatest.current(editor, at, note),
            create: async (editor, at, title) => {
              const path = await createLatest.current(ATOMIC, title);
              if (path) void linkToLatest.current(editor, at, { path, title });
            },
            table: trigger.inTable && editorRef.current ? tableActions(editorRef.current) : [],
            attach: (editor, at) => void putIn(editor, at, ipc.attachFiles(draft.path), sayLatest.current),
          })
        : [],
    [trigger, vault.notes, desk.items, draft.path],
  );
  const linkToLatest = useRef(linkTo);
  linkToLatest.current = linkTo;
  const createLatest = useRef(create);
  createLatest.current = create;
  const sayLatest = useRef(say);
  sayLatest.current = say;

  const pick = (editor: Editor, i: number) => {
    const choice = choices[i];
    if (!trigger || !choice) return;
    dismissed.current = trigger.from;
    setTrigger(null);
    choice.run(editor, trigger);
  };

  const onKeyDown = (editor: Editor, e: KeyboardEvent): boolean => {
    if (e.isComposing) return false;
    const keys = pressed(e);
    // A letter on its own is text here.
    const inNewTab = !isPlain(keys) && actionFor(shortcuts, keys) === 'openLink';
    if (inNewTab || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
      // Opens the link at the cursor, so links work without a mouse.
      const { $from } = editor.state.selection;
      const mark = [...$from.marks(), ...($from.nodeAfter?.marks ?? [])].find(isLink);
      if (!mark) return inNewTab;
      void follow(mark, editor, inNewTab);
      return true;
    }
    if (trigger && choices.length) {
      const last = choices.length - 1;
      if (e.key === 'ArrowDown') setIndex(index >= last ? 0 : index + 1);
      else if (e.key === 'ArrowUp') setIndex(index <= 0 ? last : index - 1);
      else if (e.key === 'Enter' || e.key === 'Tab') pick(editor, Math.min(index, last));
      else if (e.key === 'Escape') {
        dismissed.current = trigger.from;
        setTrigger(null);
      } else return false;
      return true;
    }
    return e.key === 'Enter' && !e.shiftKey && openSelected(editor.view);
  };
  /** Finds the link under the pointer and opens it. */
  const onLinkClick = (editor: Editor, e: MouseEvent): boolean => {
    const link = e.target instanceof Element ? e.target.closest('a.link') : null;
    if (!link || e.shiftKey) return false;
    const pos = editor.view.posAtDOM(link, 0);
    const mark = editor.state.doc.nodeAt(pos)?.marks.find(isLink);
    if (!mark) return false;
    void follow(mark, editor, e.metaKey || e.ctrlKey || e.button === 1);
    return true;
  };

  // The editor keeps its first handlers, so they read the current ones from here.
  const live = useRef({ onKeyDown, onLinkClick });
  live.current = { onKeyDown, onLinkClick };

  const editor = useEditor({
    extensions,
    content: draft.doc(),
    // The security policy is easier to keep strict with the styles in our own files.
    injectCSS: false,
    editorProps: {
      attributes: { class: 'prose', 'aria-label': 'Note text', role: 'textbox', 'aria-multiline': 'true' },
      handleKeyDown: (_view, e) => (editorRef.current ? live.current.onKeyDown(editorRef.current, e) : false),
      handleClick: (_view, _pos, e) => (editorRef.current ? live.current.onLinkClick(editorRef.current, e) : false),
      handleDOMEvents: {
        [TABLE_MENU]: (_view, e: TableMenuEvent) => {
          setTableMenu(e.detail);
          return true;
        },
        // Otherwise a middle click on Linux pastes into the note.
        mousedown: (_view, e) => {
          if (e.button !== 1 || !(e.target instanceof Element && e.target.closest('a.link'))) return false;
          e.preventDefault();
          return true;
        },
        auxclick: (_view, e) =>
          e.button === 1 && editorRef.current ? live.current.onLinkClick(editorRef.current, e) : false,
      },
      handlePaste: (view, e) => {
        if (linkSelection(view, e)) return true;
        const editor = editorRef.current;
        if (!editor) return false;
        const put = (files: File[]) => {
          view.dispatch(view.state.tr.deleteSelection());
          void putIn(editor, view.state.selection.from, takeIn(draft.path, files, true), sayLatest.current);
        };
        const files = pastedFiles(e.clipboardData);
        if (files.length) {
          put(files);
          return true;
        }
        const missing = missingPicture(e.clipboardData);
        if (!missing) return false;
        const html = e.clipboardData?.getData('text/html');
        void missing.then(found => {
          if (editor.isDestroyed) return;
          if (found.length) put(found);
          else if (html) view.pasteHTML(html);
        });
        return true;
      },
      handleDrop: (view, e) => {
        const files = [...(e.dataTransfer?.files ?? [])];
        const editor = editorRef.current;
        if (!files.length || !editor) return false;
        e.preventDefault();
        const at = view.posAtCoords({ left: e.clientX, top: e.clientY })?.pos ?? view.state.selection.from;
        void putIn(editor, at, takeIn(draft.path, files, false), sayLatest.current);
        return true;
      },
      clipboardTextParser: (text, _context, plain, view) => readPasted(text, view, plain),
      clipboardTextSerializer: (slice, view) => writeCopied(slice, view),
    },
    onUpdate: ({ editor: e }) => {
      const { doc } = e.state;
      draft.edited(() => doc.toJSON());
      seen.current = draft.stamp;
    },
    onTransaction: ({ editor: e }) => {
      const found = findTrigger(e);
      if (!found) dismissed.current = null;
      const next = found && found.from !== dismissed.current && e.isFocused ? found : null;
      setTrigger(old => {
        if (old?.from === next?.from && old?.query === next?.query) return old;
        setIndex(0);
        return next;
      });
    },
    onFocus: () => {
      visited.current = true;
    },
    onSelectionUpdate: () => {
      visited.current = true;
    },
    onBlur: () => {
      setTrigger(null);
      void draft.save();
    },
  });
  editorRef.current = editor;

  useImperativeHandle(ref, () => ({ focus: at => focusAt(editor, at) }), [editor]);

  const { writer } = desk;
  useEffect(() => {
    if (!focused) return;
    const write: typeof writer.current = {
      passage: (passage, color, quoted) => insertPassage(editor, draft.path, passage, color, quoted, !visited.current),
      moment: (item, time) => insertMoment(editor, item, time, !visited.current),
    };
    writer.current = write;
    return () => {
      if (writer.current === write) writer.current = null;
    };
  }, [focused, editor, draft, writer]);

  // Another tab or program may have changed the note.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the version says that the draft changed.
  useEffect(() => {
    if (!active || seen.current === draft.stamp) return;
    seen.current = draft.stamp;
    const { state } = editor;
    const doc = state.schema.nodeFromJSON(draft.doc());
    const selection = Selection.near(doc.resolve(Math.min(state.selection.from, doc.content.size)));
    // A fresh state: undoing must not bring back the text from before.
    editor.view.updateState(EditorState.create({ doc, selection, plugins: state.plugins }));
  }, [active, editor, draft, version]);

  useEffect(() => {
    if (!focused || !takesStart(draft.path)) return;
    // While the note was loading, the user went on to something else, such as search.
    if (document.activeElement?.closest('[role=dialog]')) return;
    if (visited.current) return editor.view.focus();
    focusAt(editor, 'start');
    // Nobody chose this place, so a quote from the Library still goes to the end.
    visited.current = false;
  }, [focused, editor, draft]);

  useEffect(() => {
    const idle = !document.activeElement || document.activeElement === document.body;
    if (focused && idle && editor.isEmpty) focusAt(editor, 'end');
  }, [focused, editor]);

  const openPdfLatest = useRef(openPdf);
  openPdfLatest.current = openPdf;
  const place = useMemo<EmbedPlace>(
    () => ({
      note: draft.path,
      revision: vault.revision,
      open: target => void openPdfLatest.current(target),
    }),
    [draft.path, vault.revision],
  );
  /** Files from another program are over the note. */
  const [over, setOver] = useState(false);

  const shown = trigger && choices.length > 0 && active;
  const at = Math.min(index, choices.length - 1);
  useEffect(() => {
    const { dom } = editor.view;
    if (shown) {
      dom.setAttribute('aria-controls', menuId);
      dom.setAttribute('aria-activedescendant', `${menuId}-${at}`);
    } else {
      dom.removeAttribute('aria-controls');
      dom.removeAttribute('aria-activedescendant');
    }
  }, [editor, shown, at, menuId]);

  return (
    <>
      <EmbedContext value={place}>
        <EditorContent
          editor={editor}
          data-over={over || undefined}
          onDragOver={e => setOver(e.dataTransfer.types.includes('Files'))}
          onDragLeave={() => setOver(false)}
          onDrop={() => setOver(false)}
        />
      </EmbedContext>
      {shown && (
        <InsertMenu
          id={menuId}
          editor={editor}
          trigger={trigger}
          choices={choices}
          index={at}
          onHover={setIndex}
          onPick={i => pick(editor, i)}
        />
      )}
      <AnimatePresence>
        {tableMenu && <Menu at={tableMenu} label="Table" items={entriesFor(editor)} onClose={closeTableMenu} />}
      </AnimatePresence>
    </>
  );
}

/** The menu of a table, with a line between things of different kinds. */
const entriesFor = (editor: Editor) =>
  tableActions(editor).flatMap(({ group, ...entry }, i, all): MenuEntry[] => {
    const before = all[i - 1]?.group;
    return before && before !== group ? [{ line: group }, entry] : [entry];
  });

/** Gives every link to the same note another name for it. What they say stays, and so do headings. */
function retarget(editor: Editor, mark: Mark, name: string) {
  const { tr, doc } = editor.state;
  const noteOf = (link: Mark) => String(link.attrs.target).split('#')[0] ?? '';
  doc.descendants((node, pos) => {
    const link = node.marks.find(m => m.type === mark.type && noteOf(m) === noteOf(mark));
    if (!link) return;
    const target = name + String(link.attrs.target).slice(noteOf(link).length);
    tr.addMark(pos, pos + node.nodeSize, link.type.create({ ...link.attrs, target }));
  });
  editor.view.dispatch(tr);
}

function scrollToHeading(editor: Editor, target: string, say: (text: string) => void) {
  const last = target.split('#').at(-1) ?? '';
  let name = last;
  try {
    name = decodeURIComponent(last);
  } catch {
    // A heading can contain a percent sign.
  }
  const wanted = plainName(name);
  let found: number | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (found === null && node.type.name === 'heading' && plainName(node.textContent) === wanted) found = pos;
    return found === null;
  });
  if (found === null) return say(`This note has no heading called “${name}”`);
  const dom = editor.view.nodeDOM(found);
  if (dom instanceof HTMLElement) dom.scrollIntoView({ block: 'center' });
}
