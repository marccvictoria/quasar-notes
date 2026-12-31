import type { ThingKind } from '../../ipc';
import { thingPicture } from './pictures';
import type { Sheet } from './pixels';

interface Thing {
  name: string;
  /** Where it is in `things.png`, and its size. */
  x: number;
  w: number;
  h: number;
}
export const things: Record<ThingKind, Thing> = {
  david: { name: 'Bust of David', x: 0, w: 22, h: 34 },
  plant: { name: 'Snake plant', x: 22, w: 20, h: 25 },
  lamp: { name: 'Table lamp', x: 42, w: 18, h: 22 },
  hourglass: { name: 'Hourglass', x: 78, w: 13, h: 15 },
};
export const thingKinds: ThingKind[] = ['david', 'plant', 'lamp', 'hourglass'];

const cache = new Map<string, Sheet>();
/** The lamp is off by day and on in dark mode. */
export function thingSheet(kind: ThingKind, dark: boolean): Sheet {
  const { x, w, h } = things[kind];
  const lit = kind === 'lamp' && dark;
  const key = `${kind} ${lit}`;
  const known = cache.get(key);
  if (known) return known;
  // The lit lamp comes right after the other one.
  const sheet = thingPicture.cut(lit ? x + w : x, 0, w, h);
  cache.set(key, sheet);
  return sheet;
}
