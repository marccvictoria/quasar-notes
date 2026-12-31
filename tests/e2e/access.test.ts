import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { type App, NOTES, openApp, type Point, sleep } from './driver';
import { pdf } from './pdf';

// Every screen is checked by axe: names, roles, contrast and focus order. What axe can't
// see, such as getting around with only the keyboard, is tried below.

const home = mkdtempSync(join(tmpdir(), 'quasar-e2e-'));
const vault = join(home, 'documents/Notes');
const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const shots = process.env.QUASAR_SHOTS;
let app: App;

const write = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const screen = () => app.run<string>('return document.body.innerText');
async function until<T>(what: string, look: () => Promise<T> | T): Promise<NonNullable<T>> {
  for (let tries = 0; ; tries++) {
    const found = await look();
    if (found) return found;
    if (tries > 80) throw new Error(`waited too long for ${what}\n${await screen()}`);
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
const type = async (text: string) => {
  for (const key of text) await app.keys(key);
};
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

/** Without the driver's right click, after which WebKit reports no more presses. */
const context = (selector: string) =>
  app.run(
    `document.querySelector(args[0]).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))`,
    selector,
  );

const problems: string[] = [];
async function audit(name: string) {
  // Half-faded text has too little contrast while it moves.
  await sleep(900);
  if (shots) writeFileSync(join(shots, `access-${name}.png`), Buffer.from(await app.screenshot(), 'base64'));
  const found = await app.run<string[]>(
    // The app's policy refuses eval, so the tool is part of the script itself.
    `if (!window.axe) { ${axe} }
     const { violations } = await window.axe.run(document, { resultTypes: ['violations'], iframes: false });
     return violations.flatMap(v => v.nodes.map(n => v.id + ' ' + n.target.join(' ') + ': ' + n.failureSummary.replace(/\\s+/g, ' ')));`,
  );
  if (!Array.isArray(found)) throw new Error(String(found));
  const real = found.filter(
    problem =>
      // A menu is open for a moment, and takes the focus. It isn't a part of the page to jump to.
      !problem.startsWith('region .context'),
  );
  problems.push(...real.map(problem => `${name}: ${problem}`));
}

beforeAll(async () => {
  mkdirSync(join(home, 'documents'));
  app = await openApp(home);
});
afterAll(async () => {
  await app?.close();
  rmSync(home, { recursive: true, force: true });
});

const everything = `A paragraph with **bold**, \`code\`, a [web link](https://example.com), a [[Limits]] link and $x^2$.

## Heading

- one
- two

- [ ] open
- [x] done

> [!tip] Keep going
> A callout.

\`\`\`js
const a = 1;
\`\`\`

$$
\\int_0^1 x^2\\,dx
$$

| a | b |
|---|---|
| 1 | 2 |

\`\`\`quasar-card
q: What is a limit?
a: The value a function gets close to.
\`\`\`

\`\`\`quasar-question
q: Which one?
options: [this one, that one]
answer: 0
why: Because.
\`\`\`

\`\`\`quasar-html title="Slope"
<p>Hello</p>
\`\`\`
`;

test('first launch', async () => {
  await sees('Where are your notes?');
  await audit('welcome');
  await click('.choices button:nth-child(2)');
  await sees(`Your notes will be in ${NOTES}`);
  await audit('new-vault');
  await click('button[type=submit]');
  await sees('All caught up');
  write('Calculus/Everything.md', everything);
  write('Calculus/Limits.md', 'See [[Everything]].\n');
  write(
    'Calculus/Exam.md',
    '---\ntype: practice-test\n---\n\n```quasar-question\nq: Which?\noptions: [a, b]\nanswer: 0\n```\n',
  );
  mkdirSync(join(vault, 'Library'), { recursive: true });
  writeFileSync(join(vault, 'Library/Optics.pdf'), pdf([['Optics', 'The end']], '0.2 0.4 0.6'));
  await sees('1 card due');
});

for (const look of ['Light', 'Dark'])
  test(`every screen, ${look.toLowerCase()}`, async () => {
    const at = (name: string) => `${look.toLowerCase()}-${name}`;
    await app.keys('Ctrl', ',');
    await sleep(400);
    await click('.settings nav button', 'Appearance');
    await click('.settings [role=radio], .settings label', look);
    for (const section of [
      'Profile',
      'Appearance',
      'Notes',
      'Sidebar',
      'Constellation',
      'Review',
      'Shortcuts',
      'Celebrations',
      'About',
      // Last, because Export is there.
      'Vault',
    ]) {
      await click('.settings nav button', section);
      await audit(at(`settings-${section.toLowerCase()}`));
    }
    await click('.settings button', 'Export…');
    await sees('Export a copy');
    await audit(at('export'));
    await app.keys('Escape');
    await sleep(500);
    await app.keys('Escape');
    await sleep(500);

    await click('.sidebar .row', 'Dashboard');
    await audit(at('dashboard'));
    await click('button', 'Edit layout');
    await audit(at('dashboard-editing'));
    await click('button', 'Done');
    await openNote('Everything');
    await audit(at('note'));
    await openNote('Exam');
    await audit(at('test'));
    await click('.sidebar .row', 'Library');
    await audit(at('library'));
    await click('[aria-label="Bookshelf"]');
    await audit(at('bookshelf'));
    await click('.lib-tools .select', 'Pets');
    await audit(at('bookshelf-pets'));
    await click('.lib-tools .select', 'Decorate');
    await audit(at('bookshelf-decorate'));
    await app.keys('Escape');
    if (look === 'Light') {
      await click('.spine');
      await audit(at('bookshelf-card'));
      await app.keys('Escape');
    }
    await click('[aria-label="Cards"]');
    await app.run('document.activeElement?.blur()');
    await app.keys('r');
    await sleep(400);
    await audit(at('review-start'));
    await click('.today .primary', 'Start');
    await audit(at('review'));
    await app.keys(' ');
    await audit(at('review-answer'));
    await app.keys('Escape');
    await sleep(500);
    await app.keys('Ctrl', 'k');
    await type('l');
    await audit(at('search'));
    await app.keys('Escape');
    await sleep(500);
    await click('[aria-label="Actions for Limits"]');
    await audit(at('menu'));
    await app.keys('Escape');
    await sleep(300);
    await click('.trash-row');
    await audit(at('trash'));
    await app.keys('Escape');
    await sleep(500);

    // They stay for the dark round, so every screen there has them too.
    if (look === 'Light') {
      const menu = async (tab: string, action: string) => {
        await context(tab);
        await click('.context button', action);
        await sleep(400);
      };
      await openNote('Limits');
      await app.keys('Ctrl', 't');
      await sleep(400);
      await menu('.tab:not([data-active])', 'Pin tab');
      await menu('.tab[data-active]', 'New group with this tab');
      await app.keys('Escape');
      await app.keys('Ctrl', 't');
      await sleep(400);
    }
    await audit(at('tabs'));
    await context('.group-label');
    await until('the group editor', () => app.run(`return !!document.querySelector('.group-editor')`));
    await audit(at('tab-group'));
    await app.keys('Escape');
    await sleep(300);
  });

test('search says which result the arrow keys are on', async () => {
  await app.keys('Ctrl', 'k');
  await sleep(500);
  await type('e');
  await sleep(500);
  await app.keys('Down');
  const told = await app.run<string[]>(`
    const row = document.getElementById(document.activeElement.getAttribute('aria-activedescendant'));
    return [document.activeElement.getAttribute('role'), row.getAttribute('role'), row.ariaSelected, row.dataset.hit];`);
  expect(told).toEqual(['combobox', 'option', 'true', '1']);
  await app.keys('Escape');
  await sleep(500);
});

test('Tab reaches every part of the window, and always shows where it is', async () => {
  await click('.sidebar .row', 'Dashboard');
  await app.run('document.activeElement?.blur()');
  const seen: { name: string; shown: boolean }[] = [];
  for (let i = 0; i < 60; i++) {
    await app.keys('Tab');
    const at = await app.run<{ name: string; shown: boolean } | null>(`
      const e = document.activeElement;
      if (!e || e === document.body) return null;
      const style = getComputedStyle(e), box = e.getBoundingClientRect();
      const shown = (style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0) || style.boxShadow !== 'none' || e.matches('input');
      return { name: e.ariaLabel || e.textContent.trim().slice(0, 40) || e.tagName, shown: shown && box.width > 0 };`);
    if (at) seen.push(at);
  }
  const names = seen.map(stop => stop.name);
  for (const name of ['Dashboard', 'Library', 'New note', 'New tab', 'Add your name', 'Edit layout'])
    expect(names.some(seen => seen.includes(name)) ? name : names).toBe(name);
  expect(seen.filter(stop => !stop.shown).map(stop => stop.name)).toEqual([]);
});

test('axe has nothing to say', () => {
  expect([...new Set(problems)]).toEqual([]);
});
