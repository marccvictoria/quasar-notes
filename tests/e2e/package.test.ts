import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { openApp, sleep, WINDOWS } from './driver';
import { type Offer, offerUpdates } from './offer';

// An installed test version updates itself to a real package, and that one starts. Needs both:
//   QUASAR_E2E_APP      the installed program or the AppImage of a test version with a low number.
//                       It is replaced.
//   QUASAR_E2E_PACKAGE  the new installer or AppImage
//   QUASAR_E2E_NUMBER   its version
// The new one isn't a test version: outside GitHub's computers, give it a home folder of its own.
const { QUASAR_E2E_PACKAGE: update = '', QUASAR_E2E_NUMBER: number = '' } = process.env;
const installed = resolve(process.env.QUASAR_E2E_APP ?? '');

const home = mkdtempSync(join(tmpdir(), 'quasar-e2e-'));
let offer: Offer | undefined;
afterAll(() => {
  offer?.stop();
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const answer = (program: string, ...args: string[]) => {
  try {
    return execFileSync(program, args, { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return '';
  }
};
const shell = (command: string) => answer('powershell', '-NoProfile', '-Command', command);
const isReplaced = () =>
  WINDOWS
    ? shell(`(Get-Item '${installed}').VersionInfo.ProductVersion`) === number
    : existsSync(installed) && readFileSync(installed).equals(readFileSync(update));
/** The processes that belong to what is installed. */
const running = () =>
  WINDOWS
    ? shell(`Get-Process quasar -ErrorAction SilentlyContinue | Where-Object MainWindowTitle | ForEach-Object Id`)
    : answer('pgrep', '-fx', installed);

/** What the window shows, for the message when something fails. */
let say = async () => '';
async function until(what: string, look: () => Promise<unknown> | unknown, seconds = 30) {
  for (const end = Date.now() + seconds * 1000; !(await look()); await sleep(250))
    if (Date.now() > end) throw new Error(`waited too long for ${what}. ${await say()}`);
}

test.skipIf(!update)(
  'an installed version replaces itself with a real package',
  async () => {
    mkdirSync(join(home, 'documents'));
    offer = await offerUpdates(home);
    offer.version = number;
    offer.file = readFileSync(update);
    offer.signature = offer.sign(offer.file, number);
    expect(isReplaced()).toBe(false);

    const app = await openApp(home);
    say = () => app.run<string>('return document.body.innerText').catch(String);
    const press = (words: string) =>
      until(`the button ${words}`, () =>
        app.run<boolean>(
          `const button = [...document.querySelectorAll('button')].find(b => b.textContent.trim().startsWith(args[0]) && !b.disabled && !b.closest('[inert]'));
           button?.click();
           return !!button;`,
          words,
        ),
      );
    const sees = (words: string, seconds?: number) =>
      until(words, async () => (await app.run<string>('return document.body.innerText')).includes(words), seconds);
    try {
      await until('the form for a new vault', async () => {
        await press('Create a vault').catch(() => {});
        await sleep(500);
        return (await say()).includes('Your notes will be in');
      });
      await press('Create vault');
      await sees('All caught up');
      await app.keys('Ctrl', ',');
      await press('About');
      await press('Check for updates');
      await sees(`Quasar ${number} is available`);
      await press('Update');
      await sees(`Quasar ${number} is ready`, 120);
      await press('Restart Quasar');
      await until('the new version in its place', isReplaced, 120);
      await until('the new version to start', running, 60);
      const first = running();
      await sleep(8000);
      expect(running(), 'it stays open').toBe(first);
    } finally {
      await app.close().catch(() => {});
      for (const id of running().split(/\s+/).filter(Boolean))
        try {
          process.kill(Number(id));
        } catch {
          // It ended by itself.
        }
    }
  },
  400_000,
);
