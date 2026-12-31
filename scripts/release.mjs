// Signs the files of a release and writes latest.json, which tells Quasar about it.
//
//   npm run release-files -- <folder>
//
// The folder holds the .deb, the .AppImage and the Windows installer of the version in
// package.json. The key is ~/quasar-update-key/quasar.key, or QUASAR_UPDATE_KEY. Upload latest.json
// and SHA256SUMS.txt together with the three files: Quasar looks at the latest release only.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const root = join(import.meta.dirname, '..');
const json = path => JSON.parse(readFileSync(join(root, path), 'utf8'));
const stop = why => {
  console.error(why);
  process.exit(1);
};

const folder = resolve(process.argv[2] ?? stop('Which folder?'));
const key = process.env.QUASAR_UPDATE_KEY ?? join(homedir(), 'quasar-update-key/quasar.key');
if (!existsSync(key)) stop(`There is no key at ${key}.`);
const { version } = json('package.json');
const [release] = json('src/features/settings/releases.json');
if (release.version !== version) stop(`releases.json starts with ${release.version}, not ${version}.`);
if (!/^\d{4}-\d\d-\d\d$/.test(release.date ?? ''))
  stop('Set the date in releases.json, then build again: it is part of the app.');

// The names on the right are the ones in src-tauri/src/updates.rs.
const files = {
  [`Quasar_${version}_x64-setup.exe`]: 'windows-x86_64-nsis',
  [`Quasar_${version}_amd64.AppImage`]: 'linux-x86_64-appimage',
  [`Quasar_${version}_amd64.deb`]: 'linux-x86_64-deb',
};
const missing = Object.keys(files).filter(name => !readdirSync(folder).includes(name));
if (missing.length) stop(`Missing in ${folder}: ${missing.join(', ')}`);

const pages = 'https://github.com/marccvictoria/quasar-notes/releases/download';
const platforms = {};
for (const [name, target] of Object.entries(files)) {
  const file = join(folder, name);
  const sign = ['tauri', 'signer', 'sign', '-f', key, '--app-version', version, file];
  // The key has no password. Without this, the command would ask for one.
  execFileSync('npx', sign, {
    cwd: root,
    stdio: ['ignore', 'ignore', 'inherit'],
    env: { ...process.env, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? '' },
  });
  platforms[target] = { url: `${pages}/v${version}/${name}`, signature: readFileSync(`${file}.sig`, 'utf8') };
  rmSync(`${file}.sig`);
}
const latest = { version, pub_date: `${release.date}T12:00:00Z`, release, platforms };
writeFileSync(join(folder, 'latest.json'), `${JSON.stringify(latest, null, 2)}\n`);
const sums = Object.keys(files).map(name => {
  const sum = createHash('sha256').update(readFileSync(join(folder, name)));
  return `${sum.digest('hex')}  ${name}\n`;
});
writeFileSync(join(folder, 'SHA256SUMS.txt'), sums.join(''));
console.log(
  `Upload to the release v${version}: ${[...Object.keys(files), 'SHA256SUMS.txt', 'latest.json'].join(', ')}`,
);
