import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import * as ipc from '../../ipc';
import { LibraryView } from '../library/LibraryView';
import { blank } from '../library/model';
import { ReadingPlaces } from '../library/reading';
import { useLibrary } from '../library/useLibrary';
import type { VaultStore } from '../vault/useVault';
import { type Book, progressOf, sorted } from './books';
import {
  arranged,
  insert,
  type Layout,
  labeledAround,
  named,
  pack,
  refresh,
  type Stock,
  spots,
  tidy,
  without,
} from './layout';
import { canWrite, plain } from './pixels';
import { plateOf, sizeOfBook } from './spines';
import { useBookshelf } from './useBookshelf';

vi.mock('../../ipc', async original => {
  const real = await original<typeof ipc>();
  const none = Object.fromEntries(Object.keys(real).map(name => [name, vi.fn()]));
  return { ...none, codeOf: real.codeOf };
});

const book = (id: string, change: Partial<Book> = {}): Book => ({
  id,
  title: `Book ${id}`,
  author: 'Ann Lee',
  topic: 'Science',
  page: 0,
  pages: 200,
  ...change,
});
const stockOf = (books: Book[], things: Record<string, ipc.ThingKind> = {}): Stock => ({
  books: new Map(books.map(b => [b.id, b])),
  things: new Map(Object.entries(things)),
});
const ids = (layout: Layout) => layout.map(row => row.map(entry => entry.id).join(' '));
const row = (...entries: [string, number?][]) => entries.map(([id, gap = 0]) => ({ id, gap }));

describe('sorting', () => {
  test('puts topics in order, with what has none at the end', () => {
    const groups = sorted(
      [book('a', { topic: 'Unsorted' }), book('b', { topic: 'Zen' }), book('c', { topic: 'Art' })],
      'topic',
    );
    expect(groups.map(([name]) => name)).toEqual(['Art', 'Zen', 'Unsorted']);
  });
  test('sorts by last name, and keeps books without an author', () => {
    const books = [
      book('a', { author: '' }),
      book('b', { author: 'Émile Zola' }),
      book('c', { author: 'Éva Ábel' }),
      book('d', { author: '老子' }),
    ];
    expect(sorted(books, 'author').map(([name, some]) => [name, some[0]?.id])).toEqual([
      ['A-D', 'c'],
      ['Q-Z', 'b'],
      ['Others', 'd'],
      ['No author', 'a'],
    ]);
  });
  test('tells how far each book is', () => {
    const at = (page: number) => book('a', { page, pages: 9 });
    expect([0, 3, 9].map(page => progressOf(at(page)))).toEqual(['Not started', 'Page 3 of 9', 'Finished']);
  });
});

describe('the shelves', () => {
  const many = Array.from({ length: 40 }, (_, i) => book(`b${i}`, { topic: i % 3 ? 'Science' : 'Art' }));
  const stock = stockOf(many, { lamp: 'lamp', plant: 'plant' });
  const fits = (layout: Layout, width: number) =>
    spots(layout, stock).every(spot => spot.x >= 0 && spot.x + spot.w <= width);

  test('hold everything once, at any width', () => {
    for (const width of [106, 300, 560]) {
      const layout = pack(tidy('topic', [row(['plant', 22])], stock, width), width, stock);
      expect(layout.flat()).toHaveLength(42);
      expect(new Set(layout.flat().map(e => e.id)).size).toBe(42);
      expect(fits(layout, width)).toBe(true);
      expect(layout[0]?.map(e => e.id)).toEqual(['plant']);
      expect(layout.flat().filter(e => e.label === 'Art').length).toBeGreaterThan(0);
    }
  });

  test('keep decorations where they were put while books are sorted', () => {
    const few = stockOf([book('a'), book('b'), book('c')], { lamp: 'lamp', david: 'david', plant: 'plant' });
    const placed: Layout = [[], row(['david'], ['a'], ['lamp', 6], ['b'], ['c']), row(['plant', 90]), []];
    const once = tidy('topic', placed, few, 560);
    expect(ids(once)).toEqual(['', 'david a lamp b c', 'plant']);
    expect(once[2]?.[0]?.gap).toBe(90);
    expect(tidy('topic', once, few, 560)).toEqual(once);
  });

  test('make room between books, and leave one alone where there is space', () => {
    const few = stockOf([book('a'), book('b'), book('c')]);
    const { w } = sizeOfBook(book('a'));
    const start: Layout = [[], row(['a'], ['b', 100])];
    const [, before] = spots(start, few);
    expect(ids(insert(start, 'c', 1, 0, few))).toEqual(['', 'c a b']);
    const between = insert(start, 'c', 1, w + 30, few);
    expect(ids(between)).toEqual(['', 'a c b']);
    expect(spots(between, few).at(-1)?.x).toBe(before?.x);
  });

  test('take several books at once, side by side', () => {
    const few = stockOf(['a', 'b', 'c', 'd', 'e'].map(id => book(id)));
    const start: Layout = [[], row(['a'], ['b'], ['c'], ['d'], ['e']), []];
    const rest = without(start, 'a', 'c');
    expect(ids(insert(rest, 'c', 2, 90, few, ['a', 'c']))).toEqual(['', 'b d e', 'a c']);
    // The one in the hand stays below the pointer.
    expect(spots(insert(rest, 'c', 2, 90, few, ['a', 'c']), few).at(-1)?.x).toBe(90);
    const [, d] = spots(rest, few);
    expect(ids(insert(rest, 'a', 1, d?.x ?? 0, few, ['a', 'c']))[1]).toMatch(/^b (a c d|d a c) e$/);
  });

  test('pass a label on when its book leaves', () => {
    const layout: Layout = [
      [],
      [
        { id: 'a', gap: 0, label: 'Art' },
        { id: 'b', gap: 0 },
      ],
    ];
    expect(without(layout, 'a')).toEqual([[], [{ id: 'b', gap: 0, label: 'Art' }]]);
  });

  test('arranged by hand, name the topic wherever it changes', () => {
    const few = stockOf(
      [book('a', { topic: 'Art' }), book('b', { topic: 'Art' }), book('c'), book('d', { topic: 'Art' })],
      { lamp: 'lamp' },
    );
    const labels = (layout: Layout) => layout.map(row => row.map(entry => entry.label ?? '-').join(' '));
    expect(labels(named([[], row(['a'], ['lamp'], ['b'], ['c']), row(['d'])], few))).toEqual([
      '',
      'Art - - Science',
      'Art',
    ]);
    // Moving every book at once used to lose all labels for good.
    const moved = insert(without([[], row(['a'], ['b']), []], 'a', 'b'), 'a', 2, 0, few, ['a', 'b']);
    expect(labels(arranged({ order: 'byHand', shelves: moved }, few, 300))[2]).toMatch(/^Art - /);
  });
  test('have plates that fit in front of the next one', () => {
    const whole = plateOf('Programming');
    expect(plateOf('Programming', whole.w).w).toBe(whole.w);
    expect(plateOf('Programming', 40).w).toBeLessThanOrEqual(40);
  });

  test('arranged by hand, take new books at the end and forget the ones that are gone', () => {
    const now = stockOf([book('a'), book('new')], { lamp: 'lamp' });
    expect(ids(refresh([[], row(['gone'], ['a']), []], now))).toEqual(['lamp', 'a new', '']);
  });
});

describe('spines', () => {
  test('are never taller than a shelf, whatever the title', () => {
    const titles = [
      '',
      'It',
      'lecture_notes_final_version_2_really_final',
      '微積分学入門と線形代数の基礎',
      'Электродинамика',
      'x'.repeat(400),
    ];
    for (const [i, title] of titles.entries()) {
      const { h, w, lines } = sizeOfBook(book(`s${i}`, { title, pages: 5000 }));
      expect(h).toBeLessThanOrEqual(78);
      expect(w).toBeLessThanOrEqual(48);
      expect(lines.length).toBeLessThanOrEqual(3);
    }
  });
  test('write what the letters can, and know what they can’t', () => {
    expect(plain('Gödel’s “Œuvre” – naïve')).toBe('Godel\'s "OEuvre" - naive');
    expect(canWrite(plain('C++: 2nd Edition (draft)?'))).toBe(true);
    expect(canWrite(plain('微積分'))).toBe(false);
  });
});

describe('labels while a book is in the hand', () => {
  const stock = stockOf([book('a'), book('b'), book('c', { topic: 'Art' })]);
  const shelf: Layout = [[], row(['a'], ['b'], ['c'])];
  const labels = (inHand: string, at: number, x: number) => {
    const rest = named(without(shelf, inHand), stock);
    const next = named(insert(rest, inHand, at, x, stock), stock);
    return Object.fromEntries(labeledAround(next, rest, [inHand]).flatMap(r => r.map(e => [e.id, e.label])));
  };
  test('stay with the books on the shelf', () => {
    expect(labels('a', 1, 0)).toEqual({ a: undefined, b: 'Science', c: 'Art' });
    expect(labels('c', 1, 0)).toEqual({ a: 'Science', b: undefined, c: undefined });
  });
});

describe('where the user stopped', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  test('is saved once after a pause, and tried again after a failure', async () => {
    vi.mocked(ipc.saveReading).mockReset().mockRejectedValueOnce(new Error('busy')).mockResolvedValue();
    const places = new ReadingPlaces();
    places.load([{ id: 'a', page: 2, pages: 9 }]);
    places.to('a', 2, 9);
    places.to('a', 3, 9);
    places.to('a', 40, 9);
    await vi.advanceTimersByTimeAsync(1100);
    expect(vi.mocked(ipc.saveReading).mock.calls).toEqual([[{ id: 'a', page: 9, pages: 9 }]]);
    places.load([{ id: 'a', page: 2, pages: 9 }]);
    expect(places.all.get('a')?.page, 'the database is behind').toBe(9);
    expect(await places.flush()).toBe(true);
    expect(ipc.saveReading).toHaveBeenCalledTimes(2);
  });
});

// ---- The screen ----------------------------------------------------------

const say = vi.fn<(text: string, undo?: () => Promise<void>) => void>();
const store = { vault: { revision: 0, foldersIn: () => [] }, say } as unknown as VaultStore;
const preferences = { libraryLayout: 'shelf', libraryGroup: 'none' } as ipc.Preferences;
const onShow = vi.fn();
const onOpen = vi.fn();
let tab = 100;

const pdf = (id: string, change: Partial<ipc.LibraryItem> = {}): ipc.LibraryItem => ({
  ...blank('pdf', id),
  id,
  file: `Library/${id}.pdf`,
  missing: false,
  added: 1,
  ...change,
});

function Screen() {
  const library = useLibrary(store, true);
  const bookshelf = useBookshelf(say);
  return (
    <LibraryView
      {...{ library, bookshelf, tab, preferences, say, onOpen, onShow }}
      revision={0}
      active
      dark={false}
      set={() => {}}
    />
  );
}
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const standing = () =>
  [...document.querySelectorAll('.stand')].map(el => (el instanceof HTMLElement ? el.dataset.id : ''));

describe('the bookshelf', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tab += 1;
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1100);
    vi.mocked(ipc.library).mockResolvedValue([
      pdf('Walden', { by: 'Henry Thoreau', topic: 'Ideas' }),
      pdf('Optics', { topic: 'Science' }),
      pdf('Lost', { topic: 'Science', missing: true }),
      {
        ...blank('video', 'A video'),
        id: 'v',
        file: null,
        missing: false,
        added: 1,
        url: 'https://youtu.be/WUvTyaaNkzM',
      },
      { ...blank('pdf', 'Online'), id: 'o', file: null, missing: false, added: 1, url: 'https://a.org/a.pdf' },
    ]);
    vi.mocked(ipc.reading).mockResolvedValue([{ id: 'Walden', page: 40, pages: 300 }]);
    vi.mocked(ipc.bookshelf).mockResolvedValue(null);
    vi.mocked(ipc.saveBookshelf).mockResolvedValue();
    vi.mocked(ipc.saveReading).mockResolvedValue();
    vi.mocked(ipc.libraryLinks).mockResolvedValue([]);
    vi.mocked(ipc.libraryCover).mockResolvedValue(new ArrayBuffer(0));
    vi.mocked(ipc.libraryFile).mockRejectedValue({ code: 'not_found' });
  });
  afterEach(() => void vi.restoreAllMocks());

  test('shows only PDFs in the vault, and is not saved until something changes', async () => {
    render(<Screen />);
    await screen.findByRole('button', { name: 'Walden, Henry Thoreau' });
    expect(standing().filter(id => !id?.startsWith('first-'))).toEqual(['Walden', 'Lost', 'Optics']);
    expect(screen.queryByRole('combobox', { name: 'Type' })).not.toBeInTheDocument();
    await new Promise(done => setTimeout(done, 500));
    expect(ipc.saveBookshelf).not.toHaveBeenCalled();
  });

  test('takes a book out, to go on reading or see its details', async () => {
    render(<Screen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Walden, Henry Thoreau' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('Page 40 of 300');
    fireEvent.click(button('Continue reading'));
    expect(onShow).toHaveBeenCalledWith(expect.objectContaining({ id: 'Walden' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.click(button('Lost'));
    expect(screen.getByRole('dialog')).toHaveTextContent('File missing');
    expect(screen.queryByRole('button', { name: 'Read' })).not.toBeInTheDocument();
    fireEvent.click(button('Details'));
    expect(onOpen).toHaveBeenCalledWith('Lost', expect.anything());
  });

  test('moves a book with the arrow keys, keeps the order, and can undo it', async () => {
    render(<Screen />);
    const walden = await screen.findByRole('button', { name: 'Walden, Henry Thoreau' });
    fireEvent.keyDown(walden, { key: 'ArrowDown' });
    const order = screen.getByRole('combobox', { name: 'Arrange' });
    expect(order).toHaveValue('byHand');
    await waitFor(() => expect(ipc.saveBookshelf).toHaveBeenCalledTimes(1));
    const saved = vi.mocked(ipc.saveBookshelf).mock.calls[0]?.[0];
    expect(saved?.shelves[2]?.map(entry => entry.id)).toEqual(['Walden']);

    fireEvent.change(order, { target: { value: 'topic' } });
    fireEvent.change(order, { target: { value: 'byHand' } });
    await waitFor(() => expect(ipc.saveBookshelf).toHaveBeenCalledTimes(2));
    expect(ids(vi.mocked(ipc.saveBookshelf).mock.calls[1]?.[0].shelves ?? [])).toEqual(ids(saved?.shelves ?? []));

    await act(async () => say.mock.calls[0]?.[1]?.());
    expect(order).toHaveValue('topic');
  });

  test('selects with Ctrl and Shift, and moves all of them', async () => {
    render(<Screen />);
    const walden = await screen.findByRole('button', { name: 'Walden, Henry Thoreau' });
    fireEvent.click(walden, { ctrlKey: true });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(button('Optics'), { shiftKey: true });
    expect(screen.getByText('3 selected')).toBeInTheDocument();
    fireEvent.click(button('Lost'), { ctrlKey: true });
    expect(button('Lost')).toHaveAttribute('aria-pressed', 'false');
    fireEvent.keyDown(walden, { key: 'ArrowDown' });
    await waitFor(() => expect(ipc.saveBookshelf).toHaveBeenCalledTimes(1));
    const saved = vi.mocked(ipc.saveBookshelf).mock.calls[0]?.[0];
    expect(saved?.shelves[2]?.map(entry => entry.id)).toEqual(['Walden', 'Optics']);
    // A plain click takes one book out again.
    fireEvent.click(walden);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.queryByRole('toolbar', { name: 'Selection' })).not.toBeInTheDocument();
  });

  test('adds and removes decorations and pets', async () => {
    render(<Screen />);
    await screen.findByRole('button', { name: 'Walden, Henry Thoreau' });
    const lamps = () => screen.queryAllByRole('button', { name: /^Table lamp\. / });
    fireEvent.click(button('Decorate'));
    fireEvent.click(button('Add Table lamp'));
    expect(lamps()).toHaveLength(2);
    for (const lamp of lamps()) fireEvent.keyDown(lamp, { key: 'Delete' });
    expect(lamps()).toHaveLength(0);

    fireEvent.click(button('Pets'));
    fireEvent.click(button('Remove Mochi'));
    expect(screen.queryByRole('button', { name: 'Pet Mochi' })).not.toBeInTheDocument();
    for (let i = 0; i < 4; i++) fireEvent.click(button('Add a black cat'));
    expect(screen.getByText(/Six pets fit/)).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('region', { name: 'Pets' })).not.toBeInTheDocument();
  });

  test('says so instead of overwriting shelves it could not read', async () => {
    vi.mocked(ipc.bookshelf).mockRejectedValue({ code: 'database' });
    render(<Screen />);
    expect(await screen.findByText(/The bookshelf couldn’t be read/)).toBeInTheDocument();
    expect(button('Pets')).toBeDisabled();
    expect(standing()).toEqual([]);
  });

  test('explains itself when there are no PDFs', async () => {
    vi.mocked(ipc.library).mockResolvedValue([]);
    render(<Screen />);
    expect(await screen.findByText(/The bookshelf is for PDFs/)).toBeInTheDocument();
  });
});
