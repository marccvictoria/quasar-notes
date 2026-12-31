import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { App } from '../../app/App';
import * as ipc from '../../ipc';
import { daysUntil } from './widgets';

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
const none: ipc.Reviews = { due: [], waiting: 0, reviewed: 0, history: Array(84).fill(0), known: [], streak: 0 };
const failure = (code: string) => ({ code, message: 'for the log' });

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
  vi.mocked(ipc.reviews).mockResolvedValue(none);
  vi.mocked(ipc.saveDashboard).mockResolvedValue();
});

const open = async () => {
  render(<App />);
  await screen.findByRole('button', { name: 'Edit layout' });
};
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const headings = () => screen.getAllByRole('heading', { level: 2 }).map(h => h.textContent);
const saved = () => vi.mocked(ipc.saveDashboard).mock.lastCall?.[0];

test('looking at a new dashboard saves nothing', async () => {
  await open();
  expect(headings()).toEqual(['Rhythm', 'Due by note', 'Recently edited']);
  expect(screen.getByRole('listbox', { name: 'Notes' })).toBeInTheDocument();
  await act(() => new Promise(done => setTimeout(done, 600)));
  expect(ipc.saveDashboard).not.toHaveBeenCalled();
});

test('the background stars rest while another window is in use', async () => {
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  await open();
  const dust = document.querySelector('.dust');
  expect(dust).not.toHaveAttribute('data-away');
  focus.mockReturnValue(false);
  // On a slow computer it may not listen yet.
  await waitFor(() => {
    fireEvent.blur(window);
    expect(dust).toHaveAttribute('data-away');
  });
  focus.mockReturnValue(true);
  fireEvent.focus(window);
  expect(dust).not.toHaveAttribute('data-away');
  focus.mockRestore();
});

test('a list is added, filled in and saved', async () => {
  await open();
  fireEvent.click(button('Add block'));
  fireEvent.click(button(/^To-do list/));
  const first = screen.getByRole('textbox', { name: 'Task' });
  expect(first).toHaveFocus();
  fireEvent.change(first, { target: { value: 'Read\nchapter 4' } });
  fireEvent.keyDown(first, { key: 'Enter' });
  const tasks = screen.getAllByRole('textbox', { name: 'Task' });
  expect(tasks).toHaveLength(2);
  expect(tasks[1]).toHaveFocus();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Read chapter 4' }));
  await waitFor(() =>
    expect(saved()?.at(-1)).toMatchObject({
      type: 'todo',
      title: 'To do',
      tasks: [
        { text: 'Read chapter 4', done: true },
        { text: '', done: false },
      ],
    }),
  );
  fireEvent.keyDown(tasks[1] as HTMLElement, { key: 'Backspace' });
  fireEvent.click(button('Clear 1 done'));
  await waitFor(() => expect(saved()?.at(-1)).toMatchObject({ tasks: [] }));
});

test('tasks move with Alt and an arrow, and the cursor goes along', async () => {
  const task = (id: string) => ({ id, text: id, done: false });
  const list = (id: string, ...ids: string[]) =>
    ({ id, size: 'small', type: 'todo', title: id, tasks: ids.map(task) }) as ipc.Block;
  vi.mocked(ipc.dashboard).mockResolvedValue([list('l1', 'one', 'two', 'three'), list('l2', 'four')]);
  await open();
  const fields = () => screen.getAllByRole<HTMLTextAreaElement>('textbox', { name: 'Task' });
  await waitFor(() => expect(fields()).toHaveLength(4));
  const two = fields()[1] as HTMLTextAreaElement;
  two.focus();
  two.setSelectionRange(1, 1);
  fireEvent.keyDown(two, { key: 'ArrowUp', altKey: true });
  expect(fields().map(field => field.value)).toEqual(['two', 'one', 'three', 'four']);
  expect(fields()[0]).toHaveFocus();
  expect(fields()[0]?.selectionStart).toBe(1);
  expect(screen.getByText('Moved to 1 of 3')).toBeInTheDocument();
  // There is nothing above it.
  fireEvent.keyDown(fields()[0] as HTMLElement, { key: 'ArrowUp', altKey: true });
  expect(fields().map(field => field.value)).toEqual(['two', 'one', 'three', 'four']);
});

test('blocks that can appear once are only offered while they are missing, and removing can be undone', async () => {
  await open();
  fireEvent.click(button('Edit layout'));
  fireEvent.click(button('Remove Rhythm'));
  expect(screen.getByText(/Rhythm removed/)).toBeInTheDocument();
  fireEvent.click(button('Add block'));
  const menu = within(screen.getByRole('group', { name: 'Add a block' }));
  expect(menu.getAllByRole('button').map(b => b.querySelector('strong')?.textContent)).toEqual([
    'To-do list',
    'Sticky note',
    'Countdown',
    'Rhythm',
  ]);
  fireEvent.click(button('Undo'));
  expect(headings()).toContain('Rhythm');
});

test('the keyboard arranges blocks', async () => {
  await open();
  fireEvent.click(button('Edit layout'));
  const block = screen.getByLabelText(/^Recently edited\. Arrow keys/);
  fireEvent.keyDown(block, { key: 'ArrowLeft' });
  await waitFor(() => expect(saved()?.map(b => b.type)).toEqual(['constellation', 'rhythm', 'recent', 'due']));
  fireEvent.keyDown(block, { key: 'Escape' });
  expect(button('Edit layout')).toBeInTheDocument();
});

test('the sides of a block change its size, and S, M and L bring the usual ones back', async () => {
  await open();
  fireEvent.click(button('Edit layout'));
  const sky = screen.getByLabelText(/^Constellation\. Arrow keys/);
  const height = within(sky).getByRole('separator', { name: 'Height' });
  const width = within(sky).getByRole('separator', { name: 'Width' });
  expect(sky.style.getPropertyValue('--tall')).toBe('320px');
  expect(sky.style.getPropertyValue('--span')).toBe('12');
  fireEvent.keyDown(height, { key: 'ArrowDown' });
  fireEvent.keyDown(width, { key: 'ArrowLeft' });
  await waitFor(() => expect(saved()?.[0]).toMatchObject({ size: 'large', width: 11, height: 340 }));
  expect(sky.style.getPropertyValue('--tall')).toBe('340px');
  // Moving the block with the arrow keys is for the block itself.
  expect(saved()?.map(b => b.type)).toEqual(['constellation', 'rhythm', 'due', 'recent']);
  fireEvent.click(within(sky).getByRole('button', { name: 'Medium' }));
  await waitFor(() => expect(saved()?.[0]).toEqual({ id: expect.any(String), size: 'medium', type: 'constellation' }));
  // Lists are as tall as what is in them.
  const list = screen.getByLabelText(/^Recently edited\. Arrow keys/);
  expect(within(list).queryByRole('separator', { name: 'Height' })).not.toBeInTheDocument();
});

test('a dashboard that can’t be read is never replaced', async () => {
  vi.mocked(ipc.dashboard).mockRejectedValueOnce(failure('database'));
  render(<App />);
  expect(await screen.findByText(/Your dashboard couldn’t be read/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Add block' })).not.toBeInTheDocument();
  expect(ipc.saveDashboard).not.toHaveBeenCalled();
  vi.mocked(ipc.dashboard).mockResolvedValue([]);
  fireEvent.click(button('Try again'));
  expect(await screen.findByText(/Your dashboard is empty/)).toBeInTheDocument();
});

test('closing saves the last change, and asks if that fails', async () => {
  let close = () => {};
  vi.mocked(ipc.onClosing).mockImplementation(callback => {
    close = callback;
    return () => {};
  });
  await open();
  fireEvent.click(button('Add block'));
  fireEvent.click(button(/^Sticky note/));
  vi.mocked(ipc.saveDashboard).mockRejectedValue(failure('disk_full'));
  await act(async () => close());
  expect(await screen.findByText(/The last changes to your dashboard aren’t saved/)).toBeInTheDocument();
  expect(ipc.closeWindow).not.toHaveBeenCalled();
  fireEvent.click(button('Keep open'));
  vi.mocked(ipc.saveDashboard).mockResolvedValue();
  await act(async () => close());
  await waitFor(() => expect(ipc.closeWindow).toHaveBeenCalled());
  expect(saved()?.at(-1)).toMatchObject({ type: 'text' });
});

test('shows where cards come from and how the last weeks went', async () => {
  const card = (note: string, key: string): ipc.DueCard => ({
    key,
    id: key,
    note,
    question: 'Q',
    answer: 'A',
    days: [0, 1, 3, 8],
  });
  vi.mocked(ipc.reviews).mockResolvedValue({
    ...none,
    due: [card('Inbox/Ideas.md', 'a'), card('Inbox/Exam.md', 'b'), card('Inbox/Exam.md', 'c')],
    history: [...Array(82).fill(0), 5, 9],
    streak: 2,
  });
  await open();
  expect(await screen.findByText('2-day streak')).toBeInTheDocument();
  expect(screen.getByTitle('Yesterday: 5 cards')).toHaveAttribute('data-level', '2');
  expect(screen.getByTitle('Today: 9 cards')).toHaveAttribute('data-level', '3');
  const due = screen.getByRole('heading', { name: 'Due by note' }).closest('section');
  expect(
    within(due as HTMLElement)
      .getAllByRole('button')
      .map(b => b.textContent),
  ).toEqual(['Exam2', 'Ideas1']);
});

test('days are counted on the calendar', () => {
  const now = new Date(2026, 11, 19, 23, 59);
  expect(daysUntil('2026-12-19', now)).toBe(0);
  expect(daysUntil('2026-12-20', now)).toBe(1);
  expect(daysUntil('2026-12-01', now)).toBe(-18);
  // Across the change to summer time.
  expect(daysUntil('2027-04-01', now)).toBe(103);
  expect(daysUntil('', now)).toBeNull();
});
