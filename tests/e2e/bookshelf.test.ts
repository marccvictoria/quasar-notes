import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { type App, NOTES, openApp, type Point, sleep } from './driver';
import { pdf } from './pdf';

// The bookshelf in the real window: spines from real covers, dragging, pets, lamplight, and
// going on where a book was left.

const home = mkdtempSync(join(tmpdir(), 'quasar-e2e-'));
const vault = join(home, 'documents/Notes');
const shots = process.env.QUASAR_SHOTS;
let app: App;

const screen = () => app.run<string>('return document.body.innerText');
const shoot = async (name: string) => {
  if (shots) writeFileSync(join(shots, `bookshelf-${name}.png`), Buffer.from(await app.screenshot(), 'base64'));
};
async function until<T>(what: string, look: () => Promise<T> | T): Promise<NonNullable<T>> {
  for (let tries = 0; ; tries++) {
    const found = await look();
    if (found) return found;
    if (tries > 200) {
      await shoot('failure');
      throw new Error(`waited too long for ${what}\n${await screen()}`);
    }
    await sleep(100);
  }
}
const sees = (words: string) => until(`“${words}”`, async () => (await screen()).includes(words));
const spot = (selector: string, words?: string) =>
  until(`${selector} ${words ?? ''}`, () =>
    app.run<Point | null>(
      `const found = [...document.querySelectorAll(args[0])].find(el => !el.closest('[inert]') && (args[1] == null || el.textContent.trim() === args[1]));
       if (!found) return null;
       found.scrollIntoView({ block: 'nearest' });
       const box = await still(found);
       return box.width ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;`,
      selector,
      words ?? null,
    ),
  );
const click = async (selector: string, words?: string) => app.mouse([await spot(selector, words)]);
/** What stands on each shelf, by name. Pets move, so they aren't in it. */
const shelves = () =>
  app.run<string[]>(`
    const rows = {};
    for (const stand of document.querySelectorAll('.stand')) {
      const box = stand.getBoundingClientRect();
      const row = Math.round(box.bottom);
      (rows[row] ??= []).push([box.x, stand.querySelector('button').ariaLabel.split(/[.,]/)[0]]);
    }
    return Object.keys(rows).map(Number).sort((a, b) => a - b)
      .map(row => rows[row].sort((a, b) => a[0] - b[0]).map(([, name]) => name).join(' | '));`);
/** The colors on the screen in a line down an element, this far from its left edge and its ends. */
const column = async (selector: string, left: number, inset: number) =>
  app.run<string[]>(
    `const picture = await createImageBitmap(new Blob([Uint8Array.from(atob(args[0]), c => c.charCodeAt(0))]));
     const scale = picture.width / innerWidth;
     const box = [...document.querySelectorAll(args[1])].find(el => el.checkVisibility({ visibilityProperty: true })).getBoundingClientRect();
     const canvas = document.createElement('canvas');
     const height = Math.floor((box.height - 2 * args[3]) * scale);
     canvas.width = 1;
     canvas.height = height;
     const c = canvas.getContext('2d');
     c.drawImage(picture, -Math.round((box.left + args[2]) * scale), -Math.round((box.top + args[3]) * scale));
     const { data } = c.getImageData(0, 0, 1, height);
     const page = getComputedStyle(document.body).backgroundColor.match(/\\d+/g).join(' ');
     const found = [...new Set(Array.from({ length: height }, (_, y) => data.slice(y * 4, y * 4 + 3).join(' ')))];
     return args[1] === '.content' && found[0] !== page ? ['not the page', ...found] : found;`,
    await app.screenshot(),
    selector,
    left,
    inset,
  );
const book = (title: string) => `.spine[aria-label^="${title}"]`;
const start = async () => {
  await click('.sidebar .row', 'Library');
  await until('the bookshelf', () => app.run(`return !!document.querySelector('.pane[data-active=true] .spine')`));
};

const books: [title: string, paper: string, pages: number][] = [
  ['Astronomy', '0.12 0.2 0.45', 30],
  ['Calculus Made Easy', '0.75 0.2 0.15', 12],
  ['Dracula', '0.1 0.1 0.12', 8],
  ['Flatland', '0.95 0.85 0.6', 5],
  ['Opticks', '0.2 0.5 0.35', 6],
  ['Walden; or, Life in the Woods', '0.35 0.55 0.25', 9],
  ['微積分学入門', '0.6 0.3 0.6', 3],
];

beforeAll(async () => {
  mkdirSync(join(home, 'documents'));
  app = await openApp(home);
  await click('.choices button:nth-child(2)');
  await sees(`Your notes will be in ${NOTES}`);
  await sleep(400);
  await click('button[type=submit]');
  await sees('All caught up');
  mkdirSync(join(vault, 'Library'), { recursive: true });
  for (const [title, paper, pages] of books)
    writeFileSync(
      join(vault, `Library/${title}.pdf`),
      pdf(
        Array.from({ length: pages }, (_, i): [string, string] => [`Part ${i + 1}`, `End of ${i + 1}`]),
        paper,
      ),
    );
  await click('.sidebar .row', 'Library');
  await click('[aria-label="Bookshelf"]');
  await until('the books', () => app.run(`return document.querySelectorAll('.spine').length === ${books.length}`));
});
afterAll(async () => {
  await app?.close();
  rmSync(home, { recursive: true, force: true });
});

test('dresses each book in the colors of its cover', async () => {
  // The middle of the spine's left edge, where nothing is printed.
  const cloth = (title: string) =>
    app.run<[number, number, number]>(
      `const canvas = document.querySelector(args[0] + ' canvas');
       return [...canvas.getContext('2d').getImageData(1, 20, 1, 1).data].slice(0, 3);`,
      book(title),
    );
  await until('a red book', async () => {
    const [r, g, b] = await cloth('Calculus');
    return r > g * 1.6 && r > b * 1.6;
  });
  await until('a blue book', async () => {
    const [r, , b] = await cloth('Astronomy');
    return b > r * 1.2;
  });
  await sleep(500);
  await shoot('light');
});

test('a book is dragged to another shelf and stays there after a restart', async () => {
  const from = await spot(book('Dracula'));
  const box = await app.run<{ x: number; y: number; width: number }>(
    `const { x, y, width } = document.querySelector('.bookcase').getBoundingClientRect(); return { x, y, width };`,
  );
  const before = await shelves();
  expect(before[1]).toContain('Dracula');
  const plates = () => app.run<number>(`return document.querySelectorAll('.bookcase .plate').length`);
  const labeled = await plates();
  expect(labeled).toBeGreaterThan(0);
  await app.mouse([from, { x: from.x + 30, y: from.y + 60 }, { x: box.x + 420, y: from.y + 202 }], 0, async () => {
    // The shelf the book is held over gets its label once the book is on it.
    expect(await plates()).toBe(labeled);
    await shoot('label-waits');
  });
  await sees('Arranged by hand, saved as My order');
  await until('the book on its shelf', async () => (await shelves()).at(-1) === 'Dracula');
  await until('its label', async () => (await plates()) === labeled + 1);
  await click('.toast button', 'Undo');
  await until('the old order', async () => JSON.stringify(await shelves()) === JSON.stringify(before));

  await app.mouse([from, { x: from.x + 30, y: from.y + 60 }, { x: box.x + 420, y: from.y + 202 }]);
  await until('the book on its shelf', async () => (await shelves()).at(-1) === 'Dracula');
  await sleep(700);
  await app.close();
  app = await openApp(home);
  await start();
  await until('the same shelves', async () => (await shelves()).at(-1) === 'Dracula');
  // Its shelf has a label too, although it was put there by hand.
  expect(await plates()).toBeGreaterThan(1);
  await shoot('by-hand');
  expect(await app.run(`return document.querySelector('[aria-label=Arrange]').value`)).toBe('byHand');
});

test('goes on reading where the user stopped, and a link does not lose the place', async () => {
  await click(book('Astronomy'));
  await sees('Not started');
  await sleep(400);
  await shoot('card');
  await click('.book-card button', 'Read');
  await until('the PDF', () => app.run(`return document.querySelectorAll('.pdf-page').length === 30`));
  await sleep(600);
  await app.run(`document.querySelector('.pdf-page[data-page="17"]').scrollIntoView({ block: 'start' })`);
  // Closed at once, before the scrolling counts as finished.
  await app.run(
    `await new Promise(done => requestAnimationFrame(() => setTimeout(done))); document.querySelector('[aria-label="Close reference"]').click();`,
  );
  await sleep(600);
  await click(book('Astronomy'));
  await sees('Page 17 of 30');
  await click('.book-card button', 'Continue reading');
  const page = () =>
    app.run<number>(
      `const top = document.querySelector('.refscroll').getBoundingClientRect().top;
       const pages = [...document.querySelectorAll('.pdf-page')];
       return pages.findLastIndex(p => p.getBoundingClientRect().top <= top + 116) + 1;`,
    );
  await until('page 17', async () => (await page()) === 17);
  // It has to hold while the pane opens and pages take their real size.
  await sleep(1200);
  expect(await page()).toBe(17);
  await shoot('reading');
  // The button stays in sight, so closing takes no scrolling and the place is kept.
  await click('[aria-label="Close reference"]');
  await sleep(600);
  await click(book('Astronomy'));
  await sees('Page 17 of 30');
  await app.keys('Escape');
  await sleep(300);
});

/** Sets the clock of the page, and tells it that time has passed. */
const setHour = (hour: number) =>
  app.run(`Date.prototype.getHours = () => ${hour}; dispatchEvent(new Event('focus')); return true;`);
const doing = () => app.run<string[]>(`return [...document.querySelectorAll('.pet')].map(pet => pet.dataset.doing)`);

test('pets sleep at night, wake up when petted, and go back to sleep', async () => {
  await setHour(23);
  const asleep = async () => (await doing()).every(what => what === 'sleep');
  await until('all pets to sleep', asleep);
  await sleep(300);
  await shoot('night');
  await app.run(`document.querySelector('.pet').click(); return true;`);
  await until('one to wake up', async () => (await doing()).includes('happy'));
  await until('it to sleep again', asleep);
  await setHour(12);
});

test('pets walk about smoothly, can be petted, and stay on the shelves', async () => {
  const pet = await until('a pet that sits', () =>
    app.run<Point | null>(
      `const pet = [...document.querySelectorAll('.pet[data-doing=sit]')]
         .find(el => el.getBoundingClientRect().bottom < innerHeight);
       if (!pet) return null;
       const { x, y, width, height } = pet.getBoundingClientRect();
       return { x: x + width / 2, y: y + height * 0.7 };`,
    ),
  );
  await app.mouse([pet]);
  await until('a happy pet', () => app.run(`return !!document.querySelector('.pet[data-doing=happy]')`));
  const seen = await app.run<{ frames: number; out: number; doing: string[] }>(`
    const area = document.querySelector('.bookcase').getBoundingClientRect();
    const doing = new Set();
    let frames = 0, out = 0;
    const end = performance.now() + 12000;
    while (performance.now() < end) {
      await new Promise(requestAnimationFrame);
      frames++;
      for (const pet of document.querySelectorAll('.pet')) {
        const box = pet.getBoundingClientRect();
        doing.add(pet.dataset.doing);
        if (box.left + 34 < area.left || box.left + 34 > area.right || box.bottom > area.bottom + 4) out++;
      }
    }
    return { frames: Math.round(frames / 12), out, doing: [...doing] };`);
  console.log('bookshelf:', JSON.stringify(seen));
  expect(seen.out).toBe(0);
  expect(seen.frames).toBeGreaterThan(20);
});

/** How many pixels on the shelves look different once everything is drawn anew. */
const leftBehind = async (moving: string) => {
  await sleep(150);
  const before = await app.screenshot();
  await app.run(`
    const shelves = document.querySelector('.bookcase');
    const frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    shelves.style.visibility = 'hidden';
    await frame();
    await frame();
    shelves.style.visibility = '';
    await frame();
    await frame();
    return true;`);
  await sleep(150);
  return app.run<number>(
    `const area = document.querySelector('.bookcase').getBoundingClientRect();
     const read = async text => {
       const picture = await createImageBitmap(new Blob([Uint8Array.from(atob(text), c => c.charCodeAt(0))]));
       const canvas = document.createElement('canvas');
       [canvas.width, canvas.height] = [picture.width, picture.height];
       const c = canvas.getContext('2d');
       c.drawImage(picture, 0, 0);
       return { data: c.getImageData(0, 0, picture.width, picture.height).data, scale: picture.width / innerWidth, w: picture.width };
     };
     const [a, b] = [await read(args[0]), await read(args[1])];
     // It breathes, so it isn't the same twice.
     const own = document.querySelector(args[2]).getBoundingClientRect();
     let apart = 0;
     for (let y = Math.ceil(area.top); y < innerHeight; y++)
       for (let x = Math.ceil(area.left); x < area.right; x++) {
         if (x > own.left - 14 && x < own.right + 14 && y > own.top - 40 && y < own.bottom + 14) continue;
         const at = (Math.round(y * a.scale) * a.w + Math.round(x * a.scale)) * 4;
         if ([0, 1, 2].some(i => Math.abs(a.data[at + i] - b.data[at + i]) > 3)) apart++;
       }
     return apart;`,
    before,
    await app.screenshot(),
    moving,
  );
};

/** Pets go where they like, also to a shelf below the edge of the window. */
const showAllShelves = async () => {
  await app.run(`document.querySelector('.bookcase').scrollIntoView({ block: 'end' }); return true;`);
  await sleep(200);
};

test('what is moved leaves nothing behind on the shelves', async () => {
  await showAllShelves();
  const pet = await until('a pet in sight', () =>
    app.run<Point | null>(
      `const pets = [...document.querySelectorAll('.pet')];
       const pet = pets.find(el => el.dataset.doing === 'sit' && el.getBoundingClientRect().bottom < innerHeight);
       if (!pet) return null;
       // The others would move between the two pictures.
       for (const other of pets) if (other !== pet) other.style.display = 'none';
       pet.id = 'moved';
       const { x, y, width, height } = pet.getBoundingClientRect();
       return { x: x + width / 2, y: y + height * 0.7 };`,
    ),
  );
  const box = await app.run<{ x: number; y: number }>(
    `const { x, y } = document.querySelector('.bookcase').getBoundingClientRect(); return { x, y };`,
  );
  const way = (from: Point) => [
    from,
    ...Array.from({ length: 14 }, (_, i) => ({ x: box.x + 60 + i * 41, y: box.y + 190 + (i % 3) * 45 })),
  ];
  await app.mouse(way(pet), 0, async () => {
    expect(await app.run(`return document.querySelector('#moved').dataset.doing`)).toBe('held');
    await shoot('pet-in-hand');
    expect(await leftBehind('#moved')).toBe(0);
  });
  await app.run(`for (const pet of document.querySelectorAll('.pet')) pet.style.display = 'none'; return true;`);
  const from = await spot(book('Dracula'));
  await app.mouse(way(from), 0, async () => {
    await shoot('book-in-hand');
    expect(await leftBehind('.in-hand > div')).toBe(0);
    await app.keys('Escape');
  });
  await app.run(`for (const pet of document.querySelectorAll('.pet')) pet.style.display = ''; return true;`);
});

test('pets that don’t roam stay where they were put, also after a restart', async () => {
  const places = () =>
    app.run<string[]>(
      `return [...document.querySelectorAll('.pet')].map(pet => pet.getAttribute('aria-label') + ' ' + pet.style.transform)`,
    );
  const settled = () =>
    until('all pets to stop', async () => (await doing()).every(what => what === 'sit' || what === 'sleep'));
  await click('.lib-tools .select', 'Pets');
  await click('.shelf-panel [role=switch]');
  await app.keys('Escape');
  await settled();
  await showAllShelves();
  const pet = await until('a pet in sight', () =>
    app.run<Point | null>(
      `const pet = [...document.querySelectorAll('.pet')].find(el => el.getBoundingClientRect().bottom < innerHeight);
       const box = pet?.getBoundingClientRect();
       return box ? { x: box.x + box.width / 2, y: box.y + box.height * 0.7 } : null;`,
    ),
  );
  const box = await app.run<{ x: number; y: number }>(
    `const { x, y } = document.querySelector('.bookcase').getBoundingClientRect(); return { x, y };`,
  );
  const to = { x: box.x + 800, y: box.y + 250 };
  // It holds still at the end, or it would be thrown.
  await app.mouse([pet, { x: pet.x + 40, y: pet.y - 10 }, to, to, to, to]);
  await sleep(1200);
  await settled();
  const put = await places();
  await sleep(4000);
  expect(await places()).toEqual(put);

  await click('.sidebar .row', 'Dashboard');
  await sleep(300);
  await start();
  await sleep(300);
  expect(await places()).toEqual(put);
  await app.close();
  app = await openApp(home);
  await start();
  await sleep(500);
  expect(await places()).toEqual(put);
  await click('.lib-tools .select', 'Pets');
  await click('.shelf-panel [role=switch]');
  await app.keys('Escape');
});

test('several books are selected, moved together and given a topic', async () => {
  const pick = async (key: string, title: string) => {
    const at = await spot(book(title));
    await app.holding(key, () => app.mouse([at]));
  };
  await pick('Ctrl', 'Astronomy');
  await pick('Shift', 'Flatland');
  await sees('3 selected');
  await shoot('selected');
  // Beside the case is only the page, also after the PDF from before has made room again.
  expect(await column('.content', 12, 300)).toHaveLength(1);
  const from = await spot(book('Calculus'));
  const box = await app.run<{ x: number }>(
    `return { x: document.querySelector('.bookcase').getBoundingClientRect().x };`,
  );
  await app.mouse([from, { x: from.x + 30, y: from.y + 60 }, { x: box.x + 200, y: from.y + 202 }]);
  await until('all three on the shelf below', async () =>
    (await shelves()).some(row => row.startsWith('Astronomy | Calculus Made Easy | Flatland')),
  );
  // After a right click from the driver, its next press isn't a new one. A real mouse has no such problem.
  await app.run(
    `const { x, y } = args[1];
     document.querySelector(args[0]).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y }));
     return true;`,
    book('Flatland'),
    await spot(book('Flatland')),
  );
  await sees('Set topic…');
  await sleep(300);
  await shoot('menu');
  await click('.context button', 'Set topic…');
  await until('the question', () => app.run(`return document.activeElement?.ariaLabel === 'Topic for 3 items'`));
  for (const key of 'zoo') await app.keys(key);
  await sleep(300);
  await shoot('new-topic');
  await app.keys('Enter');
  await sees('3 items are now in zoo');

  // The other views keep the order of the shelves.
  await click('[aria-label="Cards"]');
  await sleep(700);
  expect(await app.run(`return document.querySelector('[aria-label=Arrange]').value`)).toBe('byHand');
  const cards = await app.run<string[]>(
    `return [...document.querySelectorAll('.res-title')].map(el => el.textContent)`,
  );
  const standing = (
    await (async () => {
      await click('[aria-label="Bookshelf"]');
      await until('the shelves', () => app.run(`return !!document.querySelector('.spine')`));
      await sleep(300);
      return shelves();
    })()
  )
    .join(' | ')
    .split(' | ')
    .filter(name => books.some(([title]) => title.startsWith(name)));
  expect(cards.map(title => title.split(/[.,]/)[0])).toEqual(standing);
});

test('a lamp lights its shelf in dark mode', async () => {
  await app.keys('Ctrl', ',');
  await sleep(400);
  await click('.settings nav button', 'Appearance');
  await click('.settings [role=radio], .settings label', 'Dark');
  await app.keys('Escape');
  await sleep(700);
  expect(await app.run(`return document.querySelectorAll('.lamplight').length`)).toBe(1);
  await shoot('dark');
  // In the hand it is off. A pet that walks past would take the click.
  await app.run(`for (const pet of document.querySelectorAll('.pet')) pet.style.display = 'none'; return true;`);
  const lamp = await spot('.trinket[aria-label^="Table lamp"]');
  await app.mouse([lamp, { x: lamp.x + 60, y: lamp.y - 10 }, { x: lamp.x + 90, y: lamp.y }], 0, async () => {
    expect(await app.run(`return !!document.querySelector('.in-hand')`)).toBe(true);
    expect(await app.run(`return document.querySelectorAll('.lamplight').length`)).toBe(0);
    await shoot('lamp-in-hand');
  });
  await app.run(`for (const pet of document.querySelectorAll('.pet')) pet.style.display = ''; return true;`);
  await until('its light', () => app.run(`return document.querySelectorAll('.lamplight').length === 1`));
  // One on top of the case, where the light has the page behind it.
  await click('.lib-tools .select', 'Decorate');
  await sleep(500);
  await shoot('panel');
  // Its left edge is one color from top to bottom, though the case and its dusk begin behind it.
  expect(await column('.shelf-panel', 6, 20)).toHaveLength(1);
  await click('[aria-label="Add Table lamp"]');
  await until('a second lamp', () => app.run(`return document.querySelectorAll('.lamplight').length === 2`));
  await app.keys('Escape');
  await app.mouse([{ x: 700, y: 120 }]);
  await sleep(500);
  await shoot('dark-top');
  // Above the case, over what stands on it: the light may only brighten the page.
  const light = await app.run<{ lit: number; darker: number }>(
    `const picture = await createImageBitmap(new Blob([Uint8Array.from(atob(args[0]), c => c.charCodeAt(0))]));
     const scale = picture.width / innerWidth;
     const area = document.querySelector('.bookcase').getBoundingClientRect();
     const canvas = document.createElement('canvas');
     canvas.width = Math.round(area.width * scale);
     canvas.height = Math.round(30 * scale);
     const c = canvas.getContext('2d');
     c.drawImage(picture, -Math.round(area.left * scale), -Math.round(area.top * scale));
     const { data } = c.getImageData(0, 0, canvas.width, canvas.height);
     const page = getComputedStyle(document.body).backgroundColor.match(/\\d+/g).map(Number);
     let lit = 0, darker = 0;
     for (let i = 0; i < data.length; i += 4) {
       const apart = page.map((color, channel) => data[i + channel] - color);
       if (apart.some(by => by < -1)) darker++;
       else if (apart.some(by => by > 1)) lit++;
     }
     return { lit, darker };`,
    await app.screenshot(),
  );
  console.log('lamplight:', JSON.stringify(light));
  expect(light.lit).toBeGreaterThan(500);
  expect(light.darker).toBe(0);
});
