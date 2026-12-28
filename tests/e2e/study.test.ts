import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { type App, NOTES, openApp, type Point, sleep } from './driver';
import { pdf } from './pdf';

// Ways to study in the real window: topics, practice, stage colors, two panes, highlights in a
// PDF and moments in a video. A server here stands in for YouTube and speaks like its player.

const home = mkdtempSync(join(tmpdir(), 'quasar-e2e-'));
const vault = join(home, 'documents/Notes');
const shots = process.env.QUASAR_SHOTS;
let app: App;
let youtube: Server;
const embeds: string[] = [];
const VIDEO = 'https://www.youtube.com/watch?v=WUvTyaaNkzM';

/** The part of YouTube's player that the app uses. It starts to talk once it is greeted. */
const PLAYER = `<body style="background:#246;color:#fff"><script>
  let time = Number(new URLSearchParams(location.search).get('start') ?? 0), greeted = false;
  const say = info => parent.postMessage(JSON.stringify({ event: 'infoDelivery', info }), '*');
  addEventListener('message', e => {
    const { event, func, args } = JSON.parse(e.data);
    if (event === 'listening') greeted = true;
    if (func === 'seekTo') time = args[0];
  });
  setInterval(() => {
    if (!greeted) return;
    time += 0.1;
    document.body.dataset.time = time;
    say({ currentTime: time });
    say({ volume: 100 });
    parent.postMessage('{broken', '*');
    say({ currentTime: '<img src=x>' });
  }, 100);
</script>`;

const screen = () => app.run<string>('return document.body.innerText');
async function until<T>(what: string, look: () => Promise<T> | T): Promise<NonNullable<T>> {
  for (let tries = 0; ; tries++) {
    const found = await look();
    if (found) return found;
    if (tries > 80) {
      await shoot('failure');
      throw new Error(`waited too long for ${what}\n${await screen()}`);
    }
    await sleep(100);
  }
}
const sees = (words: string) => until(`“${words}”`, async () => (await screen()).includes(words));
const spot = (selector: string, words?: string) =>
  until(`${selector} ${words ?? ''}`, () =>
    app.run<Point | null>(
      `const found = [...document.querySelectorAll(args[0])].find(el => !el.closest('[inert]') && (args[1] == null || el.textContent.trim() === args[1]));
       if (!found) return null;
       found.scrollIntoView({ block: 'nearest' });
       const box = found.getBoundingClientRect();
       return box.width ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;`,
      selector,
      words ?? null,
    ),
  );
const click = async (selector: string, words?: string) => app.mouse([await spot(selector, words)]);
const shoot = async (name: string) => {
  if (shots) writeFileSync(join(shots, `study-${name}.png`), Buffer.from(await app.screenshot(), 'base64'));
};
const type = async (text: string) => {
  for (const key of text) await app.keys(key);
};
const has = (selector: string) =>
  until(selector, () => app.run<boolean>('return !!document.querySelector(args[0])', selector));
const write = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const read = (path: string) => readFileSync(join(vault, path), 'utf8');
const card = (q: string, a: string) =>
  `\`\`\`quasar-card\nid: ${q.replace(/\W/g, '').toLowerCase()}\nq: ${q}\na: ${a}\n\`\`\`\n`;
/** The titles of the tabs in each strip. A star marks the one in front. */
const strips = () =>
  app.run<string[]>(
    `return [...document.querySelectorAll('.tablist')].map(list => [...list.querySelectorAll('.tab')].map(tab => tab.textContent.trim() + (tab.hasAttribute('data-active') ? '*' : '')).join(' '))`,
  );
/** Tabs that close fade out first. */
const tabsAre = (...want: string[]) =>
  until(`the tabs ${want.join(' | ')}`, async () => JSON.stringify(await strips()) === JSON.stringify(want));
const open = async (folder: string, name: string) => {
  await click(`.leaf[data-key="${folder}/${name}.md"]`);
  await until(name, () =>
    app.run(
      `return [...document.querySelectorAll('.pane[data-active=true] .title-edit')].some(t => t.value === args[0])`,
      name,
    ),
  );
};
const selectLine = async (line: string) => {
  const [from, to] = await until(`the words ${line}`, () =>
    app.run<[Point, Point] | null>(
      `const span = [...document.querySelectorAll('.pdf-text span')].find(s => s.textContent === args[0]);
       if (!span) return null;
       span.scrollIntoView({ block: 'center' });
       const b = span.getBoundingClientRect();
       return [{ x: b.left + 1, y: b.top + b.height / 2 }, { x: b.right - 1, y: b.top + b.height / 2 }];`,
      line,
    ),
  );
  await sleep(500);
  await app.mouse([from, { x: (from.x + to.x) / 2, y: from.y }, to]);
  await has('.pick');
  await sleep(300);
};

beforeAll(async () => {
  youtube = createServer((request, response) => {
    const url = request.url ?? '';
    if (url.startsWith('/oembed'))
      return response.end(JSON.stringify({ title: 'The essence of calculus', author_name: '3Blue1Brown' }));
    if (url.startsWith('/embed/')) {
      embeds.push(url);
      response.setHeader('content-type', 'text/html');
      return response.end(PLAYER);
    }
    response.statusCode = 404;
    response.end();
  });
  await new Promise<void>(done => youtube.listen(0, '127.0.0.1', done));
  process.env.QUASAR_E2E_YOUTUBE = `http://127.0.0.1:${(youtube.address() as AddressInfo).port}`;
  mkdirSync(join(home, 'documents'));
  const reader = join(home, 'course-reader.pdf');
  writeFileSync(
    reader,
    pdf([
      ['Chapter five', 'Page one ends here'],
      ['Area under a curve', 'The limit of the sums is the area'],
    ]),
  );
  process.env.QUASAR_E2E_FILES = reader;
  app = await openApp(home);
  await click('.choices button:nth-child(2)');
  await sees(`Your notes will be in ${NOTES}`);
  await sleep(400);
  await click('button[type=submit]');
  await sees('All caught up');
  write('Calculus/Limits.md', `---\nstage: permanent\n---\n\nAbout limits.\n\n${card('What is a limit?', 'A value.')}`);
  write(
    'Calculus/Riemann sums.md',
    `---\nstage: literature\n---\n\nAdd up the rectangles.\n\n${card('What is a sum?', 'Many parts.')}`,
  );
  write('Biology/Cells.md', `---\nstage: fleeting\n---\n\nSmall.\n\n${card('What is a cell?', 'The unit of life.')}`);
  write('Biology/Monday.md', `---\nstage: daily\n---\n\nLab.\n`);
  await sees('3 cards due');
});
afterAll(async () => {
  await app?.close();
  youtube?.close();
  delete process.env.QUASAR_E2E_YOUTUBE;
  delete process.env.QUASAR_E2E_FILES;
  rmSync(home, { recursive: true, force: true });
});

test('a topic can be reviewed alone, or practiced without end', async () => {
  await app.keys('r');
  await sees('3 cards due in 2 topics');
  await sleep(400);
  await shoot('start');
  await click('.start li .secondary', 'Review 1 due');
  await sees('Biology, 1 left');
  await app.keys(' ');
  await sees('The unit of life.');
  await app.keys('3');
  await sees('Nothing left in Biology today');
  await sleep(300);
  await shoot('topic-done');
  await click('.face .primary', 'Back to topics');
  await sees('2 cards due in 1 topic');
  await click('[aria-label="Practice: Calculus"]');
  await sees('Calculus, practice');
  for (let i = 0; i < 7; i++) {
    await app.keys(' ');
    await sees('Next card');
    await app.keys(' ');
    await sees('Show answer');
  }
  await shoot('practice');
  await click('.review .text-button', 'Topics');
  // Practice doesn't count as a review.
  await sees('2 cards due in 1 topic');
  await app.keys('Escape');
  await sleep(400);
});

test('scheduling can be turned off, and nothing is due then', async () => {
  await app.keys('Ctrl', ',');
  await click('.settings nav button', 'Review');
  await sleep(300);
  await shoot('settings-schedule');
  await click('.settings [role=switch]');
  await sees('Nothing is due, and answers aren’t rated');
  await app.keys('Escape');
  await sleep(500);
  expect(await app.run(`return document.querySelector('.sidebar .count')`)).toBeNull();
  await shoot('dashboard-free');
  await click('.due .primary', 'Practice');
  await sees('3 cards, shuffled');
  await sleep(400);
  await shoot('start-free');
  await app.keys('Escape');
  await sleep(400);
  await app.keys('Ctrl', ',');
  await click('.settings nav button', 'Review');
  await click('.settings [role=switch]');
  await sees('New cards a day');
});

test('stages have colors that the user chooses', async () => {
  await click('.settings nav button', 'Notes');
  await spot('.stage-colors .swatches');
  await sleep(300);
  await shoot('settings-stages');
  const tint = () =>
    app.run<string>(
      `return document.querySelector('.leaf[data-key="Calculus/Limits.md"] .tint')?.style.getPropertyValue('--tint') ?? ''`,
    );
  expect(await tint()).toBe('#2e9e5b');
  await click('.stage-colors [aria-label=Permanent] [aria-label=Pink]');
  await until('the new color', async () => (await tint()) === '#dd4f94');
  await app.keys('Escape');
  await sleep(400);
  await open('Calculus', 'Limits');
  await sleep(300);
  await shoot('stages');
});

test('two notes side by side, and the same note in both', async () => {
  await app.keys('Ctrl', 'Shift', '\\');
  await tabsAre('Limits*', 'Limits*');
  // What is written on one side shows on the other, and neither puts old text back.
  await click('.pane[data-side="1"] .prose p');
  await app.keys('End');
  await type(' Right.');
  await until('the text on the left', () =>
    app.run(`return document.querySelector('.pane[data-side="0"] .prose').textContent.includes('limits. Right.')`),
  );
  await click('.pane[data-side="0"] .prose p');
  await app.keys('End');
  await type(' Left.');
  await until('both', () => read('Calculus/Limits.md').includes('About limits. Right. Left.'));
  await app.keys('Enter');
  // Notes open in the pane that was used last.
  await click('.pane[data-side="1"] .title-edit');
  await open('Calculus', 'Riemann sums');
  await tabsAre('Limits*', 'Riemann sums*');
  await sleep(700);
  await shoot('split');

  const width = () =>
    app.run<number>(`return document.querySelector('.pane[data-side="0"]').getBoundingClientRect().width`);
  const before = await width();
  const bar = await spot('.divider.between');
  await app.mouse([bar, { x: bar.x - 80, y: bar.y }, { x: bar.x - 140, y: bar.y }]);
  await sleep(200);
  expect(before - (await width())).toBeGreaterThan(100);

  // It comes back after a restart.
  await sleep(700);
  await app.close();
  app = await openApp(home);
  await tabsAre('Limits*', 'Riemann sums*');
  expect(before - (await width())).toBeGreaterThan(100);
  await app.keys('Ctrl', 'Shift', '\\');
  await tabsAre('Limits Riemann sums*');
});

test('a tab can be dragged to a side, and to the other', async () => {
  const tab = await spot('.tab', 'Limits');
  const down = { x: tab.x + 6, y: tab.y + 40 };
  await app.run(
    `window.seen = []; new MutationObserver(() => document.querySelector('.drop') && window.seen.push(!!document.querySelector('.ghost-tab'))).observe(document.body, { childList: true, subtree: true });`,
  );
  await app.mouse([tab, down, { x: 1250, y: 400 }, { x: 1260, y: 420 }]);
  await tabsAre('Riemann sums*', 'Limits*');
  expect(await app.run(`return window.seen.includes(true)`)).toBe(true);
  expect(await app.run(`return document.querySelector('.drop, .ghost-tab')`)).toBeNull();
  // Onto the other strip. Its pane had only this tab, so it closes.
  const again = await spot('.tab', 'Limits');
  await app.mouse([again, { x: again.x - 40, y: again.y + 30 }, { x: 560, y: 300 }, { x: 550, y: 300 }]);
  await tabsAre('Riemann sums Limits*');
});

test('passages in a PDF are painted in the color of the link', async () => {
  await click('.sidebar .row', 'Library');
  await click('[aria-label="Add a PDF, image or audio file"]');
  await click('.res-title', 'course reader');
  await has('.pdf-page');
  await open('Calculus', 'Riemann sums');
  await app.keys('Ctrl', 'Shift', '\\');
  await open('Biology', 'Cells');
  await click('.pane[data-side="0"] .prose p');
  await selectLine('The limit of the sums is the area');
  await click('.pick [aria-label=Green]');
  await sleep(300);
  await shoot('pick');
  await click('.pick > button', 'Quote');
  // The note in the pane that was used last takes it.
  const link = (color: string) =>
    `[course reader, p. 2](../Library/course-reader.pdf#page=2&quote=The%20limit%20of%20the%20sums%20is%20the%20area&color=${color})`;
  await until('the quote', () => read('Calculus/Riemann sums.md').includes(link('8fe08a')));
  expect(read('Biology/Cells.md')).not.toContain('course-reader');
  const painted = () =>
    app.run<string[]>(
      `return [...document.querySelectorAll('button.pdf-highlight')].map(h => h.style.getPropertyValue('--mark'))`,
    );
  await until('the highlight', async () => (await painted())[0] === '#8fe08a');
  await sleep(1300);
  await shoot('highlight');

  await click('.pdf-highlight');
  await has('.pick .open-note');
  await sleep(300);
  await shoot('highlight-menu');
  await app.run(`document.querySelector('.refscroll').scrollTop -= 1`);
  await sleep(500);
  expect(await app.run(`return !!document.querySelector('.pick .open-note')`)).toBe(true);
  await click('.pick [aria-label=Pink]');
  await until('the new color', () => read('Calculus/Riemann sums.md').includes(link('ffa3c7')));
  await until('the open note', () =>
    app.run(
      `return document.querySelector('.pane[data-side="0"] .link .marked')?.style.getPropertyValue('--mark') === '#ffa3c7'`,
    ),
  );
  await click('.pane[data-side="1"] .title-edit');
  await click('.pdf-highlight');
  await click('.pick .open-note');
  await until('the note', async () => (await strips())[1] === 'Riemann sums*');
  await app.keys('Ctrl', 'Shift', '\\');
  await until('one pane', async () => (await strips()).length === 1);
  await sleep(500);
  await shoot('recolored');
});

test('moments in a video go into a note and lead back', async () => {
  await click('[aria-label="Close reference"]');
  await click('.sidebar .row', 'Library');
  await click('[aria-label="Add to the library"]');
  await type(VIDEO);
  await app.keys('Enter');
  await sees('The essence of calculus');
  await open('Calculus', 'Limits');
  await click('.sidebar .row', 'Library');
  await click('.res-title', 'The essence of calculus');
  await until('the player', () => embeds.length === 1);
  await app.keys('Ctrl', '[');
  await until('a time', () => app.run(`return !document.querySelector('.moment-bar .primary:disabled')`));
  await click('.moment-bar .primary');
  await until('the moment', () =>
    /\[0:\d\d\]\(https:\/\/www\.youtube\.com\/watch\?v=WUvTyaaNkzM&t=\d+\)/.test(read('Calculus/Limits.md')),
  );
  await type('Rings');
  await until('the words', () => /&t=\d+\) Rings\n/.test(read('Calculus/Limits.md')));
  await until('the list', () =>
    app.run(`return document.querySelector('.moments .what span')?.textContent === 'Rings'`),
  );

  write(
    'Calculus/Riemann sums.md',
    `${read('Calculus/Riemann sums.md')}\n[2:14](https://youtu.be/WUvTyaaNkzM?t=2m14s) Thinner is better\n`,
  );
  await until('both', () => app.run(`return document.querySelectorAll('.moments > div').length === 2`));
  await click('.moments .time', '2:14');
  const bar = () => app.run<string>(`return document.querySelector('.moment-bar .primary').textContent`);
  await until('the video to be there', async () => /^Add 2:1[4-9]/.test(await bar()));
  await until('the mark', () =>
    app.run(`return document.querySelector('.moments [data-now] .time')?.textContent === '2:14'`),
  );
  await sleep(500);
  await shoot('moments');
  await click('.moments .what', 'Thinner is betterRiemann sums');
  await until('the note', async () => (await strips())[0]?.includes('Riemann sums*'));

  // With the player closed, a link in a note starts it at the right place.
  await click('[aria-label="Close reference"]');
  await sleep(600);
  await click('.pane[data-active=true] a.link[data-to=moment]', '2:14');
  await until('the player', () => embeds.length === 2);
  expect(embeds[1]).toContain('&start=134');
  await until('the time', async () => /^Add 2:1[4-9]/.test(await bar()));
});

test('shortcuts can be changed, and stay changed', async () => {
  const keys = (action: string) =>
    app.run<string>(
      `return [...document.querySelectorAll('[data-action=${action}] .keys > *')].map(k => k.textContent).join(' ')`,
    );
  await app.keys('Ctrl', ',');
  await click('.settings nav button', 'Shortcuts');
  await sleep(300);
  await shoot('settings-shortcuts');
  // Keys with a job keep it.
  await click('[data-action=search] .keys');
  await app.keys('Ctrl', 'b');
  await sees('makes text bold');
  await app.keys('Ctrl', 'p');
  await until('the new keys', async () => (await keys('search')) === 'Ctrl P');
  // The keys of another action move only if the user says so.
  await click('[data-action=split] .keys');
  await app.keys('Ctrl', 't');
  await sees('is the shortcut for “New tab”');
  await sleep(200);
  await shoot('shortcuts-clash');
  await app.keys('Enter');
  await until('the moved keys', async () => (await keys('split')) === 'Ctrl T');
  expect(await keys('newTab')).toBe('None');
  await click('[data-action=back] .keys');
  await app.keys('Backspace');
  await until('no keys', async () => (await keys('back')) === 'None');
  // Escape stops the recording first, then closes Settings.
  await click('[data-action=forward] .keys');
  await app.keys('Escape');
  expect(await keys('forward')).toBe('Ctrl ]');
  await app.keys('Escape');
  await sleep(500);
  const sides = () => app.run<number>(`return document.querySelectorAll('.tablist').length`);
  const before = await sides();
  await app.keys('Ctrl', 't');
  await until('the split to change', async () => (await sides()) !== before);
  await app.keys('Ctrl', 't');
  await until('the split to change back', async () => (await sides()) === before);
  expect(await app.run(`return document.querySelector('.searchbox kbd').textContent`)).toBe('Ctrl P');
  await app.keys('Ctrl', 'k');
  await sleep(300);
  expect(await app.run(`return !!document.querySelector('.palette')`)).toBe(false);
  const saved = () => JSON.parse(readFileSync(join(home, 'config/settings.json'), 'utf8')).preferences.shortcuts;
  await until('the saved shortcuts', () => saved()?.search === 'Ctrl+P');
  expect(saved()).toEqual({ search: 'Ctrl+P', split: 'Ctrl+T', newTab: null, back: null });

  await app.keys('Ctrl', ',');
  await click('.settings nav button', 'Shortcuts');
  await sleep(300);
  await click('.settings .secondary', 'Reset all shortcuts');
  await until('the usual keys', async () => (await keys('search')) === 'Ctrl K');
  await sleep(300);
  await shoot('shortcuts-reset');
  await app.keys('Escape');
  await until('nothing saved', () => Object.keys(saved()).length === 0);
});
