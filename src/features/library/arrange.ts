import type { LibraryItem, Order, Preferences, Reading } from '../../ipc';
import { bookFrom, isBook, sorted } from '../bookshelf/books';
import { kindOrder, kinds } from './model';

/**
 * How Cards and List are grouped. They follow the order of the bookshelf, unless the user chose
 * one that shelves don't have.
 */
export type Grouping = 'none' | 'kind' | Order;
/** In the settings, `topic` means the order of the bookshelf, whatever it is. By topic is where it starts. */
export const groupingFrom = (group: Preferences['libraryGroup'], order: Order | undefined): Grouping =>
  group === 'topic' ? (order ?? 'topic') : group;

export interface Section {
  name: string | null;
  list: LibraryItem[];
}
const pinnedFirst = (list: LibraryItem[]) => [...list.filter(i => i.pinned), ...list.filter(i => !i.pinned)];

/** `standing` has the books in the order they stand on the shelves. */
export function arrange(
  shown: LibraryItem[],
  by: Grouping,
  reading: ReadonlyMap<string, Reading>,
  standing: string[],
): Section[] {
  const sections = (): Section[] => {
    if (by === 'kind')
      return kindOrder.map(kind => ({ name: kinds[kind].many, list: pinnedFirst(shown.filter(i => i.kind === kind)) }));
    if (by === 'none')
      return shown.some(i => i.pinned)
        ? [
            { name: 'Pinned', list: shown.filter(i => i.pinned) },
            { name: 'Others', list: shown.filter(i => !i.pinned) },
          ]
        : [{ name: null, list: shown }];
    const byId = new Map(shown.map(item => [item.id, item]));
    const find = (ids: string[]) => ids.flatMap(id => byId.get(id) ?? []);
    const others = { name: 'Others', list: pinnedFirst(shown.filter(item => !isBook(item))) };
    if (by === 'byHand')
      return [{ name: others.list.length ? 'On the bookshelf' : null, list: find(standing) }, others];
    // Only PDFs have a place where the user stopped.
    const sortable = by === 'progress' ? shown.filter(isBook) : shown;
    const groups = sorted(
      sortable.map(item => bookFrom(item, reading.get(item.id))),
      by,
    ).map(([name, books]) => ({ name, list: pinnedFirst(find(books.map(book => book.id))) }));
    return by === 'progress' ? [...groups, others] : groups;
  };
  return sections().filter(section => section.list.length);
}
