import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { openApp, sleep, WINDOWS } from './driver';

const home = mkdtempSync(join(tmpdir(), 'quasar-e2e-'));
afterAll(() => rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

// On Windows, Edge is sometimes still ending when the app opens again. It takes many tries to
// meet that moment.
const ROUNDS = WINDOWS ? 120 : 8;

/** The file the app waits for. If Edge stopped using it, the app would no longer wait. */
const LOCK = join(process.env.LOCALAPPDATA ?? '', 'app.quasar.notes', 'EBWebView', 'lockfile');

test('the app opens again right after it was closed', async () => {
  for (let round = 1; round <= ROUNDS; round++) {
    const app = await openApp(home);
    try {
      let text = '';
      for (let tries = 0; tries < 100 && !text.includes('Where are your notes?'); tries++) {
        await sleep(100);
        text = await app.run<string>('return document.body.innerText');
      }
      expect(text, `round ${round}`).toContain('Where are your notes?');
      if (WINDOWS) expect(existsSync(LOCK), 'Edge has a lock file').toBe(true);
      // Every other time the way people close it, which lets Edge end by itself.
      if (round % 2 === 0) {
        await app.run(`setTimeout(() => window.__TAURI_INTERNALS__.invoke('e2e_close')); return null`);
        await sleep((round % 5) * 100);
      }
    } finally {
      // Nothing is left to say goodbye to if the window closed first.
      await app.close().catch(() => {});
    }
  }
}, 900_000);
