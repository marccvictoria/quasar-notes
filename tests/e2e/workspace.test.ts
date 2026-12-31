import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { type App, NOTES, openApp, type Point, sleep } from './driver';

// The everyday jobs, done in the real window with real files, mouse and keys.

/** Where to put pictures of the window, for looking at by hand. */
const shots = process.env.QUASAR_SHOTS;
const home = mkdtempSync(join(tmpdir(), 'quasar-e2e-'));
const vault = join(home, 'documents/Notes');
let app: App;

const file = (path: string) => join(vault, path);
const write = (path: string, text: string | Buffer) => {
  mkdirSync(dirname(file(path)), { recursive: true });
  writeFileSync(file(path), text);
};
const read = (path: string) => readFileSync(file(path), 'utf8');

async function until<T>(what: string, look: () => Promise<T> | T): Promise<NonNullable<T>> {
  for (let tries = 0; ; tries++) {
    const found = await look();
    if (found) return found;
    if (tries > 50) throw new Error(`waited too long for ${what}\n${await screen()}`);
    await sleep(100);
  }
}
const screen = () => app.run<string>('return document.body.innerText');
const sees = (text: string) => until(`“${text}”`, async () => (await screen()).includes(text));

/** The middle of an element, found by selector and exact text. */
const spot = (selector: string, text?: string) =>
  until(`${selector} ${text ?? ''}`, () =>
    app.run<Point | null>(
      `const found = [...document.querySelectorAll(args[0])].find(el => args[1] == null || el.textContent.trim() === args[1]);
       if (!found) return null;
       found.scrollIntoView({ block: 'nearest' });
       const box = await still(found);
       return box.width ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;`,
      selector,
      text ?? null,
    ),
  );
const click = async (selector: string, text?: string, button = 0) => app.mouse([await spot(selector, text)], button);
/** Through the row's button: after a right-click, WebKit's driver sends a false click and no more pointer events. */
const choose = async (row: string, action: string) => {
  await click(`[aria-label="Actions for ${row}"]`);
  // Once the menu has grown to its full size, the item is where it seems to be.
  await spot('.context button span', action);
  await sleep(300);
  await click('.context button span', action);
};
const type = async (text: string) => {
  for (const key of text) await app.keys(key);
};
const rename = async (text: string) => {
  await until('the name field', () => app.run('return document.activeElement?.matches(".naming input") ?? false'));
  await app.keys('Ctrl', 'a');
  await type(text);
  await app.keys('Enter');
  await until('the name to be saved', () => app.run('return !document.querySelector(".naming")'));
};
/** The sidebar's rows from top to bottom. */
const rows = () =>
  app.run<string[]>('return [...document.querySelectorAll(".tree [data-key]")].map(row => row.dataset.key)');
const tabs = () =>
  app.run<string[]>('return [...document.querySelectorAll("[role=tab]")].map(tab => tab.textContent.trim())');

beforeAll(async () => {
  mkdirSync(join(home, 'documents'));
  app = await openApp(home);
});
afterAll(async () => {
  await app?.close();
  rmSync(home, { recursive: true, force: true });
});

test('the first launch creates a vault', async () => {
  await sees('Where are your notes?');
  await click('.choices button:nth-child(2)');
  await sees('New vault');
  await sees(`Your notes will be in ${NOTES}`);
  await sleep(400);
  await click('button[type=submit]');
  await sees('Notes you write will show up here.');
  expect(existsSync(file('.quasar/vault.json'))).toBe(true);
});

test('only folders the user chose can be opened', async () => {
  const code = await app.run<string>(
    `return window.__TAURI_INTERNALS__.invoke('open_vault', { path: '/etc', history: { use: 'ask' } }).then(() => 'opened', e => e.code)`,
  );
  expect(code).toBe('not_allowed');
});

describe('managing notes', () => {
  test('a new note goes to the top of the vault, without a folder, and takes the name typed', async () => {
    await click('[aria-label="New note"]');
    await rename('Riemann sums');
    expect(read('Riemann sums.md')).toBe('');
    expect(await tabs()).toEqual(['Riemann sums']);
  });

  test('changes made outside appear', async () => {
    write('Calculus/Limits.md', 'What a function approaches. See [[Riemann sums]].\n');
    write('Calculus/Area.md', 'Below the curve.\n');
    await until('both notes', async () => (await rows()).length === 4);
    expect(await rows()).toEqual(['Calculus/', 'Calculus/Area.md', 'Calculus/Limits.md', 'Riemann sums.md']);
    await sees('Linked from');
    write('Riemann sums.md', 'Written by another program.\n');
    await sees('Written by another program.');
  });

  test('renaming updates links, and undo puts everything back', async () => {
    await click('.row', 'Riemann sums');
    await app.keys('F2');
    await rename('Sums');
    await sees('Renamed, and updated links in 1 note');
    expect(read('Calculus/Limits.md')).toBe('What a function approaches. See [[Sums]].\n');
    expect(await tabs()).toEqual(['Sums']);
    await app.keys('Ctrl', 'z');
    await until('the old name', async () => (await rows()).includes('Riemann sums.md'));
    expect(read('Calculus/Limits.md')).toBe('What a function approaches. See [[Riemann sums]].\n');
    expect(read('Riemann sums.md')).toBe('Written by another program.\n');
    expect(await tabs()).toEqual(['Riemann sums']);
  });

  test('a taken name is refused where it was typed', async () => {
    await click('.row', 'Area');
    await app.keys('F2');
    await until('the name field', () => app.run('return !!document.querySelector(".naming input")'));
    await app.keys('Ctrl', 'a');
    await type('Limits');
    await app.keys('Enter');
    await sees('Calculus already has a note called “Limits”.');
    await app.keys('Escape');
    await until('the field to close', () => app.run('return !document.querySelector(".naming")'));
    expect(existsSync(file('Calculus/Area.md'))).toBe(true);
  });

  test('dragging moves a note into a folder', async () => {
    const [from, to] = [await spot('.row', 'Riemann sums'), await spot('.row.folder', 'Calculus')];
    await app.mouse([from, { x: from.x + 10, y: from.y + 12 }, to, to]);
    await until('the move', () => existsSync(file('Calculus/Riemann sums.md')));
    await sees('Moved to Calculus');
    await app.keys('Ctrl', 'z');
    await until('the way back', () => existsSync(file('Riemann sums.md')));
  });

  test('dragging beside a note sets a custom order, which waits while names decide', async () => {
    const [from, to] = [await spot('.row', 'Limits'), await spot('.row', 'Area')];
    await app.mouse([from, { x: from.x, y: from.y - 10 }, { x: to.x, y: to.y - 9 }, { x: to.x, y: to.y - 10 }]);
    await until('the new order', async () => (await rows()).at(1) === 'Calculus/Limits.md');
    expect(JSON.parse(read('.quasar/order.json'))).toEqual({ Calculus: ['Limits.md', 'Area.md'] });
    await choose('Calculus', 'Sort by name');
    await until('the old order', async () => (await rows()).at(2) === 'Calculus/Limits.md');
    await choose('Calculus', 'Custom order');
    await until('the custom order', async () => (await rows()).at(1) === 'Calculus/Limits.md');
    await choose('Calculus', 'Sort by name');
    await until('the order by name', async () => (await rows()).at(2) === 'Calculus/Limits.md');
  });

  test('a stage goes into the frontmatter', async () => {
    await choose('Area', 'Permanent');
    await sees('Stage changed to Permanent');
    expect(read('Calculus/Area.md')).toBe('---\nstage: permanent\n---\nBelow the curve.\n');
    await app.keys('Ctrl', 'z');
    await until('the old text', () => read('Calculus/Area.md') === 'Below the curve.\n');
    // Choosing it a second time takes it away.
    await choose('Area', 'Daily');
    await until('the stage', () => read('Calculus/Area.md').includes('stage: daily'));
    await choose('Area', 'Daily');
    await sees('Stage removed');
    expect(read('Calculus/Area.md')).toBe('Below the curve.\n');
  });

  test('several notes are selected, moved and deleted together', async () => {
    const selected = () =>
      app.run<string[]>(
        'return [...document.querySelectorAll(".tree [data-key][aria-pressed=true]")].map(row => row.dataset.key)',
      );
    const before = await tabs();
    await app.holding('Ctrl', () => click('.row', 'Area'));
    await app.holding('Ctrl', () => click('.row', 'Riemann sums'));
    await sees('2 selected');
    expect(await selected()).toEqual(['Calculus/Area.md', 'Riemann sums.md']);
    expect(await tabs()).toEqual(before);
    if (shots) writeFileSync(join(shots, 'selected-rows.png'), Buffer.from(await app.screenshot(), 'base64'));
    await app.holding('Ctrl', () => click('.row', 'Area'));
    expect(await selected()).toEqual(['Riemann sums.md']);
    // From the row clicked last to this one.
    const all = ['Calculus/Area.md', 'Calculus/Limits.md', 'Riemann sums.md'];
    await app.holding('Shift', () => click('.row', 'Riemann sums'));
    expect(await selected()).toEqual(all);
    await app.keys('Escape');
    expect(await selected()).toEqual([]);

    await app.holding('Shift', () => click('.row', 'Riemann sums'));
    await app.keys('Delete');
    await sees('3 notes moved to Trash');
    expect(all.some(path => existsSync(file(path)))).toBe(false);
    await app.keys('Ctrl', 'z');
    await until('all three', () => all.every(path => existsSync(file(path))));
    await until('their rows', async () => (await rows()).length === 4);

    await app.holding('Ctrl', () => click('.row', 'Area'));
    await app.holding('Ctrl', () => click('.row', 'Limits'));
    const [from, to] = [await spot('.row', 'Limits'), await spot('.row', 'Riemann sums')];
    await app.mouse([from, { x: from.x, y: from.y + 12 }, { x: to.x, y: to.y + 8 }, { x: to.x, y: to.y + 9 }]);
    await sees('2 notes moved to the top of the vault');
    // The message can come before the list is read again.
    await until('their new rows', async () => (await rows()).at(1) === 'Riemann sums.md');
    expect(await rows()).toEqual(['Calculus/', 'Riemann sums.md', 'Area.md', 'Limits.md']);
    await app.keys('Ctrl', 'z');
    await until('the old places', () => all.every(path => existsSync(file(path))));
    await until('the old rows', async () => (await rows()).at(1) === 'Calculus/Area.md');
  });

  test('the trash keeps things until it is emptied', async () => {
    await choose('Calculus', 'Move to Trash');
    await sees('“Calculus” and 2 notes moved to Trash');
    expect(existsSync(file('Calculus'))).toBe(false);
    await click('.trash-row');
    await sees('Folder with 2 notes, from the top of the vault');
    await click('[aria-label="Restore Calculus"]');
    await sees('“Calculus” restored');
    expect(read('Calculus/Area.md')).toBe('Below the curve.\n');

    await click('.row', 'Area');
    await app.keys('Delete');
    await click('.trash-row');
    await click('.trash button', 'Empty trash…');
    await sees('Delete 1 note for good?');
    await sleep(400);
    await click('.danger');
    await sees('The trash is empty.');
    expect(existsSync(file('.quasar/trash'))).toBe(false);
    expect(existsSync(file('Calculus/Limits.md'))).toBe(true);
  });

  test('a note can go to Atomic while the folder is hidden', async () => {
    await choose('Limits', 'Move to…');
    await sleep(400);
    await type('atomic');
    await app.keys('Enter');
    await sees('That folder is hidden, but links and search still find the note');
    expect(existsSync(file('Atomic/Limits.md'))).toBe(true);
    expect((await rows()).some(row => row.startsWith('Atomic'))).toBe(false);
  });
});

test('search finds text and creates notes', async () => {
  await app.keys('Ctrl', 'k');
  await until('the search field', () => app.run('return !!document.activeElement?.closest(".palette")'));
  await type('approach');
  await sees('What a function approaches.');
  await app.keys('Ctrl', 'Enter');
  await until('the note', async () => (await tabs()).includes('Limits'));
  await app.keys('Ctrl', 'k');
  await sleep(300);
  await type('Fresh idea');
  await sees('New note: Fresh idea');
  await app.keys('Enter');
  await until('the file', () => existsSync(file('Fresh idea.md')));
  await until('its tab', async () => (await tabs()).includes('Fresh idea'));
});

test('files that can’t be shown are left alone', async () => {
  const bytes = Buffer.from([0xff, 0xfe, 0x00, 0x41]);
  write('Odd.md', bytes);
  await click('.row', 'Odd');
  await sees('This file isn’t plain text, so Quasar can’t show it.');
  expect(readFileSync(file('Odd.md'))).toEqual(bytes);
  renameSync(file('Odd.md'), join(home, 'odd'));
  await sees('This note isn’t here any more.');
  await click('.unreadable button', 'Close tab');
  await until('the tab to go', async () => !(await tabs()).includes('Odd'));
});

test('tabs, settings and closed folders survive a restart', async () => {
  // The trash comes back as a dashboard.
  const before = (await tabs()).map(tab => (tab === 'Trash' ? 'Dashboard' : tab));
  expect(before.length).toBeGreaterThan(0);
  write('Calculus/Kept.md', '');
  await until('the note', async () => (await rows()).includes('Calculus/Kept.md'));
  await click('.row.folder', 'Calculus');
  await click('.me');
  await sleep(400);
  await click('.segmented button', 'Dark');
  await until('the dark theme', () => app.run(`return document.documentElement.dataset.theme === 'dark'`));
  await sleep(900);
  await app.close();
  app = await openApp(home);
  await until('the tabs', async () => (await tabs()).length);
  expect(await tabs()).toEqual(before);
  expect(await app.run('return document.documentElement.dataset.theme')).toBe('dark');
  expect(await rows()).toEqual(['Calculus/', 'Fresh idea.md', 'Riemann sums.md']);
});

test('tab shortcuts work', async () => {
  const before = await tabs();
  await app.keys('Ctrl', 't');
  await until('a new tab', async () => (await tabs()).length === before.length + 1);
  await app.keys('Ctrl', 'w');
  await until('one tab fewer', async () => (await tabs()).length === before.length);
  await app.keys('Ctrl', 'Shift', 't');
  await until('the tab again', async () => (await tabs()).length === before.length + 1);
  const front = () => app.run<number>('return [...document.querySelectorAll(".tab")].findIndex(t => t.dataset.active)');
  const start = await front();
  const all = before.length + 1;
  await app.keys('Ctrl', 'Tab');
  await until('the next tab', async () => (await front()) === (start + 1) % all);
  await app.keys('Ctrl', 'Shift', 'Tab');
  await until('the tab before', async () => (await front()) === start);
  // Around the end, and back.
  for (let i = 0; i < all; i++) {
    await app.keys('Ctrl', 'Tab');
    await until('the next tab', async () => (await front()) === (start + i + 1) % all);
  }
});

describe('open folders', () => {
  const places = async () => (await rows()).filter(row => /^Part \d\/$/.test(row)).map(row => row.at(-2));
  const drag = async (row: string, at: () => Promise<Point>) => {
    const from = await spot('.row.folder', row);
    const to = await at();
    await app.mouse([from, { x: from.x, y: from.y + 12 }, { x: to.x, y: to.y - 1 }, to]);
  };
  const bottomOf = (selector: string) => () =>
    app.run<Point>(
      `const box = document.querySelector(args[0]).getBoundingClientRect(); return { x: box.x + 90, y: box.bottom };`,
      selector,
    );
  beforeAll(async () => {
    for (const n of [1, 2, 3]) for (const name of ['a', 'b']) write(`Part ${n}/${n}${name}.md`, '');
    await until('the folders', async () => (await rows()).includes('Part 3/3b.md'));
  });

  test('a folder goes after the last one, by its end or the space below', async () => {
    expect(await places()).toEqual(['1', '2', '3']);
    const end = bottomOf('[data-drop="Part 3"]');
    await drag('Part 1', async () => {
      const { x, y } = await end();
      return { x, y: y - 5 };
    });
    await until('part 1 last', async () => (await places()).join('') === '231');
    // Below everything, where only empty space is.
    const below = bottomOf('.tree');
    await drag('Part 2', async () => {
      const { x, y } = await below();
      return { x, y: y - 8 };
    });
    await until('part 2 last', async () => (await places()).join('') === '312');
    // The notes stayed in their folders.
    expect(existsSync(file('Part 1/1a.md')) && existsSync(file('Part 2/2b.md'))).toBe(true);
  });

  test('the line shows below what is in the open folder', async () => {
    const from = await spot('.row.folder', 'Part 3');
    const target = `const el = document.querySelector('[data-drop="Part 1"]'); const box = el.getBoundingClientRect();`;
    const to = await app.run<Point>(`${target} return { x: box.x + 90, y: box.bottom - 5 };`);
    await app.run(
      `const row = document.querySelector('[data-key="Part 3/"]');
       // A pointer the browser doesn't know can't be captured.
       row.setPointerCapture = () => {};
       const send = (type, x, y) => row.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y }));
       send('pointerdown', args[0].x, args[0].y); send('pointermove', args[0].x, args[0].y + 12); send('pointermove', args[1].x, args[1].y);`,
      from,
      to,
    );
    await sleep(200);
    if (shots) writeFileSync(join(shots, 'folder-drag.png'), Buffer.from(await app.screenshot(), 'base64'));
    expect(
      await app.run(
        'return [...document.querySelectorAll("[data-mark]")].map(el => [el.dataset.drop, el.dataset.mark])',
      ),
    ).toEqual([['Part 1', 'after']]);
    await app.keys('Escape');
    await until('the line to go', () => app.run('return !document.querySelector("[data-mark]")'));
    expect((await places()).join('')).toBe('312');
  });

  test('the sort menu stays and switches between names and the user’s order', async () => {
    const pick = async (name: string) => {
      await click('[aria-label="Sort"]');
      await spot('.context button span', name);
      await sleep(300);
      if (shots) writeFileSync(join(shots, 'sort-menu.png'), Buffer.from(await app.screenshot(), 'base64'));
      await click('.context button span', name);
    };
    await pick('Sort by name');
    await until('names', async () => (await places()).join('') === '123');
    await pick('Custom order');
    await until('the custom order', async () => (await places()).join('') === '312');
  });
});

test('a tab has a menu, and a note can be deleted from it or with a shortcut', async () => {
  write('Old one.md', 'One');
  write('Old two.md', 'Two');
  const titles = () => tabs().then(all => all.join());
  const front = (title: string) =>
    until(title, () =>
      app.run('return document.querySelector(".pane[data-active=true] .title-edit")?.value === args[0]', title),
    );
  await click('.leaf', 'Old one');
  await front('Old one');
  // WebKit's driver sends no more pointer events after a right-click, so the menu key does it.
  const menu = async (title: string) => {
    // A tab that changed sides is still leaving the other one.
    await sleep(500);
    await app.run(
      `const tab = [...document.querySelectorAll('[role=tab]')].find(el => el.textContent.trim() === args[0]);
       tab.focus();
       tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));`,
      title,
    );
    await spot('.context button span');
    await sleep(300);
    if (shots) writeFileSync(join(shots, 'tab-menu.png'), Buffer.from(await app.screenshot(), 'base64'));
  };
  await menu('Old one');
  await click('.context button span', 'Open in split view');
  await until('two panes', () => app.run('return document.querySelector(".panes[data-split]") !== null'));
  await menu('Old one');
  await click('.context button span', 'Close split view');
  await until('one pane', () => app.run('return document.querySelector(".panes[data-split]") === null'));
  await menu('Old one');
  await click('.context button span', 'Delete note');
  await until('the note to go', () => !existsSync(file('Old one.md')));
  await until('the tab to close', async () => !(await titles()).includes('Old one'));
  await sees('“Old one” moved to Trash');
  await sleep(600);
  await click('.toast button', 'Undo');
  await until('the note to come back', () => existsSync(file('Old one.md')));
  await front('Old one');

  await click('.leaf', 'Old two');
  await front('Old two');
  await click('.pane[data-active=true] .tail');
  await app.keys('Ctrl', 'Shift', 'd');
  await until('the note to go', () => !existsSync(file('Old two.md')));
  expect(existsSync(file('Old one.md'))).toBe(true);
  await until('the tab to close', async () => !(await titles()).includes('Old two'));
});

test('shortcuts make a note and move it', async () => {
  // The Atomic folder is hidden, so the name is typed in the note's title.
  await app.keys('Ctrl', '\\');
  await sleep(600);
  await app.keys('Ctrl', 'n');
  await until('the title', () => app.run('return document.activeElement?.matches(".title-edit") ?? false'));
  await type('Quick');
  await app.keys('Enter');
  await until('the file', () => existsSync(file('Atomic/Quick.md')));
  await until('the cursor in the text', () =>
    app.run('return document.activeElement?.matches(".pane[data-active=true] .ProseMirror") ?? false'),
  );
  await type('Written');
  await until('the text', () => read('Atomic/Quick.md').includes('Written'));
  await app.keys('Ctrl', 'Shift', 'e');
  await until('the stages', () => app.run('return document.activeElement?.closest("[role=menu]") != null'));
  await app.keys('3');
  await until('the stage', () => read('Atomic/Quick.md').includes('stage: permanent'));
  await sleep(300);
  await app.keys('Ctrl', 'Shift', 'm');
  await until('the question', () => app.run('return document.activeElement?.closest(".move") != null'));
  await sleep(300);
  await type('part 2');
  await app.keys('Enter');
  await until('the move', () => existsSync(file('Part 2/Quick.md')));
  await app.keys('Ctrl', '\\');
  await sleep(600);
});

test('another vault can be opened from settings', async () => {
  await app.keys('Ctrl', ',');
  await sleep(400);
  // The keyboard stays in the dialog, in both directions.
  for (let i = 0; i < 12; i++) await app.keys('Shift', 'Tab');
  expect(await app.run('return document.activeElement.closest(".settings") !== null')).toBe(true);
  await click('.settings nav .row', 'Vault');
  await click('.settings button', 'Open another…');
  await sees('Open a vault');
  // A second vault, to take off the list. Its folder stays.
  const other = join(home, 'documents/Spare');
  await click('.choices button:nth-child(2)');
  await until('the form', () => app.run('return document.querySelector("form input") !== null'));
  await sleep(400);
  await click('form input');
  await app.keys('Ctrl', 'a');
  await type('Spare');
  await click('button[type=submit]');
  await sees('Notes you write will show up here.');
  await app.keys('Ctrl', ',');
  await sleep(400);
  await click('.settings nav .row', 'Vault');
  await click('.settings button', 'Open another…');
  await sees('Open a vault');
  await sleep(400);
  const listed = () =>
    app.run<string[]>('return [...document.querySelectorAll(".recent strong")].map(e => e.textContent)');
  expect((await listed())[0]).toBe('Spare');
  if (shots) writeFileSync(join(shots, 'recent-vaults.png'), Buffer.from(await app.screenshot(), 'base64'));
  await click('.recent > div:first-child .forget');
  await until('the vault to go', async () => !(await listed()).includes('Spare'));
  expect(existsSync(other)).toBe(true);
  expect(await app.run('return window.__TAURI_INTERNALS__.invoke("start").then(s => s.recent.length)')).toBe(1);
  await click('.recent .vault');
  await until('the vault', async () => (await tabs()).length);
});
