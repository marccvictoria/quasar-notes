import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { type App, NOTES, openApp, type Point, sleep, WINDOWS } from './driver';

// Writing in the real window: what reaches the file, and what happens when something is in the way.

const home = mkdtempSync(join(tmpdir(), 'quasar-e2e-'));
const vault = join(home, 'documents/Notes');
const shots = process.env.QUASAR_SHOTS;
let app: App;

const file = (path: string) => join(vault, path);
const write = (path: string, text: string) => {
  mkdirSync(dirname(file(path)), { recursive: true });
  writeFileSync(file(path), text);
};
const read = (path: string) => readFileSync(file(path), 'utf8');
const screen = () => app.run<string>('return document.body.innerText');
async function until<T>(what: string, look: () => Promise<T> | T): Promise<NonNullable<T>> {
  for (let tries = 0; ; tries++) {
    const found = await look();
    if (found) return found;
    if (tries > 50) throw new Error(`waited too long for ${what}\n${await screen()}`);
    await sleep(100);
  }
}
const sees = (text: string) => until(`“${text}”`, async () => (await screen()).includes(text));
const hasFile = (path: string, text: string) =>
  until(`${path} to have ${JSON.stringify(text)}`, () => {
    try {
      return read(path) === text;
    } catch {
      return false;
    }
  }).catch(error => {
    throw new Error(`${error.message}\n--- the file has\n${JSON.stringify(read(path))}`);
  });
const spot = (selector: string, text?: string) =>
  until(`${selector} ${text ?? ''}`, () =>
    app.run<Point | null>(
      `const found = [...document.querySelectorAll(args[0])].find(el => !el.closest('[inert]') && (args[1] == null || el.textContent.trim() === args[1]));
       if (!found) return null;
       found.scrollIntoView({ block: 'nearest' });
       const box = await still(found);
       return box.width ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;`,
      selector,
      text ?? null,
    ),
  );
const click = async (selector: string, text?: string, button = 0) => app.mouse([await spot(selector, text)], button);
const type = async (text: string) => {
  for (const key of text) await app.keys(key);
};
const shoot = async (name: string) => {
  if (shots) writeFileSync(join(shots, `${name}.png`), Buffer.from(await app.screenshot(), 'base64'));
};
/** Opens a note and puts the cursor at the end of its text. */
const edit = async (title: string) => {
  await click('.leaf', title);
  await until('the note', () =>
    app.run('return document.querySelector(".pane[data-active=true] .title-edit")?.value === args[0]', title),
  );
  await click('.pane[data-active=true] .tail');
  await until('the cursor', () => app.run('return document.activeElement?.classList.contains("prose") ?? false'));
};

beforeAll(async () => {
  mkdirSync(join(home, 'documents'));
  app = await openApp(home);
  await click('.choices button:nth-child(2)');
  await sees(`Your notes will be in ${NOTES}`);
  await sleep(400);
  await click('button[type=submit]');
  await sees('Notes you write will show up here.');
  write('Inbox/Plain.md', 'One.\n\n* star   list\n* kept\n\n| a | b |\n|---|---|\n| 1 | 2 |\n');
  write('Inbox/Maths.md', '');
  write('Inbox/Links.md', 'See');
  write('Inbox/Blocks.md', '');
  write('Inbox/Clash.md', 'Start.\n');
  write('Inbox/Gone.md', 'Here for now.\n');
  await sees('Gone');
});
afterAll(async () => {
  await app?.close();
  rmSync(home, { recursive: true, force: true });
});

test('typing saves by itself and leaves the rest of the file alone', async () => {
  await edit('Plain');
  const before = read('Inbox/Plain.md');
  await sleep(800);
  expect(read('Inbox/Plain.md')).toBe(before);
  await type('Two.');
  await hasFile('Inbox/Plain.md', `${before}\nTwo.\n`);
});

test('a new line is close to the one above', async () => {
  write('Inbox/Lines.md', 'One\n\n## Part\n\nTwo\n');
  await edit('Lines');
  await app.keys('Enter');
  await type('Three');
  await hasFile('Inbox/Lines.md', 'One\n\n## Part\n\nTwo\n\nThree\n');
  const gap = await app.run<number>(
    `const [above, below] = [...document.querySelectorAll('.pane[data-active=true] .prose > p')].slice(-2).map(p => p.getBoundingClientRect());
     return Math.round(below.top - above.bottom)`,
  );
  expect(gap).toBe(4);
  await shoot('lines');
});

test('empty lines are still there when the note is opened again', async () => {
  write('Inbox/Room.md', 'One\n\nTwo\n');
  await edit('Room');
  for (let i = 0; i < 4; i++) await app.keys('Enter');
  await type('Three');
  await hasFile('Inbox/Room.md', 'One\n\nTwo\n\n\n\n\nThree\n');
  const lines = () =>
    app.run<string[]>(
      `return [...document.querySelectorAll('.pane[data-active=true] .prose > p')].map(p => p.textContent)`,
    );
  const typed = ['One', 'Two', '', '', '', 'Three'];
  expect(await lines()).toEqual(typed);
  await app.keys('Ctrl', 'w');
  await until('the tab to close', async () => !(await lines()).includes('Three'));
  await click('.leaf', 'Room');
  await until('the note', async () => (await lines()).includes('Three'));
  expect(await lines()).toEqual(typed);
  await shoot('empty-lines');
});

test('formulas are drawn while typing, with their own fonts', async () => {
  await edit('Maths');
  await type('The area is $x^2$ here');
  await app.keys('Enter');
  await type('$$');
  await until('the formula field', () => app.run('return document.activeElement?.matches("textarea.tex") ?? false'));
  await type('\\int_0^1 x^2\\,dx = \\frac{1}{3}');
  await until('the preview', () => app.run('return !!document.querySelector(".math-block .katex-display")'));
  await app.keys('Escape');
  await hasFile('Inbox/Maths.md', 'The area is $x^2$ here\n\n$$\n\\int_0^1 x^2\\,dx = \\frac{1}{3}\n$$\n');
  const fonts = await app.run<string[]>(
    `await document.fonts.ready;
     return [...document.fonts].filter(font => font.family.startsWith('KaTeX') && font.status === 'loaded').map(font => font.family)`,
  );
  expect(fonts).toContain('KaTeX_Main');
  expect(fonts).toContain('KaTeX_Math');
  await shoot('formulas');
});

test('a formula with a mistake says so', async () => {
  await click('.math-inline [data-open]');
  await until('the formula field', () => app.run('return document.activeElement?.matches("input.tex") ?? false'));
  await app.keys('Ctrl', 'a');
  await type('\\frac{1');
  await sees('Unexpected end of input');
  await shoot('formula-mistake');
  await app.keys('Ctrl', 'a');
  await type('y^3');
  await app.keys('Enter');
  await until('the new formula', () => read('Inbox/Maths.md').startsWith('The area is $y^3$ here\n'));
});

test('a formula written between two signs is drawn when the cursor leaves', async () => {
  write('Inbox/Between.md', 'Area');
  await edit('Between');
  await type(' $ $');
  await app.keys('Left');
  await type('x^2');
  await sleep(600);
  expect(await app.run('return document.querySelector(".pane[data-active=true] .katex")')).toBeNull();
  await app.keys('Right');
  await hasFile('Inbox/Between.md', 'Area $x^2$');
  await until('the formula', () => app.run('return !!document.querySelector(".pane[data-active=true] .katex")'));
  await type(' and $$');
  await app.keys('Left');
  await type('y');
  await click('.pane[data-active=true] .title-edit');
  await hasFile('Inbox/Between.md', 'Area $x^2$ and $y$');
});

test('the cursor shows while a formula is edited', async () => {
  const caret = () =>
    app.run<string>(
      'const el = document.activeElement; return el.matches(".tex") ? getComputedStyle(el).caretColor : ""',
    );
  await edit('Maths');
  await click('.math-block [data-open]');
  const color = await until('the formula field', caret);
  await shoot('formula-cursor');
  expect(color).toMatch(/^rgb\(/);
  await app.keys('Escape');
  await click('.math-inline [data-open]');
  expect(await until('the formula field', caret)).toMatch(/^rgb\(/);
  await app.keys('Escape');
});

test('the link menu links notes and creates new ones in Atomic', async () => {
  await edit('Links');
  await type(' [[mat');
  await sees('New note: mat');
  await shoot('link-menu');
  await app.keys('Enter');
  await hasFile('Inbox/Links.md', 'See [[Maths]]');
  await type('and [[Tangent lines');
  await sees('Goes to Atomic');
  await app.keys('Enter');
  await hasFile('Inbox/Links.md', 'See [[Maths]] and [[Tangent lines]]');
  expect(read('Atomic/Tangent lines.md')).toBe('');
  await click('.prose a.link', 'Maths');
  await sees('Linked from');
  expect(await app.run('return document.querySelector(".pane[data-active=true] .title-edit").value')).toBe('Maths');
});

test('a link to a missing note creates it in Atomic, and the keyboard goes on writing', async () => {
  write('Inbox/Imported.md', '[[Squeeze theorem]] and [[Integrals or Maths]]\n');
  await click('.leaf', 'Imported');
  await until('the note', () =>
    app.run('return document.querySelector(".pane[data-active=true] .title-edit")?.value === "Imported"'),
  );
  await sleep(300);
  await click('.pane[data-active=true] .prose a.link', 'Squeeze theorem');
  await until('the new note', () => {
    try {
      return read('Atomic/Squeeze theorem.md') === '';
    } catch {
      return false;
    }
  });
  await sees('“Squeeze theorem” created in Atomic');
  await until('the cursor', () => app.run('return document.activeElement?.classList.contains("prose") ?? false'));
  await type('Between two others');
  await hasFile('Atomic/Squeeze theorem.md', 'Between two others\n');
  // Back in the first note, only with keys: open it again and start typing.
  await app.keys('Ctrl', '[');
  await until('the first note', () =>
    app.run('return document.querySelector(".pane[data-active=true] .title-edit")?.value === "Imported"'),
  );
  await click('.pane[data-active=true] .title-edit');
  await app.keys('Enter');
  await app.keys('Right');
  await app.keys('Ctrl', 'Enter');
  await until('the note it leads to', () =>
    app.run(
      'return document.querySelector(".pane[data-active=true] .title-edit")?.value === "Squeeze theorem" && document.activeElement?.matches(".pane[data-active=true] .prose")',
    ),
  );
  await type('So: ');
  await hasFile('Atomic/Squeeze theorem.md', 'So: Between two others\n');
  expect(read('Inbox/Imported.md')).toBe('[[Squeeze theorem]] and [[Integrals or Maths]]\n');
  // Search is for the keyboard too.
  await app.keys('Ctrl', 'k');
  await until('search', () => app.run('return document.activeElement?.closest(".palette") != null'));
  await type('Plain');
  await until('the note in the list', () =>
    app.run('return document.querySelector(".palette .hits button strong")?.textContent === "Plain"'),
  );
  await app.keys('Enter');
  await until('the cursor in it', () =>
    app.run(
      'return document.querySelector(".pane[data-active=true] .title-edit")?.value === "Plain" && document.activeElement?.matches(".pane[data-active=true] .prose")',
    ),
  );
  await sleep(400);
  expect(await app.run('return document.activeElement?.matches(".pane[data-active=true] .prose")')).toBe(true);
  // The same goes for a note that is open already.
  await app.run('document.activeElement.blur()');
  await app.keys('Ctrl', 'k');
  await sleep(400);
  await type('Plain');
  await sleep(400);
  await app.keys('Enter');
  await sleep(600);
  expect(await app.run('return document.activeElement?.matches(".pane[data-active=true] .prose")')).toBe(true);
});

test('Back and Forward keep the keyboard in the note', async () => {
  write('Inbox/From.md', 'To [[Reach]].\n');
  write('Inbox/Reach.md', 'Here.\n');
  await edit('From');
  for (let i = 0; i < 3; i++) await app.keys('Left');
  await app.keys('Ctrl', 'Enter');
  const reaches = (title: string) =>
    until(`the cursor in ${title}`, () =>
      app.run(
        `const pane = document.querySelector('.pane[data-active=true]');
         return pane.querySelector('.title-edit')?.value === args[0] && document.activeElement === pane.querySelector('.prose')`,
        title,
      ),
    );
  await reaches('Reach');
  await app.keys('Ctrl', '[');
  await reaches('From');
  await type('Go. ');
  await hasFile('Inbox/From.md', 'Go. To [[Reach]].\n');
  await app.keys('Ctrl', ']');
  await reaches('Reach');
  await type('Now ');
  await hasFile('Inbox/Reach.md', 'Now Here.\n');
  // The same link once more, in a tab of its own.
  const tabs = () => app.run<number>('return document.querySelectorAll("[role=tab]").length');
  const before = await tabs();
  await app.keys('Ctrl', '[');
  await reaches('From');
  for (let i = 0; i < 8; i++) await app.keys('Right');
  await app.keys('Ctrl', 'Shift', 'Enter');
  await reaches('Reach');
  expect(await tabs()).toBe(before + 1);
  await app.keys('Ctrl', 'w');
  await reaches('From');
  await app.keys('Ctrl', ']');
  await reaches('Reach');
  for (let i = 0; i < 4; i++) await app.keys('Right');
  // Another tab and back, where the cursor is still in its place.
  await app.keys('Ctrl', 't');
  await app.keys('Ctrl', 'Tab');
  await app.keys('Ctrl', 'Shift', 'Tab');
  await app.keys('Ctrl', 'w');
  await reaches('Reach');
  await type('or ');
  await hasFile('Inbox/Reach.md', 'Now or Here.\n');
});

test('an unindented line below a list stands on its own, and the file stays as it is', async () => {
  const text = '- models\n- more models\nOrchestration\n- agents\nStorage\n- one\n';
  write('Inbox/Stack.md', text);
  await edit('Stack');
  const blocks = await app.run<string[]>(
    `return [...document.querySelector('.pane[data-active=true] .prose').children].map(el => el.tagName + ' ' + el.innerText.trim().replace(/\\s+/g, ' '))`,
  );
  expect(blocks.slice(0, 5)).toEqual(['UL models more models', 'P Orchestration', 'UL agents', 'P Storage', 'UL one']);
  const gaps = await app.run<number[]>(
    `const boxes = [...document.querySelector('.pane[data-active=true] .prose').children].slice(0, 3).map(el => el.getBoundingClientRect());
     return [boxes[1].top - boxes[0].bottom, boxes[2].top - boxes[1].bottom].map(Math.round)`,
  );
  // A line is closer to the list it introduces than to the one before.
  expect(gaps[1]).toBe(4);
  expect(gaps[0]).toBeGreaterThan(4);
  await shoot('lists');
  await sleep(600);
  expect(read('Inbox/Stack.md')).toBe(text);
});

test('a table is made and filled with the keyboard, and changed from its menu', async () => {
  write('Inbox/Table.md', '');
  await edit('Table');
  await type('/table');
  await app.keys('Enter');
  await until('the table', () => app.run('return !!document.querySelector(".pane[data-active=true] .table.in-use")'));
  for (const words of ['Name', 'Size', 'one', '1', 'two', '2', 'three']) {
    await type(words);
    if (words !== 'three') await app.keys('Tab');
  }
  await hasFile(
    'Inbox/Table.md',
    '| Name  | Size |\n| ----- | ---- |\n| one   | 1    |\n| two   | 2    |\n| three |      |\n',
  );
  await app.keys('Up');
  await type('+');
  await until(
    'the row above',
    () => /\| t?w?o?\+?t?w?o? +\| 2/.test(read('Inbox/Table.md')) && read('Inbox/Table.md').includes('+'),
  );
  await app.keys('Backspace');
  await click('.pane[data-active=true] .table-more');
  await until('the menu', () => app.run('return !!document.querySelector("[role=menu]")'));
  await sleep(300);
  await shoot('table-menu');
  await click('[role=menu] button', 'Delete row');
  await hasFile('Inbox/Table.md', '| Name  | Size |\n| ----- | ---- |\n| one   | 1    |\n| three |      |\n');
  await click('.pane[data-active=true] [data-adds=column]');
  await type('Note');
  await until('the column', () => /^\| Name +\| Size \| Note \|\n/.test(read('Inbox/Table.md')));
  // Down and out of the table, then on with the text.
  for (let i = 0; i < 3; i++) await app.keys('Down');
  await type('After');
  await until('the text below', () => read('Inbox/Table.md').endsWith('|\n\nAfter\n'));
  await shoot('table');
});

test('blocks can be added from the menu', async () => {
  await edit('Blocks');
  await type('/flash');
  await app.keys('Enter');
  await until('the question field', () =>
    app.run('return document.activeElement?.matches(".card-q textarea") ?? false'),
  );
  await type('What is a limit?');
  await app.keys('Enter');
  await until('the answer field', () => app.run('return document.activeElement?.matches(".card-a textarea") ?? false'));
  await type('What $f(x)$ approaches');
  await app.keys('Enter');
  await until('the cursor', () => app.run('return document.activeElement?.classList.contains("prose") ?? false'));
  await type('/callout');
  await app.keys('Enter');
  await type('Remember');
  await until('both blocks', () => read('Inbox/Blocks.md').includes('Remember'));
  expect(read('Inbox/Blocks.md')).toMatch(
    /^```quasar-card\nid: c[\da-f]{12}\nq: What is a limit\?\na: What \$f\(x\)\$ approaches\n```\n\n> \[!note\]\n> Remember\n$/,
  );
  await shoot('blocks');
});

test('renaming from the title renames the file and its links', async () => {
  await click('.leaf', 'Maths');
  await until('the note', () =>
    app.run('return document.querySelector(".pane[data-active=true] .title-edit")?.value === "Maths"'),
  );
  await click('.pane[data-active=true] .title-edit');
  await app.keys('Ctrl', 'a');
  await type('Integrals');
  await app.keys('Enter');
  await hasFile('Inbox/Links.md', 'See [[Integrals]] and [[Tangent lines]]');
  expect(read('Inbox/Integrals.md')).toContain('y^3');
});

test('two versions are both kept until the user chooses', async () => {
  await edit('Clash');
  // The rename before this reads the vault again a little later, which saves open notes.
  // Saved text can't conflict, so that has to be over first.
  await sleep(1500);
  await type(' Mine.');
  write('Inbox/Clash.md', 'Start, says another program.\n');
  await sees('Another program changed this note');
  expect(read('Inbox/Clash.md')).toBe('Start, says another program.\n');
  await click('.trouble button', 'Compare');
  await sees('Start, says another program.');
  await sleep(500);
  await shoot('compare');
  await click('.compare button', 'Keep both');
  await sees('Yours was saved next to it as “Clash (my version)”');
  await hasFile('Inbox/Clash (my version).md', 'Start. Mine.\n');
  expect(read('Inbox/Clash.md')).toBe('Start, says another program.\n');
  await sees('Start, says another program.');
  // The new note moves the ones below it, and the next test would click the wrong one.
  await spot('.leaf', 'Clash (my version)');
});

test('a note whose file disappears can be saved again', async () => {
  await edit('Gone');
  await sleep(1500);
  rmSync(file('Inbox/Gone.md'));
  await sees('This note’s file is gone');
  await shoot('gone');
  await click('.trouble button', 'Save it again');
  await hasFile('Inbox/Gone.md', 'Here for now.\n');
});

test('everything a note can hold is shown, in both themes', async () => {
  const note = [
    '# Heading one',
    'Text with **bold**, *italic*, `code`, ~~old~~, a [[Plain]] link, https://example.com and $e^{i\\pi}$.[^1]',
    '## Heading two',
    '- [ ] open\n- [x] done',
    '1. first\n2. second\n   - nested',
    '> A quote',
    '> [!tip] Remember\n> The callout’s text',
    '```js\nconst a = 1;\n```',
    '$$\n\\sum_{k=1}^n k = \\frac{n(n+1)}{2}\n$$',
    "```quasar-card\nid: cabc\nq: What does $f'(x)$ measure?\na: The slope\n```",
    '```quasar-question\nid: cdef\nq: Is $1 < 2$?\noptions:\n  - Yes\n  - No\nanswer: 0\nwhy: One is less.\n```',
    '```quasar-js title="Area"\nplot(x => x * x);\n```',
    '| a | b |\n|---|---|\n| 1 | 2 |',
    '[^1]: A footnote',
  ];
  const text = `${note.join('\n\n')}\n`;
  write('Inbox/All.md', text);
  await click('.leaf', 'All');
  await sees('hasn’t run on this computer yet');
  await shoot('all-light-top');
  const scroll = (top: number) =>
    app.run('document.querySelector(".pane[data-active=true] .content").scrollTop = args[0]; return null', top);
  await scroll(700);
  await shoot('all-light-end');
  const theme = async (name: string) => {
    await click('.me');
    await sleep(400);
    await click('.segmented button', name);
    await app.keys('Escape');
    await sleep(600);
  };
  await theme('Dark');
  await shoot('all-dark-end');
  await scroll(0);
  await shoot('all-dark-top');
  await theme('Light');
  expect(read('Inbox/All.md')).toBe(text);
});

test('a long note opens and takes typing without delay', async () => {
  const part = 'Some *text* with $x^2$ and [[Plain]].\n\n- one\n- two\n\n$$\n\\int x\n$$\n\n';
  write('Inbox/Long.md', part.repeat(400));
  await spot('.leaf', 'Long');
  const started = Date.now();
  await edit('Long');
  const opened = Date.now() - started;
  const slowest = await app.run<number>(
    `const frames = []; let last = performance.now(), on = true;
     const tick = now => { frames.push(now - last); last = now; if (on) requestAnimationFrame(tick); };
     requestAnimationFrame(tick);
     for (const key of 'typing quickly') { document.execCommand('insertText', false, key); await new Promise(r => setTimeout(r, 60)); }
     await new Promise(r => setTimeout(r, 900));
     on = false;
     return Math.max(...frames.slice(1));`,
  );
  if (shots) writeFileSync(join(shots, 'speed.txt'), `opened in ${opened} ms, slowest frame ${slowest} ms\n`);
  await until('the words', () => read('Inbox/Long.md').includes('typing quickly'));
  expect(opened).toBeLessThan(5000);
  expect(slowest).toBeLessThan(500);
});

test('a heading shows its signs under the cursor, and they can be changed', async () => {
  write('Inbox/Headings.md', '# Heading one\n\nSome text.\n\n## Heading two\n');
  await sees('Headings');
  await edit('Headings');
  const signs = () =>
    app.run<string[]>(
      `return [...document.querySelectorAll('.pane[data-active=true] .prose :is(h1, h2, h3)')]
        .map(el => getComputedStyle(el, '::before').content)`,
    );
  const left = (selector: string) =>
    until(selector, () =>
      app.run<Point | null>(
        `const box = document.querySelector(args[0])?.getBoundingClientRect();
         return box ? { x: box.x + 6, y: box.y + box.height / 2 } : null;`,
        `.pane[data-active=true] .prose ${selector}`,
      ),
    );
  expect(await signs()).toEqual(['none', 'none']);
  await app.mouse([await left('h1')]);
  await until('the signs', async () => (await signs())[0] === '"# "');
  expect(await app.run('return getSelection().isCollapsed')).toBe(true);
  await shoot('heading-signs');
  // A click on the signs themselves puts the cursor behind them.
  await app.mouse([await left('h1')]);
  await type('#');
  await hasFile('Inbox/Headings.md', '## Heading one\n\nSome text.\n\n## Heading two\n');
  await shoot('heading-more');
  await type('A ');
  await hasFile('Inbox/Headings.md', '## A Heading one\n\nSome text.\n\n## Heading two\n');
  await click('.pane[data-active=true] .prose p', 'Some text.');
  await until('the signs to go', async () => (await signs()).every(content => content === 'none'));
  await app.mouse([await left('h2:last-of-type')]);
  await until('the signs', async () => (await signs())[1] === '"## "');
  await app.keys('\uE011');
  await app.keys('\uE003');
  await hasFile('Inbox/Headings.md', '## A Heading one\n\nSome text.\n\n# Heading two\n');
  await click('.pane[data-active=true] .tail');
  await type('# ');
  await until('the signs of an empty heading', async () => (await signs()).at(-1) === '"# "');
  await shoot('heading-empty');
  await type('#New');
  await until('the new heading', () => read('Inbox/Headings.md').endsWith('\n\n## New\n'));
});

test('closing asks first when a note can’t be saved', async () => {
  const close = () => app.run(`setTimeout(() => window.__TAURI_INTERNALS__.invoke('e2e_close')); return null`);
  await edit('Plain');
  // Windows doesn't keep folders from changing this way, only files.
  const [locked, mode] = WINDOWS ? ['Inbox/Plain.md', 0o666] : ['Inbox', 0o755];
  chmodSync(file(locked), 0o555);
  try {
    await type(' Kept.');
    await sees('Your last changes aren’t saved');
    await sees('You don’t have permission to change files there.');
    await close();
    await sees('Close without saving?');
    await sleep(400);
    await shoot('closing');
    await click('.ask button', 'Keep open');
    await until('the question to go', () => app.run('return !document.querySelector(".ask")'));
    // Asking again must ask again, not close.
    await close();
    await sees('Close without saving?');
    await sleep(400);
    await click('.ask button', 'Keep open');
  } finally {
    chmodSync(file(locked), mode);
  }
  await click('.trouble button', 'Try again');
  await until('the text', () => read('Inbox/Plain.md').includes(' Kept.'));
  await until('the notice to go', () => app.run('return !document.querySelector(".trouble")'));
});

test('closing the window saves the last words', async () => {
  await edit('Plain');
  await type('Last.');
  // The window goes away before it can answer.
  await app.run(`setTimeout(() => window.__TAURI_INTERNALS__.invoke('e2e_close')); return null`);
  await until('the last words', () => read('Inbox/Plain.md').endsWith('Last.\n'));
  await until('the window to close', () =>
    app.run('return 1').then(
      () => false,
      () => true,
    ),
  );
  await app.close().catch(() => {});
  app = await openApp(home);
  await sees('Plain');
});
