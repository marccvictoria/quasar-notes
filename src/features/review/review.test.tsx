import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { App } from '../../app/App';
import * as ipc from '../../ipc';
import { localTime } from '../../lib/time';
import { wait } from '../../lib/words';

vi.mock('../../ipc', async original => {
  const real = await original<typeof ipc>();
  const none = Object.fromEntries(Object.keys(real).map(name => [name, vi.fn()]));
  return { ...none, codeOf: real.codeOf };
});

const preferences: ipc.Preferences = {
  appearance: 'light',
  family: 'quasar',
  accent: '#f59a23',
  hover: true,
  glass: true,
  newCards: 20,
  celebrate: true,
  backlinks: true,
  atomic: false,
  attachments: false,
  schedule: true,
  showStages: true,
  stageColors: { fleeting: '#e5604d', literature: '#3f8cf5', permanent: '#2e9e5b', daily: '#8f6bf0' },
  constellation: {
    links: true,
    folders: false,
    loose: true,
    names: true,
    size: 'medium',
    dust: true,
    comets: true,
    animate: true,
  },
  marker: '#ffd84d',
  shortcuts: {},
  libraryLayout: 'grid',
  libraryGroup: 'none',
  name: '',
  showAvatar: true,
  avatar: 'glasses',
  avatarLight: 'clock',
  photo: null,
  checkUpdates: false,
};
const card = (question: string, answer = 'Because'): ipc.DueCard => ({
  key: `key of ${question}`,
  id: question.toLowerCase(),
  note: 'Inbox/Ideas.md',
  question,
  answer,
  days: [0, 1, 3, 60],
});
const free = (question: string, note = 'Inbox/Ideas.md'): ipc.Flashcard => ({
  key: `key of ${question}`,
  note,
  question,
  answer: 'Because',
});
const left = (...due: ipc.DueCard[]): ipc.Reviews => ({
  due,
  waiting: 0,
  reviewed: 4,
  history: [],
  known: [],
  streak: 3,
});
const failure = (code: string) => ({ code, message: 'for the log' });
const content = (body: string): ipc.NoteContent => ({ head: '', body, hash: 'a', backlinks: [] });

beforeEach(() => {
  vi.clearAllMocks();
  // Not drawn here. The scenes then end at once.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.mocked(ipc.about).mockReturnValue(new Promise(() => {}));
  vi.mocked(ipc.start).mockResolvedValue({
    version: '0.1.0',
    preferences,
    recent: [{ path: '/home/ana/Notes', name: 'Notes', available: true }],
    defaultFolder: null,
    home: '/home/ana',
  });
  vi.mocked(ipc.openVault).mockResolvedValue({ status: 'ready' });
  vi.mocked(ipc.vault).mockResolvedValue({
    name: 'Notes',
    path: '/home/ana/Notes',
    notes: [
      { path: 'Inbox/Ideas.md', title: 'Ideas', isTest: false, stage: null, modified: 0 },
      { path: 'Inbox/Exam.md', title: 'Exam', isTest: true, stage: null, modified: 0 },
    ],
    folders: ['Inbox'],
    pictures: [],
    order: {},
    trash: 0,
    session: { tabs: [], active: 0, closed: [], split: null, pinned: [], groups: [] },
    backup: null,
  });
  vi.mocked(ipc.dashboard).mockResolvedValue(null);
  vi.mocked(ipc.connections).mockResolvedValue([]);
  vi.mocked(ipc.saveSession).mockResolvedValue();
  vi.mocked(ipc.savePreferences).mockResolvedValue();
  vi.mocked(ipc.onVaultChanged).mockReturnValue(() => {});
  vi.mocked(ipc.onProgress).mockReturnValue(() => {});
  vi.mocked(ipc.readNote).mockResolvedValue(content('Text'));
  vi.mocked(ipc.reviews).mockResolvedValue(left(card('One'), card('Two')));
  vi.mocked(ipc.flashcards).mockResolvedValue([free('One'), free('Two'), free('Three', 'Loose.md')]);
});

const sidebar = async () => within(await screen.findByRole('navigation', { name: 'Vault' }));
const key = (name: string) => fireEvent.keyDown(document.activeElement ?? document.body, { key: name });

describe('reviewing', () => {
  const start = async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Start review' }));
    return within(await screen.findByRole('dialog', { name: 'Review' }));
  };

  test('the dashboard and the sidebar say what is due', async () => {
    render(<App />);
    expect(await screen.findByText('2 cards due')).toBeInTheDocument();
    expect(screen.getByText('in 1 note')).toBeInTheDocument();
    expect((await sidebar()).getByLabelText('2 due')).toBeInTheDocument();
    key('r');
    expect(await screen.findByRole('dialog', { name: 'Review' })).toBeInTheDocument();
  });

  test('works with the keyboard alone, up to the celebration', async () => {
    const review = await start();
    expect(review.getByText('2 left')).toBeInTheDocument();
    key('3');
    expect(ipc.reviewCard).not.toHaveBeenCalled();
    key(' ');
    expect(review.getByText('Because')).toBeInTheDocument();
    expect(review.getAllByRole('button').map(b => b.textContent)).toEqual([
      'Topics',
      '',
      'Ideas',
      'AgainToday1',
      'Hard1 day2',
      'Good3 days3',
      'Easy2 months4',
    ]);
    vi.mocked(ipc.reviewCard).mockResolvedValueOnce(left(card('Two')));
    key('3');
    expect(await review.findByText('Two')).toBeInTheDocument();
    expect(ipc.reviewCard).toHaveBeenCalledWith('Inbox/Ideas.md', 'key of One', 'good', 20);
    expect(review.queryByText('Because')).toBeNull();
    key(' ');
    vi.mocked(ipc.reviewCard).mockResolvedValueOnce(left());
    key('4');
    const done = within(await screen.findByRole('dialog', { name: 'Done for today' }));
    expect(done.getByText('4 cards reviewed, 3 days in a row')).toBeInTheDocument();
    fireEvent.click(done.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('All caught up')).toBeInTheDocument();
  });

  test('without celebrations it ends quietly', async () => {
    vi.mocked(ipc.start).mockResolvedValue({
      ...(await ipc.start()),
      preferences: { ...preferences, celebrate: false },
    });
    vi.mocked(ipc.reviews).mockResolvedValue(left(card('One')));
    const review = await start();
    key(' ');
    vi.mocked(ipc.reviewCard).mockResolvedValueOnce(left());
    key('3');
    expect(await review.findByText('No cards left today')).toBeInTheDocument();
    expect(review.getByText('You reviewed 4 cards.')).toBeInTheDocument();
  });

  test('a double press answers once', async () => {
    await start();
    key(' ');
    vi.mocked(ipc.reviewCard).mockResolvedValue(left(card('Two')));
    key('3');
    key('3');
    await screen.findByText('Two');
    expect(ipc.reviewCard).toHaveBeenCalledTimes(1);
  });

  test('a card that can’t be saved stays, and can be skipped', async () => {
    const review = await start();
    key(' ');
    vi.mocked(ipc.reviewCard).mockRejectedValue(failure('no_permission'));
    key('3');
    expect(await review.findByRole('alert')).toHaveTextContent('Your answer wasn’t saved. You don’t have permission');
    expect(review.getByText('One')).toBeInTheDocument();
    fireEvent.click(review.getByRole('button', { name: 'Skip this card' }));
    expect(review.getByText('Two')).toBeInTheDocument();
    expect(review.queryByRole('alert')).toBeNull();
  });

  test('a card that changed meanwhile says so and shows the new one', async () => {
    const review = await start();
    key(' ');
    vi.mocked(ipc.reviewCard).mockRejectedValue(failure('not_found'));
    vi.mocked(ipc.reviews).mockResolvedValue(left(card('One, but better')));
    key('3');
    expect(await review.findByText('One, but better')).toBeInTheDocument();
    expect(review.getByRole('alert')).toHaveTextContent('That card changed');
    expect(review.getByRole('button', { name: /Show answer/ })).toBeInTheDocument();
  });

  test('leads to the note a card is in, which marks it', async () => {
    vi.mocked(ipc.readNote).mockResolvedValue(
      content('```quasar-card\nid: one\nq: Old\na: b\n```\n\n```quasar-card\nid: x\nq: Later\na: b\n```\n'),
    );
    const review = await start();
    fireEvent.click(review.getByRole('button', { name: 'Ideas' }));
    expect(await screen.findByDisplayValue('Old')).toBeInTheDocument();
    expect(screen.getAllByText('Due today')).toHaveLength(1);
  });
});

describe('choosing what to review', () => {
  const choose = async () => {
    render(<App />);
    fireEvent.click((await sidebar()).getByRole('button', { name: /^Review/ }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Review' }));
    await dialog.findByText('By topic');
    return dialog;
  };
  const unscheduled = async () =>
    vi
      .mocked(ipc.start)
      .mockResolvedValue({ ...(await ipc.start()), preferences: { ...preferences, schedule: false } });

  test('lists today’s cards and every topic', async () => {
    const review = await choose();
    expect(review.getByText('2 cards due in 1 topic')).toBeInTheDocument();
    expect(review.getAllByRole('listitem').map(row => row.textContent)).toEqual([
      'Inbox2 cards, 2 dueReview 2 duePractice',
      'Not in a folder1 card, none duePractice',
    ]);
  });

  test('a topic ends by itself, while others still have cards', async () => {
    const elsewhere = { ...card('Other'), note: 'Loose.md' };
    vi.mocked(ipc.reviews).mockResolvedValue(left(elsewhere, card('One')));
    const review = await choose();
    fireEvent.click(review.getByRole('button', { name: 'Review 1 due card: Inbox' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Review: Inbox' }));
    expect(dialog.getByText('Inbox, 1 left')).toBeInTheDocument();
    key(' ');
    vi.mocked(ipc.reviewCard).mockResolvedValueOnce(left(elsewhere));
    key('3');
    expect(await dialog.findByText('Nothing left in Inbox today')).toBeInTheDocument();
    fireEvent.click(dialog.getByRole('button', { name: 'Back to topics' }));
    expect(await screen.findByText('1 card due in 1 topic')).toBeInTheDocument();
  });

  test('practice never ends, and saves nothing', async () => {
    const review = await choose();
    fireEvent.click(review.getByRole('button', { name: 'Practice: Inbox' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Practice: Inbox' }));
    const shown = () => dialog.getByRole('heading', { level: 2 }).textContent;
    const seen = [shown()];
    for (let i = 0; i < 9; i++) {
      key(' ');
      expect(dialog.getByText('Because')).toBeInTheDocument();
      key(' ');
      seen.push(shown());
    }
    // Two cards can only take turns if neither comes twice in a row.
    expect(new Set(seen.filter((_, i) => i % 2))).toHaveLength(1);
    expect(new Set(seen)).toEqual(new Set(['One', 'Two']));
    key('ArrowLeft');
    expect(shown()).toBe(seen.at(-2));
    expect(ipc.reviewCard).not.toHaveBeenCalled();
  });

  test('without a schedule nothing is due anywhere', async () => {
    await unscheduled();
    const review = await choose();
    expect(review.getByText('3 cards, shuffled')).toBeInTheDocument();
    expect(review.queryByText(/due/)).toBeNull();
    expect(screen.queryByLabelText(/due$/)).toBeNull();
    expect(screen.queryByText(/cards? due|caught up/)).toBeNull();
    fireEvent.click(review.getByRole('button', { name: 'Start' }));
    expect(screen.getByRole('dialog', { name: 'Practice: All cards' })).toBeInTheDocument();
  });

  test('says how to make a first card', async () => {
    vi.mocked(ipc.flashcards).mockResolvedValue([]);
    render(<App />);
    fireEvent.click((await sidebar()).getByRole('button', { name: /^Review/ }));
    expect(await screen.findByText('No flashcards yet')).toBeInTheDocument();
  });
});

describe('practice tests', () => {
  const question = (id: string, q: string) =>
    `\`\`\`quasar-question\n${id}q: ${q}\noptions: [right ${q}, wrong ${q}]\nanswer: 0\nwhy: So.\n\`\`\`\n\n`;
  const open = async (title: string, body: string) => {
    vi.mocked(ipc.readNote).mockResolvedValue(content(body));
    render(<App />);
    fireEvent.click((await sidebar()).getByRole('button', { name: title }));
    await screen.findByText('right A');
  };
  const pick = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

  test('a question in a note shows which answer is right, and isn’t scored', async () => {
    await open('Ideas', question('', 'A'));
    pick('wrong A');
    expect(screen.getByText('Your answer')).toBeInTheDocument();
    expect(screen.getByText('Correct answer')).toBeInTheDocument();
    expect(screen.getByText('So.')).toBeInTheDocument();
    expect(screen.queryByText(/ of 1 correct/)).toBeNull();
    expect(ipc.finishTest).not.toHaveBeenCalled();
  });

  test('a test is scored by first answers and saved once', async () => {
    vi.mocked(ipc.finishTest).mockResolvedValue({ at: 0, correct: 0, total: 2 });
    const unfinished = '```quasar-question\nq: Unfinished\n```\n';
    await open('Exam', `${question('id: a\n', 'A')}${question('', 'B')}${unfinished}`);
    pick('wrong A');
    fireEvent.click(screen.getByRole('button', { name: /^right A/ }));
    expect(ipc.finishTest).not.toHaveBeenCalled();
    pick('right B');
    expect(screen.getByText('1 of 2 correct')).toBeInTheDocument();
    expect(await screen.findByText('Last time you got 0 of 2.')).toBeInTheDocument();
    expect(ipc.finishTest).toHaveBeenCalledTimes(1);
    expect(ipc.finishTest).toHaveBeenCalledWith('Inbox/Exam.md', [
      { question: 'A', id: 'a', picked: 1, correct: false },
      { question: 'B', id: null, picked: 0, correct: true },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.queryByText('So.')).toBeNull();
    expect(screen.queryByText('1 of 2 correct')).toBeNull();
  });

  test('a score that can’t be saved is still shown', async () => {
    vi.mocked(ipc.finishTest).mockRejectedValue(failure('disk_full'));
    await open('Exam', question('id: a\n', 'A'));
    pick('right A');
    expect(await screen.findByText(/Your score wasn’t saved. The disk is full/)).toBeInTheDocument();
    expect(screen.getByText('1 of 1 correct')).toBeInTheDocument();
  });
});

test('the daily limit can be changed, and says what it holds back', async () => {
  vi.mocked(ipc.reviews).mockImplementation(async limit =>
    limit === null ? left(card('One')) : { ...left(), waiting: 35 },
  );
  render(<App />);
  fireEvent.click((await sidebar()).getByRole('button', { name: 'Review' }));
  expect(await screen.findByText(/35 new cards are waiting for another day/)).toBeInTheDocument();
  key('Escape');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  fireEvent.click((await sidebar()).getByRole('button', { name: 'Settings' }));
  const settings = within(await screen.findByRole('dialog', { name: 'Settings' }));
  fireEvent.click(settings.getByRole('button', { name: 'Review' }));
  expect(settings.getByRole('radio', { name: '20' })).toBeChecked();
  fireEvent.click(settings.getByRole('radio', { name: 'No limit' }));
  expect(await screen.findByText('1 card due')).toBeInTheDocument();
  expect(ipc.reviews).toHaveBeenLastCalledWith(null);
});

test('settings preview the quasar', async () => {
  render(<App />);
  fireEvent.click((await sidebar()).getByRole('button', { name: 'Settings' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Celebrations' }));
  fireEvent.click(screen.getByRole('button', { name: 'Preview the quasar' }));
  const preview = await screen.findByRole('dialog', { name: 'Done for today' });
  expect(preview).toHaveTextContent('This plays when you finish the day’s cards.');
});

test('waits are short to read', () => {
  expect([0, 1, 29, 30, 45, 364, 365, 900].map(wait)).toEqual([
    'Today',
    '1 day',
    '29 days',
    '1 month',
    '1.5 months',
    '12 months',
    '1 year',
    '2.5 years',
  ]);
});

test('local time names the user’s day', () => {
  const late = new Date(2026, 11, 31, 23, 59);
  expect(localTime(late)).toEqual({
    now: late.getTime(),
    day: '2026-12-31',
    dayEnds: new Date(2027, 0, 1).getTime(),
  });
});
