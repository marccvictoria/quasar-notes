// Writes the licenses of everything the packages contain to target/notices. Most of these
// licenses ask for their text to travel with the program.

import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const LICENSE_FILE = /^(licen[cs]e|copying|notice|unlicense)/i;
/** Put into the sandbox's files by its build, so npm lists them as development tools. */
const BUNDLED = ['d3', 'plotly.js-basic-dist-min', 'three'];

function texts(folder) {
  return readdirSync(folder, { withFileTypes: true })
    .filter(entry => entry.isFile() && LICENSE_FILE.test(entry.name))
    .map(entry => readFileSync(join(folder, entry.name), 'utf8').trim());
}

function crates() {
  const triple = execFileSync('rustc', ['-vV'], { encoding: 'utf8' }).match(/host: (.*)/)[1];
  const { packages } = JSON.parse(
    execFileSync('cargo', ['metadata', '--format-version', '1', '--locked', '--filter-platform', triple], {
      encoding: 'utf8',
      maxBuffer: 1 << 28,
    }),
  );
  return packages
    .filter(one => one.source)
    .map(one => ({ ...one, where: one.repository, texts: texts(dirname(one.manifest_path)) }));
}

function modules() {
  const { packages } = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  const found = new Map();
  const add = (name, from) => {
    // The nearest copy, the way Node looks for it.
    let base = from;
    let at = join(base, 'node_modules', name);
    while (!packages[at] && base) {
      base = base.includes('node_modules') ? base.slice(0, Math.max(0, base.lastIndexOf('node_modules') - 1)) : '';
      at = join(base, 'node_modules', name);
    }
    const one = packages[at];
    if (!one || found.has(at)) return;
    const { repository, homepage } = JSON.parse(readFileSync(join(at, 'package.json'), 'utf8'));
    found.set(at, { name, ...one, where: repository?.url ?? homepage ?? repository, texts: texts(at) });
    for (const next of Object.keys(one.dependencies ?? {})) add(next, at);
  };
  for (const name of [...Object.keys(packages[''].dependencies), ...BUNDLED]) add(name, '');
  return [...found.values()];
}

const parts = [...modules(), ...crates()]
  .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))
  .map(one =>
    [
      `${one.name} ${one.version}`,
      `License: ${one.license ?? 'see below'}`,
      one.where && `Source: ${one.where}`,
      ...one.texts.map(text => `\n${text}`),
    ]
      .filter(Boolean)
      .join('\n'),
  );
mkdirSync('target/notices', { recursive: true });
writeFileSync(
  'target/notices/THIRD-PARTY.txt',
  `Quasar contains these works by other people, under the licenses given with each.\n\n${parts.join(`\n\n${'-'.repeat(80)}\n\n`)}\n`,
);
console.log(`Wrote the licenses of ${parts.length} packages.`);
