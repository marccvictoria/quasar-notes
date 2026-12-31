import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { sleep } from './driver';

/**
 * A server on this computer that offers updates, signed with a key made for the test. The test
 * version of the app only knows this one: without the variables set here, it asks nobody.
 */
export async function offerUpdates(folder: string) {
  const key = join(folder, 'test.key');
  const signer = (...args: string[]) =>
    execFileSync(process.execPath, [resolve('node_modules/@tauri-apps/cli/tauri.js'), 'signer', ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: '' },
    });
  signer('generate', '--ci', '-p', '', '-w', key);
  let address = '';
  const offer = {
    version: '0.0.1',
    signature: '',
    file: Buffer.alloc(0),
    /** Sends the file in small pieces. */
    slowly: false,
    /** Answers that there is no such file. */
    silent: false,
    /** How often the app asked. */
    asked: 0,
    /** Signs bytes as this version. */
    sign(bytes: Buffer, version: string) {
      const file = join(folder, 'to-sign');
      writeFileSync(file, bytes);
      signer('sign', '-f', key, '--app-version', version, file);
      rmSync(file);
      return readFileSync(`${file}.sig`, 'utf8');
    },
    stop() {
      server.closeAllConnections();
      server.close();
      delete process.env.QUASAR_E2E_UPDATES;
      delete process.env.QUASAR_E2E_UPDATE_KEY;
    },
  };
  const server = createServer(async (request, response) => {
    if (request.url === '/latest.json') {
      offer.asked++;
      if (offer.silent) {
        response.statusCode = 404;
        return void response.end();
      }
      const file = { url: `${address}/file`, signature: offer.signature };
      const release = { version: offer.version, date: '2027-03-04', added: ['Notes can sing.'], fixed: [] };
      const platforms = { 'linux-x86_64-appimage': file, 'windows-x86_64-nsis': file };
      response.end(JSON.stringify({ version: offer.version, release, platforms }));
      return;
    }
    response.setHeader('Content-Length', offer.file.length);
    if (!offer.slowly) return void response.end(offer.file);
    for (let at = 0; at < offer.file.length && !response.destroyed; at += 60_000) {
      response.write(offer.file.subarray(at, at + 60_000));
      await sleep(400);
    }
    response.end();
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.QUASAR_E2E_UPDATES = `${address}/latest.json`;
  process.env.QUASAR_E2E_UPDATE_KEY = readFileSync(`${key}.pub`, 'utf8').trim();
  return offer;
}
export type Offer = Awaited<ReturnType<typeof offerUpdates>>;
