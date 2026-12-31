import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Editor, getExtensionField } from '@tiptap/core';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { refusal } from '../../app/shortcuts';
import * as ipc from '../../ipc';
import { blank } from '../library/model';
import { readVault } from '../vault/model';
import type { VaultStore } from '../vault/useVault';
import { readPasted, writeCopied } from './clipboard';
import { compareBlocks, splitChange } from './compare';
import { Drafts } from './drafts';
import { MathText } from './Formula';
import { choicesFor, findTrigger } from './InsertMenu';
import { iconOfLink, markOf, noteFor, relativeLink } from './links';
import { documentOf, readNote } from './markdown/read';
import { writeNote } from './markdown/write';
import { extensions, NoteEditor } from './NoteEditor';
import { insertMoment, insertPassage } from './passage';
import { Safety } from './Safety';
import { noteSchema } from './schema';
import { insertTable, tableActions } from './table';

vi.mock('../../ipc', async original => {
  const real = await original<typeof ipc>();
  return { ...Object.fromEntries(Object.keys(real).map(name => [name, vi.fn()])), codeOf: real.codeOf };
});

const content = (body: string, hash = 'a'): ipc.NoteContent => ({ head: '', body, hash, backlinks: [] });
const fail = (code: string) => ({ code, message: 'for the log' });
const item = (title: string, change: Partial<ipc.LibraryItem>): ipc.LibraryItem => ({
  ...blank('book', title),
  id: title,
  file: null,
  missing: false,
  added: 1,
  ...change,
});
const note = (path: string, title: string): ipc.Note => ({ path, title, isTest: false, stage: null, modified: 0 });
const view: ipc.VaultView = {
  name: 'Notes',
  path: '/n',
  notes: [note('Calculus/Limits.md', 'Limits'), note('Inbox/Here.md', 'Here')],
  folders: ['Calculus', 'Inbox'],
  pictures: [],
  order: {},
  trash: 0,
  session: { tabs: [], active: 0, closed: [], split: null, pinned: [], groups: [] },
  backup: null,
};

/** Types as a user would, so that rules like `**bold**` apply. */
function type(editor: Editor, text: string) {
  for (const key of text) {
    const { from, to } = editor.state.selection;
    const handled = editor.view.someProp('handleTextInput', handle =>
      handle(editor.view, from, to, key, () => editor.state.tr),
    );
    if (!handled) editor.view.dispatch(editor.state.tr.insertText(key, from, to));
  }
}
const open = (text: string) => {
  const original = readNote(text);
  const editor = new Editor({ element: document.createElement('div'), extensions, content: documentOf(original) });
  return { editor, text: () => writeNote(editor.getJSON(), original) };
};

beforeEach(() => {
  vi.resetAllMocks();
});

test('a link to a missing note says where the note goes', () => {
  const folders = ['Atomic', 'Imported', 'Imported/Maths'];
  expect(noteFor('Limits', folders)).toEqual({ folder: 'Atomic', title: 'Limits' });
  expect(noteFor(' Limits.md#Proof', folders)).toEqual({ folder: 'Atomic', title: 'Limits' });
  expect(noteFor('Limits\\', folders)).toEqual({ folder: 'Atomic', title: 'Limits' });
  expect(noteFor('v1.5 notes', folders)).toEqual({ folder: 'Atomic', title: 'v1.5 notes' });
  // The link finds a note in a folder of that name, so that is where it has to be.
  expect(noteFor('maths/Limits', folders)).toEqual({ folder: 'Imported/Maths', title: 'Limits' });
  expect(noteFor('Physics/Waves', folders)).toEqual({ folder: 'Physics', title: 'Waves' });
  for (const other of ['reader.pdf', 'a.PNG', '../Out', '', '#Part', '/']) expect(noteFor(other, folders)).toBeNull();
});

describe('the editor', () => {
  const root = 'tests/fixtures/vaults';
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(
    name => name.endsWith('.md') && statSync(join(root, name)).isFile(),
  );

  test('knows the same blocks and marks as the Markdown reader', () => {
    const { schema } = open('').editor;
    expect(Object.keys(schema.nodes).sort()).toEqual(Object.keys(noteSchema.nodes).sort());
    expect(Object.keys(schema.marks)).toEqual(Object.keys(noteSchema.marks));
  });

  test.each(files)('clicking and typing in %s, then undoing, leaves the text alone', name => {
    const bytes = readFileSync(join(root, name), 'utf8');
    const { editor, text } = open(bytes);
    editor.commands.setTextSelection(editor.state.doc.content.size);
    expect(text()).toBe(bytes);
    editor.commands.insertContent('x');
    editor.commands.undo();
    expect(text()).toBe(bytes);
  });

  test.each([
    ['Area is $x^2$ here', 'Area is $x^2$ here'],
    ['From $5 to $6', 'From $5 to $6'],
    ['**bold** and *italic*', '**bold** and *italic*'],
    ['See [[Limits]] now', 'See [[Limits]] now'],
    ['See [the page](https://example.com) now', 'See [the page](https://example.com) now'],
    ['- [ ] a task', '- [ ] a task'],
    ['## A heading', '## A heading'],
    ['See ![[a.png|80]] now', 'See ![[a.png|80]] now'],
  ])('typing %s writes Markdown', (typed, written) => {
    const { editor, text } = open('');
    type(editor, typed);
    expect(text().trimEnd()).toBe(written);
  });

  describe('the signs of a heading', () => {
    const at = (body: string, pos: number) => {
      const note = open(body);
      note.editor.commands.setTextSelection(pos);
      const signs = () => note.editor.view.dom.querySelector('[data-signs]')?.getAttribute('data-signs') ?? null;
      // TipTap's command for this forgets where one undo step ends.
      const back = (ctrlKey = false) => {
        const { view } = note.editor;
        const e = new KeyboardEvent('keydown', { key: 'Backspace', ctrlKey });
        view.someProp('handleKeyDown', handle => handle(view, e));
      };
      return { ...note, signs, back };
    };

    test('show only in the heading with the cursor, and change nothing', () => {
      const body = 'Sums\n---\n\ntext\n\n### Limits ###\n';
      const { editor, text, signs } = at(body, 3);
      expect(signs()).toBe('## ');
      editor.commands.setTextSelection(9);
      expect(signs()).toBeNull();
      editor.commands.setTextSelection(15);
      expect(signs()).toBe('### ');
      expect(text()).toBe(body);
    });

    test('typing # in front of the words adds one, up to six', () => {
      const { editor, text, signs } = at('# Sums\n\ntext\n', 1);
      type(editor, '# ');
      expect([text(), signs()]).toEqual(['## Sums\n\ntext\n', '## ']);
      type(editor, '######');
      expect(text()).toBe('###### Sums\n\ntext\n');
      type(editor, 'My ');
      expect(text()).toBe('###### My Sums\n\ntext\n');
      editor.commands.setTextSelection(3);
      type(editor, '#');
      expect(editor.state.doc.firstChild?.textContent).toBe('My# Sums');
    });

    test('Backspace takes one away, then leaves a normal line, then joins it', () => {
      const { editor, text, signs, back } = at('text\n\n## Sums\n', 7);
      back();
      expect([text(), signs()]).toEqual(['text\n\n# Sums\n', '# ']);
      back();
      // The empty line the editor put below the heading now follows text, where it counts.
      expect([text(), signs()]).toEqual(['text\n\nSums\n\n', null]);
      editor.commands.undo();
      expect(text()).toBe('text\n\n# Sums\n');
      editor.commands.undo();
      expect(text()).toBe('text\n\n## Sums\n');
      back(true);
      expect(text()).toBe('text\n\nSums\n\n');
    });

    test('an empty heading can be changed too', () => {
      const { editor, text, signs, back } = at('', 1);
      type(editor, '# ');
      expect(signs()).toBe('# ');
      type(editor, '#');
      expect(signs()).toBe('## ');
      type(editor, 'Sums');
      expect(text().trimEnd()).toBe('## Sums');
      editor.commands.setTextSelection(1);
      back();
      expect(signs()).toBe('# ');
    });

    test('wait until the mouse button is up', () => {
      const { editor, signs } = at('# Sums\n\ntext\n', 9);
      editor.view.dom.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
      editor.commands.setTextSelection(2);
      expect(signs()).toBeNull();
      window.dispatchEvent(new MouseEvent('mouseup'));
      expect(signs()).toBe('# ');
    });
  });

  describe('writing between two dollar signs', () => {
    /** Types `before`, goes back over its last signs, types `inside` and moves to the end. */
    const between = (before: string, back: number, inside: string) => {
      const note = open('');
      type(note.editor, before);
      note.editor.commands.setTextSelection(note.editor.state.selection.head - back);
      type(note.editor, inside);
      const waiting = note.text();
      note.editor.commands.setTextSelection(note.editor.state.doc.content.size - 1);
      return { ...note, waiting };
    };

    test.each([
      ['a $$', 1, 'x^2', 'a $x^2$\n'],
      ['a $ $', 1, 'x^2', 'a $x^2$\n'],
      ['a $  $', 2, 'x^2', 'a $x^2$\n'],
      ['a $$$$', 2, 'x^2', 'a $$x^2$$\n'],
    ])('%s, then the formula, is drawn once the cursor leaves', (before, back, inside, written) => {
      const { editor, text, waiting } = between(before, back, inside);
      expect(text()).toBe(written);
      expect(waiting).not.toBe(written);
      editor.commands.undo();
      expect(editor.state.doc.textContent).toContain('x^2');
      editor.commands.setTextSelection(1);
      expect(JSON.stringify(editor.getJSON())).not.toContain('mathInline');
    });

    test.each([
      ['from $5 to $6', 3, ' or so'],
      ['US$ and A$', 3, ' then'],
      ['empty $$', 1, ' '],
    ])('%s stays text', (before, back, inside) => {
      const { editor } = between(before, back, inside);
      expect(JSON.stringify(editor.getJSON())).not.toContain('mathInline');
    });

    test('dollar signs that were in the note are left alone', () => {
      const body = 'a \\$x\\$ b\n';
      const { editor, text } = open(body);
      editor.commands.setTextSelection(4);
      editor.commands.setTextSelection(1);
      expect(text()).toBe(body);
    });
  });

  test('two dollar signs on a line of their own start a formula', () => {
    const { editor } = open('');
    type(editor, '$$');
    expect(editor.getJSON().content?.[0]?.type).toBe('mathBlock');
  });

  test('copying gives Markdown, and pasting it gives the same blocks', () => {
    const body = '## Sums\n\n- one\n- $x$ and [[Limits|two]]\n\n$$\n\\sum x\n$$';
    const { editor } = open(body);
    const all = editor.state.doc.slice(0, editor.state.doc.content.size);
    expect(writeCopied(all, editor.view)).toBe(body);
    const pasted = readPasted(body, editor.view, false);
    expect(pasted.content.toJSON().map((block: { type: string }) => block.type)).toEqual([
      'heading',
      'bulletList',
      'mathBlock',
    ]);
  });

  test('a few copied words carry no escapes', () => {
    const { editor } = open('a \\* b');
    expect(writeCopied(editor.state.doc.slice(1, 6), editor.view)).toBe('a * b');
  });

  test('menus open where they should', () => {
    const { editor } = open('');
    type(editor, '/flash');
    expect(findTrigger(editor)).toMatchObject({ kind: 'slash', query: 'flash' });
    const other = open('').editor;
    type(other, 'either/or');
    expect(findTrigger(other)).toBeNull();
  });

  test('the link menu offers a new note only when the name is free', () => {
    const trigger = { kind: 'link', from: 1, to: 2, query: 'limits' } as const;
    const links = {
      notes: view.notes,
      items: [],
      path: 'Inbox/Here.md',
      linkTo: vi.fn(),
      linkToItem: vi.fn(),
      create: vi.fn(),
      attach: vi.fn(),
    };
    const labels = (query: string) => choicesFor({ ...trigger, query }, links).map(choice => choice.label);
    expect(labels('limits')).toEqual(['Limits']);
    expect(labels('lim')).toEqual(['Limits', 'New note: lim']);
    expect(labels('here')).toEqual([]);
  });

  test('the block menu has one interactive block', () => {
    const links = {
      notes: [],
      items: [],
      path: 'x.md',
      linkTo: vi.fn(),
      linkToItem: vi.fn(),
      create: vi.fn(),
      attach: vi.fn(),
    };
    const labels = (query: string) =>
      choicesFor({ kind: 'slash', from: 1, to: 2, query }, links).map(({ label }) => label);
    expect(labels('interactive')).toEqual(['Interactive block']);
    expect(labels('plot')).toEqual([]);
    expect(labels('')).toContain('Flashcard');
  });

  test('the block menu adds a picture or PDF', () => {
    const links = {
      notes: [],
      items: [],
      path: 'x.md',
      linkTo: vi.fn(),
      linkToItem: vi.fn(),
      create: vi.fn(),
      attach: vi.fn(),
    };
    for (const query of ['picture', 'image', 'pdf'])
      expect(choicesFor({ kind: 'slash', from: 1, to: 2, query }, links).map(({ label }) => label)).toContain(
        'Picture or PDF',
      );
  });

  test('code is colored by its language, which it names', async () => {
    const { editor, text } = open('```c\nreturn 1;\n```\n\n```\nreturn\n```\n');
    const [c, plain] = editor.view.dom.querySelectorAll('pre');
    expect(c).toHaveAttribute('data-language', 'C');
    expect(plain).not.toHaveAttribute('data-language');
    await waitFor(() => expect(c?.querySelector('.c-word')).toHaveTextContent('return'));
    expect(plain?.querySelector('[class^="c-"]')).toBeNull();
    editor.commands.insertContentAt(1, 'int x; ');
    expect([...(c?.querySelectorAll('.c-word') ?? [])].map(el => el.textContent)).toEqual(['int', 'return']);
    expect(text()).toBe('```c\nint x; return 1;\n```\n\n```\nreturn\n```\n');
  });

  describe('a table', () => {
    const press = (editor: Editor, key: string, more: KeyboardEventInit = {}) =>
      act(() => {
        editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }));
      });
    const act_ = (editor: Editor, name: string) =>
      tableActions(editor)
        .find(action => action.name === name)
        ?.act();
    const at = (editor: Editor, words: string) => {
      editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === words) editor.commands.setTextSelection(pos + words.length);
      });
    };
    const small = '| a | b |\n|---|---|\n| c | d |\n';

    test('is made from the menu, with the cursor in its first cell', () => {
      const { editor, text } = open('');
      type(editor, '/tab');
      const trigger = findTrigger(editor);
      if (!trigger) throw new Error('no menu');
      const links = { notes: [], items: [], path: 'x.md' };
      const nothing = { linkTo: vi.fn(), linkToItem: vi.fn(), create: vi.fn(), attach: vi.fn() };
      const [table] = choicesFor(trigger, { ...links, ...nothing });
      expect(table?.label).toBe('Table');
      table?.run(editor, trigger);
      type(editor, 'Name');
      press(editor, 'Tab');
      type(editor, 'Size');
      press(editor, 'Tab');
      type(editor, 'x|y');
      expect(text()).toBe('| Name | Size |\n| ---- | ---- |\n| x\\|y |      |\n|      |      |\n');
      // The menu in a table is about the table.
      type(editor, ' /');
      const inside = findTrigger(editor);
      if (!inside) throw new Error('no menu');
      const choices = choicesFor(inside, { ...links, ...nothing, table: tableActions(editor) });
      expect(choices.map(({ label }) => label)).toEqual([
        'Add row above',
        'Add row below',
        'Add column before',
        'Add column after',
        'Align left',
        'Align center',
        'Align right',
        'Delete row',
        'Delete column',
        'Delete table',
        'Picture or PDF',
      ]);
      choices.find(({ label }) => label === 'Delete row')?.run(editor, inside);
      expect(text()).toBe('| Name | Size |\n| ---- | ---- |\n|      |      |\n');
    });

    test('goes below a line that has text', () => {
      const { editor, text } = open('- one\n');
      editor.commands.setTextSelection(4);
      insertTable(editor);
      expect(text()).toMatch(/^- one\n\n {2}\| {5}\| {5}\|\n {2}\| --- \| --- \|\n/);
    });

    test('Tab and Enter move through it, and make rows', () => {
      const { editor, text } = open(small);
      at(editor, 'b');
      press(editor, 'Enter');
      type(editor, '1');
      expect(text()).toBe(small.replace('| d |', '| 1d |'));
      press(editor, 'Tab');
      type(editor, 'e');
      expect(text()).toMatch(/\n\| e \| {3}\|\n$/);
      press(editor, 'Tab', { shiftKey: true });
      type(editor, 'x');
      expect(text()).toMatch(/\n\| c \| x \|\n\| e/);
      // An empty row at the end is the way out, as in a list.
      at(editor, 'e');
      press(editor, 'Enter');
      press(editor, 'Enter');
      type(editor, 'below');
      expect(text()).toMatch(/\n\| e \| {3}\|\n\nbelow\n$/);
    });

    test('keeps a heading and its alignment whatever is added or removed', () => {
      const { editor, text } = open(small);
      at(editor, 'b');
      act_(editor, 'Align right');
      expect(text()).toBe('| a   | b   |\n| --- | --: |\n| c   | d   |\n');
      act_(editor, 'Add row below');
      type(editor, 'n');
      expect(text()).toBe('| a   | b   |\n| --- | --: |\n|     | n   |\n| c   | d   |\n');
      expect(editor.view.dom.querySelectorAll('td[data-align=right]')).toHaveLength(2);
      at(editor, 'a');
      act_(editor, 'Delete row');
      expect(editor.view.dom.querySelectorAll('tr:first-child th')).toHaveLength(2);
      expect(editor.view.dom.querySelectorAll('th')).toHaveLength(2);
      expect(text()).toBe('|     | n   |\n| --- | --: |\n| c   | d   |\n');
      at(editor, 'c');
      act_(editor, 'Delete column');
      expect(text()).toBe('| n   |\n| --: |\n| d   |\n');
      at(editor, 'd');
      act_(editor, 'Add column before');
      type(editor, 'y');
      expect(text()).toBe('|     | n   |\n| --- | --: |\n| y   | d   |\n');
      act_(editor, 'Delete table');
      type(editor, 'gone');
      expect(text()).toBe('gone\n');
      for (let i = 0; i < 20; i++) editor.commands.undo();
      expect(text()).toBe(small);
    });

    test('its buttons add rows and columns, and open its menu', () => {
      const { editor, text } = open(`x\n\n${small}`);
      const menu = vi.fn();
      editor.view.dom.addEventListener('tablemenu', menu);
      const named = (name: string) => editor.view.dom.querySelector<HTMLElement>(`[aria-label="${name}"]`)?.click();
      named('Add row');
      type(editor, '1');
      named('Add column');
      type(editor, '2');
      expect(text()).toBe('x\n\n| a   | b   | 2   |\n| --- | --- | --- |\n| c   | d   |     |\n| 1   |     |     |\n');
      editor.commands.setTextSelection(1);
      named('Table options');
      expect(menu).toHaveBeenCalledTimes(1);
      expect(tableActions(editor).length).toBeGreaterThan(0);
    });

    test('a cell stays one line, whatever is typed or pasted', () => {
      const { editor, text } = open(small);
      at(editor, 'c');
      for (const words of [' ', '$$', '```', '---', '***']) type(editor, words);
      expect(editor.state.doc.firstChild?.childCount).toBe(2);
      expect(editor.state.doc.childCount).toBe(2);
      const { editor: other, text: written } = open(small);
      for (const words of ['- ', '1. ', '# ', '> ', '--- ', '*** ', '```\n', '$$']) {
        at(other, 'd');
        const $cell = other.state.selection.$from;
        other.commands.deleteRange({ from: $cell.start(), to: $cell.end() });
        type(other, words);
        expect(other.state.doc.firstChild?.type.name, words).toBe('table');
        expect(other.state.doc.firstChild?.lastChild?.childCount, words).toBe(2);
        const $now = other.state.selection.$from;
        expect($now.node(-1).type.name, words).toBe('tableCell');
        other.commands.insertContentAt({ from: $now.start(), to: $now.end() }, 'd');
      }
      expect(written()).toBe(small);
      at(other, 'd');
      other.view.pasteHTML('<p>one</p><ul><li>two</li><li>three</li></ul>', new Event('paste') as ClipboardEvent);
      expect(written()).toBe(small.replace('| d |', '| done two three |'));
      other.view.pasteHTML(
        '<table><tr><td>1</td></tr><tr><td colspan="2">2</td></tr></table>',
        new Event('paste') as ClipboardEvent,
      );
      expect(written()).toMatch(/\| c \| 1 +\|\n\| +\| 2 +\|/);
      expect(text()).toContain('| a | b |');
    });

    test('is copied as Markdown, and as words from one cell', () => {
      const { editor } = open(small);
      const { doc } = editor.state;
      expect(writeCopied(doc.slice(0, doc.firstChild?.nodeSize ?? 0), editor.view)).toBe(
        '| a   | b   |\n| --- | --- |\n| c   | d   |',
      );
      at(editor, 'c');
      const { $from } = editor.state.selection;
      expect(writeCopied(doc.slice($from.start(), $from.end(), true), editor.view)).toBe('c');
    });

    test('goes away with Backspace when it is empty or selected', () => {
      const { editor, text } = open('');
      insertTable(editor);
      press(editor, 'Backspace');
      expect(text()).toBe('');
      const { editor: full, text: written } = open(small);
      full.commands.setNodeSelection(0);
      press(full, 'Backspace');
      expect(written()).toBe('');
    });
  });

  test('the link menu has Library items that other programs could open too', () => {
    const items = [
      item('Limit tables', { kind: 'pdf', file: 'Library/tables.pdf' }),
      item('On limits', { kind: 'video', url: 'https://youtu.be/WUvTyaaNkzM' }),
      item('Limits, a book', {}),
    ];
    const links = {
      notes: view.notes,
      items,
      path: 'x.md',
      linkTo: vi.fn(),
      linkToItem: vi.fn(),
      create: vi.fn(),
      attach: vi.fn(),
    };
    const labels = (query: string) =>
      choicesFor({ kind: 'link', from: 1, to: 2, query }, links).map(({ label, heading }) => [label, heading]);
    expect(labels('limit')).toEqual([
      ['Limits', undefined],
      ['New note: limit', undefined],
      ['Limit tables', 'Library'],
      ['On limits', undefined],
    ]);
    // Enter mustn't create a note when there is something to link to.
    expect(labels('tables')).toEqual([
      ['Limit tables', 'Library'],
      ['New note: tables', 'Notes'],
    ]);
  });

  test('links to the Library show what they lead to', () => {
    expect(iconOfLink('../Library/a%20b.pdf#page=2&quote=x')).toBe('pdf');
    expect(iconOfLink('Library/Old/a.PNG')).toBe('image');
    expect(iconOfLink('https://www.youtube.com/watch?v=WUvTyaaNkzM')).toBe('video');
    for (const other of ['a.pdf', 'Library/a.md', 'https://a.org/Library/a.pdf', ''])
      expect(iconOfLink(other)).toBeNull();
  });

  describe('a passage from a PDF', () => {
    const passage = {
      item: item('Reader', { kind: 'pdf', file: 'Library/my reader.pdf' }),
      page: 113,
      words: 'the limit (of *sums*) exists',
      quote: 'the limit (of *sums*) exists',
    };
    const link =
      '[Reader, p. 113](../Library/my%20reader.pdf#page=113&quote=the%20limit%20%28of%20%2Asums%2A%29%20exists&color=8fe08a)';
    const put = (text: string, cursor: number | null, quoted: boolean) => {
      const note = open(text);
      if (cursor !== null) note.editor.commands.setTextSelection(cursor);
      insertPassage(note.editor, 'Inbox/Here.md', passage, '#8fe08a', quoted, cursor === null);
      return note;
    };

    test('is linked at the cursor, or at the end of a note nobody was in', () => {
      expect(put('One two.\n\nThree.\n', 4, false).text()).toBe(`One ${link} two.\n\nThree.\n`);
      expect(put('One two.\n\nThree.\n', null, false).text()).toBe(`One two.\n\nThree. ${link}\n`);
    });

    test('never splits a word or another link', () => {
      expect(put('Some words.\n', 2, false).text()).toBe(`Some ${link} words.\n`);
      expect(put('Some words.\n', 8, false).text()).toBe(`Some words ${link}.\n`);
      expect(put('See [the limit](a.md), or not.\n', 7, false).text()).toBe(`See [the limit](a.md) ${link}, or not.\n`);
    });

    test('is quoted below the paragraph, which stays whole', () => {
      const note = put('One two.\n\nThree.\n', 4, true);
      expect(note.text()).toBe(`One two.\n\n> the limit (of \\*sums\\*) exists  \n> ${link}\n\nThree.\n`);
      type(note.editor, 'x');
      expect(note.text()).toContain('xThree.');
    });

    test('shows the highlighter’s color on the link and beside the quote', () => {
      const note = put('One.\n', 2, true);
      const { dom } = note.editor.view;
      expect(dom.querySelector('a.link .marked')?.getAttribute('style')).toContain('#8fe08a');
      expect(dom.querySelector('blockquote.marked')?.getAttribute('style')).toContain('#8fe08a');
    });

    test('goes below code instead of into it', () => {
      expect(put('```js\nlet a;\n```\n\nEnd.\n', 3, false).text()).toBe(
        `\`\`\`js\nlet a;\n\`\`\`\n\n${link}\n\nEnd.\n`,
      );
    });

    test('leaves room to go on writing', () => {
      const note = put('', null, true);
      type(note.editor, 'Next');
      expect(note.text()).toMatch(/\)\n\nNext\n?$/);
    });
  });

  test('a moment of a video gets a line of its own, ready for words', () => {
    const video = item('Calculus', { kind: 'video', url: 'https://youtu.be/WUvTyaaNkzM?si=x' });
    const note = open('One two.\n\nThree.\n');
    note.editor.commands.setTextSelection(4);
    insertMoment(note.editor, video, 134.8, false);
    type(note.editor, 'Rings');
    const link = 'https://www.youtube.com/watch?v=WUvTyaaNkzM&t=134';
    expect(note.text()).toBe(`One two.\n\n[2:14](${link}) Rings\n\nThree.\n`);
    expect(iconOfLink(link)).toBe('moment');
  });

  test('only links to a passage have a highlighter’s color', () => {
    expect(markOf('Library/a.pdf#page=1&quote=x&color=8FE08A')).toBe('#8fe08a');
    for (const other of ['Library/a.pdf#page=1&color=8fe08a', 'a.pdf#page=1&quote=x', 'a.pdf#quote=x&color=red'])
      expect(markOf(other)).toBeNull();
  });

  test('links to names that brackets can’t hold use a path', () => {
    expect(relativeLink('A/B/x.md', 'A/C (1)/y z.md')).toBe('../C%20%281%29/y%20z.md');
    expect(relativeLink('x.md', 'y.md')).toBe('y.md');
  });
});

describe('formulas', () => {
  test('are drawn inside plain text', () => {
    const { container } = render(<MathText text="The area is $x^2$" />);
    expect(container.querySelector('.katex')).not.toBeNull();
    expect(container).toHaveTextContent('The area is');
  });

  test('can’t add links, images or HTML', () => {
    const { container } = render(
      <MathText text={'$\\href{javascript:alert(1)}{x}\\includegraphics{http://a.b/c.png}\\htmlClass{y}{z}$'} />,
    );
    expect(container.querySelector('a, img, .y')).toBeNull();
  });

  test('with a mistake show their source', () => {
    const { container } = render(<MathText text="$\frac{1$" />);
    expect(container.querySelector('[data-broken=true]')).toHaveTextContent('\\frac{1');
  });

  test('endless macros stop', () => {
    const { container } = render(<MathText text={'$\\def\\a{\\a\\a}\\a$'} />);
    expect(container.querySelector('[data-broken=true]')).not.toBeNull();
  });
});

describe('drafts', () => {
  const load = async (body: string) => {
    vi.mocked(ipc.readNote).mockResolvedValue(content(body));
    const drafts = new Drafts(() => {});
    const draft = await drafts.load('a.md');
    const edit = (text: string) => draft.edited(() => documentOf(readNote(text)));
    return { drafts, draft, edit };
  };

  test('save what changed, based on the version that was read', async () => {
    const { draft, edit } = await load('One.\n');
    vi.mocked(ipc.saveNote).mockResolvedValue('b');
    edit('Two.');
    expect(await draft.save()).toBe(true);
    expect(ipc.saveNote).toHaveBeenCalledWith('a.md', 'Two.\n', 'a');
    expect(draft.unsaved).toBe(false);
  });

  test('tell a second view of the same note about every edit', async () => {
    const { drafts, draft, edit } = await load('One.\n');
    const told = vi.fn();
    draft.subscribe(told);
    drafts.hold(draft);
    edit('Two.');
    expect(told).not.toHaveBeenCalled();
    drafts.hold(draft);
    edit('Three.');
    expect(told).toHaveBeenCalledTimes(1);
  });

  test('nothing is written when nothing changed', async () => {
    const { draft, edit } = await load('One.\n');
    edit('One.');
    await draft.save();
    expect(ipc.saveNote).not.toHaveBeenCalled();
  });

  test('take over changes from outside when there are no edits', async () => {
    const { draft } = await load('One.\n');
    vi.mocked(ipc.readNote).mockResolvedValue(content('Theirs.\n', 'b'));
    await draft.look();
    expect(draft.body()).toBe('Theirs.\n');
    expect(draft.trouble).toBeNull();
  });

  test('keep both sides when both changed', async () => {
    const { draft, edit } = await load('One.\n');
    edit('Mine.');
    vi.mocked(ipc.saveNote).mockRejectedValue(fail('conflict'));
    vi.mocked(ipc.readNote).mockResolvedValue(content('Theirs.\n', 'b'));
    expect(await draft.save()).toBe(false);
    expect(draft.trouble).toMatchObject({ kind: 'changed' });
    expect(draft.body()).toBe('Mine.\n');
    await draft.save();
    expect(ipc.saveNote).toHaveBeenCalledTimes(1);
  });

  test('save over a change that only touched the properties', async () => {
    const { draft, edit } = await load('One.\n');
    edit('Mine.');
    vi.mocked(ipc.saveNote).mockRejectedValueOnce(fail('conflict')).mockResolvedValue('c');
    const head = '---\nstage: permanent\n---\n';
    vi.mocked(ipc.readNote).mockResolvedValue({ ...content('One.\n', 'b'), head });
    expect(await draft.save()).toBe(true);
    expect(ipc.saveNote).toHaveBeenLastCalledWith('a.md', `${head}Mine.\n`, 'b');
  });

  test('ignore a version that was read before a save finished', async () => {
    const { draft, edit } = await load('One.\n');
    let answer = (_: ipc.NoteContent) => {};
    vi.mocked(ipc.readNote).mockReturnValueOnce(new Promise(resolve => (answer = resolve)));
    const looking = draft.look();
    vi.mocked(ipc.saveNote).mockResolvedValue('b');
    edit('Two.');
    await draft.save();
    vi.mocked(ipc.readNote).mockResolvedValue(content('Two.\n', 'b'));
    answer(content('One.\n', 'a'));
    await looking;
    expect(draft.body()).toBe('Two.\n');
    expect(draft.trouble).toBeNull();
  });

  test('stay open after their tab closes, until the text is safe', async () => {
    const { drafts, draft, edit } = await load('One.\n');
    const release = drafts.hold(draft);
    vi.mocked(ipc.saveNote).mockRejectedValue(fail('disk_full'));
    edit('Two.');
    release();
    await waitFor(() => expect(draft.trouble?.kind).toBe('failed'));
    expect(await drafts.flush()).toEqual([draft]);
    vi.mocked(ipc.saveNote).mockResolvedValue('b');
    expect(await drafts.flush()).toEqual([]);
  });
});

describe('a note on screen', () => {
  const show = async (body: string) => {
    vi.mocked(ipc.readNote).mockResolvedValue(content(body));
    vi.mocked(ipc.saveNote).mockResolvedValue('b');
    const drafts = new Drafts(() => {});
    const draft = await drafts.load('Inbox/Here.md');
    const say = vi.fn();
    const openNote = vi.fn();
    const store = { vault: readVault(view, 0), drafts, say, create: vi.fn(), sync: vi.fn() } as unknown as VaultStore;
    render(
      <>
        <Safety store={store} draft={draft} title="Here" modified={0} onClose={() => {}} />
        <NoteEditor store={store} draft={draft} active openNote={openNote} />
      </>,
    );
    return { draft, say, openNote };
  };

  test('a flashcard hides its answer and edits its YAML', async () => {
    const { draft } = await show('```quasar-card\nid: c1\nq: Why?\na: Because # mine\n```\n');
    expect(await screen.findByDisplayValue('Why?')).toBeInTheDocument();
    expect(screen.queryByLabelText('Answer')).toBeNull();
    expect(document.body).not.toHaveTextContent('Due today');
    fireEvent.click(screen.getByRole('button', { name: 'Show answer' }));
    fireEvent.change(screen.getByLabelText('Question'), { target: { value: 'Why not?' } });
    expect(draft.body()).toBe('```quasar-card\nid: c1\nq: Why not?\na: Because # mine\n```\n');
  });

  test('broken YAML is shown, not thrown away', async () => {
    const body = '```quasar-card\nq: [\n```\n';
    const { draft } = await show(body);
    expect(await screen.findByText(/has a mistake in its YAML/)).toBeInTheDocument();
    expect(draft.body()).toBe(body);
  });

  test('editing an interactive block changes its fence', async () => {
    vi.mocked(ipc.blockStanding).mockResolvedValue('new');
    const { draft } = await show('```quasar-js title="Area"\nplot()\n```\n');
    fireEvent.click(await screen.findByRole('button', { name: 'Show code' }));
    fireEvent.change(await screen.findByDisplayValue('Area'), { target: { value: 'Sum' } });
    fireEvent.change(await screen.findByLabelText('Code for Sum'), { target: { value: 'print(1)' } });
    expect(draft.body()).toBe('```quasar-js title="Sum"\nprint(1)\n```\n');
  });

  describe('pictures and PDFs', () => {
    beforeEach(() => {
      URL.createObjectURL = vi.fn(() => 'blob:picture');
      URL.revokeObjectURL = vi.fn();
      vi.mocked(ipc.findPicture).mockResolvedValue({ path: 'Attachments/a.png', version: '1' });
      vi.mocked(ipc.picture).mockResolvedValue(new ArrayBuffer(4));
    });
    const png = (name: string) => new File([new Uint8Array([1, 2])], name, { type: 'image/png' });
    const text = () => document.querySelector('.ProseMirror') as HTMLElement;

    test('a picture shows, and only its width changes in the file', async () => {
      const { draft } = await show('One.\n\n![[a.png|300]]\n');
      expect(await screen.findByRole('img', { name: 'a.png' })).toHaveAttribute('src', 'blob:picture');
      expect(ipc.findPicture).toHaveBeenCalledWith('Inbox/Here.md', 'a.png', true);
      const grip = screen.getByRole('slider', { name: 'Width of a.png' });
      expect(grip).toHaveAttribute('aria-valuenow', '300');
      fireEvent.keyDown(grip, { key: 'ArrowRight' });
      expect(draft.body()).toMatch(/^One\.\n\n!\[\[a\.png\|\d+\]\]\n$/);
      fireEvent.doubleClick(screen.getByRole('slider', { name: 'Width of a.png' }));
      expect(draft.body()).toBe('One.\n\n![[a.png]]\n');
    });

    test('a missing picture is named, and one on a website is never loaded', async () => {
      vi.mocked(ipc.findPicture).mockResolvedValue(null);
      const body = '![[gone.png]]\n\n![x](https://example.com/a.png)\n';
      const { draft } = await show(body);
      expect(await screen.findByText('gone.png isn’t in this vault')).toBeInTheDocument();
      expect(screen.getByText('This image is on example.com')).toBeInTheDocument();
      expect(document.querySelector('.ProseMirror [src^="http"]')).toBeNull();
      expect(ipc.findPicture).toHaveBeenCalledTimes(1);
      expect(draft.body()).toBe(body);
    });

    test('a PDF is a link that opens it', async () => {
      vi.mocked(ipc.followLibraryLink).mockResolvedValue(null);
      const { say } = await show('![[My guide.pdf#page=2]]\n');
      fireEvent.click(await screen.findByRole('button', { name: 'My guide, page 2' }));
      expect(ipc.followLibraryLink).toHaveBeenCalledWith('Inbox/Here.md', 'My guide.pdf#page=2', true);
      await waitFor(() => expect(say).toHaveBeenCalledWith('“My guide.pdf” isn’t in this vault'));
    });

    test('a pasted picture is kept and named in the note', async () => {
      vi.mocked(ipc.attach).mockImplementation(async (_note, name) => ({ target: name, in_library: false }));
      const { draft } = await show('One.\n');
      const data = { files: [png('image.png')], getData: () => '', types: ['Files'] };
      await screen.findByText('One.');
      fireEvent.paste(text(), { clipboardData: data });
      await waitFor(() => expect(draft.body()).toMatch(/!\[\[Pasted image \d{14}\.png\]\]/));
    });

    describe('when the web view leaves a copied picture out of the paste', () => {
      const read = vi.fn();
      beforeEach(() => {
        vi.mocked(ipc.attach).mockImplementation(async (_note, name) => ({ target: name, in_library: false }));
        read.mockReset().mockResolvedValue([{ types: ['image/png'], getType: async () => png('') }]);
        vi.stubGlobal('navigator', { ...navigator, userAgent: 'X11; Linux x86_64', clipboard: { read } });
      });
      afterEach(() => vi.unstubAllGlobals());
      const paste = (html = '', plain = '') =>
        fireEvent.paste(text(), {
          clipboardData: {
            files: [],
            getData: (kind: string) => (kind === 'text/html' ? html : kind === 'text/plain' ? plain : ''),
            types: [...(html ? ['text/html'] : []), ...(plain ? ['text/plain'] : [])],
          },
        });

      test.each(['', '<img src="https://example.com/a.png">'])('it is asked for (%s)', async html => {
        const { draft } = await show('One.\n');
        await screen.findByText('One.');
        paste(html);
        await waitFor(() => expect(draft.body()).toMatch(/!\[\[Pasted image \d{14}\.png\]\]/));
      });

      test('words are pasted without asking', async () => {
        const { draft } = await show('One.\n');
        await screen.findByText('One.');
        paste('<p>words</p>', 'words');
        await waitFor(() => expect(draft.body()).toContain('words'));
        expect(read).not.toHaveBeenCalled();
      });

      test('nothing changes when there is none', async () => {
        read.mockRejectedValue(new Error('not allowed'));
        const { draft } = await show('One.\n');
        await screen.findByText('One.');
        paste();
        await waitFor(() => expect(read).toHaveBeenCalled());
        expect(ipc.attach).not.toHaveBeenCalled();
        expect(draft.body()).toBe('One.\n');
      });
    });

    test('files that notes can’t take are named', async () => {
      vi.mocked(ipc.attach).mockRejectedValue(fail('unsupported_file'));
      const { draft, say } = await show('One.\n');
      await screen.findByText('One.');
      const data = { files: [png('notes.docx')], getData: () => '', types: ['Files'] };
      fireEvent.paste(text(), { clipboardData: data });
      await waitFor(() => expect(say).toHaveBeenCalledWith(expect.stringContaining('“notes.docx” isn’t added')));
      expect(draft.body()).toBe('One.\n');
    });

    test('words win over the picture some programs copy with them', async () => {
      await show('One.\n');
      await screen.findByText('One.');
      const data = {
        files: [png('image.png')],
        getData: (kind: string) => (kind === 'text/plain' ? 'words' : ''),
        types: ['Files', 'text/plain'],
      };
      fireEvent.paste(text(), { clipboardData: data });
      expect(ipc.attach).not.toHaveBeenCalled();
    });
  });

  test('ticking a task changes only its box', async () => {
    const { draft } = await show('* [ ] one\n* [x] two\n');
    const [box] = await screen.findAllByRole('checkbox');
    if (box) fireEvent.click(box);
    expect(draft.body()).toBe('* [x] one\n* [x] two\n');
  });

  test('both versions can be compared and kept', async () => {
    const { draft, say } = await show('One two.\n');
    draft.edited(() => documentOf(readNote('One mine.')));
    vi.mocked(ipc.saveNote).mockRejectedValue(fail('conflict'));
    vi.mocked(ipc.readNote).mockResolvedValue(content('One theirs.\n', 'c'));
    await act(async () => void (await draft.save()));
    expect(screen.getByRole('alert')).toHaveTextContent('Another program changed this note');
    fireEvent.click(screen.getByRole('button', { name: 'Compare' }));
    expect(screen.getByText('mine.').tagName).toBe('MARK');
    vi.mocked(ipc.settleConflict).mockResolvedValue('Inbox/Here (my version).md');
    fireEvent.click(screen.getByRole('button', { name: 'Keep both' }));
    await waitFor(() => expect(say).toHaveBeenCalledWith('Yours was saved next to it as “Here (my version)”'));
    expect(ipc.settleConflict).toHaveBeenCalledWith('Inbox/Here.md', 'One mine.\n', 'both');
    expect(draft.body()).toBe('One theirs.\n');
    cleanup();
  });
});

test('comparing lines up equal blocks', () => {
  expect(compareBlocks('a\n\nb\n\nc', 'a\n\nnew\n\nb\n\nd')).toEqual([
    ['a', 'a'],
    ['', 'new'],
    ['b', 'b'],
    ['c', 'd'],
  ]);
  expect(splitChange('one two three', 'one 2 three')).toEqual(['one ', 'two', ' three']);
});

test('no shortcut of the window can take a key from the editor', () => {
  const editor = new Editor({ element: document.createElement('div'), extensions });
  const names = editor.extensionManager.extensions.flatMap(extension => {
    const { name, options, storage } = extension;
    const add = getExtensionField<(() => Record<string, unknown>) | undefined>(extension, 'addKeyboardShortcuts', {
      name,
      options,
      storage,
      editor,
      type: editor.schema.nodes[name] ?? editor.schema.marks[name],
    });
    return Object.keys(add?.() ?? {});
  });
  expect(names).toContain('Mod-b');
  const order = ['Ctrl', 'Alt', 'Shift'];
  for (const name of names) {
    const parts = name.replace('Mod', 'Ctrl').split('-');
    const last = parts.pop() ?? '';
    // Only for Macs, or for keyboards with Cyrillic letters.
    if (!/^[\x20-\x7e]+$/.test(last)) continue;
    const keys = [...order.filter(m => parts.includes(m)), last.length === 1 ? last.toUpperCase() : last].join('+');
    expect(refusal(keys), keys).not.toBeNull();
  }
  editor.destroy();
});
