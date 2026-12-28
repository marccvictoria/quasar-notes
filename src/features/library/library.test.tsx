import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import * as ipc from '../../ipc';
import type { VaultStore } from '../vault/useVault';
import { findQuote } from './find';
import { ItemDialog } from './ItemDialog';
import { LibraryView } from './LibraryView';
import { highlightsOf, momentsOf } from './marks';
import { blank, clock, fromText, momentIn, opensIn, readLink, toPeaks, youtubeId } from './model';
import { linkText, readSelection } from './passage';
import { useLibrary } from './useLibrary';

vi.mock('../../ipc', async original => {
  const real = await original<typeof ipc>();
  const none = Object.fromEntries(Object.keys(real).map(name => [name, vi.fn()]));
  return { ...none, codeOf: real.codeOf };
});

const item = (id: string, change: Partial<ipc.LibraryItem>): ipc.LibraryItem => ({
  ...blank('book', id),
  id,
  file: null,
  missing: false,
  added: 1,
  ...change,
});
const VIDEO = 'https://www.youtube.com/watch?v=WUvTyaaNkzM';

describe('what was pasted', () => {
  test('finds the video in every kind of YouTube link', () => {
    for (const url of [
      VIDEO,
      'https://youtu.be/WUvTyaaNkzM?t=3',
      'https://m.youtube.com/shorts/WUvTyaaNkzM',
      'https://www.youtube.com/embed/WUvTyaaNkzM',
    ])
      expect(youtubeId(url)).toBe('WUvTyaaNkzM');
    for (const url of [
      null,
      '',
      'https://example.com/watch?v=WUvTyaaNkzM',
      'https://youtube.com.evil.org/watch?v=WUvTyaaNkzM',
      'https://youtu.be/../../etc',
    ])
      expect(youtubeId(url)).toBeNull();
  });

  test('finds the moment in a link to a video', () => {
    const at = (end: string) => momentIn(`https://www.youtube.com/watch?v=WUvTyaaNkzM${end}`);
    expect(['', '&t=134', '&t=134s', '&t=1h2m3s', '&start=5', '&t=', '&t=x', '&t=99999999999'].map(at)).toEqual([
      null,
      134,
      134,
      3723,
      5,
      null,
      null,
      null,
    ]);
    expect(momentIn('nonsense')).toBeNull();
  });

  test('only web addresses count as links', () => {
    expect(readLink(' example.com/a ')).toBe('https://example.com/a');
    for (const text of ['', 'two words', 'javascript:alert(1)', 'file:///etc/passwd', 'Calculus'])
      expect(readLink(text)).toBeNull();
  });

  test('gives each kind a title', () => {
    expect(fromText('Calculus')).toMatchObject({ kind: 'book', title: 'Calculus', url: null });
    expect(fromText(VIDEO)).toMatchObject({ kind: 'video', by: 'YouTube' });
    expect(fromText('https://a.org/x/definite-integral.html')).toMatchObject({
      kind: 'article',
      title: 'Definite integral',
      by: 'a.org',
    });
    expect(fromText('https://a.org/notes.pdf').kind).toBe('pdf');
    expect(fromText('https://a.org/100%').title).toBe('100%');
  });

  test('opens each item where it belongs', () => {
    expect(opensIn(item('a', { kind: 'pdf', file: 'Library/a.pdf' }))).toBe('pane');
    expect(opensIn(item('a', { kind: 'pdf', file: 'Library/a.pdf', missing: true }))).toBeNull();
    expect(opensIn(item('a', { kind: 'pdf', url: 'https://a.org/a.pdf' }))).toBe('browser');
    expect(opensIn(item('a', { kind: 'video', url: VIDEO }))).toBe('pane');
    expect(opensIn(item('a', { kind: 'recording', file: 'Library/a.webm' }))).toBe('sound');
    expect(opensIn(item('a', {}))).toBeNull();
  });

  test('tells the time and measures sound', () => {
    expect([clock(0), clock(75.9), clock(3760)]).toEqual(['0:00', '1:15', '1:02:40']);
    expect(toPeaks([0, 0.5, -1, 0.25], 2)).toEqual([0.5, 1]);
    expect(toPeaks([], 2)).toEqual([0, 0]);
  });
});

describe('finding a passage', () => {
  test('over several lines, with other spaces, hyphens and letters', () => {
    const lines = ['The area un-', 'der the curve is ', 'the ﬁnal limit.'];
    expect(findQuote(lines, 'Area under the curve')).toEqual([
      { text: 0, from: 4, to: 11 },
      { text: 1, from: 0, to: 13 },
    ]);
    expect(findQuote(lines, 'final limit')).toEqual([{ text: 2, from: 4, to: 14 }]);
    expect(findQuote(lines, 'not there')).toEqual([]);
    expect(findQuote(lines, ' - ')).toEqual([]);
  });
});

describe('a passage', () => {
  const select = (html: string, from: string, to: string) => {
    document.body.innerHTML = `<div id="pages">${html}</div>`;
    const node = (id: string) => document.getElementById(id)?.firstChild as Text;
    const range = document.createRange();
    range.setStart(node(from), 4);
    range.setEnd(node(to), node(to).length);
    range.getBoundingClientRect = () => new DOMRect();
    getSelection()?.removeAllRanges();
    getSelection()?.addRange(range);
    return readSelection(
      document.getElementById('pages') as HTMLElement,
      item('A [b]', { kind: 'pdf', file: 'Library/a b.pdf' }),
    )?.passage;
  };
  const page = (n: number, inside: string) =>
    `<section data-page="${n}"><div class="pdf-text">${inside}</div></section>`;

  test('joins lines and remembers the page', () => {
    const found = select(page(3, '<span id="a">the area</span>\n<span id="b">under it</span>'), 'a', 'b');
    expect(found).toMatchObject({ page: 3, words: 'area under it', quote: 'area under it' });
    expect(found && linkText(found, '#8fe08a')).toBe(
      '[A \\[b\\], p. 3](Library/a%20b.pdf#page=3&quote=area%20under%20it&color=8fe08a)',
    );
  });

  test('over two pages is found by its part on the first', () => {
    const found = select(page(3, '<span id="a">the area</span>') + page(4, '<span id="b">goes on</span>'), 'a', 'b');
    expect(found).toMatchObject({ page: 3, words: 'areagoes on', quote: 'area' });
  });

  test('makes a short link to a long one', () => {
    const found = select(page(1, `<span id="a">the ${'word '.repeat(90)}</span>`), 'a', 'a');
    expect(found?.words).toHaveLength(449);
    expect(found?.quote).toMatch(/^(word )+word$/);
    expect(found?.quote.length).toBeLessThanOrEqual(240);
  });
});

// ---- The screen ----------------------------------------------------------

const say = vi.fn();
const removeResources = vi.fn(async () => {});
const store = {
  vault: { revision: 0, foldersIn: () => ['Calculus', 'Inbox'] },
  say,
  removeResources,
} as unknown as VaultStore;
const preferences = { libraryLayout: 'grid', libraryGroup: 'none' } as ipc.Preferences;
const onShow = vi.fn();
const onNote = vi.fn();
let tab = 0;

function Screen({ change = {} }: { change?: Partial<ipc.Preferences> }) {
  const library = useLibrary(store, true);
  const first = library.items?.[0];
  return (
    <>
      <LibraryView
        library={library}
        tab={tab}
        preferences={{ ...preferences, ...change }}
        set={() => {}}
        onOpen={() => {}}
        onShow={onShow}
      />
      {first && (
        <ItemDialog item={first} from={null} library={library} onClose={() => {}} onShow={onShow} onNote={onNote} />
      )}
    </>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  tab += 1;
  vi.mocked(ipc.library).mockResolvedValue([
    item('Reader', { kind: 'pdf', file: 'Library/reader.pdf', topic: 'Calculus', added: 3 }),
    item('Lost', { kind: 'image', file: 'Library/lost.png', missing: true, added: 2 }),
    item('Spivak', { topic: 'Calculus', pinned: true }),
  ]);
  vi.mocked(ipc.libraryLinks).mockResolvedValue([]);
  vi.mocked(ipc.libraryCover).mockResolvedValue(new ArrayBuffer(0));
  vi.mocked(ipc.libraryFile).mockRejectedValue({ code: 'not_found' });
  vi.mocked(ipc.updateLibraryItem).mockResolvedValue();
  vi.mocked(ipc.videoDetails).mockRejectedValue({ code: 'no_connection' });
});
const titles = () => [...document.querySelectorAll('.shelf .res-title')].map(el => el.textContent);

describe('the Library', () => {
  test('puts pinned items first and filters by topic and words', async () => {
    render(<Screen />);
    await screen.findByRole('heading', { name: 'Pinned' });
    expect(titles()).toEqual(['Spivak', 'Reader', 'Lost']);
    fireEvent.click(screen.getByRole('button', { name: /^Unsorted/ }));
    expect(titles()).toEqual(['Lost']);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'nothing' } });
    expect(screen.getByText(/Nothing matches/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show everything' }));
    expect(titles()).toHaveLength(3);
  });

  test('says when a file is missing', async () => {
    render(<Screen change={{ libraryLayout: 'list' }} />);
    expect(await screen.findByText('File missing')).toBeInTheDocument();
  });

  test('adds a link and keeps its title without a connection', async () => {
    const video = item('v', { ...fromText(VIDEO), added: 9 });
    vi.mocked(ipc.addToLibrary).mockResolvedValue(video);
    render(<Screen />);
    const box = await screen.findByRole('textbox', { name: 'Add to the library' });
    fireEvent.change(box, { target: { value: VIDEO } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(titles()).toContain('YouTube video'));
    expect(ipc.videoDetails).toHaveBeenCalledWith('WUvTyaaNkzM');
    expect(ipc.updateLibraryItem).not.toHaveBeenCalled();
  });

  test('names files it could not add', async () => {
    vi.mocked(ipc.addLibraryFiles).mockResolvedValue({
      added: [],
      known: ['Reader'],
      unsupported: ['a.docx'],
      tooLarge: [],
    });
    render(<Screen />);
    fireEvent.click(await screen.findByRole('button', { name: /Add a PDF/ }));
    const alert = await screen.findByText(/a\.docx/);
    expect(alert).toHaveTextContent('Already in the Library: “Reader”.');
  });

  test('saves changes once after a pause, and before removing', async () => {
    render(<Screen />);
    const title = await screen.findByRole('textbox', { name: 'Title' });
    fireEvent.change(title, { target: { value: 'Reade' } });
    fireEvent.change(title, { target: { value: 'Read' } });
    expect(ipc.updateLibraryItem).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Move to Trash' }));
    });
    expect(ipc.updateLibraryItem).toHaveBeenCalledTimes(1);
    expect(ipc.updateLibraryItem).toHaveBeenCalledWith('Reader', expect.objectContaining({ title: 'Read' }));
    expect(removeResources).toHaveBeenCalledWith([expect.objectContaining({ id: 'Reader', title: 'Read' })]);
    expect(titles()).not.toContain('Read');
  });

  test('selects one by one, in a range or all, and deletes them together', async () => {
    render(<Screen />);
    await screen.findByRole('heading', { name: 'Pinned' });
    const chosen = () => screen.queryAllByRole('button', { name: /^Select ./, pressed: true }).map(b => b.ariaLabel);
    const card = (name: string) => screen.getAllByText(name, { selector: '.res-title' })[0] as HTMLElement;
    // Ctrl starts it, and the title doesn't open anything then.
    fireEvent.click(card('Spivak'), { ctrlKey: true });
    expect(onShow).not.toHaveBeenCalled();
    expect(chosen()).toEqual(['Select Spivak']);
    fireEvent.click(card('Lost'), { shiftKey: true });
    expect(chosen()).toHaveLength(3);
    fireEvent.click(card('Reader'));
    expect(chosen()).toEqual(['Select Spivak', 'Select Lost']);
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    // What a filter hides isn't deleted.
    fireEvent.click(screen.getByRole('button', { name: /^Unsorted/ }));
    const bar = within(screen.getByRole('toolbar', { name: 'Selection' }));
    await act(async () => {
      fireEvent.click(bar.getByRole('button', { name: 'Move to Trash' }));
    });
    expect(removeResources).toHaveBeenCalledWith([expect.objectContaining({ id: 'Lost' })]);
    expect(screen.queryByRole('toolbar', { name: 'Selection' })).not.toBeInTheDocument();
  });

  test('the Select button and the keyboard do the same', async () => {
    render(<Screen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Select' }));
    const first = await screen.findByRole('button', { name: 'Select Spivak' });
    fireEvent.keyDown(first, { key: 'a', ctrlKey: true });
    expect(screen.getByText('3 selected')).toBeInTheDocument();
    fireEvent.keyDown(first, { key: 'Escape' });
    expect(screen.queryByRole('toolbar', { name: 'Selection' })).not.toBeInTheDocument();
  });

  test('shows which notes link to an item and opens them', async () => {
    vi.mocked(ipc.libraryLinks).mockResolvedValue([
      {
        path: 'A/Limits.md',
        title: 'Limits',
        excerpt: 'See the reader.',
        page: 3,
        quote: 'a',
        color: null,
        time: null,
      },
      {
        path: 'A/Limits.md',
        title: 'Limits',
        excerpt: 'See the reader.',
        page: 4,
        quote: null,
        color: null,
        time: null,
      },
    ]);
    render(<Screen />);
    const link = await screen.findByRole('button', { name: /^Limits, p. 3/ });
    expect(ipc.libraryLinks).toHaveBeenCalledWith('Reader');
    fireEvent.click(link);
    expect(onNote).toHaveBeenCalledWith('A/Limits.md', false);
  });

  test('finds a missing file again and keeps what was written about it', async () => {
    const lost = item('Lost', { kind: 'pdf', file: 'Library/lost.pdf', missing: true, note: 'Mine' });
    vi.mocked(ipc.library).mockResolvedValue([lost]);
    vi.mocked(ipc.findLibraryFile).mockRejectedValueOnce({ code: 'unsupported_file' });
    render(<Screen />);
    const find = await screen.findByRole('button', { name: 'Find the file…' });
    fireEvent.click(find);
    expect(await screen.findByText(/That isn’t a PDF/)).toBeInTheDocument();
    vi.mocked(ipc.findLibraryFile).mockResolvedValueOnce({ ...lost, missing: false, note: '' });
    fireEvent.click(find);
    await waitFor(() => expect(find).not.toBeInTheDocument());
    expect(screen.getByRole('textbox', { name: 'Note' })).toHaveValue('Mine');
  });

  test('keeps what it cannot save and says so', async () => {
    vi.mocked(ipc.updateLibraryItem).mockRejectedValueOnce({ code: 'disk_full' });
    render(<Screen />);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Title' }), { target: { value: 'New' } });
    await waitFor(() => expect(say).toHaveBeenCalledWith(expect.stringContaining('The disk is full')));
    expect(titles()).toContain('New');
  });
});

describe('what notes say about an item', () => {
  const link = (path: string, change: Partial<ipc.ItemLink>): ipc.ItemLink => ({
    path,
    title: path.replace('.md', ''),
    excerpt: '',
    page: null,
    quote: null,
    color: null,
    time: null,
    ...change,
  });

  test('links to the same words are one highlight, in the color of the first', () => {
    const found = highlightsOf([
      link('A.md', { page: 2, quote: 'limit', color: '#8fe08a' }),
      link('A.md', { page: 2, quote: 'limit' }),
      link('B.md', { page: 2, quote: 'limit', color: '#ffa3c7' }),
      link('B.md', { page: 3 }),
      link('B.md', { quote: 'sum' }),
    ]);
    expect(found).toMatchObject([
      { page: 2, quote: 'limit', color: '#8fe08a', notes: [{ title: 'A' }, { title: 'B' }] },
      { page: 1, quote: 'sum', color: '#ffd84d' },
    ]);
  });

  test('moments come in the order of the video, with the words beside them', () => {
    const found = momentsOf([
      link('A.md', { time: 134, excerpt: '2:14 Rings have a width' }),
      link('A.md', {}),
      link('B.md', { time: 61, excerpt: 'See 1:01 for more' }),
    ]);
    expect(found.map(moment => [moment.time, moment.words])).toEqual([
      [61, 'See 1:01 for more'],
      [134, 'Rings have a width'],
    ]);
  });
});
