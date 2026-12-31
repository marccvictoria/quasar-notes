import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { type App, NOTES, openApp, type Point, sleep } from './driver';

// The dashboard in the real window: arranging it, what it keeps, and the constellation in a small and a large vault.

const home = mkdtempSync(join(tmpdir(), 'quasar-e2e-'));
const vault = join(home, 'documents/Notes');
const shots = process.env.QUASAR_SHOTS;
let app: App;

const file = (path: string) => join(vault, path);
const write = (path: string, text: string) => {
  mkdirSync(dirname(file(path)), { recursive: true });
  writeFileSync(file(path), text);
};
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
const click = async (selector: string, text?: string) => {
  const spot = await until(`${selector} ${text ?? ''}`, () =>
    app.run<Point | null>(
      `const found = [...document.querySelectorAll(args[0])].find(el => !el.closest('[inert]') && (args[1] == null || el.textContent.trim() === args[1]));
       if (!found) return null;
       found.scrollIntoView({ block: 'nearest' });
       const box = found.getBoundingClientRect();
       return box.width ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;`,
      selector,
      text ?? null,
    ),
  );
  await app.mouse([spot], 0);
};
const shoot = async (name: string) => {
  if (shots) writeFileSync(join(shots, `${name}.png`), Buffer.from(await app.screenshot(), 'base64'));
};
const type = async (text: string) => {
  for (const key of text) await app.keys(key);
};
const order = () =>
  app.run<string[]>(
    `return [...document.querySelectorAll('.pane[data-active=true] .widget')].map(el => (el.querySelector('h2, input, section, textarea')?.ariaLabel ?? el.querySelector('h2')?.textContent) || el.querySelector('input')?.value)`,
  );
/** The star that is chosen, and the middle of it on screen. */
const star = () =>
  until('a star', () =>
    app.run<(Point & { path: string }) | null>(
      `const el = [...document.querySelectorAll('.star')].at(-1);
       if (!el) return null;
       const box = el.getBoundingClientRect();
       return { path: el.dataset.path, x: box.x + box.width / 2, y: box.y + box.height / 2 };`,
    ),
  );
/** How long frames took while something happened, in milliseconds. */
async function measure(what: () => Promise<unknown>, ms: number) {
  await app.run(`const times = (window.times_ = []); window.on_ = true;
    const tick = t => { times.push(t); if (window.on_) requestAnimationFrame(tick); }; requestAnimationFrame(tick);`);
  await what();
  await sleep(ms);
  return app.run<{ frames: number; typical: number; slow: number; slowest: number }>(
    `window.on_ = false;
     const gaps = window.times_.slice(1).map((t, i) => t - window.times_[i]).sort((a, b) => a - b);
     const at = share => Math.round(gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * share))]);
     return { frames: gaps.length, typical: at(0.5), slow: at(0.95), slowest: at(1) };`,
  );
}
const link = (...names: string[]) => names.map(name => `[[${name}]]`).join(' ');

beforeAll(async () => {
  mkdirSync(join(home, 'documents'));
  app = await openApp(home);
  await click('.choices button:nth-child(2)');
  await sees(`Your notes will be in ${NOTES}`);
  await sleep(400);
  await click('button[type=submit]');
  await sees('All caught up');
});
afterAll(async () => {
  await app?.close();
  rmSync(home, { recursive: true, force: true });
});

test('a new dashboard says what will be there, then fills up', async () => {
  await sees('No streak yet');
  await sleep(500);
  await shoot('dashboard-new');
  const card = '\n```quasar-card\nq: Why?\na: Because\n```\n';
  write('Calculus/Limits.md', `${link('Derivatives')}\n${card}`);
  write('Calculus/Derivatives.md', `${link('Integrals', 'Chain rule')}\n${card}${card}`);
  write('Calculus/Integrals.md', link('Riemann sums', 'Fundamental theorem'));
  write('Calculus/Riemann sums.md', link('Limits'));
  write('Calculus/Fundamental theorem.md', link('Derivatives'));
  write('Calculus/Chain rule.md', '');
  write('Programming/Closures.md', link('Call stack'));
  write('Programming/Call stack.md', link('Recursion'));
  write('Programming/Recursion.md', '');
  await sees('3 cards due');
  await sees('Due by note');
  await sleep(1500);
  await shoot('dashboard');
});

test('stars are reached by keyboard and mouse, and can be moved', async () => {
  await app.run('document.activeElement?.blur()');
  await app.run(`document.querySelector('.sky').focus()`);
  await app.keys('Right');
  await app.keys('Right');
  await sleep(600);
  await shoot('star-chosen');
  const before = await star();
  const to = { x: before.x + 60, y: before.y + (before.y > 300 ? -50 : 50) };
  await app.mouse([before, { x: before.x + 20, y: before.y }, to]);
  await sleep(1500);
  await app.mouse([to]);
  // Clicking it where it was dropped opens the note.
  const title = before.path.replace(/^.*\/|\.md$/g, '');
  await until(title, () =>
    app.run('return document.querySelector(".pane[data-active=true] .title-edit")?.value === args[0]', title),
  );
  await click('.row', 'Dashboard');
});

/** Presses switches in a section of Settings, then closes it. */
async function choose(section: string, ...labels: string[]) {
  await app.keys('Ctrl', ',');
  await sleep(400);
  await click('.settings nav button', section);
  await shoot(`settings-${section.toLowerCase()}`);
  for (const label of labels) {
    const before = await app.run<boolean>(
      `const el = [...document.querySelectorAll('.settings [role=switch]')].find(el => el.textContent.startsWith(args[0]));
       const on = el.ariaChecked === 'true'; el.click(); return on;`,
      label,
    );
    await until(`${label} to change`, () =>
      app.run(
        `return [...document.querySelectorAll('.settings [role=switch]')].find(el => el.textContent.startsWith(args[0])).ariaChecked === args[1]`,
        label,
        String(!before),
      ),
    );
  }
  await shoot(`settings-${section.toLowerCase()}-changed`);
  await app.keys('Escape');
  await sleep(500);
}
const theme = (name: string) => app.run('document.documentElement.dataset.theme = args[0]', name);

test('the constellation shows folders, and clicking one goes to its notes', async () => {
  await choose('Constellation', 'Folders');
  await sleep(1200);
  await shoot('folders');
  await theme('dark');
  await sleep(300);
  await shoot('folders-dark');
  await theme('light');
  await app.run(`document.querySelector('.sky').focus()`);
  // Coming from a click, no star is chosen until a key is pressed.
  await app.keys('Left');
  for (let i = 0; i < 12 && !(await star()).path.endsWith('/'); i++) await app.keys(i % 2 ? 'Down' : 'Left');
  const folder = await star();
  expect(folder.path).toMatch(/^(Calculus|Programming)\/$/);
  expect(await app.run('return document.querySelector(".star").textContent')).toMatch(/folder with [36] notes/);
  await shoot('folder-chosen');
  await app.keys('Enter');
  await sleep(1200);
  await shoot('folder-close');
  expect(await app.run('return document.querySelector(".pane[data-active=true] .hello") !== null')).toBe(true);

  await choose('Constellation', 'Links between notes', 'Names', 'Background stars');
  await sleep(600);
  await shoot('folders-only');
  expect(await app.run('return document.querySelector(".dust") === null')).toBe(true);
  await choose('Constellation', 'Links between notes', 'Names', 'Background stars', 'Folders');
});

test('the background stars twinkle only where they can be seen', async () => {
  const twinkling = () =>
    app.run<string[]>(
      `return document.getAnimations().filter(a => a.animationName === 'twinkle').map(a => a.playState)`,
    );
  // As they are on GitHub's Windows computers.
  if (await app.run<boolean>(`return matchMedia('(prefers-reduced-motion: reduce)').matches`)) {
    expect(await twinkling()).toEqual([]);
    return;
  }
  expect(new Set(await twinkling())).toEqual(new Set(['running']));
  // Another tab in front of the dashboard. It is a dashboard too, so only one of them rests.
  await app.keys('Ctrl', 't');
  await sleep(600);
  expect((await twinkling()).toSorted()).toEqual([...Array(8).fill('paused'), ...Array(8).fill('running')]);
  await app.keys('Ctrl', 'w');
  await sleep(600);
  expect(new Set(await twinkling())).toEqual(new Set(['running']));
});

test('notes in the hidden Atomic folder show if they are linked', async () => {
  write('Atomic/Linked claim.md', 'See [[Limits]] and [[Derivatives]]');
  write('Atomic/Other claim.md', 'See [[Linked claim]] and [[Limits]]');
  write('Atomic/Alone.md', '');
  await sleep(2500);
  await shoot('hidden-atomic');
  await app.run(`document.querySelector('.sky').focus()`);
  const seen = new Set<string>();
  // Where the stars are differs from run to run, so some walks take longer to pass the note.
  for (let i = 0; i < 48 || (i < 240 && !seen.has('Atomic/Linked claim.md')); i++) {
    const ways = ['Right', 'Down', 'Left', 'Left', 'Up', 'Right', 'Up', 'Left', 'Down', 'Down', 'Right'];
    await app.keys(ways[(i + Math.floor(i / 48)) % ways.length] as string);
    seen.add((await star()).path);
  }
  expect([...seen]).toContain('Atomic/Linked claim.md');
  expect([...seen]).not.toContain('Atomic/Alone.md');
});

test('dragging its sides makes the constellation wider and taller', async () => {
  const size = () =>
    app.run<{ x: number; y: number; w: number; h: number }>(
      `const b = document.querySelector('.widget .sky').getBoundingClientRect(); return { x: b.x, y: b.y, w: Math.round(b.width), h: Math.round(b.height) }`,
    );
  const first = await size();
  expect(first.h).toBe(320);
  await click('button', 'Edit layout');
  await sleep(400);
  const handle = (kind: string) =>
    app.run<Point>(
      `document.querySelector('.widget').scrollIntoView({ block: 'start' });
       const b = document.querySelector('.widget .resize.' + args[0]).getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }`,
      kind,
    );
  const drag = async (kind: string, dx: number, dy: number) => {
    const from = await handle(kind);
    await app.mouse([from, { x: from.x + dx / 2, y: from.y + dy / 2 }, { x: from.x + dx, y: from.y + dy }]);
    await sleep(600);
  };
  await drag('down', 0, 100);
  expect((await size()).h).toBe(420);
  await drag('across', -first.w / 4, 0);
  const narrow = await size();
  expect(Math.abs(narrow.w - first.w * 0.75)).toBeLessThan(20);
  expect(narrow.h).toBe(420);
  await shoot('resized');
  await drag('corner', first.w / 12, -60);
  const corner = await size();
  expect(corner.h).toBe(360);
  expect(corner.w).toBeGreaterThan(narrow.w);
  await click('button', 'Done');
  await sleep(700);
  await shoot('resized-done');
  await app.close();
  app = await openApp(home);
  await until('the same size', async () => {
    const now = await size().catch(() => null);
    return now?.h === 360 && now.w === corner.w;
  });
  await click('button', 'Edit layout');
  await click('.widget [aria-label=Large]');
  await sleep(500);
  expect(await size()).toMatchObject({ w: first.w, h: 320 });
  await click('button', 'Done');
});

test('the avatars are painted, and one can be chosen', async () => {
  await click('.avatar-button');
  await until('the choices', () => app.run('return document.querySelectorAll(".avatars button").length === 2'));
  await click('.avatars button:nth-child(2)');
  await sleep(400);
  await shoot('avatars');
  const loaded = await app.run<boolean[]>(
    `return [...document.querySelectorAll('.painted img')].map(img => img.complete && img.naturalWidth === 288);`,
  );
  expect(loaded.length).toBeGreaterThanOrEqual(33);
  expect(loaded).not.toContain(false);
  const seen = () =>
    app.run<string[]>(
      `return [...document.querySelectorAll('.avatars button:first-child .view img')].map(img => img.dataset.time);`,
    );
  await click('[aria-label="Time of day"] button', 'Day');
  await until('the day outside', async () => String(await seen()) === 'day');
  await click('[aria-label="Time of day"] button', 'Night');
  await until('the night outside', async () => String(await seen()) === 'night');
  await shoot('avatars-night');
  // The hidden file input of “Use a photo” once stayed behind while the page scrolled, on top of this.
  expect(
    await app.run(
      `const button = document.querySelector('[aria-label="Time of day"] button');
       const page = button.closest('.settings-body');
       const covered = [];
       for (page.scrollTop = 0; ; page.scrollTop += 4) {
         const box = button.getBoundingClientRect();
         const seen = page.getBoundingClientRect();
         for (let x = box.left + 3; x < box.right - 2; x += 4)
           for (let y = box.top + 3; y < Math.min(box.bottom, seen.bottom) - 2; y += 4) {
             const hit = document.elementFromPoint(x, y);
             if (!button.contains(hit)) covered.push([page.scrollTop, hit?.outerHTML.slice(0, 60)]);
           }
         if (page.scrollTop + page.clientHeight >= page.scrollHeight - 1) break;
       }
       return covered.slice(0, 5);`,
    ),
  ).toEqual([]);
  await click('[aria-label="Time of day"] button', 'Automatic');
  await until('the choice', () =>
    app.run(
      `return document.querySelector('[aria-label="Time of day"] [aria-checked=true]').textContent === 'Automatic'`,
    ),
  );
  await app.keys('Escape');
  await until('the avatar on the dashboard', () =>
    app.run('return document.querySelector(".avatar-button [data-who=scarf]") !== null'),
  );
  const spot = await app.run<Point>(
    `const box = document.querySelector('.avatar-button').getBoundingClientRect();
     return { x: box.x + 70, y: box.y + 20 };`,
  );
  await app.mouse([{ x: spot.x, y: spot.y + 200 }, spot]);
  await sleep(350);
  await shoot('avatar-hover');
  // It holds still for people who turned animations off, as they are on GitHub's Windows computers.
  expect(
    await app.run(
      `const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
       const gaze = document.querySelector('.avatar-button .gaze');
       return document.querySelector('.avatar-button .painted').dataset.awake === '' && (getComputedStyle(gaze).transform === 'none') === still;`,
    ),
  ).toBe(true);
});

test('the avatar can be hidden', async () => {
  await choose('Profile', 'Show avatar');
  await shoot('no-avatar');
  expect(await app.run('return document.querySelector(".avatar") === null')).toBe(true);
  await choose('Profile', 'Show avatar');
  await until('the avatar', () => app.run('return document.querySelector(".avatar") !== null'));
});

test('the menu adds an empty interactive block', async () => {
  await click('.row', 'Programming').catch(() => {});
  write('Scratch.md', '');
  await click('.sidebar .row', 'Scratch');
  await until('the editor', () =>
    app.run('return document.querySelector(".pane[data-active=true] .ProseMirror") !== null'),
  );
  await app.run(`document.querySelector('.pane[data-active=true] .ProseMirror').focus()`);
  await type('/inter');
  await sleep(300);
  await shoot('menu-interactive');
  expect(await app.run('return [...document.querySelectorAll(".menu [role=option]")].map(o => o.textContent)')).toEqual(
    ['Interactive blockHTML, CSS, JS'],
  );
  await app.keys('Enter');
  await sleep(1200);
  await shoot('empty-block');
  expect(await app.run('return document.activeElement?.closest(".code-text") != null')).toBe(true);
  await until('the block on disk', () => readFileSync(file('Scratch.md'), 'utf8').includes('```'));
  expect(readFileSync(file('Scratch.md'), 'utf8')).toMatch(/^```quasar-html\n+```\n?$/);
  await click('.sidebar .row', 'Dashboard');
});

test('full screen fills the tab and Escape brings the panel back', async () => {
  await click('[aria-label="Full screen"]');
  await sleep(900);
  await shoot('full-screen');
  await theme('dark');
  await sleep(300);
  await shoot('full-screen-dark');
  await theme('light');
  const filled = `const a = document.querySelector('.sky-full').getBoundingClientRect(), b = document.querySelector('.pane[data-active=true]').getBoundingClientRect(); return Math.round(a.width - b.width) === 0 && Math.round(a.bottom - b.bottom) === 0`;
  expect(await app.run(filled)).toBe(true);
  await app.keys('Escape');
  await until('the panel', () => app.run('return !document.querySelector(".sky-full")'));
});

test('blocks are added, filled in and arranged, and stay that way', async () => {
  await click('button', 'Add block');
  await sleep(400);
  await shoot('add-block');
  await app.keys('Enter');
  await until('the first task', () => app.run('return document.activeElement?.matches(".todo textarea") ?? false'));
  await type('read');
  await app.keys('Enter');
  await type('rest');
  await click('.todo li:first-child [role=checkbox]');
  await click('button', 'Add block');
  await click('.add-menu button:nth-child(3)');
  await until('the title', () => app.run('return document.activeElement?.matches(".countdown input") ?? false'));
  await type('exam');
  await app.run(`const el = document.querySelector('.countdown input[type=date]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '2099-01-20');
    el.dispatchEvent(new Event('input', { bubbles: true }));`);
  await sees('to go');
  await click('button', 'Edit layout');
  await sleep(400);
  await shoot('editing');
  // Drag the countdown onto the first small block.
  // Near its top, because the bar at the bottom can cover the rest.
  const middle = (n: number) =>
    app.run<Point>(
      `const b = document.querySelectorAll('.pane[data-active=true] .widget')[args[0]].getBoundingClientRect(); return { x: b.x + b.width / 3, y: b.y + 16 }`,
      n,
    );
  const count = (await order()).length;
  const [from, to] = [await middle(count - 1), await middle(1)];
  await app.mouse([from, { x: from.x - 20, y: from.y }, { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }, to, to]);
  await sleep(700);
  expect((await order())[1]).toBe('What you’re counting down to');
  await click('[aria-label="Remove Rhythm"]');
  await sees('Rhythm removed.');
  await click('button', 'Done');
  await sleep(900);
  await shoot('arranged');
  const arranged = await order();

  await app.close();
  app = await openApp(home);
  await sees('to go');
  expect(await order()).toEqual(arranged);
  expect(await app.run('return [...document.querySelectorAll(".todo textarea")].map(t => t.value)')).toEqual([
    'read',
    'rest',
  ]);
  await sees('Clear 1 done');
});

test('tasks are dragged into order, to another list, and back with Escape', async () => {
  await click('button', 'Add block');
  await sleep(400);
  await app.keys('Enter');
  await until('the new task', () =>
    app.run('return document.activeElement?.matches(".todo textarea") && !document.activeElement.value'),
  );
  await type('later');
  await sleep(600);
  const lists = () =>
    app.run<string[]>(
      `return [...document.querySelectorAll('.pane[data-active=true] [data-list]')].map(list => [...list.querySelectorAll('textarea')].map(t => t.value).join(' '))`,
    );
  const grip = (task: string) =>
    until(task, () =>
      app.run<Point | null>(
        `const field = [...document.querySelectorAll('.pane[data-active=true] .todo textarea')].find(t => t.value === args[0]);
         const row = field?.closest('li');
         row?.scrollIntoView({ block: 'nearest' });
         const box = row?.querySelector('.task-grip').getBoundingClientRect();
         return box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;`,
        task,
      ),
    );
  expect(await lists()).toEqual(['read rest', 'later']);
  await app.run(`document.querySelector('.todo').scrollIntoView({ block: 'center' })`);
  const [read, rest] = [await grip('read'), await grip('rest')];
  await app.mouse([read, { x: read.x, y: read.y + 12 }, { x: read.x + 4, y: rest.y + 6 }], 0, () =>
    shoot('task-in-hand'),
  );
  await until('the new order', async () => (await lists())[0] === 'rest read');
  await until('the task to land', () => app.run(`return !document.querySelector('.held-task, [data-dragging]')`));

  const [from, to] = [await grip('read'), await grip('later')];
  await app.mouse([from, { x: from.x + 8, y: from.y + 8 }, { x: to.x + 20, y: to.y - 8 }], 0, async () => {
    expect(await lists()).toEqual(['rest', 'read later']);
    await app.keys('Escape');
  });
  await until('the order from before', async () => (await lists()).join('|') === 'rest read|later');
  await sleep(500);
  await app.mouse([from, { x: from.x + 8, y: from.y + 8 }, { x: to.x + 20, y: to.y - 8 }]);
  await until('the task in the other list', async () => (await lists()).join('|') === 'rest|read later');
  await sleep(700);
  await app.close();
  app = await openApp(home);
  await until('the lists', async () => (await lists()).join('|') === 'rest|read later');
});

test('two thousand notes stay smooth', async () => {
  for (let n = 0; n < 2000; n++)
    write(
      `Big ${n % 12}/Note ${n}.md`,
      link(`Note ${(n * 7 + 3) % 2000}`, ...(n >= 12 ? [`Note ${n - 12}`] : []), ...(n % 10 ? [] : ['Note 0'])),
    );
  await app.close();
  app = await openApp(home);
  await sees('to go');
  await sleep(4000);
  await shoot('large');
  const results: Record<string, unknown> = {};
  results.replay = await measure(() => click('[aria-label="Replay"]'), 3500);
  const box = await app.run<Point>(
    `const b = document.querySelector('.sky').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }`,
  );
  const path = Array.from({ length: 12 }, (_, i) => ({ x: box.x + i * 10, y: box.y + (i % 2) * 20 }));
  results.pan = await measure(() => app.mouse(path), 600);
  for (let i = 0; i < 7; i++) await click('[aria-label="Zoom in"]');
  await sleep(800);
  await shoot('large-close');
  await app.run(`document.querySelector('.sky').focus()`);
  await app.keys('Right');
  await sleep(600);
  const held = await star();
  results.drag = await measure(
    () => app.mouse([held, ...path.map(p => ({ x: held.x + (p.x - box.x), y: held.y + p.y - box.y }))]),
    800,
  );
  results.hover = await measure(() => app.mouse([box]), 300);
  await shoot('large-dragged');
  await choose('Constellation', 'Folders');
  await sleep(1500);
  results.folders = await measure(() => click('[aria-label="Replay"]'), 3500);
  await shoot('large-folders');
  if (shots) writeFileSync(join(shots, 'stars.json'), JSON.stringify(results, null, 2));
  // GitHub's computers have no graphics card. There this only notices when something gets much slower.
  const most = process.env.CI ? 100 : 34;
  for (const { typical } of Object.values(results) as { typical: number }[]) expect(typical).toBeLessThan(most);
}, 120_000);
