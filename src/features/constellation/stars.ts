import { isHidden, parentOf } from '../vault/model';
import type { Link, Star } from './layout';

/** A folder's star has the folder's path and a slash. No note's path ends in one. */
export const isFolder = (id: string) => id.endsWith('/');
const starOf = (folder: string) => `${folder}/`;

/**
 * The stars for these notes and the lines between them. Notes at the top of the vault are in
 * no folder, so they get no such line. Notes in a hidden folder only show if they are linked, and
 * the folder itself doesn't.
 */
export function starsFor(
  paths: readonly string[],
  found: readonly Link[],
  { folders, loose, hidden = [] }: { folders: boolean; loose: boolean; hidden?: readonly string[] },
): { stars: Star[]; links: Link[] } {
  const all = new Set(paths);
  const links = found.filter(([a, b]) => a !== b && all.has(a) && all.has(b));
  const friends = new Map<string, Set<string>>();
  for (const [a, b] of links)
    for (const [one, other] of [
      [a, b],
      [b, a],
    ] as const)
      friends.set(one, (friends.get(one) ?? new Set()).add(other));
  const stars = paths
    .filter(path => friends.has(path) || (loose && !isHidden(path, hidden)))
    .map(id => ({ id, folder: parentOf(id), links: friends.get(id)?.size ?? 0 }));
  if (!folders) return { stars, links };
  const marks = new Map<string, Star>();
  const lines: Link[] = [];
  const mark = (folder: string) => {
    if (marks.has(folder)) return;
    marks.set(folder, { id: starOf(folder), folder, links: 0 });
    const above = parentOf(folder);
    if (!above) return;
    lines.push([starOf(folder), starOf(above)]);
    mark(above);
  };
  for (const { id, folder } of stars) {
    if (!folder || isHidden(folder, hidden)) continue;
    mark(folder);
    lines.push([id, starOf(folder)]);
  }
  return { stars: [...stars, ...marks.values()], links: [...links, ...lines] };
}
