import { expect, test } from 'vitest';
import { arrange, type Link, Places, type Point, type Star } from './layout';
import { Sky } from './sky';

/** Every fifth note has no links. The others link within their folder, across, and to one that many link to. */
const vault = (count: number, folders = 8): { stars: Star[]; links: Link[] } => {
  const linked = (i: number) => i % 5 !== 4 && count > 1;
  const pairs = Array.from({ length: count }, (_, i): [number, number][] => [
    ...(i >= folders ? [[i, i - folders] as [number, number]] : []),
    ...(i % 5 === 1 ? [[i, (i * 7) % count] as [number, number]] : []),
    ...(i % 10 === 3 ? [[i, 0] as [number, number]] : []),
  ])
    .flat()
    .filter(([a, b]) => a !== b && linked(a) && linked(b));
  const links = pairs.map(([a, b]): Link => [`n${a}`, `n${b}`]);
  const all = links.flat();
  return {
    stars: Array.from({ length: count }, (_, i) => {
      const id = `n${i}`;
      return { id, folder: `f${i % folders}`, links: all.filter(other => other === id).length };
    }),
    links,
  };
};
const apart = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const closest = (points: Point[]) => {
  let least = Infinity;
  for (const [i, a] of points.entries()) for (const b of points.slice(i + 1)) least = Math.min(least, apart(a, b));
  return least;
};

const skyOf = (count: number) => {
  const { stars, links } = vault(count);
  const places = new Places();
  places.add(stars, links);
  const sky = new Sky(places);
  sky.show(stars, links);
  sky.resize(980, 560);
  return { sky, places, stars, links };
};
/** Runs until nothing moves, without waiting for real frames. */
const run = (sky: Sky) => {
  const now = performance.now();
  for (let i = 0; i < 2000; i++) if (!sky.advance(now + i * 16, 0.016)) return i;
  throw new Error('never settles');
};

test.each([1, 2, 13, 200, 2000])('%i stars never cover each other', count => {
  const { stars, links } = vault(count);
  const places = [...arrange(stars, links).values()];
  expect(places).toHaveLength(count);
  expect(places.every(p => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
  expect(closest(places)).toBeGreaterThan(12);
});

test('the sky is round, with the notes without links around the others', () => {
  const { stars, links } = vault(300);
  const places = arrange(stars, links);
  const far = (id: string) => Math.hypot(places.get(id)?.x ?? 0, places.get(id)?.y ?? 0);
  const linked = stars.filter(star => star.links).map(star => far(star.id));
  const loose = stars.filter(star => !star.links).map(star => far(star.id));
  expect(loose.length).toBeGreaterThan(50);
  expect(Math.min(...loose)).toBeGreaterThan(Math.max(...linked));
  const [xs, ys] = [[...places.values()].map(p => p.x), [...places.values()].map(p => p.y)];
  const wide = Math.max(...xs) - Math.min(...xs);
  const high = Math.max(...ys) - Math.min(...ys);
  expect(wide / high).toBeGreaterThan(0.9);
  expect(wide / high).toBeLessThan(1.1);
});

test('linked notes are closer than others, and the order of the list does not matter', () => {
  const { stars, links } = vault(300);
  const places = arrange(stars, links);
  expect(arrange(stars.toReversed(), links)).toEqual(places);
  const at = (id: string) => places.get(id) ?? { x: 0, y: 0 };
  const mean = (pairs: readonly Link[]) =>
    pairs.reduce((sum, [a, b]) => sum + apart(at(a), at(b)), 0) / Math.max(1, pairs.length);
  const others = stars.map((s, i): Link => [s.id, `n${(i * 97 + 13) % 300}`]);
  expect(mean(links)).toBeLessThan(mean(others) * 0.6);
});

test('a new note finds a place without moving the others, and a renamed one keeps its own', () => {
  const { stars, links } = vault(50);
  const places = new Places();
  places.add(stars, links);
  const before = new Map(stars.map(s => [s.id, places.of(s.id)]));
  const more = [...stars, { id: 'new', folder: 'f1', links: 1 }];
  places.add(more, [...links, ['new', 'n20']]);
  expect(stars.every(s => places.of(s.id) === before.get(s.id))).toBe(true);
  expect(apart(places.of('new'), places.of('n20'))).toBeLessThan(80);
  expect(closest(more.map(s => places.of(s.id)))).toBeGreaterThan(12);
  const at = places.of('new');
  places.add([...stars, { id: 'renamed', folder: 'f1', links: 1 }], links);
  expect(places.of('renamed')).toBe(at);
});

test('a note without links waits at the edge until its first link, unless it was moved', () => {
  const { stars, links } = vault(50);
  const places = new Places();
  places.add(stars, links);
  const add = (...more: Link[]) =>
    places.add([...stars, { id: 'new', folder: 'f1', links: more.length }], [...links, ...more]);
  add();
  const middle = Math.hypot(places.of('n0').x, places.of('n0').y);
  expect(Math.hypot(places.of('new').x, places.of('new').y)).toBeGreaterThan(middle + 60);
  add(['new', 'n20']);
  expect(apart(places.of('new'), places.of('n20'))).toBeLessThan(80);
  const [spot, still] = [{ x: 500, y: 0 }, places.of('n20')];
  places.move([['n4', spot]], 'n4');
  places.add([...stars], [...links, ['n4', 'n20']]);
  expect(places.of('n4')).toEqual(spot);
  expect(places.of('n20')).toBe(still);
});

test('everything fits in view, and an untouched sky does not move', () => {
  for (const count of [1, 13, 2000]) {
    const { sky } = skyOf(count);
    const before = [...sky.bodies.values()].map(b => ({ ...b.home }));
    expect(run(sky)).toBe(0);
    expect([...sky.bodies.values()].map(b => ({ x: b.x, y: b.y }))).toEqual(before);
    for (const body of sky.bodies.values()) {
      const { x, y } = sky.at(body);
      expect(x > 0 && x < 980 && y > 0 && y < 560).toBe(true);
    }
  }
});

test('the sky grows and ends where it should', () => {
  const { sky } = skyOf(200);
  sky.grow();
  expect([...sky.bodies.values()].some(b => b.born)).toBe(false);
  run(sky);
  expect([...sky.bodies.values()].every(b => b.born && b.x === b.home.x && b.y === b.home.y)).toBe(true);
});

test('a dragged star stays, its neighbours make room, and every dashboard agrees', () => {
  const { sky, places, stars, links } = skyOf(40);
  run(sky);
  const other = new Sky(places);
  other.show(stars, links);
  other.resize(600, 560);
  places.subscribe(() => other.settle());
  places.subscribe(() => sky.settle());
  const [a, b] = ['n3', 'n11'].map(id => sky.bodies.get(id));
  if (!a || !b) throw new Error('no such star');
  sky.grab('n3');
  sky.drag(sky.at(b.home));
  sky.drop({ x: 0, y: 0 });
  run(sky);
  run(other);
  expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(14);
  expect(other.bodies.get('n3')).toMatchObject(places.of('n3'));
  places.reset(stars, links);
  expect(places.of('n3')).toEqual(arrange(stars, links).get('n3'));
});

test('zooming keeps the point under the pointer still, within limits', () => {
  const { sky } = skyOf(2000);
  const at = { x: 300, y: 100 };
  const under = () => ({ x: (at.x - sky.view.x) / sky.view.k, y: (at.y - sky.view.y) / sky.view.k });
  const before = under();
  sky.zoom(3, at);
  run(sky);
  expect(under().x).toBeCloseTo(before.x, 3);
  expect(under().y).toBeCloseTo(before.y, 3);
  const { k } = sky.view;
  sky.zoom(0.0001);
  run(sky);
  expect(sky.view.k).toBeLessThan(k);
  sky.fit();
  run(sky);
  const fitted = sky.view.k;
  sky.zoom(0.0001);
  run(sky);
  expect(sky.view.k).toBeCloseTo(fitted, 5);
});

test('arrow keys reach the star next door', () => {
  const { sky } = skyOf(40);
  const start = sky.beside(null, 0, 0);
  expect(start?.id).toBe('n0');
  const right = sky.beside('n0', 1, 0);
  expect(right && right.home.x > (start?.home.x ?? 0)).toBe(true);
});
