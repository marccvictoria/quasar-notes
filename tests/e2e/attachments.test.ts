import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { type App, NOTES, openApp, type Point, sleep } from './driver';
import { pdf } from './pdf';
import { png } from './png';

// Pictures, PDFs and colored code in the real window: pasted, dropped, picked, resized and imported.

const home = mkdtempSync(join(tmpdir(), 'quasar-e2e-'));
const vault = join(home, 'documents/Notes');
const elsewhere = join(home, 'elsewhere');
const shots = process.env.QUASAR_SHOTS;
let app: App;

/** Two frames, red and blue. */
const GIF = Buffer.from(
  'R0lGODlhPAAoAPAAAP8AAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAFAAAACwAAAAAPAAoAAACMoSPqcvtD6OctNqLs968+w+G4kiW5omm6sq27gvH8kzX9o3n+s73/g8MCofEovGI1BUAACH5BAAUAAAALAAAAAA8ACgAgAAA/wAAAAIyhI+py+0Po5y02ouz3rz7D4biSJbmiabqyrbuC8fyTNf2jef6zvf+DwwKh8Si8YjUFQAAOw==',
  'base64',
);
const put = (path: string, data: string | Buffer) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
};
const write = (path: string, data: string | Buffer) => put(join(vault, path), data);
const read = (path: string) => readFileSync(join(vault, path), 'utf8');
const screen = () => app.run<string>('return document.body.innerText');
const shoot = async (name: string) => {
  if (shots) writeFileSync(join(shots, `attach-${name}.png`), Buffer.from(await app.screenshot(), 'base64'));
};
async function until<T>(what: string, look: () => Promise<T> | T): Promise<NonNullable<T>> {
  for (let tries = 0; ; tries++) {
    const found = await look();
    if (found) return found;
    if (tries > 60) {
      await shoot('failure');
      throw new Error(`waited too long for ${what}\n${await screen()}`);
    }
    await sleep(100);
  }
}
const sees = (text: string) => until(`“${text}”`, async () => (await screen()).includes(text));
const click = async (selector: string, text?: string) =>
  app.mouse([
    await until(`${selector} ${text ?? ''}`, () =>
      app.run<Point | null>(
        `const found = [...document.querySelectorAll(args[0])].find(el => !el.closest('[inert]') && (args[1] == null || el.textContent.trim() === args[1]));
         if (!found) return null;
         found.scrollIntoView({ block: 'nearest' });
         const box = found.getBoundingClientRect();
         return box.width ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;`,
        selector,
        text ?? null,
      ),
    ),
  ]);
const NOTE = '.pane[data-active=true] .ProseMirror';
/** Opens a note and puts the cursor at its end. */
const openNote = async (title: string) => {
  await click('.sidebar .row', title);
  await until(title, () =>
    app.run('return document.querySelector(".pane[data-active=true] .title-edit")?.value === args[0]', title),
  );
  await until('the text', () => app.run(`return document.querySelector('${NOTE}') !== null`));
};
const toEnd = async () => {
  await app.run(`document.querySelector('${NOTE}').focus()`);
  await app.keys('Ctrl', 'End');
};
/** The width of each picture that is drawn, and the size of its file. */
const pictures = () =>
  app.run<{ name: string; width: number; natural: number }[]>(
    `return [...document.querySelectorAll('${NOTE} .figure img')].filter(i => i.complete && i.naturalWidth)
      .map(i => ({ name: i.alt, width: Math.round(i.getBoundingClientRect().width), natural: i.naturalWidth }));`,
  );
const shows = (count: number) => until(`${count} pictures`, async () => (await pictures()).length === count);
const theme = (name: string) => app.run('document.documentElement.dataset.theme = args[0]', name);

beforeAll(async () => {
  mkdirSync(join(home, 'documents'));
  put(join(elsewhere, 'rings.gif'), GIF);
  put(join(elsewhere, 'Syllabus.pdf'), pdf([['Syllabus', 'End']]));
  put(join(elsewhere, 'fake.png'), 'not a picture');
  process.env.QUASAR_E2E_FILES = ['rings.gif', 'Syllabus.pdf', 'fake.png'].map(f => join(elsewhere, f)).join(delimiter);
  app = await openApp(home);
  await click('.choices button:nth-child(2)');
  await sees(`Your notes will be in ${NOTES}`);
  await sleep(400);
  await click('button[type=submit]');
  await sees('All caught up');
  write('Astronomy/Quasar.md', 'Light.\n');
  write('Astronomy/Plan.md', 'Plan.\n');
  await sees('Quasar');
});
afterAll(async () => {
  await app?.close();
  delete process.env.QUASAR_E2E_FILES;
  rmSync(home, { recursive: true, force: true });
});

test('a copied picture is pasted, kept in Attachments and named as Obsidian does', async () => {
  await openNote('Quasar');
  await toEnd();
  const bytes = png(900, 300).toString('base64');
  await app.run(
    `const blob = await (await new Promise(done => { const c = document.createElement('canvas'); c.width = 900; c.height = 300;
       const g = c.getContext('2d'); g.fillStyle = '#c33'; g.fillRect(0, 0, 900, 300); g.fillStyle = '#fff'; g.fillRect(200, 80, 500, 140); c.toBlob(b => done(b), 'image/png'); }));
     await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);`,
    bytes,
  );
  await app.keys('Ctrl', 'v');
  await shows(1);
  const [name] = readdirSync(join(vault, 'Attachments'));
  expect(name).toMatch(/^Pasted image \d{14}\.png$/);
  await until('the note on disk', () => read('Astronomy/Quasar.md').includes(`![[${name}]]`));
  await sleep(300);
  await shoot('pasted');
});

test('dragging the edge changes the size in the note and nothing else', async () => {
  const [before] = await pictures();
  const grip = await app.run<Point>(
    `const el = document.querySelector('${NOTE} .grip'); el.scrollIntoView({ block: 'center' }); const b = el.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 };`,
  );
  await app.mouse([grip, { x: grip.x - 60, y: grip.y }, { x: grip.x - 200, y: grip.y }]);
  const text = await until('the size', () =>
    /^(Light\.\s*)!\[\[(Pasted image \d+\.png)\|(\d+)\]\]\s*$/.exec(read('Astronomy/Quasar.md')),
  );
  expect(Math.abs(Number(text[3]) - ((before?.width ?? 0) - 200))).toBeLessThan(12);
  await until('the picture to follow', async () => (await pictures())[0]?.width === Number(text[3]));
  await shoot('resized');
});

test('dropped files go where they are dropped', async () => {
  const dropped = await app.run<boolean>(
    `const bytes = Uint8Array.from(atob(args[0]), c => c.charCodeAt(0));
     const data = new DataTransfer(); data.items.add(new File([bytes], 'my map.png', { type: 'image/png' }));
     const p = document.querySelector('${NOTE} p'); const b = p.getBoundingClientRect();
     const at = { bubbles: true, cancelable: true, dataTransfer: data, clientX: b.x + 2, clientY: b.y + 8 };
     p.dispatchEvent(new DragEvent('dragover', at));
     return !p.dispatchEvent(new DragEvent('drop', at));`,
    png(120, 90).toString('base64'),
  );
  expect(dropped).toBe(true);
  await shows(2);
  await until('the note on disk', () => read('Astronomy/Quasar.md').includes('![[my map.png]]'));
  expect(existsSync(join(vault, 'Attachments/my map.png'))).toBe(true);
});

test('the menu picks files: a GIF shows, a PDF goes to the Library, and a disguised file is refused', async () => {
  await openNote('Plan');
  await toEnd();
  await app.keys('Enter');
  for (const key of '/image') await app.keys(key);
  await sees('Picture or PDF');
  await shoot('menu');
  await app.keys('Enter');
  await sees('“fake.png” isn’t added.');
  await shows(1);
  await until('the note on disk', () => /!\[\[rings\.gif\]\] !\[\[Syllabus\.pdf\]\]/.test(read('Astronomy/Plan.md')));
  expect(existsSync(join(vault, 'Attachments/rings.gif'))).toBe(true);
  expect(existsSync(join(vault, 'Library/Syllabus.pdf'))).toBe(true);
  await click(`${NOTE} .embed button`, 'Syllabus');
  await until('the page', () =>
    app.run(
      'return [...document.querySelectorAll("canvas")].some(c => c.closest(".reference, .pdf, aside") && c.width > 100)',
    ),
  );
  await sleep(800);
  await shoot('pdf-beside');
  await click('.sidebar .row', 'Library');
  await sees('Astronomy');
  await shoot('library');
});

test('PDFs that were in the vault already come to the Library with their folder as topic', async () => {
  write('BIO 101/BIO 101 COURSE GUIDE 2nd Semester 2030-2031.pdf', pdf([['Course guide', 'End']]));
  write('BIO 101/First week.md', 'Read ![[BIO 101 COURSE GUIDE 2nd Semester 2030-2031.pdf]] first.\n');
  await sees('BIO 101 COURSE GUIDE 2nd Semester 2030-2031');
  await shoot('library-adopted');
  await openNote('First week');
  await click(`${NOTE} .embed button`);
  await sleep(1200);
  await shoot('course-guide');
  expect(read('BIO 101/First week.md')).toBe('Read ![[BIO 101 COURSE GUIDE 2nd Semester 2030-2031.pdf]] first.\n');
});

test('missing, broken and distant pictures say so, and code has the colors of its language', async () => {
  write('Attachments/broken.png', '\x89PNG no');
  write(
    'Astronomy/Odd.md',
    '![[gone.png]]\n\n![[broken.png|200]]\n\n![x](https://example.com/a.png)\n\n' +
      '```c\n#include <stdio.h>\nint main(void) {\n  printf("%d\\n", 42); // answer\n  return 0;\n}\n```\n\n' +
      '```py\ndef area(r):\n    """Of a circle"""\n    return 3.14 * r ** 2\n```\n\n```\nno language\n```\n',
  );
  const text = read('Astronomy/Odd.md');
  await openNote('Odd');
  await sees('gone.png isn’t in this vault');
  await sees('broken.png can’t be shown');
  await sees('This image is on example.com');
  const colored = () =>
    app.run<string[][]>(
      `return [...document.querySelectorAll('${NOTE} pre')].map(pre => [pre.dataset.language ?? '', ...new Set([...pre.querySelectorAll('[class^="c-"]')].map(el => getComputedStyle(el).color))]);`,
    );
  await until('colors', async () => ((await colored())[0]?.length ?? 0) > 3);
  const [c, py, none] = await colored();
  expect([c?.[0], py?.[0], none?.[0]]).toEqual(['C', 'Python', '']);
  expect(py?.length).toBeGreaterThan(3);
  expect(none).toHaveLength(1);
  await shoot('odd');
  await app.run(`document.querySelector('${NOTE} pre').scrollIntoView()`);
  await sleep(200);
  await shoot('code');
  await theme('dark');
  await sleep(300);
  await shoot('code-dark');
  await theme('light');
  expect(read('Astronomy/Odd.md')).toBe(text);
});

test('the Attachments folder shows once it is turned on', async () => {
  expect(await app.run('return document.querySelector(".sidebar [data-picture]") === null')).toBe(true);
  await app.keys('Ctrl', ',');
  await sleep(400);
  await click('.settings nav button', 'Notes');
  await app.run(
    `[...document.querySelectorAll('.settings [role=switch]')].find(el => el.textContent.startsWith('Show the Attachments')).click()`,
  );
  await sleep(300);
  await shoot('settings');
  await app.keys('Escape');
  await click('.sidebar .row', 'my map.png');
  await until('the picture', () => app.run('return document.querySelector(".picture img")?.naturalWidth === 120'));
  await sleep(400);
  await shoot('picture');
  await app.keys('Escape');
  await sleep(400);
  await app.run(`document.querySelector('[data-picture$="my map.png"]').focus()`);
  await app.keys('Delete');
  await sees('“my map.png” moved to Trash');
  expect(existsSync(join(vault, 'Attachments/my map.png'))).toBe(false);
  await openNote('Quasar');
  await sees('my map.png isn’t in this vault');
  await click('.trash-row');
  await sees('From Attachments');
  await shoot('trash');
  await click('button', 'Restore');
  await until('the picture', () => existsSync(join(vault, 'Attachments/my map.png')));
  await openNote('Quasar');
  await shows(2);
});

test('an Obsidian vault comes in with its pictures and PDFs', async () => {
  const from = join(elsewhere, 'Obsidian');
  const name = 'Pasted image 20300102030405.png';
  put(join(from, 'MATH 21/Limits.md'), `![[${name}|159]]\n\n![[Guide.pdf]]\n`);
  put(join(from, 'files', name), png(400, 200));
  put(join(from, 'files/Guide.pdf'), pdf([['Guide', 'End']]));
  process.env.QUASAR_E2E_FILES = from;
  // The app is told what gets picked when it starts.
  await app.close();
  app = await openApp(home);
  await sees('Quasar');
  await app.keys('Ctrl', ',');
  await sleep(500);
  await click('.settings nav button', 'Vault');
  await click('.settings button', 'Folder…');
  await sees('Images go to the Attachments folder');
  await shoot('import');
  await click('.transfer .primary');
  await sees('imported into Obsidian');
  expect(existsSync(join(vault, 'Attachments', name))).toBe(true);
  expect(existsSync(join(vault, 'Obsidian/files', name))).toBe(false);
  expect(read('Obsidian/MATH 21/Limits.md')).toBe(`![[${name}|159]]\n\n![[Guide.pdf]]\n`);
  await openNote('Limits');
  await shows(1);
  expect((await pictures())[0]?.width).toBe(159);
  await click(`${NOTE} .embed button`, 'Guide');
  await sleep(1200);
  await shoot('imported');
});
