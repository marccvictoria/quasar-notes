import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import * as ipc from '../ipc';
import { App } from './App';

vi.mock('../ipc', async original => {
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
const start: ipc.Start = {
  version: '0.1.0',
  preferences,
  recent: [{ path: '/home/ana/Notes', name: 'Notes', available: true }],
  defaultFolder: '/home/ana/Documents',
  home: '/home/ana',
};
const note = (path: string, title: string): ipc.Note => ({ path, title, isTest: false, stage: null, modified: 0 });
const vault: ipc.VaultView = {
  name: 'Notes',
  path: '/home/ana/Notes',
  notes: [note('Inbox/Ideas.md', 'Ideas'), note('Atomic/Claim.md', 'Claim')],
  folders: ['Atomic', 'Inbox'],
  pictures: [],
  order: {},
  trash: 0,
  session: { tabs: [], active: 0, closed: [], split: null, pinned: [], groups: [] },
  backup: null,
};
const failure = (code: string) => ({ code, message: 'for the log' });
const button = (name: string | RegExp) => screen.getByRole('button', { name });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(ipc.start).mockResolvedValue(start);
  vi.mocked(ipc.about).mockReturnValue(new Promise(() => {}));
  vi.mocked(ipc.openVault).mockResolvedValue({ status: 'ready' });
  vi.mocked(ipc.vault).mockResolvedValue(vault);
  vi.mocked(ipc.reviews).mockResolvedValue({ due: [], waiting: 0, reviewed: 0, history: [], known: [], streak: 0 });
  vi.mocked(ipc.dashboard).mockResolvedValue(null);
  vi.mocked(ipc.connections).mockResolvedValue([]);
  vi.mocked(ipc.saveSession).mockResolvedValue();
  vi.mocked(ipc.savePreferences).mockResolvedValue();
  vi.mocked(ipc.onVaultChanged).mockReturnValue(() => {});
  vi.mocked(ipc.onProgress).mockReturnValue(() => {});
  vi.mocked(ipc.readNote).mockResolvedValue({ head: '', body: 'Some text', hash: 'a', backlinks: [] });
});

describe('starting', () => {
  test('explains what to do when native code does not answer', async () => {
    vi.mocked(ipc.start).mockRejectedValue(new Error('no bridge'));
    render(<App />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Close it and open it again');
  });

  test('opens the latest vault by itself', async () => {
    render(<App />);
    expect(await screen.findByRole('button', { name: 'New note' })).toBeInTheDocument();
    expect(ipc.openVault).toHaveBeenCalledWith('/home/ana/Notes', { use: 'ask' });
  });

  test('shows progress while a large vault is read', async () => {
    vi.mocked(ipc.openVault).mockReturnValue(new Promise(() => {}));
    let report: ((progress: ipc.Progress) => void) | undefined;
    vi.mocked(ipc.onProgress).mockImplementation(callback => {
      report = callback;
      return () => {};
    });
    render(<App />);
    expect(await screen.findByText('Looking for notes')).toBeInTheDocument();
    // The text can show a moment before the screen listens.
    await waitFor(() => expect(report).toBeDefined());
    act(() => report?.({ read: 1200, total: 4000 }));
    expect(screen.getByText('1,200 of 4,000 notes')).toBeInTheDocument();
  });

  test('a vault on a missing drive stays listed but can’t be opened', async () => {
    vi.mocked(ipc.start).mockResolvedValue({
      ...start,
      recent: [{ path: '/media/usb/Notes', name: 'Notes', available: false }],
    });
    render(<App />);
    expect(await screen.findByRole('button', { name: /isn’t available/ })).toBeDisabled();
    expect(ipc.openVault).not.toHaveBeenCalled();
  });

  test('a vault can be taken off the list, and the next one doesn’t open by itself', async () => {
    vi.mocked(ipc.start).mockResolvedValue({
      ...start,
      recent: [{ path: '/media/usb/Old', name: 'Old', available: false }, ...start.recent],
    });
    vi.mocked(ipc.forgetVault).mockRejectedValueOnce(failure('disk_full')).mockResolvedValueOnce();
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Old from this list' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    fireEvent.click(button('Remove Old from this list'));
    await waitFor(() => expect(screen.queryByText('Old')).not.toBeInTheDocument());
    expect(ipc.forgetVault).toHaveBeenLastCalledWith('/media/usb/Old');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Open a vault' })).toHaveFocus();
    expect(ipc.openVault).not.toHaveBeenCalled();
  });

  test('a folder without permission can be tried again', async () => {
    vi.mocked(ipc.openVault).mockRejectedValueOnce(failure('no_permission'));
    render(<App />);
    expect(await screen.findByText('Quasar can’t save in this folder')).toBeInTheDocument();
    expect(screen.getByText('~/Notes')).toBeInTheDocument();
    fireEvent.click(button('Try again'));
    expect(await screen.findByRole('button', { name: 'New note' })).toBeInTheDocument();
  });

  test('offers the review history found in the vault', async () => {
    const snapshots = [
      { name: 'new', at: Date.now(), reviews: 1284, beforeUpdate: false },
      { name: 'old', at: 0, reviews: 1, beforeUpdate: false },
    ];
    vi.mocked(ipc.openVault).mockResolvedValueOnce({ status: 'historyFound', snapshots });
    render(<App />);
    expect(await screen.findByText('1,284 reviews')).toBeInTheDocument();
    fireEvent.click(button('Restore'));
    await waitFor(() =>
      expect(ipc.openVault).toHaveBeenLastCalledWith('/home/ana/Notes', { use: 'restore', snapshot: 'new' }),
    );
  });

  test('a damaged history without backups only offers a fresh start', async () => {
    vi.mocked(ipc.openVault).mockResolvedValueOnce({ status: 'historyDamaged', snapshots: [] });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Start over' }));
    expect(screen.queryByRole('button', { name: 'Restore' })).not.toBeInTheDocument();
    await waitFor(() => expect(ipc.openVault).toHaveBeenLastCalledWith('/home/ana/Notes', { use: 'fresh' }));
  });

  test('a new vault can’t take the name of an existing folder', async () => {
    vi.mocked(ipc.start).mockResolvedValue({ ...start, recent: [] });
    vi.mocked(ipc.createVault).mockRejectedValue(failure('already_exists'));
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: /Create a vault/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Create vault' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('There’s already something called “Notes” there.');
    expect(ipc.createVault).toHaveBeenCalledWith('/home/ana/Documents', 'Notes');
  });
});

describe('with a vault open', () => {
  const open = async () => {
    render(<App />);
    return within(await screen.findByRole('navigation', { name: 'Vault' }));
  };

  test('hides the Atomic folder until it is turned on', async () => {
    const sidebar = await open();
    expect(sidebar.queryByRole('button', { name: 'Atomic' })).not.toBeInTheDocument();
    fireEvent.click(sidebar.getByRole('button', { name: 'Settings' }));
    const settings = within(await screen.findByRole('dialog', { name: 'Settings' }));
    fireEvent.click(settings.getByRole('button', { name: 'Notes' }));
    fireEvent.click(settings.getByRole('switch', { name: /Atomic/ }));
    expect(sidebar.getByRole('button', { name: 'Atomic' })).toBeInTheDocument();
    await waitFor(() => expect(ipc.savePreferences).toHaveBeenCalledWith({ ...preferences, atomic: true }));
  });

  test('shows the pictures in Attachments once it is turned on, and opens them', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:picture');
    URL.revokeObjectURL = vi.fn();
    vi.mocked(ipc.picture).mockResolvedValue(new ArrayBuffer(4));
    const pictures = ['Attachments/rings.png', 'Attachments/Old/map.gif'];
    const folders = ['Attachments', 'Attachments/Old', ...vault.folders];
    vi.mocked(ipc.vault).mockResolvedValue({ ...vault, folders, pictures });
    const sidebar = await open();
    expect(sidebar.queryByRole('button', { name: 'Attachments' })).not.toBeInTheDocument();
    expect(sidebar.queryByRole('button', { name: 'rings.png' })).not.toBeInTheDocument();
    fireEvent.click(sidebar.getByRole('button', { name: 'Settings' }));
    const settings = within(await screen.findByRole('dialog', { name: 'Settings' }));
    fireEvent.click(settings.getByRole('button', { name: 'Notes' }));
    fireEvent.click(settings.getByRole('switch', { name: /Attachments/ }));
    await waitFor(() => expect(ipc.savePreferences).toHaveBeenCalledWith({ ...preferences, attachments: true }));
    expect(ipc.createFolder).not.toHaveBeenCalled();
    fireEvent.click(settings.getByRole('button', { name: 'Close settings' }));
    expect(sidebar.getByRole('button', { name: 'map.gif' })).toBeInTheDocument();
    fireEvent.click(sidebar.getByRole('button', { name: 'Actions for Attachments' }));
    expect(screen.queryByRole('menuitem', { name: /^Move to Trash/ })).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    fireEvent.click(sidebar.getByRole('button', { name: 'rings.png' }));
    expect(await screen.findByRole('img', { name: 'rings.png' })).toHaveAttribute('src', 'blob:picture');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.keyDown(sidebar.getByRole('button', { name: 'rings.png' }), { key: 'Delete' });
    await waitFor(() => expect(ipc.trash).toHaveBeenCalledWith({ path: 'Attachments/rings.png', isFolder: false }));
  });

  test('says so when settings can’t be saved', async () => {
    vi.mocked(ipc.savePreferences).mockRejectedValue(failure('disk_full'));
    const sidebar = await open();
    fireEvent.click(sidebar.getByRole('button', { name: 'Settings' }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Dark' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Your settings weren’t saved. The disk is full.');
  });

  test('a failed action says why and offers no undo', async () => {
    vi.mocked(ipc.trash).mockRejectedValue(failure('no_permission'));
    const sidebar = await open();
    fireEvent.keyDown(sidebar.getByRole('button', { name: 'Ideas' }), { key: 'Delete' });
    expect(await screen.findByText(/You don’t have permission/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
  });

  test('a note’s stage can be taken away again', async () => {
    const notes = [{ ...note('Inbox/Ideas.md', 'Ideas'), stage: 'daily' }];
    vi.mocked(ipc.vault).mockResolvedValue({ ...vault, notes });
    const sidebar = await open();
    fireEvent.click(sidebar.getByRole('button', { name: 'Actions for Ideas' }));
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Daily', checked: true }));
    expect(await screen.findByText('Stage removed')).toBeInTheDocument();
    expect(ipc.setStage).toHaveBeenCalledWith('Inbox/Ideas.md', null);
  });

  test('sorting by name keeps the user’s order for later', async () => {
    vi.mocked(ipc.vault).mockResolvedValue({ ...vault, order: { '': ['Inbox/', 'Atomic/'] } });
    const sidebar = await open();
    fireEvent.click(sidebar.getByRole('button', { name: 'Sort' }));
    expect(screen.getByRole('menuitemcheckbox', { name: 'Custom order', checked: true })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Sort by name', checked: false }));
    expect(await screen.findByText('Sorted by name')).toBeInTheDocument();
    expect(vi.mocked(ipc.setOrder).mock.calls).toEqual([
      ['', []],
      ['/', ['Inbox/', 'Atomic/']],
    ]);
  });

  test('shortcuts make a note and move the open one', async () => {
    vi.mocked(ipc.createNote).mockResolvedValue('Untitled.md');
    const sidebar = await open();
    const press = (key: string, more = {}) => fireEvent.keyDown(document.body, { key, ctrlKey: true, ...more });
    press('n', { repeat: true });
    expect(ipc.createNote).not.toHaveBeenCalled();
    fireEvent.click(sidebar.getByRole('button', { name: 'Ideas' }));
    press('M', { shiftKey: true });
    expect(await screen.findByRole('dialog', { name: 'Move “Ideas”' })).toBeInTheDocument();
    // A dialog keeps the keys to itself.
    press('n');
    expect(ipc.createNote).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Move “Ideas”' }), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    press('n');
    await waitFor(() => expect(ipc.createNote).toHaveBeenCalledWith('Atomic', 'Untitled'));
  });

  test('a new note in the hidden Atomic folder is named in its title', async () => {
    const sidebar = await open();
    vi.mocked(ipc.createNote).mockImplementation(async () => {
      vi.mocked(ipc.vault).mockResolvedValue({
        ...vault,
        notes: [...vault.notes, note('Atomic/Untitled.md', 'Untitled')],
      });
      return 'Atomic/Untitled.md';
    });
    fireEvent.keyDown(document.body, { key: 'n', ctrlKey: true });
    const title = await screen.findByRole('textbox', { name: 'Title' });
    expect(title).toHaveFocus();
    expect(sidebar.queryByRole('textbox', { name: 'Name' })).not.toBeInTheDocument();
  });

  test('a link to a note that isn’t there yet creates it in Atomic', async () => {
    const sidebar = await open();
    vi.mocked(ipc.readNote).mockImplementation(async path => ({
      head: '',
      body: path === 'Inbox/Ideas.md' ? 'See [[Is it so?#Part]] and [[Is it so?|this]].\n' : '',
      hash: 'a',
      backlinks: [],
    }));
    vi.mocked(ipc.saveNote).mockResolvedValue('b');
    vi.mocked(ipc.followLink).mockResolvedValue(null);
    vi.mocked(ipc.followLibraryLink).mockResolvedValue(null);
    vi.mocked(ipc.nameForLink).mockResolvedValue('Is it so');
    vi.mocked(ipc.createNote).mockImplementation(async () => {
      const notes = [...vault.notes, note('Atomic/Is it so.md', 'Is it so?')];
      vi.mocked(ipc.vault).mockResolvedValue({ ...vault, notes });
      return 'Atomic/Is it so.md';
    });
    fireEvent.click(sidebar.getByRole('button', { name: 'Ideas' }));
    const text = await screen.findByRole('textbox', { name: 'Note text' });
    fireEvent.keyDown(text, { key: 'Enter', ctrlKey: true });
    expect(ipc.createNote).not.toHaveBeenCalled();
    const { TextSelection } = await import('@tiptap/pm/state');
    const view = (text as unknown as { editor: import('@tiptap/core').Editor }).editor.view;
    act(() => view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 7))));
    fireEvent.keyDown(text, { key: 'Enter', ctrlKey: true });
    expect(await screen.findByText('“Is it so?” created in Atomic')).toBeInTheDocument();
    expect(vi.mocked(ipc.createNote).mock.calls).toEqual([['Atomic', 'Is it so?']]);
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Is it so?'));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Note text' })).toHaveFocus());
    // A file can't have a question mark in its name, so the links have to say what it is called.
    await waitFor(() =>
      expect(vi.mocked(ipc.saveNote).mock.lastCall?.[1]).toBe(
        'See [[Is it so#Part|Is it so?#Part]] and [[Is it so|this]].\n',
      ),
    );
  });

  test('the keyboard goes along with Back, Forward and other tabs', async () => {
    vi.mocked(ipc.vault).mockResolvedValue({ ...vault, notes: [...vault.notes, note('Inbox/Limits.md', 'Limits')] });
    const sidebar = await open();
    vi.mocked(ipc.readNote).mockImplementation(async path => ({ head: '', body: path, hash: 'a', backlinks: [] }));
    for (const name of ['Ideas', 'Limits']) fireEvent.click(sidebar.getByRole('button', { name }));
    const writingIn = (name: string) =>
      waitFor(() => {
        expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue(name);
        expect(screen.getByRole('textbox', { name: 'Note text' })).toHaveFocus();
      });
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Limits'));
    const press = (key: string, more: object) =>
      fireEvent.keyDown(document.activeElement ?? document.body, { key, ...more });
    press('[', { ctrlKey: true });
    await writingIn('Ideas');
    press(']', { ctrlKey: true });
    await writingIn('Limits');
    // There is nothing further on, and the keyboard stays.
    press(']', { ctrlKey: true });
    await writingIn('Limits');
    press('t', { ctrlKey: true });
    press('w', { ctrlKey: true });
    await writingIn('Limits');
  });

  test('a tab’s menu splits, closes and deletes', async () => {
    vi.mocked(ipc.trash).mockResolvedValue({ id: '1', notes: 1 } as ipc.TrashItem);
    vi.mocked(ipc.restore).mockResolvedValue({ path: 'Inbox/Ideas.md', isFolder: false });
    const sidebar = await open();
    fireEvent.contextMenu(screen.getByRole('tab', { name: 'Dashboard' }));
    expect(screen.queryByRole('menuitem', { name: /^Delete note/ })).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('menu', { name: 'Actions for Dashboard' }), { key: 'Escape' });
    fireEvent.click(sidebar.getByRole('button', { name: 'Ideas' }), { ctrlKey: false });
    fireEvent.contextMenu(await screen.findByRole('tab', { name: 'Ideas' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open in split view' }));
    expect(screen.getAllByRole('tab', { name: 'Ideas' })).toHaveLength(2);
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    fireEvent.contextMenu(screen.getAllByRole('tab', { name: 'Ideas' })[1] as HTMLElement);
    fireEvent.click(screen.getByRole('menuitem', { name: /^Delete note/ }));
    expect(await screen.findByText('“Ideas” moved to Trash')).toBeInTheDocument();
    expect(vi.mocked(ipc.trash).mock.calls).toEqual([[{ path: 'Inbox/Ideas.md', isFolder: false }]]);
    await waitFor(() => expect(screen.queryByRole('tab', { name: 'Ideas' })).not.toBeInTheDocument());
    fireEvent.click(button('Undo'));
    expect(await screen.findByRole('tab', { name: 'Ideas' })).toHaveAttribute('aria-selected', 'true');
    expect(ipc.restore).toHaveBeenCalledWith('1');
  });

  test('pinned tabs stay when others are closed, and Undo brings those back', async () => {
    const sidebar = await open();
    const menuOf = async (name: string | RegExp, item: string) => {
      fireEvent.contextMenu(screen.getByRole('tab', { name }));
      fireEvent.click(screen.getByRole('menuitem', { name: item }));
      await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    };
    await menuOf('Dashboard', 'Pin tab');
    const pinned = screen.getByRole('tab', { name: 'Dashboard, pinned' });
    fireEvent.keyDown(document.body, { key: 'w', ctrlKey: true });
    expect(await screen.findByText(/Pinned tabs stay open/)).toBeInTheDocument();
    // The note gets a tab of its own.
    fireEvent.click(sidebar.getByRole('button', { name: 'Ideas' }));
    expect(await screen.findByRole('tab', { name: 'Ideas' })).toHaveAttribute('aria-selected', 'true');
    expect(pinned).toBeInTheDocument();
    await menuOf('Dashboard, pinned', 'Close other tabs');
    expect(screen.queryByRole('tab', { name: 'Ideas' })).not.toBeInTheDocument();
    fireEvent.click(button('Undo'));
    expect(await screen.findByRole('tab', { name: 'Ideas' })).toBeInTheDocument();
  });

  test('tabs are grouped, named, folded and closed together', async () => {
    const sidebar = await open();
    fireEvent.click(button('New tab'));
    fireEvent.click(sidebar.getByRole('button', { name: 'Ideas' }));
    const ideas = await screen.findByRole('tab', { name: 'Ideas' });
    fireEvent.pointerDown(screen.getByRole('tab', { name: 'Dashboard' }), { ctrlKey: true });
    fireEvent.contextMenu(ideas);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Group 2 tabs' }));
    const editor = within(await screen.findByRole('dialog', { name: 'Tab group' }));
    fireEvent.change(editor.getByRole('textbox', { name: 'Group name' }), { target: { value: 'Study' } });
    fireEvent.click(editor.getByRole('button', { name: 'Red' }));
    expect(editor.getByRole('button', { name: 'Red' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.keyDown(editor.getByRole('textbox', { name: 'Group name' }), { key: 'Enter' });
    const label = screen.getByRole('button', { name: 'Study, 2 tabs' });
    fireEvent.click(label);
    // The tab in front stays in sight.
    expect(label).toHaveTextContent('Study+1');
    expect(screen.getAllByRole('tab')).toHaveLength(1);
    await waitFor(() =>
      expect(vi.mocked(ipc.saveSession).mock.lastCall?.[0].groups).toEqual([
        { name: 'Study', color: 'red', folded: true, tabs: [0, 1] },
      ]),
    );
    fireEvent.contextMenu(label);
    fireEvent.click(await screen.findByRole('button', { name: 'Close 2 tabs' }));
    expect(await screen.findByText(/Closed “Study”, 2 tabs/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Study/ })).not.toBeInTheDocument();
    fireEvent.click(button('Undo'));
    expect(await screen.findByRole('button', { name: 'Study, 2 tabs' })).toBeInTheDocument();
  });

  test('a shortcut deletes the open note', async () => {
    vi.mocked(ipc.trash).mockResolvedValue({ id: '1', notes: 1 } as ipc.TrashItem);
    const sidebar = await open();
    const press = () => fireEvent.keyDown(document.body, { key: 'D', ctrlKey: true, shiftKey: true });
    press();
    expect(ipc.trash).not.toHaveBeenCalled();
    fireEvent.click(sidebar.getByRole('button', { name: 'Ideas' }));
    await screen.findByRole('tab', { name: 'Ideas' });
    press();
    await waitFor(() => expect(ipc.trash).toHaveBeenCalledWith({ path: 'Inbox/Ideas.md', isFolder: false }));
    await waitFor(() => expect(screen.queryByRole('tab', { name: 'Ideas' })).not.toBeInTheDocument());
  });

  test('the Atomic folder can’t be renamed, moved or deleted from its menu', async () => {
    vi.mocked(ipc.start).mockResolvedValue({ ...start, preferences: { ...preferences, atomic: true } });
    const sidebar = await open();
    fireEvent.click(sidebar.getByRole('button', { name: 'Actions for Atomic' }));
    expect(screen.getByRole('menuitem', { name: 'New note' })).toBeInTheDocument();
    for (const name of [/^Rename/, /^Move to…/, /^Move to Trash/])
      expect(screen.queryByRole('menuitem', { name })).not.toBeInTheDocument();
  });

  test('sets the stage of several notes, by menu and by shortcut', async () => {
    const notes = [{ ...note('Inbox/Ideas.md', 'Ideas'), stage: 'daily' }, note('Inbox/Plan.md', 'Plan')];
    vi.mocked(ipc.vault).mockResolvedValue({ ...vault, notes });
    const sidebar = await open();
    for (const name of ['Ideas', 'Plan']) fireEvent.click(sidebar.getByRole('button', { name }), { ctrlKey: true });
    fireEvent.contextMenu(sidebar.getByRole('button', { name: 'Plan' }));
    // One of them has it, so it isn't checked, and picking it is for the other.
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Daily', checked: false }));
    expect(await screen.findByText('Stage changed to Daily for 1 note')).toBeInTheDocument();
    expect(vi.mocked(ipc.setStage).mock.calls).toEqual([['Inbox/Plan.md', 'daily']]);
    vi.mocked(ipc.setStage).mockClear();
    fireEvent.keyDown(document.body, { key: 'E', ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(await screen.findByRole('menu', { name: 'Set stage' }), { key: '3' });
    expect(await screen.findByText('Stage changed to Permanent for 2 notes')).toBeInTheDocument();
    expect(vi.mocked(ipc.setStage).mock.calls).toEqual([
      ['Inbox/Ideas.md', 'permanent'],
      ['Inbox/Plan.md', 'permanent'],
    ]);
  });

  test('a folder’s forbidden name is refused before anything is sent', async () => {
    const sidebar = await open();
    fireEvent.keyDown(sidebar.getByRole('button', { name: 'Inbox' }), { key: 'F2' });
    const field = sidebar.getByRole('textbox', { name: 'Name' });
    fireEvent.change(field, { target: { value: 'a/b' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(await sidebar.findByRole('alert')).toHaveTextContent('Folder names can’t contain');
    expect(ipc.renameFolder).not.toHaveBeenCalled();
  });

  test('an open note shows its text, and why when it can’t', async () => {
    const sidebar = await open();
    fireEvent.click(sidebar.getByRole('button', { name: 'Ideas' }));
    expect(await screen.findByText('Some text')).toBeInTheDocument();
    vi.mocked(ipc.readNote).mockRejectedValue(failure('not_text'));
    fireEvent.click(button('New tab'));
    fireEvent.click(sidebar.getByRole('button', { name: 'Ideas' }));
    expect(await screen.findByText(/isn’t plain text/)).toBeInTheDocument();
  });

  test('search ignores answers to earlier questions', async () => {
    const answers: ((hits: ipc.Hit[]) => void)[] = [];
    vi.mocked(ipc.search).mockImplementation(() => new Promise(done => answers.push(done)));
    const sidebar = await open();
    fireEvent.click(sidebar.getByRole('button', { name: /^Search/ }));
    const field = await screen.findByRole('combobox', { name: 'Search notes' });
    fireEvent.change(field, { target: { value: 'a' } });
    fireEvent.change(field, { target: { value: 'ab' } });
    await act(async () => {
      answers[1]?.([{ path: 'New.md', title: 'New', excerpt: '' }]);
      answers[0]?.([{ path: 'Old.md', title: 'Old', excerpt: '' }]);
    });
    const panel = within(screen.getByRole('dialog', { name: 'Search notes' }));
    expect(panel.getByRole('option', { name: 'New' })).toBeInTheDocument();
    expect(panel.queryByRole('option', { name: 'Old' })).not.toBeInTheDocument();
  });

  test('the trash explains itself when empty and when it can’t be read', async () => {
    vi.mocked(ipc.trashed).mockResolvedValue([]);
    const sidebar = await open();
    fireEvent.click(sidebar.getByRole('button', { name: 'Trash' }));
    expect(await screen.findByText(/The trash is empty/)).toBeInTheDocument();
    vi.mocked(ipc.trashed).mockRejectedValue(failure('no_permission'));
    fireEvent.click(button('New tab'));
    fireEvent.click(sidebar.getByRole('button', { name: 'Trash' }));
    expect(await screen.findByText(/You don’t have permission/)).toBeInTheDocument();
  });
});
