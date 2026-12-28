import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { type App, NOTES, openApp, type Point, sleep } from './driver';

// A day of reviews in the real window, and what is left of it after things go wrong.

const home = mkdtempSync(join(tmpdir(), 'quasar-e2e-'));
const vault = join(home, 'documents/Notes');
const shots = process.env.QUASAR_SHOTS;
let app: App;

const file = (path: string) => join(vault, path);
const write = (path: string, text: string) => {
  mkdirSync(dirname(file(path)), { recursive: true });
  writeFileSync(file(path), text);
};
const read = (path: string) => readFileSync(file(path), 'utf8');
const screen = () => app.run<string>('return document.body.innerText');
async function until<T>(what: string, look: () => Promise<T> | T): Promise<NonNullable<T>> {
  for (let tries = 0; ; tries++) {
    const found = await look();
    if (found) return found;
    if (tries > 50) throw new Error(`waited too long for ${what}\n${await screen()}`);
    await sleep(100);
  }
}
const sees = (text: string) => until(`“${text}”`, async () => (await screen()).includes(text));
const click = async (selector: string, text?: string) => {
  const spot = await until(`${selector} ${text ?? ''}`, () =>
    app.run<Point | null>(
      `const found = [...document.querySelectorAll(args[0])].find(el => !el.closest('[inert]') && (args[1] == null || el.textContent.trim() === args[1]));
       if (!found) return null;
       found.scrollIntoView({ block: 'nearest' });
       const box = found.getBoundingClientRect();
       return box.width ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;`,
      selector,
      text ?? null,
    ),
  );
  await app.mouse([spot], 0);
};
const shoot = async (name: string) => {
  if (shots) writeFileSync(join(shots, `${name}.png`), Buffer.from(await app.screenshot(), 'base64'));
};
/** Counts frames while something plays. */
const watchFrames = () =>
  app.run(`window.frames_ = []; const step = t => { window.frames_.push(t); if (window.frames_) requestAnimationFrame(step); };
           requestAnimationFrame(step);`);
const frames = () =>
  app.run<{ count: number; slowest: number }>(
    `const t = window.frames_; const gaps = t.slice(1).map((v, i) => v - t[i]);
     return { count: t.length, slowest: Math.round(Math.max(...gaps)) };`,
  );

const card = (q: string, a: string) => `\`\`\`quasar-card\nq: ${q}\na: ${a}\n\`\`\`\n`;
const question = (q: string) =>
  `\`\`\`quasar-question\nq: ${q}\noptions: [yes to ${q}, no to ${q}]\nanswer: 0\nwhy: Because.\n\`\`\`\n`;

beforeAll(async () => {
  mkdirSync(join(home, 'documents'));
  app = await openApp(home);
  await click('.choices button:nth-child(2)');
  await sees(`Your notes will be in ${NOTES}`);
  await sleep(400);
  await click('button[type=submit]');
  await sees('All caught up');
  write(
    'Calculus/Integrals.md',
    `${card('What is $\\int_0^1 x^2\\,dx$?', '$$\\int_0^1 x^2\\,dx = \\frac{1}{3}$$')}\n${card('What does it measure?', 'The signed area under a curve.')}`,
  );
  write('Calculus/Limits.md', card('What is a limit?', 'The value a function gets close to.'));
  write('Tests/Exam.md', `---\ntype: practice-test\n---\n\n${question('first')}\n${question('second')}`);
  await sees('3 cards due');
});
afterAll(async () => {
  await app?.close();
  rmSync(home, { recursive: true, force: true });
});

test('a card is reviewed with the keyboard and stays in its open note', async () => {
  await click('.leaf', 'Integrals');
  await sees('Due today');
  const outline = `return getComputedStyle(document.querySelector('.cardblock')).outlineStyle`;
  expect(await app.run(outline)).toBe('none');
  await shoot('due-in-note');
  expect(read('Calculus/Integrals.md')).not.toContain('id:');
  await app.run('document.activeElement?.blur()');
  await app.keys('r');
  await sees('3 cards due in 1 topic');
  await sleep(400);
  await shoot('review-start');
  await click('.today .primary', 'Start');
  await sees('3 left');
  await shoot('review-question');
  await app.keys(' ');
  await sees('Again');
  await sleep(400);
  await shoot('review-answer');
  await app.keys('1');
  await sees('What does it measure?');
  await app.keys(' ');
  await app.keys('3');
  await sees('2 left');
  const text = read('Calculus/Integrals.md');
  expect(text.match(/^id: c[\da-f]{12}$/gm)).toHaveLength(2);
  expect(text.replace(/^id: .*\n/gm, '')).not.toContain('id:');
  await app.keys('Escape');
  // The open note has to take the new IDs, or its next save would be a conflict.
  await click('.pane[data-active=true] .tail');
  await until('the cursor', () => app.run('return document.activeElement?.classList.contains("prose") ?? false'));
  for (const key of 'More.') await app.keys(key);
  await until('the edit', () => read('Calculus/Integrals.md').endsWith('More.\n'));
  expect(read('Calculus/Integrals.md')).toBe(`${text}\nMore.\n`);
});

test('reviews survive a restart', async () => {
  await app.close();
  app = await openApp(home);
  await sees('Integrals');
  await click('.row', 'Dashboard');
  await sees('2 cards due');
  await shoot('dashboard-due');
});

test('the last card lights a quasar', async () => {
  await click('.primary', 'Start review');
  await sees('2 left');
  for (const left of ['1 left', null]) {
    await app.keys(' ');
    await sees('Easy');
    if (!left) await watchFrames();
    await app.keys('4');
    if (left) await sees(left);
  }
  await sees('3 cards reviewed');
  await sleep(1900);
  await shoot('quasar');
  await sleep(1600);
  const played = await frames();
  await shoot('quasar-end');
  if (shots) writeFileSync(join(shots, 'quasar.json'), JSON.stringify(played));
  await click('.space .primary');
  await sees('All caught up');
});

test('a practice test is scored, saved and compared with the last time', async () => {
  await click('.leaf', 'Exam');
  await click('.option', 'yes to first');
  await sees('Because.');
  await watchFrames();
  await click('.option', 'no to second');
  await sees('1 of 2 correct');
  await sleep(700);
  await shoot('meteors');
  const played = await frames();
  if (shots) writeFileSync(join(shots, 'meteors.json'), JSON.stringify(played));
  await until('the IDs', () => read('Tests/Exam.md').match(/^id: /gm)?.length === 2);
  // Taking in the IDs must not clear the answers.
  await sleep(1500);
  await sees('1 of 2 correct');
  await click('.secondary', 'Try again');
  await click('.option', 'yes to first');
  await click('.option', 'yes to second');
  await sees('2 of 2 correct');
  await sees('Last time you got 1 of 2.');
  await sleep(2600);
  await shoot('score');
});

test('a practice test is made from a folder’s menu', async () => {
  const folder = await until('the folder', () =>
    app.run<Point | null>(
      `const row = [...document.querySelectorAll('.sidebar .row')].find(el => el.textContent.trim() === 'Tests');
       const box = row?.getBoundingClientRect();
       return box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;`,
    ),
  );
  await app.mouse([folder], 2);
  await sees('New practice test');
  await sleep(400);
  await shoot('new-test-menu');
  await click('[role="menuitem"]', 'New practice test');
  await until('the name field', () => app.run('return document.activeElement?.getAttribute("aria-label") === "Name"'));
  for (const letter of 'Quiz') await app.keys(letter);
  await app.keys('Enter');
  await until('the test', () => existsSync(file('Tests/Quiz.md')));
  await until('the form', () => app.run('return !!document.querySelector(".pane[data-active=true] .question-edit")'));
  await sleep(500);
  await shoot('new-test');
  for (const [label, text] of [
    ['Question', 'Is 2 prime'],
    ['Option 1', 'Yes'],
    ['Option 2', 'No'],
  ] as const) {
    await click(`.question-edit input[aria-label="${label}"]`);
    for (const letter of text) await app.keys(letter);
  }
  await click('.question-edit .secondary', 'Done');
  await click('.option', 'Yes');
  await sees('1 of 1 correct');
  // Saving waits until the typing stops.
  await until('the question in the file', () => read('Tests/Quiz.md').includes('q: Is 2 prime'));
  expect(read('Tests/Quiz.md')).toMatch(
    /^---\ntype: practice-test\n---\n\n```quasar-question\nid: c[\da-f]{12}\nq: Is 2 prime\n/,
  );
  await app.keys('Ctrl', ',');
  await click('.settings nav button', 'Review');
  await sleep(300);
  await shoot('settings-review');
  await app.keys('Escape');
});

test('a deleted index changes nothing, and a lost history can be restored', async () => {
  await app.close();
  rmSync(join(home, 'cache'), { recursive: true, force: true });
  app = await openApp(home);
  await sees('Exam');
  await click('.row', 'Dashboard');
  await sees('3 cards reviewed today');

  // Closing the window saves a snapshot. Then, as after a reinstall, only the vault is left.
  await app.run(`setTimeout(() => window.__TAURI_INTERNALS__.invoke('e2e_close')); return null`);
  await sleep(1500);
  await app.close().catch(() => {});
  rmSync(join(home, 'data'), { recursive: true, force: true });
  app = await openApp(home);
  await sees('4 reviews');
  await click('button', 'Restore');
  await sees('3 cards reviewed today');
});
