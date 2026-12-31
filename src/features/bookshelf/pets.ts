import type { Pet } from '../../ipc';
import { petPicture } from './pictures';
import type { Sheet } from './pixels';

export type Kind = Pet['kind'];
export const kinds: Kind[] = ['cat', 'corgi', 'duck'];
export type Pose = 'walk' | 'sit' | 'sleep' | 'air' | 'held';
export interface Look {
  pose: Pose;
  t: number;
  eyes: 'open' | 'shut' | 'happy';
}
export const coats: Record<Kind, string[]> = {
  cat: ['Ginger', 'Grey', 'Black'],
  corgi: ['Tan', 'Sable'],
  duck: ['Yellow', 'White'],
};
export const kindName: Record<Kind, string> = { cat: 'Cat', corgi: 'Corgi', duck: 'Duck' };

export const WIDE = 34;
export const HIGH = 32;

// `pets.png` has a row for each coat. In a row come open, shut and happy eyes, each with these steps.
const steps: Record<Pose, number[]> = { walk: [0, 1, 2, 3], sit: [4], sleep: [5, 6], air: [7], held: [8] };
const STEPS = 9;
const eyesAt: Record<Look['eyes'], number> = { open: 0, shut: 1, happy: 2 };
const firstRow: Record<Kind, number> = { cat: 0, corgi: 3, duck: 5 };
const cache = new Map<string, Sheet>();

/** The pet at this moment, with its feet on the bottom row but one. */
export function petSheet({ kind, coat }: Pick<Pet, 'kind' | 'coat'>, { pose, t, eyes }: Look): Sheet {
  const all = steps[pose];
  const step = all[Math.floor(t * (pose === 'walk' ? 8 : 1.2)) % all.length] ?? 0;
  const column = eyesAt[eyes] * STEPS + step;
  const row = firstRow[kind] + (coat in coats[kind] ? coat : 0);
  const key = `${row} ${column}`;
  const known = cache.get(key);
  if (known) return known;
  const sheet = petPicture.cut(column * WIDE, row * HIGH, WIDE, HIGH);
  cache.set(key, sheet);
  return sheet;
}
