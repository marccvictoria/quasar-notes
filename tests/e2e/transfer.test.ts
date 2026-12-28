import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { crc32 } from 'node:zlib';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { type App, NOTES, openApp, type Point, sleep } from './driver';

// Import, export and restore in the real window, with a folder and a zip made elsewhere.

const home = mkdtempSync(join(tmpdir(), 'quasar-e2e-'));
const vault = join(home, 'documents/Notes');
const elsewhere = join(home, 'elsewhere');
const saved = join(home, 'saved');
const shots = process.env.QUASAR_SHOTS;
let app: App;

const read = (path: string) => readFileSync(join(vault, path), 'utf8');
const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};

/** A zip without compression, so that names can be anything. */
function zip(files: Record<string, string>) {
  const parts: Buffer[] = [];
  const index: Buffer[] = [];
  let at = 0;
  for (const [path, text] of Object.entries(files)) {
    const [name, data] = [Buffer.from(path), Buffer.from(text)];
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(0x800, 2);
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(data.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(name.length, 22);
    const entry = Buffer.alloc(16);
    entry.writeUInt32LE(at, 12);
    index.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), common, entry.subarray(2), name);
    parts.push(Buffer.from('PK\x03\x04', 'latin1'), common, name, data);
    at += 30 + name.length + data.length;
  }
  const list = Buffer.concat(index);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1');
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(list.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, list, end]);
}

const screen = () => app.run<string>('return document.body.innerText');
const shoot = async (name: string) => {
  if (shots) writeFileSync(join(shots, `transfer-${name}.png`), Buffer.from(await app.screenshot(), 'base64'));
};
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
const click = async (selector: string, words?: string) =>
  app.mouse([
    await until(`${selector} ${words ?? ''}`, () =>
      app.run<Point | null>(
        `const found = [...document.querySelectorAll(args[0])].find(el => !el.closest('[inert]') && !el.disabled && (args[1] == null || el.textContent.trim() === args[1]));
         if (!found) return null;
         found.scrollIntoView({ block: 'nearest' });
         const box = found.getBoundingClientRect();
         return box.width ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;`,
        selector,
        words ?? null,
      ),
    ),
  ]);
/** Opens the Vault settings if they aren't open, and presses one of their buttons. */
const inSettings = async (words: string) => {
  if (!(await app.run<boolean>(`return !!document.querySelector('.settings')`))) {
    await app.keys('Ctrl', ',');
    await sleep(500);
  }
  await click('.settings nav button', 'Vault');
  await sleep(200);
  if (words === 'Folder…') await shoot('settings');
  await click('.settings button', words);
  await sleep(500);
};

beforeAll(async () => {
  mkdirSync(join(home, 'documents'));
  mkdirSync(saved);
  write(join(elsewhere, 'Uni/Maths/Limits.md'), 'What a function approaches. See [[Series]].\n');
  write(join(elsewhere, 'Uni/Series.md'), 'A sum without end. See [[Limits]].\n');
  write(join(elsewhere, 'Uni/Snoop.md'), "```quasar-html\n<script>parent.postMessage('ran', '*')</script>\n```\n");
  write(join(elsewhere, 'Uni/setup.exe'), 'MZ');
  write(join(elsewhere, 'Uni/.obsidian/app.json'), '{}');
  writeFileSync(
    join(elsewhere, 'shared.zip'),
    zip({ '../../../outside.md': 'out\n', 'shared/Series.md': 'Another text.\n', 'shared/Fresh.md': 'New.\n' }),
  );
  process.env.QUASAR_E2E_FILES = [join(elsewhere, 'Uni'), join(elsewhere, 'shared.zip')].join(delimiter);
  process.env.QUASAR_E2E_SAVE = saved;
  app = await openApp(home);
  await click('.choices button:nth-child(2)');
  await sees(`Your notes will be in ${NOTES}`);
  await sleep(400);
  await click('button[type=submit]');
  await sees('All caught up');
});
afterAll(async () => {
  await app?.close();
  delete process.env.QUASAR_E2E_FILES;
  delete process.env.QUASAR_E2E_SAVE;
  rmSync(home, { recursive: true, force: true });
});

test('imports a folder after saying what is in it', async () => {
  await inSettings('Folder…');
  await sees('Import “Uni”?');
  await sees('3 notes');
  await sees('1 note has interactive blocks');
  await click('.more');
  await sees('setup.exe');
  await shoot('review');
  expect(existsSync(join(vault, 'Uni'))).toBe(false);
  await click('.transfer .primary');
  await sees('3 notes imported into Uni');
  expect(read('Uni/Maths/Limits.md')).toBe('What a function approaches. See [[Series]].\n');
  expect(readdirSync(join(vault, 'Uni')).sort()).toEqual(['Maths', 'Series.md', 'Snoop.md']);
  expect(existsSync(join(elsewhere, 'Uni/Series.md'))).toBe(true);
});

test('a block in an imported note waits for Run', async () => {
  await sleep(500);
  await app.keys('Ctrl', 'k');
  await sleep(400);
  for (const key of 'snoop') await app.keys(key);
  await sleep(500);
  await app.keys('Enter');
  await until('the note', () =>
    app.run(`return document.querySelector('.pane[data-active=true] .title-edit')?.value === 'Snoop'`),
  );
  await sleep(1000);
  expect(await app.run<number>(`return document.querySelectorAll('.pane[data-active=true] iframe').length`)).toBe(0);
});

test('asks about taken names, keeps both, and undoes it', async () => {
  await inSettings('Files or zip…');
  await sees('Import “shared”?');
  await app.run(`
    const select = document.querySelector('.transfer select');
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, 'Uni');
    select.dispatchEvent(new Event('change', { bubbles: true }));`);
  await sees('already in Uni, with different contents');
  await sleep(300);
  await shoot('clash');
  await click('.transfer .primary');
  await sees('2 notes imported into Uni');
  const there = readdirSync(join(vault, 'Uni')).filter(name => name.startsWith('Series'));
  expect(there).toHaveLength(2);
  expect(read('Uni/Series.md')).toBe('A sum without end. See [[Limits]].\n');
  for (const folder of [home, dirname(home), vault, join(home, 'documents')])
    expect(existsSync(join(folder, 'outside.md'))).toBe(false);
  // The message slides in.
  await sleep(600);
  await click('button', 'Undo');
  await sees('Import undone');
  expect(readdirSync(join(vault, 'Uni')).sort()).toEqual(['Maths', 'Series.md', 'Snoop.md']);
});

test('goes back to a backup, and back again', async () => {
  const reviews = () =>
    app.run<{ reviews: number }>(`return window.__TAURI_INTERNALS__.invoke('backups')`).then(found => found.reviews);
  write(
    join(vault, 'Inbox/Cards.md'),
    ['one', 'two'].map(n => `\`\`\`quasar-card\nid: card-${n}\nq: Question ${n}\na: Answer ${n}\n\`\`\`\n`).join('\n'),
  );
  await sees('Cards');
  const review = async () => {
    await app.run('document.activeElement?.blur()');
    await app.keys('r');
    await sees('By topic');
    await click('.today .primary', 'Start');
    await sees('left');
    await app.keys(' ');
    await sees('Again');
    await sleep(400);
    await app.keys('4');
    await sleep(800);
    await app.keys('Escape');
    await sleep(700);
  };
  await review();
  await until('the first review', async () => (await reviews()) === 1);
  // Quasar makes a backup when it closes.
  await app.close();
  app = await openApp(home);
  await sees('Cards');
  await sleep(700);
  await review();
  await until('the second review', async () => (await reviews()) === 2);
  await inSettings('Restore…');
  await sees('Restore review history');
  await sees('won’t count');
  await shoot('restore');
  await click('.transfer .primary');
  await sees('Review history restored from');
  expect(await reviews()).toBe(1);
  // The message slides in.
  await sleep(600);
  await click('button', 'Undo');
  await sees('Your review history is back as it was');
  expect(await reviews()).toBe(2);
});

test('exports a zip that other programs can read', async () => {
  await inSettings('Export…');
  await sees('Export a copy');
  await until('the size', async () => /About \d/.test(await screen()));
  await sleep(600);
  await shoot('export');
  await click('.transfer .primary');
  await sees('Your copy is ready');
  await shoot('exported');
  const [name] = readdirSync(saved);
  expect(name).toMatch(/^Notes \d{4}-\d\d-\d\d\.zip$/);
  // Python's reader is strict about the format and is on every Linux desktop.
  const names = execFileSync('python3', [
    '-I',
    '-c',
    'import sys, zipfile; z = zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print("\\n".join(z.namelist()))',
    join(saved, name ?? ''),
  ]).toString();
  expect(names).toContain('Uni/Maths/Limits.md');
  expect(names).toContain('review-history.json');
  expect(names).not.toContain('trash');
  await click('.transfer .primary', 'Done');
  await sleep(500);
});
