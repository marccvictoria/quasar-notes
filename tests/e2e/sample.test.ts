import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { type App, openApp, type Point, sleep } from './driver';

// The sample script, with the vault and database the real app made.

const home = mkdtempSync(join(tmpdir(), 'quasar-e2e-'));
const vault = join(home, 'documents/Notes');
const shots = process.env.QUASAR_SHOTS;
let app: App | null = null;

const sample = (...words: string[]) => {
  const run = spawnSync('node', ['scripts/sample.mjs', ...words], {
    encoding: 'utf8',
    env: { ...process.env, QUASAR_DATA: join(home, 'data') },
  });
  return { code: run.status, said: run.stdout + run.stderr };
};
const files = () =>
  readdirSync(vault, { recursive: true, withFileTypes: true })
    .map(entry => join(entry.parentPath, entry.name).slice(vault.length + 1))
    .filter(path => !path.startsWith('.quasar'))
    .sort();
const rows = () => {
  const { id } = JSON.parse(readFileSync(join(vault, '.quasar/vault.json'), 'utf8')) as { id: string };
  const db = new DatabaseSync(join(home, 'data/vaults', id, 'user.db'));
  try {
    return ['cards', 'review_log', 'test_attempts', 'test_answers', 'library_items'].map(
      table => db.prepare(`SELECT * FROM ${table}`).all().length,
    );
  } finally {
    db.close();
  }
};

const run = <T>(body: string, ...args: unknown[]) => {
  if (!app) throw new Error('the app is closed');
  return app.run<T>(body, ...args);
};
const shoot = async (name: string) => {
  if (shots && app) writeFileSync(join(shots, `sample-${name}.png`), Buffer.from(await app.screenshot(), 'base64'));
};
async function until<T>(what: string, look: () => Promise<T>): Promise<NonNullable<T>> {
  for (let tries = 0; ; tries++) {
    const found = await look();
    if (found) return found;
    if (tries > 80) {
      await shoot('failure');
      throw new Error(`waited too long for ${what}\n${await run<string>('return document.body.innerText')}`);
    }
    await sleep(100);
  }
}
const sees = (words: string) =>
  until(`“${words}”`, () => run<boolean>('return document.body.innerText.includes(args[0])', words));
const click = async (selector: string, words?: string) => {
  const point = await until(`${selector} ${words ?? ''}`, () =>
    run<Point | null>(
      `const found = [...document.querySelectorAll(args[0])].find(el => !el.closest('[inert]') && (args[1] == null || el.textContent.trim() === args[1]));
       if (!found) return null;
       found.scrollIntoView({ block: 'nearest' });
       const box = found.getBoundingClientRect();
       return box.width ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;`,
      selector,
      words ?? null,
    ),
  );
  await app?.mouse([point]);
};
const openNote = async (name: string) => {
  await app?.keys('Ctrl', 'k');
  await sleep(400);
  for (const key of name.toLowerCase()) await app?.keys(key);
  await sleep(500);
  await app?.keys('Enter');
  await until(`the note ${name}`, () =>
    run<boolean>(`return document.querySelector('.pane[data-active=true] .title-edit')?.value === args[0]`, name),
  );
  await sleep(700);
};
const close = async () => {
  await app?.close();
  app = null;
  await sleep(500);
};

beforeAll(async () => {
  // Nothing answers here, so the test never asks the real YouTube.
  process.env.QUASAR_E2E_YOUTUBE = 'http://127.0.0.1:9';
  mkdirSync(join(home, 'documents'));
  app = await openApp(home);
  await click('.choices button:nth-child(2)');
  await sleep(400);
  await click('button[type=submit]');
  await sees('All caught up');
  mkdirSync(join(vault, 'Calculus'), { recursive: true });
  writeFileSync(join(vault, 'Calculus/Limits.md'), 'Mine.\n');
});
afterAll(async () => {
  await close();
  delete process.env.QUASAR_E2E_YOUTUBE;
  rmSync(home, { recursive: true, force: true });
});

test('waits until Quasar is closed', () => {
  const { code, said } = sample('add', vault);
  expect(said).toContain('Quasar has this vault open');
  expect(code).toBe(1);
  expect(existsSync(join(vault, 'Astronomy'))).toBe(false);
});

test('fills the vault, and the app shows it', async () => {
  await close();
  const before = files();
  const added = sample('add', vault);
  expect(added.said).toContain('Left alone, because you already have them:\n  Calculus/Limits.md');
  expect(added.code).toBe(0);
  expect(readFileSync(join(vault, 'Calculus/Limits.md'), 'utf8')).toBe('Mine.\n');
  expect(files().length).toBeGreaterThan(before.length + 20);
  expect(sample('add', vault).code).toBe(1);

  app = await openApp(home);
  await sees('cards due');
  await sleep(4000);
  await shoot('dashboard');
  for (const name of ['Riemann sums', 'Quasars', 'Linear regression', 'Midterm practice', 'Derivatives']) {
    await openNote(name);
    expect(await run<number>(`return document.querySelectorAll('.pane[data-active=true] .katex-error').length`)).toBe(
      0,
    );
    if (['Riemann sums', 'Linear regression', 'Derivatives'].includes(name)) {
      await click('.pane[data-active=true] button', 'Run');
      await until('the frame', () => run<boolean>(`return !!document.querySelector('.pane[data-active=true] iframe')`));
      await app.enterFrame('.pane[data-active=true] iframe');
      await until('a drawing', () => run<boolean>(`return !!document.querySelector('svg')`));
      await app.leaveFrame();
      await sleep(600);
    }
    await shoot(name.toLowerCase().replaceAll(' ', '-'));
  }
  await click('.sidebar .row', 'Library');
  await sees('Areas under curves');
  await sees('Michael Spivak');
  await until('two pictures', () => run<boolean>(`return document.querySelectorAll('.card .media img').length >= 2`));
  // The files are the items the script described, not new ones.
  expect(rows()[4]).toBe(6);
  await sleep(700);
  await shoot('library');
});

test('takes it all out again, except what changed', async () => {
  await close();
  writeFileSync(join(vault, 'Astronomy/Redshift.md'), 'I rewrote this one.\n');
  const first = sample('remove', vault);
  expect(first.said).toContain(
    'Kept, because you changed them. Add --all to remove these too:\n  Astronomy/Redshift.md',
  );
  expect(files()).toEqual(['Astronomy', 'Astronomy/Redshift.md', 'Calculus', 'Calculus/Limits.md']);
  expect(rows()).toEqual([0, 0, 0, 0, 0]);
  expect(sample('remove', vault, '--all').code).toBe(0);
  expect(readFileSync(join(vault, 'Calculus/Limits.md'), 'utf8')).toBe('Mine.\n');
  expect(existsSync(join(vault, 'Astronomy'))).toBe(false);
  expect(readdirSync(join(vault, '.quasar')).filter(name => name.includes('sample'))).toEqual([]);

  app = await openApp(home);
  // It opens where it was closed.
  await sees('Nothing here yet');
  await click('.sidebar .row', 'Dashboard');
  await sees('All caught up');
});
