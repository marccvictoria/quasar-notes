import { type Time, times } from './daylight';

/**
 * What a layer does. `back` is the hair and neck behind the clothes in `body`. `head` has holes
 * where the eyes are, with the `whites` behind them. `gaze` is what follows the pointer and `shut`
 * the closed lids. `wiggle` moves, see avatar.css.
 */
type Part = 'back' | 'body' | 'whites' | 'gaze' | 'head' | 'shut' | 'wiggle';

export interface Layer {
  src: string;
  part: Part;
}
export interface Character {
  id: string;
  /** What screen readers say. It isn't shown. */
  looks: string;
  /** For each time of day, from the back to the front. */
  layers: Record<Time, Layer[]>;
  /** The root of the loose hair, which it turns around. */
  root: string;
}

/** Files are named "character-time-place-part.webp". The views from the window belong to everyone. */
const files = Object.entries(
  import.meta.glob<string>('./avatar/*.webp', { eager: true, import: 'default', query: '?url' }),
).sort(([a], [b]) => a.localeCompare(b));

const eachTime = <T>(what: (time: Time) => T) =>
  Object.fromEntries(times.map(time => [time, what(time)])) as Record<Time, T>;

const character = (id: string, looks: string, root: string): Character => ({
  id,
  looks,
  root,
  layers: eachTime(time =>
    files
      .filter(([path]) => path.startsWith(`./avatar/${id}-${time}-`))
      .map(([path, src]) => ({ src, part: path.slice(path.lastIndexOf('-') + 1, -'.webp'.length) as Part })),
  ),
});

const first = character('glasses', 'Messy dark hair, glasses and a slate coat', '54.5% 13.1%');
export const characters: Character[] = [
  first,
  character('scarf', 'Long dark hair, two pink clips and a rose scarf', '46.6% 12.4%'),
];

export const windowViews = eachTime(time => files.find(([path]) => path === `./avatar/window-${time}.webp`)?.[1] ?? '');

/** Earlier characters, and who stands in for them now. */
const replaced: Record<string, string> = {
  purple: 'scarf',
  mustard: 'scarf',
  odile: 'scarf',
  juno: 'scarf',
  marta: 'scarf',
};

/** The first one stands in for any other avatar that no longer exists. */
export const characterOf = (id: string) => characters.find(c => c.id === (replaced[id] ?? id)) ?? first;
