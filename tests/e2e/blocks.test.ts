import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { type App, NOTES, openApp, type Point, sleep } from './driver';

// Interactive blocks in the real window: what runs by itself, what waits, how a block is edited,
// and what is left of the app after one that freezes it or fills the memory.

const home = mkdtempSync(join(tmpdir(), 'quasar-e2e-'));
const vault = join(home, 'documents/Notes');
const shots = process.env.QUASAR_SHOTS;
let app: App;

const fence = (kind: string, info: string, code: string) =>
  `\`\`\`quasar-${kind}${info && ` ${info}`}\n${code}\n\`\`\`\n`;
const area = `const n = slider('rectangles', { min: 1, max: 60, value: 8 });
const f = x => x * x, w = 2 / n;
const bars = Array.from({ length: n }, (_, i) => ({ x: i * w, width: w, height: f(i * w) }));
plot(f, { from: 0, to: 2, bars });
print('estimate', bars.reduce((sum, b) => sum + b.width * b.height, 0).toFixed(3));`;
const counter = `<button id="add" class="primary">Add</button> <output id="n"></output>
<script>
  let n = quasar.saved?.n ?? 0;
  const show = () => { document.getElementById('n').textContent = 'count ' + n; };
  document.getElementById('add').onclick = () => { n++; show(); quasar.save({ n }); };
  show();
</script>`;
const charts = `<div id="plotly"></div><svg id="d3" width="200" height="40"></svg><canvas id="three" width="200" height="100"></canvas><p id="done"></p>
<script type="module">
  import * as d3 from 'd3';
  import Plotly, { react } from 'plotly';
  import * as THREE from 'three';
  d3.select('#d3').selectAll('rect').data([1, 2, 3]).join('rect').attr('x', d => d * 20).attr('width', 10).attr('height', d => d * 10);
  await react('plotly', [{ x: [1, 2], y: [2, 1] }], { height: 200 });
  const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById('three') });
  renderer.render(new THREE.Scene(), new THREE.PerspectiveCamera());
  document.getElementById('done').textContent = [document.querySelectorAll('rect').length >= 3, !!document.querySelector('.main-svg'), renderer.getContext().isContextLost(), typeof Plotly.newPlot].join();
</script>`;
const notes: Record<string, string> = {
  Area: `Before.\n\n${fence('js', 'title="Area under a curve"', area)}\nAfter.\n`,
  Counter: `${fence('html', 'title="Counter"', counter)}\nAfter.\n`,
  Charts: fence('html', 'title="Charts" height="400"', charts),
  Typing: fence(
    'html',
    '',
    `<input aria-label="Name"><p id="p">no name</p><script>document.querySelector('input').oninput = e => { document.getElementById('p').textContent = 'hello ' + e.target.value; };</script>`,
  ),
  Mistake: fence('html', 'title="Mistake"', '<p>text</p>\n<script>\n  const a = 1;\n\n  missing();\n</script>'),
  Later: fence(
    'html',
    'title="Later"',
    '<script type="module">\n  setTimeout(() => {\n    missing();\n  });\n</script>',
  ),
  Looping: fence('html', 'title="Looping"', '<p>text</p>\n<script>\n  while (true) {}\n</script>'),
  // The time check only sees loops in scripts, not in attributes.
  Freezing: fence('html', 'title="Freezing"', '<p>text</p><img src="x" onerror="for (;;) {}">'),
  Filling: fence(
    'html',
    'title="Filling"',
    `<p>text</p><script>const all = []; setInterval(() => { for (let i = 0; i < 4; i++) all.push(new Uint8Array(2e7).fill(1)); }, 20);</script>`,
  ),
};
const file = (name: string) => readFileSync(join(vault, `Inbox/${name}.md`), 'utf8');

const screen = () => app.run<string>('return document.body.innerText');
async function until<T>(what: string, look: () => Promise<T> | T): Promise<NonNullable<T>> {
  for (let tries = 0; ; tries++) {
    const found = await look();
    if (found) return found;
    if (tries > 50) throw new Error(`waited too long for ${what}\n${await screen()}`);
    await sleep(100);
  }
}
const sees = (words: string) => until(`“${words}”`, async () => (await screen()).includes(words));
const spot = (selector: string, words?: string) =>
  until(`${selector} ${words ?? ''}`, () =>
    app.run<(Point & { left: number; width: number }) | null>(
      `const found = [...document.querySelectorAll(args[0])].find(el => !el.closest('[inert]') && (args[1] == null || el.textContent.trim() === args[1]));
       if (!found) return null;
       found.scrollIntoView({ block: 'nearest' });
       const box = found.getBoundingClientRect();
       return box.width ? { x: box.x + box.width / 2, y: box.y + box.height / 2, left: box.x, width: box.width } : null;`,
      selector,
      words ?? null,
    ),
  );
const click = async (selector: string, words?: string) => app.mouse([await spot(selector, words)]);
const shoot = async (name: string) => {
  if (shots) writeFileSync(join(shots, `${name}.png`), Buffer.from(await app.screenshot(), 'base64'));
};
const count = (selector: string) => app.run<number>('return document.querySelectorAll(args[0]).length', selector);

beforeAll(async () => {
  mkdirSync(join(home, 'documents'));
  app = await openApp(home);
  await click('.choices button:nth-child(2)');
  await sees(`Your notes will be in ${NOTES}`);
  await sleep(400);
  await click('button[type=submit]');
  await sees('All caught up');
  mkdirSync(join(vault, 'Inbox'), { recursive: true });
  for (const [name, text] of Object.entries(notes)) writeFileSync(join(vault, `Inbox/${name}.md`), text);
});
afterAll(async () => {
  await app?.close();
  rmSync(home, { recursive: true, force: true });
});

/** Opens a note through search. */
const openNote = async (name: string) => {
  await sees(name);
  await app.keys('Ctrl', 'k');
  await sleep(400);
  for (const key of name.toLowerCase()) await app.keys(key);
  await sleep(500);
  await shoot(`palette-${name}`);
  await app.keys('Enter');
  await until(`the block in ${name}`, () =>
    app.run(
      `const pane = document.querySelector('.pane[data-active=true]');
       return pane?.querySelector('.block-view') && pane.querySelector('.title-edit')?.value === args[0];`,
      name,
    ),
  );
  // What a block says about itself comes a moment later and moves everything below it.
  await sleep(300);
};
const FRAME = '.pane[data-active=true] iframe';
/** Runs code inside the block's frame. */
async function inside<T>(body: string, ...args: unknown[]): Promise<T> {
  await until('the frame', () => count(FRAME));
  await app.enterFrame(FRAME);
  try {
    return await app.run<T>(body, ...args);
  } finally {
    await app.leaveFrame();
    // Stepping into the frame took the keys there, though the note still counts as focused.
    // Older web views only give them back when something else has them in between.
    await app.run(`const at = document.activeElement; if (!at?.matches('.prose')) return;
      const other = document.body.appendChild(document.createElement('input')); other.focus(); at.focus(); other.remove();`);
  }
}
// Running again replaces the frame, sometimes just while this looks for it.
const textInside = () => inside<string>('return document.body?.innerText ?? ""').catch(() => '');
const seesInside = (words: string) =>
  until(`“${words}” in the block`, async () => (await textInside()).includes(words));

test('a block from elsewhere says so and waits', async () => {
  await openNote('Area');
  await sees('hasn’t run on this computer yet');
  await sleep(1000);
  expect(await count('iframe:not(#__tauri_isolation__)')).toBe(0);
  await shoot('waiting');
});

test('an older figure runs with its slider', async () => {
  await click('.block-notice button', 'Run');
  await seesInside('2.188');
  const bars = () => inside<number>('return document.querySelectorAll("rect").length');
  expect(await bars()).toBe(8);
  await inside(`const s = document.querySelector('input'); s.value = 50; s.dispatchEvent(new Event('input'));`);
  expect(await bars()).toBe(50);
  await until(
    'its height',
    async () => Number(await app.run(`return document.querySelector('${FRAME}').clientHeight`)) > 250,
  );
  await sleep(300);
  await shoot('figure');
  // Looking at a block is not an edit.
  await sleep(600);
  expect(file('Area')).toBe(notes.Area);
});

test('all libraries work offline', async () => {
  await openNote('Charts');
  await click('.block-notice button', 'Run');
  await seesInside('true,true,false,function');
  await shoot('charts');
});

test('a block remembers what it saved, under an ID in its fence', async () => {
  await openNote('Counter');
  await click('.block-notice button', 'Run');
  await seesInside('count 0');
  for (let i = 0; i < 3; i++) await inside(`document.getElementById('add').click()`);
  await until('the ID', () => /title="Counter" id="[\w-]{36}"\n/.test(file('Counter')));
  expect(file('Counter').replace(/ id="[^"]+"/, '')).toBe(notes.Counter);
  await click('.pane[data-active=true] [aria-label="Run again"]');
  await seesInside('count 3');
});

test('the code is edited under the output and runs when asked', async () => {
  await click('.pane[data-active=true] [aria-label="Edit code"]');
  await until('the code', () => count('.code textarea'));
  await app.run(
    `const field = document.querySelector('.code textarea'); field.focus();
     const at = field.value.indexOf('count '); field.setSelectionRange(at, at + 5);`,
  );
  for (const key of 'total') await app.keys(key);
  await sees('Changed since it ran');
  expect(await textInside()).toContain('count 3');
  await shoot('editing');
  // Looking inside the frame moved the focus there.
  await click('.code textarea');
  await app.keys('Ctrl', 'Enter');
  await seesInside('total 3');
  await until('the saved note', () => file('Counter').includes(`'total ' + n`));
  await click('.block-bar button', 'Done');
});

test('a tab of its own edits the same note', async () => {
  await click('.pane[data-active=true] [aria-label="Open in a tab"]');
  await until('the tab', () => count('.pane[data-active=true] .block-full'));
  await seesInside('total 3');
  await shoot('tab');
  await click('.pane[data-active=true] [aria-label="Block title"]');
  await app.keys('End');
  for (const key of ' two') await app.keys(key);
  await until('the title', () => file('Counter').includes('title="Counter two"'));
  expect(await app.run('return document.querySelector(".tab[data-active]").innerText')).toContain('Counter two');
  await app.keys('Escape');
  await app.keys('Ctrl', 'w');
  await until('the note', () => count('.pane[data-active=true] .ProseMirror'));
});

test('mistakes name their line', async () => {
  await openNote('Mistake');
  await click('.block-notice button', 'Run');
  await sees('Line 5');
  expect(await screen()).toMatch(/ReferenceError: .*missing/);
  await click('.block-problem button', 'Edit code');
  await until('the marked line', () => app.run('return document.querySelector("[data-bad]")?.textContent === "5"'));
  await shoot('mistake');
});

test('a mistake that happens later names its line too', async () => {
  await openNote('Later');
  await click('.block-notice button', 'Run');
  await sees('Line 3');
  expect(await screen()).toMatch(/ReferenceError: .*missing/);
});

test('a loop that never ends is stopped with a message', async () => {
  await openNote('Looping');
  await click('.block-notice button', 'Run');
  await sees('Stopped after 2 seconds');
  await sees('Line 3');
});

test('the next launch runs known code without asking, but not a changed copy', async () => {
  expect(Object.keys(JSON.parse(readFileSync(join(home, 'data/blocks.json'), 'utf8')))).toEqual(['ran', 'off']);
  expect(existsSync(join(vault, '.quasar/blocks.json'))).toBe(false);
  await app.close();
  writeFileSync(join(vault, 'Inbox/Hostile.md'), fence('js', 'title="Same name"', `${area} `));
  const settings = join(home, 'config/settings.json');
  const saved = JSON.parse(readFileSync(settings, 'utf8'));
  writeFileSync(settings, JSON.stringify({ ...saved, preferences: { ...saved.preferences, appearance: 'dark' } }));
  app = await openApp(home);
  await openNote('Area');
  await seesInside('2.188');
  await sleep(500);
  await shoot('dark');
  await openNote('Hostile');
  await sees('hasn’t run on this computer yet');
  await sleep(1000);
  expect(await count(FRAME)).toBe(0);
});

test('typing in a block goes into the block, also when the cursor was in the note', async () => {
  await openNote('Typing');
  await click('.block-notice button', 'Run');
  await seesInside('no name');
  await click('.pane[data-active=true] .tail');
  await app.keys('x');
  const field = await app.run<Point>(
    `const box = document.querySelector('${FRAME}').getBoundingClientRect(); return { x: box.x + 60, y: box.y + 20 };`,
  );
  await app.mouse([field]);
  for (const key of 'ada') await app.keys(key);
  await seesInside('hello ada');
  await until('the saved note', () => file('Typing').endsWith('```\n\nx\n'));
  await openNote('Hostile');
});

test('a block from the / menu starts empty, and runs what is typed', async () => {
  await click('.pane[data-active=true] .tail');
  for (const key of '/interactive') await app.keys(key);
  await sees('HTML, CSS, JS');
  await shoot('menu');
  await app.keys('Enter');
  await until('the code', () => app.run('return document.activeElement?.closest(".code-text") != null'));
  for (const key of '<p>made here') await app.keys(key);
  await app.keys('Ctrl', 'Enter');
  await seesInside('made here');
  await until('the saved note', () => file('Hostile').includes('```quasar-html\n<p>made here'));
  // The next test starts with a shortcut, which has to work from inside a block.
  await click(FRAME);
  // A block could press this itself, so it makes no note.
  await app.keys('Ctrl', 'n');
  await sleep(600);
  expect(existsSync(join(vault, 'Untitled.md'))).toBe(false);
});

// Each of these ends the page's process, and with it the driver's hold on the window. The app
// itself goes on, so what is left is checked through its files and after the next launch.
test.each([
  ['freezes the window', 'Freezing'],
  ['fills the memory', 'Filling'],
])('a block that %s is turned off, and nothing else is lost', async (_what, name) => {
  await openNote(name);
  await sleep(300);
  await click('.block-notice button', 'Run').catch(() => {});
  const off = () => (JSON.parse(readFileSync(join(home, 'data/blocks.json'), 'utf8')) as { off: string[] }).off.length;
  const before = off();
  for (let i = 0; off() === before; i++) {
    if (i > 150) throw new Error('the block was never turned off');
    await sleep(100);
  }
  await sleep(2500);
  await app.close().catch(() => {});
  app = await openApp(home);
  await openNote(name);
  await sees('This block stopped responding');
  expect(await count(FRAME)).toBe(0);
  expect(file(name)).toBe(notes[name]);
  await shoot(`off-${name.toLowerCase()}`);
});
