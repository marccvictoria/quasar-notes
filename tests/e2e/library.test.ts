import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { type App, NOTES, openApp, type Point, sleep } from './driver';
import { pdf } from './pdf';
import { png } from './png';

// The Library in the real window: files, links, recordings, videos and the pane beside the notes.
// A server here stands in for YouTube, and the web view pretends to have a microphone.

const home = mkdtempSync(join(tmpdir(), 'quasar-e2e-'));
const vault = join(home, 'documents/Notes');
const shelf = join(vault, 'Library');
const shots = process.env.QUASAR_SHOTS;
let app: App;
let youtube: Server;
const asked: { url: string; referer: string | undefined }[] = [];

function wav(seconds: number) {
  const rate = 8000;
  const data = Buffer.alloc(seconds * rate * 2);
  for (let i = 0; i < seconds * rate; i++)
    data.writeInt16LE(Math.sin(i / 3) * 12000 * Math.abs(Math.sin(i / 4000)), i * 2);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

/** The smallest JPEG there is: one gray pixel. */
const JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  'base64',
);
const VIDEO = 'https://www.youtube.com/watch?v=WUvTyaaNkzM';
const SNOOP = `<p id="p">waiting</p><script>
  const ask = () => navigator.mediaDevices.getUserMedia({ audio: true }).then(() => { document.getElementById('p').textContent = 'listening'; }, () => {});
  setInterval(ask, 15);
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
  if (shots) writeFileSync(join(shots, `library-${name}.png`), Buffer.from(await app.screenshot(), 'base64'));
};
const type = async (text: string) => {
  for (const key of text) await app.keys(key);
};
const has = (selector: string) =>
  until(selector, () => app.run<boolean>('return !!document.querySelector(args[0])', selector));
const openNote = async (name: string) => {
  await app.keys('Ctrl', 'k');
  await sleep(400);
  await type(name.toLowerCase());
  await sleep(500);
  await app.keys('Enter');
  await until(`the note ${name}`, () =>
    app.run(`return document.querySelector('.pane[data-active=true] .title-edit')?.value === args[0]`, name),
  );
};
const goToLibrary = async () => {
  await click('.sidebar .row', 'Library');
  await has('.pane[data-active=true] .library');
};

beforeAll(async () => {
  youtube = createServer((request, response) => {
    const url = request.url ?? '';
    asked.push({ url, referer: request.headers.referer });
    if (url.startsWith('/oembed'))
      return response.end(JSON.stringify({ title: 'The essence of calculus', author_name: '3Blue1Brown' }));
    if (url.startsWith('/vi/')) return response.end(JPEG);
    if (url.startsWith('/embed/')) {
      response.setHeader('content-type', 'text/html');
      return response.end('<body style="background:#246;color:#fff">playing</body>');
    }
    response.statusCode = 404;
    response.end();
  });
  await new Promise<void>(done => youtube.listen(0, '127.0.0.1', done));
  process.env.QUASAR_E2E_YOUTUBE = `http://127.0.0.1:${(youtube.address() as AddressInfo).port}`;

  mkdirSync(join(home, 'documents'));
  mkdirSync(join(home, 'elsewhere'));
  const files = {
    'course-reader.pdf': pdf([
      ['Chapter five', 'Page one ends here'],
      ['Area under a curve', 'The limit of the sums is the area'],
      ['Exercises', 'The end'],
    ]),
    'whiteboard.png': png(1600, 900),
    'talk.wav': wav(3),
    'page.png': '<!doctype html><script>alert(1)</script>',
  };
  for (const [name, bytes] of Object.entries(files)) writeFileSync(join(home, 'elsewhere', name), bytes);
  process.env.QUASAR_E2E_FILES = Object.keys(files)
    .map(name => join(home, 'elsewhere', name))
    .join(delimiter);

  app = await openApp(home);
  await click('.choices button:nth-child(2)');
  await sees(`Your notes will be in ${NOTES}`);
  await sleep(400);
  await click('button[type=submit]');
  await sees('All caught up');
  mkdirSync(join(vault, 'Inbox'), { recursive: true });
  writeFileSync(
    join(vault, 'Inbox/Reading.md'),
    'See [the limit](../Library/course-reader.pdf#page=2&quote=limit%20of%20the%20sums) and [the rest](../Library/course-reader.pdf#page=3), from [page two](../Library/course-reader.pdf#page=2).\n',
  );
  writeFileSync(join(vault, 'Inbox/Snoop.md'), `\`\`\`quasar-html\n${SNOOP}\n\`\`\`\n`);
});
afterAll(async () => {
  await app?.close();
  youtube?.close();
  delete process.env.QUASAR_E2E_YOUTUBE;
  delete process.env.QUASAR_E2E_FILES;
  rmSync(home, { recursive: true, force: true });
});

test('starts empty and takes in files by what they are', async () => {
  await goToLibrary();
  await sees('Nothing here yet');
  await shoot('empty');
  await click('[aria-label="Add a PDF, image or audio file"]');
  await sees('Couldn’t add “page.png”');
  expect(readdirSync(shelf).sort()).toEqual(['course-reader.pdf', 'talk.wav', 'whiteboard.png']);
  expect(await screen()).toContain('course reader');
  // Its files don't make it a folder of notes.
  expect(await app.run<string>(`return document.querySelector('.sidebar').innerText`)).not.toMatch(
    /Library[\s\S]*\nLibrary/,
  );
  await until('two pictures', () => app.run(`return document.querySelectorAll('.card .media img').length === 2`));
  const sizes = await app.run<number[]>(
    `return [...document.querySelectorAll('.card .media img')].map(i => i.naturalWidth).sort()`,
  );
  expect(sizes).toEqual([480, 900]);
  await sleep(500);
  await shoot('files');
  await click('[aria-label="Add a PDF, image or audio file"]');
  await sees('Already in the Library');
  expect(readdirSync(shelf)).toHaveLength(3);
});

test('looks a video up, and plays it in a page that says where it is', async () => {
  await click('[aria-label="Add to the library"]');
  await type(VIDEO);
  await app.keys('Enter');
  await sees('The essence of calculus');
  await sees('3Blue1Brown');
  await has('.media.video img');
  expect(asked.map(a => a.url)).toEqual(
    expect.arrayContaining([
      '/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DWUvTyaaNkzM',
      '/vi/WUvTyaaNkzM/hqdefault.jpg',
    ]),
  );
  await click('.res-title', 'The essence of calculus');
  const visit = await until('the player', () => asked.find(a => a.url.startsWith('/embed/')));
  expect(visit.url).toMatch(
    /^\/embed\/WUvTyaaNkzM\?autoplay=1&rel=0&enablejsapi=1&origin=http%3A%2F%2F127\.0\.0\.1%3A\d+$/,
  );
  // Without this, YouTube refuses with error 153.
  expect(visit.referer).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
  await sleep(600);
  await shoot('video');
  const address = await app.run<string>(`return document.querySelector('.viewer-video iframe').src`);
  expect((await fetch(address)).status).toBe(200);
  await click('[aria-label="Close reference"]');
  await until('the player to stop', async () => (await fetch(address)).status === 404);
  // The cards move while the pane closes.
  await sleep(700);
});

test('plays sound and shows where it is', async () => {
  await click('[aria-label="Play talk"]');
  await has('[aria-label="Pause talk"]');
  await until('a length', () =>
    app.run(`return [...document.querySelectorAll('[aria-label=Position]')].some(i => i.max === '3')`),
  );
  await until('the position to move', () =>
    app.run(`return document.querySelectorAll('.wave [data-done]').length > 3`),
  );
  await click('[aria-label="Pause talk"]');
  expect(await app.run(`return document.querySelectorAll('.error').length`)).toBe(0);
});

test('reads a PDF beside the notes and finds a linked passage', async () => {
  await openNote('Reading');
  const before = readFileSync(join(vault, 'Inbox/Reading.md'), 'utf8');
  const link = await spot('.pane[data-active=true] a, .pane[data-active=true] .web-link', 'the limit');
  await app.mouse([link]);
  await sleep(300);
  if (!(await app.run<boolean>(`return !!document.querySelector('.pdf-page')`)))
    await app.run(`const e = document.querySelector('.pane[data-active=true] .ProseMirror'); e.focus();`);
  await has('.pdf-mark');
  await sleep(800);
  await shoot('passage');
  const mark = await app.run<{ page: string; inView: boolean; width: number }>(`
    const mark = document.querySelector('.pdf-mark'), box = mark.getBoundingClientRect();
    return { page: mark.closest('.pdf-page').getAttribute('aria-label'), inView: box.top > 0 && box.bottom < innerHeight, width: box.width };`);
  expect(mark).toMatchObject({ page: 'Page 2', inView: true });
  expect(mark.width).toBeGreaterThan(30);
  // The words lie over the picture, so they can be selected.
  expect(await app.run<string>(`return document.querySelectorAll('.pdf-text')[1].textContent`)).toContain('Area under');
  expect(readFileSync(join(vault, 'Inbox/Reading.md'), 'utf8')).toBe(before);
});

test('opens a linked page below the toolbar', async () => {
  await click('.pane[data-active=true] a.link', 'page two');
  await until('the whole page to show', () =>
    app.run<boolean>(`
      const top = document.querySelector('[data-page="2"]').getBoundingClientRect().top;
      const bar = document.querySelector('.toolbar').getBoundingClientRect().bottom;
      return top >= bar && top < bar + 20;`),
  );
});

test('takes words from a PDF into the note', async () => {
  const file = () => readFileSync(join(vault, 'Inbox/Reading.md'), 'utf8');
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
    // Edge would drag words that are still selected instead of selecting them again.
    await app.run('getSelection().removeAllRanges()');
    await app.mouse([from, { x: (from.x + to.x) / 2, y: from.y }, to]);
    await has('.pick');
    await sleep(300);
  };
  await selectLine('The limit of the sums is the area');
  await shoot('selected');
  // The web view may move the pages by a pixel when the bar opens. Only real scrolling closes it.
  const scroll = (by: number) => app.run(`document.querySelector('.refscroll').scrollTop += args[0]`, by);
  await scroll(-1);
  await sleep(500);
  expect(await app.run(`return !!document.querySelector('.pick')`)).toBe(true);
  await scroll(-40);
  await until('the bar to leave', () => app.run(`return !document.querySelector('.pick')`));
  await selectLine('The limit of the sums is the area');
  await click('.pick button', 'Link');
  const quote = 'quote=The%20limit%20of%20the%20sums%20is%20the%20area';
  await until('the link', () =>
    file().includes(`[course reader, p. 2](../Library/course-reader.pdf#page=2&${quote}&color=ffd84d)`),
  );
  await until('the bar to leave', () => app.run(`return !document.querySelector('.pick')`));

  await selectLine('Area under a curve');
  await click('.pick button', 'Quote');
  await until('the quote', () => /\n> Area under a curve {2}\n> \[course reader, p\. 2\]\(\.\.\/Library/.test(file()));
  await sleep(1300);
  await shoot('quoted');

  await selectLine('Exercises');
  await click('.pick button', 'Copy link');
  await sees('Link copied');
  await app.run(`document.querySelector('.pane[data-active=true] .ProseMirror').focus()`);
  await app.keys('Ctrl', 'v');
  await until('the pasted link', () =>
    file().includes('[course reader, p. 3](Library/course-reader.pdf#page=3&quote=Exercises&color=ffd84d)'),
  );

  // Each of them leads back.
  await click('.pane[data-active=true] blockquote a.link');
  await until('the marked words', () =>
    app.run(`return document.querySelector('.pdf-mark')?.closest('.pdf-page').dataset.page === '2'`),
  );
});

test('links to Library items from the note', async () => {
  const file = () => readFileSync(join(vault, 'Inbox/Reading.md'), 'utf8');
  await type(' [[essence');
  await has('.menu h3');
  await shoot('menu');
  await app.keys('Enter');
  await until('the link', () => file().includes(`[The essence of calculus](${VIDEO})`));
  await click('.pane[data-active=true] a.link[data-to=video]');
  await has('.viewer-video iframe');
  await click('.pane[data-active=true] a.link', 'the limit');
  await has('.pdf-mark');
});

test('drags the pane wider, and shut', async () => {
  const width = () => app.run<number>(`return document.querySelector('.refpane').getBoundingClientRect().width`);
  const first = await width();
  await click('.pane[data-active=true] a.link', 'page two');
  const top = () => app.run<number>(`return document.querySelector('[data-page="2"]').getBoundingClientRect().top`);
  await until('page two', async () => Math.abs((await top()) - 60) < 2);
  const at = await spot('.divider');
  await app.mouse([at, { x: at.x - 60, y: at.y }, { x: at.x - 61, y: at.y }]);
  await sleep(600);
  expect(await width()).toBeGreaterThan(first + 20);
  // The pages above grew, and the one being read stayed.
  expect(Math.abs((await top()) - 60)).toBeLessThan(3);
  await app.run(
    `window.times = []; let last = performance.now(); const t = () => { const n = performance.now(); window.times.push(n - last); last = n; window.timing && requestAnimationFrame(t); }; window.timing = true; requestAnimationFrame(t);`,
  );
  const from = await spot('.divider');
  await app.mouse([
    from,
    ...Array.from({ length: 14 }, (_, i) => ({ x: from.x + (i % 2 ? -50 : 50), y: from.y })),
    from,
  ]);
  const times = await app.run<number[]>(`window.timing = false; return window.times`);
  times.sort((a, b) => a - b);
  if (shots) writeFileSync(join(shots, 'dragging.json'), JSON.stringify(times.map(Math.round)));
  await sleep(500);
  const edge = await spot('.divider');
  await app.mouse([edge, { x: edge.x + 300, y: edge.y }, { x: edge.x + 420, y: edge.y }]);
  await until('the pane to close', async () => (await width()) < 1);
});

test('records to the disk while someone speaks', async () => {
  await goToLibrary();
  await click('[aria-label="Record your voice"]');
  await has('.rec-time');
  const growing = await until('a file', () => readdirSync(shelf).find(name => /\.(webm|m4a)$/.test(name)));
  await sleep(2600);
  expect(readFileSync(join(shelf, growing)).length).toBeGreaterThan(500);
  await shoot('recording');
  await click('.capture button', 'Save');
  await until('the recording', () => app.run(`return document.querySelectorAll('[data-kind=recording]').length === 2`));
  const title = await app.run<string>(`return document.querySelector('[data-kind=recording] .res-title').textContent`);
  expect(title).toMatch(/^Recording, \d\d:\d\d$/);
  await click(`[aria-label="Play ${title}"]`);
  await until('it to play', () => app.run(`return document.querySelectorAll('.wave [data-done]').length > 3`));
  expect(await app.run(`return document.querySelectorAll('.player .error').length`)).toBe(0);

  await click('[aria-label="Record your voice"]');
  await has('.rec-time');
  await sleep(1300);
  await click('.capture button', 'Discard');
  await until('the file to go', () => readdirSync(shelf).filter(name => /\.(webm|m4a)$/.test(name)).length === 1);
  await sleep(300);
  expect(await app.run(`return document.querySelectorAll('.library .error, .library [role=alert]').length`)).toBe(0);
});

test('never lets a block use the microphone, even while the app does', async () => {
  await openNote('Snoop');
  await click('.pane[data-active=true] button', 'Run');
  await until('the block', () => app.run(`return !!document.querySelector('.pane[data-active=true] iframe')`));
  await sleep(600);
  // In a new tab, so the block keeps asking.
  await app.keys('Ctrl', 't');
  await sleep(300);
  await goToLibrary();
  await click('[aria-label="Record your voice"]');
  await sleep(1500);
  const recording = await app.run<boolean>(`return !!document.querySelector('.rec-time')`);
  await app.enterFrame('iframe:not(#__tauri_isolation__)');
  const heard = await app.run<string>(`return document.getElementById('p').textContent`);
  await app.leaveFrame();
  expect({ recording, heard }).toEqual({ recording: true, heard: 'waiting' });
  await click('.capture button', 'Discard');
});

test('changes details, moves to the trash with its file, and comes back', async () => {
  await click('[aria-label="Details of whiteboard"]');
  await has('.detail');
  await sleep(500);
  await shoot('details');
  await click('.detail [aria-label=Violet]');
  await click('.detail-note');
  await type('Squeeze argument');
  await click('.detail button', 'Done');
  await sleep(900);
  await click('[aria-label="Details of whiteboard"]');
  await sleep(500);
  await click('[aria-label="Move to Trash"]');
  await sees('“whiteboard” moved to Trash');
  expect(existsSync(join(shelf, 'whiteboard.png'))).toBe(false);
  await sleep(400);
  await shoot('removed');
  await click('.sidebar .row, .sidebar button', 'Trash1');
  await sees('Image from the Library');
  await shoot('trash');
  await click('[aria-label="Restore whiteboard"]');
  await sees('is back in the Library');
  expect(existsSync(join(shelf, 'whiteboard.png'))).toBe(true);
});

test('selects several things and deletes them together', async () => {
  await goToLibrary();
  const count = () => app.run<number>('return document.querySelectorAll(".pane[data-active=true] .res").length');
  const before = await count();
  await click('.lib-tools button', 'Select');
  await sees('Nothing selected');
  // The bar pushes the cards down, and they take a moment to get there.
  await sleep(600);
  await click('[aria-label="Select whiteboard"]');
  await sees('1 selected');
  await click('[aria-label="Select course reader"]');
  await sees('2 selected');
  await shoot('selecting');
  // The circles share the page with other round things; they must be on their cards.
  const marks = await app.run<boolean[]>(
    `return [...document.querySelectorAll('.pane[data-active=true] .res-check')].map(mark => {
       const [inner, outer] = [mark.getBoundingClientRect(), mark.closest('.res').getBoundingClientRect()];
       return inner.width > 0 && inner.left >= outer.left && inner.right <= outer.right && inner.bottom <= outer.bottom;
     });`,
  );
  expect(marks).toEqual(Array(before).fill(true));
  await click('.pane[data-active=true] [aria-label="List"]');
  await sleep(600);
  await shoot('selecting-list');
  await click('.pane[data-active=true] [aria-label="Cards"]');
  await sleep(600);
  await app.run(`document.querySelector('.pane[data-active=true] .res-open').focus()`);
  await app.keys('Delete');
  await until('both to go', async () => (await count()) === before - 2);
  await sees('2 items moved to Trash');
  await click('.toast button', 'Undo');
  await until('both to be back', async () => (await count()) === before);
});

test('shows which notes use an item', async () => {
  await goToLibrary();
  await sleep(700);
  await click('[aria-label="Details of course reader"]');
  await sees('Linked from');
  await sleep(500);
  await shoot('linked');
  await click('.detail .backlinks button');
  await until('the note', () =>
    app.run(`return document.querySelector('.pane[data-active=true] .title-edit')?.value === 'Reading'`),
  );
  await app.keys('Ctrl', '[');
});

test('finds files again after a restart, and after they were moved elsewhere', async () => {
  await goToLibrary();
  await sleep(700);
  await app.close();
  mkdirSync(join(shelf, 'Old'));
  renameSync(join(shelf, 'course-reader.pdf'), join(shelf, 'Old/reader.pdf'));
  rmSync(join(shelf, 'whiteboard.png'));
  app = await openApp(home);
  // It opens where it was closed.
  await has('.pane[data-active=true] .library');
  await sees('Squeeze argument');
  await sees('File missing');
  await sleep(800);
  await shoot('missing');
  await click('[aria-label="Details of whiteboard"]');
  await sees('The file is missing');
  await sleep(500);
  await shoot('lost');
  await click('.detail button', 'Find the file…');
  // The tests' picker gives the first file, which is a PDF.
  await sees('That isn’t an image');
  await app.close();
  process.env.QUASAR_E2E_FILES = join(home, 'elsewhere/whiteboard.png');
  app = await openApp(home);
  await has('.pane[data-active=true] .card');
  await sleep(700);
  await click('[aria-label="Details of whiteboard"]');
  await sleep(700);
  await click('.detail button', 'Find the file…');
  await until('the file', () => existsSync(join(shelf, 'whiteboard.png')));
  await until('the message to go', async () => !(await screen()).includes('The file is missing'));
  await click('.detail button', 'Done');
  await sleep(500);
  expect(await screen()).not.toContain('File missing');
  await click('.res-title', 'course reader');
  await has('.pdf-page canvas');
  expect(await app.run(`return document.querySelectorAll('.card').length`)).toBe(5);
  await click('[aria-label="List"]');
  await sleep(600);
  await shoot('list');
});
