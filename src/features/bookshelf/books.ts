import type { LibraryItem, Order, Reading } from '../../ipc';
import { nameOfItem, UNSORTED } from '../library/model';

/** A PDF in the Library, as it stands on the shelf. */
export interface Book {
  id: string;
  title: string;
  author: string;
  topic: string;
  /** Where the user stopped. 0 if they haven't read in it. */
  page: number;
  /** Null until the PDF has been opened once. */
  pages: number | null;
}
export type Sort = Exclude<Order, 'byHand'>;
export const orders: { id: Order; name: string }[] = [
  { id: 'topic', name: 'By topic' },
  { id: 'author', name: 'By author' },
  { id: 'progress', name: 'By progress' },
  { id: 'byHand', name: 'My order' },
];

/** The shelves are for PDFs kept in the vault. Everything else is in Cards and List. */
export const isBook = (item: LibraryItem) => item.kind === 'pdf' && item.file !== null;
/** Cards and List sort everything like the shelves, so it takes any item. */
export const bookFrom = (item: LibraryItem, reading: Reading | undefined): Book => ({
  id: item.id,
  title: nameOfItem(item),
  author: item.by.trim(),
  topic: item.topic ?? UNSORTED,
  page: reading?.page ?? 0,
  pages: reading?.pages ?? null,
});

export const isReading = (book: Book) => book.page > 0 && book.page !== book.pages;
export const progressOf = (book: Book) =>
  !book.page ? 'Not started' : isReading(book) ? `Page ${book.page} of ${book.pages}` : 'Finished';

const byTitle = (a: Book, b: Book) => a.title.localeCompare(b.title, undefined, { numeric: true });
const lastName = (book: Book) => book.author.split(/\s+/).at(-1) ?? '';
const NO_AUTHOR = 'No author';
const shelfOf = (book: Book) => {
  const first = lastName(book).normalize('NFD').charAt(0).toUpperCase();
  if (!first) return NO_AUTHOR;
  return ['A-D', 'E-K', 'L-P', 'Q-Z'].find(range => first >= range.charAt(0) && first <= range.charAt(2)) ?? 'Others';
};

/** The books in groups, in the order they stand. Each group gets a plate. */
export function sorted(books: Book[], by: Sort): [name: string, books: Book[]][] {
  const [group, order]: [(book: Book) => string, string[]] =
    by === 'topic'
      ? [book => book.topic, []]
      : by === 'author'
        ? [shelfOf, ['A-D', 'E-K', 'L-P', 'Q-Z', 'Others', NO_AUTHOR]]
        : [
            book => (isReading(book) ? 'Reading' : book.page ? 'Finished' : 'Not started'),
            ['Reading', 'Not started', 'Finished'],
          ];
  const groups = new Map<string, Book[]>(order.map(name => [name, []]));
  for (const book of books) groups.set(group(book), [...(groups.get(group(book)) ?? []), book]);
  const within =
    by === 'author' ? (a: Book, b: Book) => lastName(a).localeCompare(lastName(b)) || byTitle(a, b) : byTitle;
  const found = [...groups].filter(([, some]) => some.length);
  // Topics have no order of their own. What has none comes last.
  if (by === 'topic') found.sort(([a], [b]) => Number(a === UNSORTED) - Number(b === UNSORTED) || a.localeCompare(b));
  return found.map(([name, some]) => [name, some.toSorted(within)]);
}
