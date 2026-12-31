import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { type App, openApp, type Point, sleep } from './driver';

// Pinned tabs and groups of tabs, with a real mouse.

/** Where to put pictures of the window, for looking at by hand. */
const shots = process.env.QUASAR_SHOTS;
const home = mkdtempSync(join(tmpdir(), 'quasar-tabs-'));
const vault = join(home, 'documents/Notes');
const names = ['Ada', 'Bea', 'Cleo', 'Dan', 'Eve'];
let app: App;

const shoot = async (name: string) => {
  if (shots) writeFileSync(join(shots, `tabs-${name}.png`), Buffer.from(await app.screenshot(), 'base64'));
};
async function until<T>(what: string, look: () => Promise<T> | T): Promise<NonNullable<T>> {
  for (let tries = 0; ; tries++) {
    const found = await look();
    if (found) return found;
    if (tries > 50) {
      await shoot('failure');
      throw new Error(`waited too long for ${what}\n${await strip()}`);
    }
    await sleep(100);
  }
}
/** Pinned tabs have a star, names of groups brackets, and tabs in a group a dot. */
const strip = () =>
  app.run<string>(
    `return [...document.querySelectorAll('.tabs [data-item]')].map(item => {
       if (item.matches('.group-label')) return '[' + item.textContent + ']';
       return (item.dataset.pinned ? '*' : item.dataset.group ? '.' : '') + item.querySelector('[role=tab]').title;
     }).join(' ')`,
  );
const reads = (want: string) => until(want, async () => (await strip()) === want);
const spot = (selector: string, words?: string) =>
  until(`${selector} ${words ?? ''}`, () =>
    app.run<Point | null>(
      `const found = [...document.querySelectorAll(args[0])].find(el => args[1] == null || el.textContent.trim() === args[1]);
       if (!found) return null;
       const box = found.getBoundingClientRect();
       return box.width ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;`,
      selector,
      words ?? null,
    ),
  );
const click = async (selector: string, words?: string) => app.mouse([await spot(selector, words)]);
const tab = async (name: string) => {
  await sleep(450);
  return spot(`.tab:has([title="${name}"])`);
};
/** Without the driver's right click, after which WebKit reports no more presses. */
const menu = async (selector: string, action: string) => {
  await app.run(
    `document.querySelector(args[0]).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))`,
    selector,
  );
  await spot('.context button span', action);
  await sleep(300);
  await shoot(`menu-${action.replace(/\W+/g, '-')}`);
  await click('.context button span', action);
  await sleep(200);
};

beforeAll(async () => {
  mkdirSync(join(home, 'documents'));
  app = await openApp(home);
});
afterAll(async () => {
  await app?.close();
  rmSync(home, { recursive: true, force: true });
});

test('sets up a few tabs', async () => {
  await click('.choices button:nth-child(2)');
  await sleep(500);
  await click('button[type=submit]');
  await until('the sidebar', () => app.run(`return !!document.querySelector('.sidebar')`));
  for (const name of names) writeFileSync(join(vault, `${name}.md`), `${name} writes.\n`);
  await until('the notes', () => app.run(`return document.querySelectorAll('.tree [data-key]').length >= 5`));
  for (const name of names) {
    await app.keys('Ctrl', 't');
    await click(`.leaf[data-key="${name}.md"]`);
  }
  await reads('Dashboard Ada Bea Cleo Dan Eve');
});

test('tabs are dragged into order, and Escape puts them back', async () => {
  const [ada, cleo] = [await tab('Ada'), await tab('Cleo')];
  await app.mouse([ada, { x: ada.x + 20, y: ada.y }, { x: cleo.x, y: cleo.y }]);
  await reads('Dashboard Bea Cleo Ada Dan Eve');
  const from = await tab('Ada');
  const bea = await tab('Bea');
  await app.mouse([from, { x: from.x - 20, y: from.y }, bea], 0, async () => {
    expect(await strip()).toBe('Dashboard Ada Bea Cleo Dan Eve');
    await app.keys('Escape');
  });
  await reads('Dashboard Bea Cleo Ada Dan Eve');
});

test('holding a tab over another groups them, and more can be dragged in and out', async () => {
  const dan = await tab('Dan');
  await app.mouse([dan, { x: dan.x + 12, y: dan.y }, { x: dan.x + 45, y: dan.y }], 0, async () => {
    await until('the offer', () => app.run(`return !!document.querySelector('.tab[data-partner]')`));
    await shoot('offer');
  });
  await until('the name', () => app.run(`return document.activeElement?.placeholder === 'Name this group'`));
  for (const key of 'exam') await app.keys(key);
  await sleep(300);
  await shoot('editor');
  await app.keys('Enter');
  await reads('Dashboard Bea Cleo Ada [exam] .Dan .Eve');
  const ada = await tab('Ada');
  const inside = await tab('Dan');
  await app.mouse([ada, { x: ada.x + 20, y: ada.y }, { x: inside.x + 10, y: ada.y }]);
  await reads('Dashboard Bea Cleo [exam] .Dan .Ada .Eve');
  // The end of the group is also the place behind it: a little to the right leaves.
  const eve = await tab('Eve');
  await app.mouse([eve, { x: eve.x + 12, y: eve.y }, { x: eve.x + 24, y: eve.y }]);
  await reads('Dashboard Bea Cleo [exam] .Dan .Ada Eve');
  await shoot('groups');
});

test('a group folds, and moves as a whole', async () => {
  await click('.group-label button');
  await reads('Dashboard Bea Cleo [exam+2] Eve');
  await sleep(450);
  const label = await spot('.group-label');
  const bea = await tab('Bea');
  await app.mouse([label, { x: label.x - 20, y: label.y }, { x: bea.x - 60, y: label.y }]);
  await reads('Dashboard [exam+2] Bea Cleo Eve');
  await sleep(450);
  await click('.group-label button');
  await reads('Dashboard [exam] .Dan .Ada Bea Cleo Eve');
});

test('pinned tabs stay, keep their note, and all of it survives a restart', async () => {
  await tab('Eve');
  await menu('.tab:has([title="Eve"])', 'Pin tab');
  await reads('*Eve Dashboard [exam] .Dan .Ada Bea Cleo');
  await app.mouse([await tab('Eve')]);
  await app.keys('Ctrl', 'w');
  await until('the reason', () => app.run(`return document.body.innerText.includes('Pinned tabs stay open')`));
  await click('.leaf[data-key="Cleo.md"]');
  await until('the other tab', () => app.run(`return !!document.querySelector('.tab[data-active] [title="Cleo"]')`));
  await tab('Cleo');
  await menu('.tab:has([title="Cleo"])', 'Close other tabs');
  await reads('*Eve Cleo');
  await click('.toast button', 'Undo');
  await reads('*Eve Dashboard [exam] .Dan .Ada Bea Cleo');
  await sleep(900);
  await shoot('all');
  await app.close();
  app = await openApp(home);
  await reads('*Eve Dashboard [exam] .Dan .Ada Bea Cleo');
});

test('moving a tab doesn’t load its pane again', async () => {
  const dash = await tab('Dashboard');
  await app.run(`for (const pane of document.querySelectorAll('.pane')) pane.marked = true;
    window.moved = 0;
    new MutationObserver(all => { window.moved += all.length; }).observe(document.querySelector('.panes'), { childList: true });`);
  const cleo = await tab('Cleo');
  await app.mouse([dash, { x: dash.x + 20, y: dash.y }, cleo]);
  await until('the move', async () => (await strip()).endsWith('Dashboard'));
  expect(await app.run('return window.moved')).toBe(0);
});
