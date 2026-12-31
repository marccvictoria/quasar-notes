import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { type App, NOTES, openApp, type Point, sleep, WINDOWS } from './driver';
import { type Offer, offerUpdates } from './offer';

// Everything about updates except a real package, which `package.test.ts` is for.

const home = mkdtempSync(join(tmpdir(), 'quasar-e2e-'));
const image = join(home, 'Quasar.AppImage');
const shots = process.env.QUASAR_SHOTS;
let app: App;
let offer: Offer;

// A program that does nothing, with room after it so that it takes a while to arrive.
const program = () => Buffer.concat([WINDOWS ? Buffer.from('MZ') : readFileSync('/bin/true'), Buffer.alloc(600_000)]);

const screen = () => app.run<string>('return document.body.innerText');
const shoot = async (name: string) => {
  if (shots) writeFileSync(join(shots, `updates-${name}.png`), Buffer.from(await app.screenshot(), 'base64'));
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
         const box = await still(found);
         return box.width ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;`,
        selector,
        words ?? null,
      ),
    ),
  ]);

beforeAll(async () => {
  mkdirSync(join(home, 'documents'));
  offer = await offerUpdates(home);
  writeFileSync(image, 'the old version');
  chmodSync(image, 0o755);
  process.env.QUASAR_E2E_WAY = WINDOWS ? 'installer' : 'appImage';
  if (!WINDOWS) process.env.APPIMAGE = image;
  app = await openApp(home);
  await click('.choices button:nth-child(2)');
  await sees(`Your notes will be in ${NOTES}`);
  await sleep(400);
  await click('button[type=submit]');
  await sees('All caught up');
  await app.keys('Ctrl', ',');
  await sleep(500);
  await click('.settings nav button', 'About');
});
afterAll(async () => {
  await app?.close().catch(() => {});
  offer?.stop();
  delete process.env.QUASAR_E2E_WAY;
  delete process.env.APPIMAGE;
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test('goes online only after a click, and an older version is no update', async () => {
  await sees('Not checked yet.');
  await sleep(500);
  expect(offer.asked).toBe(0);
  await shoot('about');
  // As on GitHub when the newest release came without the file that describes it.
  offer.silent = true;
  await click('.about-update button', 'Check for updates');
  await sees('GitHub answered, but');
  await shoot('silent');
  offer.silent = false;
  await click('.about-update button', 'Try again');
  await sees('Quasar is up to date');
  expect(offer.asked).toBe(2);
  expect(await app.run(`return document.querySelectorAll('.news-dot').length`)).toBe(0);
});

test('shows what a newer version brings, and a download can be stopped', async () => {
  offer.version = '9.1.0';
  offer.file = program();
  offer.signature = offer.sign(offer.file, '9.1.0');
  offer.slowly = true;
  await click('.about-update button', 'Check again');
  await sees('Quasar 9.1.0 is available');
  await sees('Notes can sing.');
  // In Settings and beside its button in the sidebar.
  expect(await app.run(`return document.querySelectorAll('.news-dot').length`)).toBe(2);
  await shoot('found');
  await click('.about-update button', 'Update');
  await until('some of it', () => app.run(`return document.querySelector('.about-bar')?.ariaValueNow > 5`));
  await shoot('loading');
  await click('.about-update button', 'Cancel');
  await sees('Quasar 9.1.0 is available');
  offer.slowly = false;
});

test('throws away what has the wrong signature', async () => {
  const good = offer.file;
  const changed = Buffer.from(good);
  changed[changed.length - 1] = 1;
  offer.file = changed;
  await click('.about-update button', 'Update');
  await sees('Quasar 9.1.0 wasn’t installed');
  // An old version, properly signed, that is offered as a new one.
  offer.file = good;
  offer.signature = offer.sign(good, '0.1.0');
  await click('.about-update button', 'Try again');
  await sees('Downloading');
  await sees('Quasar 9.1.0 wasn’t installed');
  offer.signature = offer.sign(good, '9.1.0');
});

test('downloads an update, saves what is open and starts it', async () => {
  await click('.about-update button', 'Try again');
  await sees('Quasar 9.1.0 is ready');
  await shoot('ready');
  if (WINDOWS) return; // It would start the file, which isn't a real installer.
  expect(readFileSync(image, 'utf8')).toBe('the old version');
  await click('.about-update button', 'Restart Quasar');
  await until('the new file', () => readFileSync(image).equals(offer.file));
  await until('the window to close', () =>
    app.run('return true').then(
      () => false,
      () => true,
    ),
  );
});
