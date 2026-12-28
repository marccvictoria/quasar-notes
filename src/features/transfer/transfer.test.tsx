import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import * as ipc from '../../ipc';
import type { Vault } from '../vault/model';
import type { VaultStore } from '../vault/useVault';
import { Transfer } from './Transfer';
import { useTransfers } from './useTransfers';

vi.mock('../../ipc', async original => {
  const real = await original<typeof ipc>();
  const none = Object.fromEntries(Object.keys(real).map(name => [name, vi.fn()]));
  return { ...none, codeOf: real.codeOf, roomOf: real.roomOf };
});

const found: ipc.ImportView = {
  name: 'Uni',
  from: '/home/ana/Downloads/Uni.zip',
  loose: false,
  notes: 3,
  folders: 2,
  cards: 4,
  withBlocks: 1,
  pdfs: 1,
  recordings: 0,
  images: 0,
  left: [{ name: 'setup.exe', reason: 'unsupported' }],
  leftCount: 1,
};
const size: ipc.ExportSize = {
  notes: 13,
  notesSize: 40_000,
  files: 2,
  filesSize: 7_000_000,
  reviews: 1284,
  historySize: 300_000,
};
const failure = (code: string, room: ipc.CommandError['room'] = null) => ({ code, message: 'for the log', room });
const button = (name: string | RegExp) => screen.getByRole('button', { name });

const importNotes = vi.fn<VaultStore['importNotes']>();
const exportVault = vi.fn<VaultStore['exportVault']>();
const restoreBackup = vi.fn<VaultStore['restoreBackup']>();
const onBack = vi.fn();
const onClose = vi.fn();
const flush = vi.fn(() => Promise.resolve());
let report: (progress: ipc.TransferProgress) => void;

function Screen() {
  const transfers = useTransfers(() => {}, onBack);
  return (
    <>
      <button type="button" onClick={() => transfers.startImport('files')}>
        start import
      </button>
      <button type="button" onClick={transfers.startExport}>
        start export
      </button>
      <button type="button" onClick={transfers.startRestore}>
        start restore
      </button>
      <Transfer
        transfers={transfers}
        vault={{ folders: ['Atomic', 'Inbox', 'Maths'] } as unknown as Vault}
        store={{ importNotes, exportVault, restoreBackup } as unknown as VaultStore}
        home="/home/ana"
        hidden={['Atomic', 'Attachments']}
        flush={flush}
        reload={() => Promise.resolve()}
        onBack={onBack}
        onClose={onClose}
      />
    </>
  );
}
const begin = (what: string) => {
  render(<Screen />);
  // The dialog hides the rest from assistive technology.
  fireEvent.click(screen.getByText(`start ${what}`));
};

beforeEach(() => {
  vi.resetAllMocks();
  flush.mockResolvedValue();
  const listeners = new Set<typeof report>();
  report = progress => {
    for (const listener of listeners) listener(progress);
  };
  vi.mocked(ipc.onTransferProgress).mockImplementation(listener => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  });
  vi.mocked(ipc.chooseImport).mockResolvedValue(found);
  vi.mocked(ipc.importClashes).mockResolvedValue([]);
  vi.mocked(ipc.exportSize).mockResolvedValue(size);
  vi.mocked(ipc.stopTransfer).mockResolvedValue();
  vi.mocked(ipc.forgetImport).mockResolvedValue();
});

describe('import', () => {
  test('says what there is and puts it in a new folder', async () => {
    begin('import');
    const heading = await screen.findByRole('heading', { name: 'Import “Uni”?' });
    // The focus follows a moment after the heading.
    await waitFor(() => expect(heading).toHaveFocus());
    expect(screen.getByText('~/Downloads/Uni.zip')).toBeInTheDocument();
    expect(screen.getByText('in 2 folders, with 4 flashcards')).toBeInTheDocument();
    expect(screen.getByText(/1 note has interactive blocks/)).toBeInTheDocument();
    fireEvent.click(button('1 file won’t be imported'));
    expect(screen.getByText('setup.exe')).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Atomic' })).not.toBeInTheDocument();
    fireEvent.click(button('Import 3 notes'));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(importNotes).toHaveBeenCalledWith(null, 'both', true);
  });

  test('asks about taken names, and counts what is skipped', async () => {
    vi.mocked(ipc.importClashes).mockResolvedValue(['Maths/Limits.md', 'Maths/Sums.md']);
    begin('import');
    fireEvent.change(await screen.findByRole('combobox'), { target: { value: 'Maths' } });
    expect(await screen.findByText('Limits and Sums')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'Skip' }));
    fireEvent.click(button('Import 1 note'));
    await waitFor(() => expect(importNotes).toHaveBeenCalledWith('Maths', 'skip', true));
  });

  test('an answer for a folder that is no longer chosen is ignored', async () => {
    const answers: ((paths: string[]) => void)[] = [];
    vi.mocked(ipc.importClashes).mockImplementation(() => new Promise(done => answers.push(done)));
    begin('import');
    const folder = await screen.findByRole('combobox');
    fireEvent.change(folder, { target: { value: 'Maths' } });
    expect(button(/^Import 3/)).toBeDisabled();
    fireEvent.change(folder, { target: { value: 'Inbox' } });
    await act(async () => answers[1]?.([]));
    await act(async () => answers[0]?.(['Maths/Limits.md']));
    expect(screen.queryByText(/already in/)).not.toBeInTheDocument();
    expect(button(/^Import 3/)).toBeEnabled();
  });

  test('stopping goes back to what was chosen', async () => {
    let fail = (_: unknown) => {};
    importNotes.mockReturnValue(new Promise((_, no) => (fail = no)));
    begin('import');
    fireEvent.change(await screen.findByRole('combobox'), { target: { value: 'Maths' } });
    await waitFor(() => expect(button(/^Import 3/)).toBeEnabled());
    fireEvent.click(button(/^Import 3/));
    act(() => report({ done: 1, total: 4 }));
    expect(screen.getByText('1 of 4 files')).toBeInTheDocument();
    fireEvent.click(button('Stop'));
    expect(ipc.stopTransfer).toHaveBeenCalled();
    await act(async () => fail(failure('stopped')));
    expect(screen.getByRole('combobox')).toHaveValue('Maths');
    fireEvent.click(button('Cancel'));
    expect(ipc.forgetImport).toHaveBeenCalled();
    expect(onBack).toHaveBeenCalled();
  });

  test('shows that it is looking, and can be cancelled', async () => {
    let fail = (_: unknown) => {};
    vi.mocked(ipc.chooseImport).mockReturnValue(new Promise((_, no) => (fail = no)));
    begin('import');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    act(() => report({ done: 0, total: 0 }));
    expect(screen.getByRole('dialog', { name: 'Looking through your files' })).toBeInTheDocument();
    fireEvent.click(button('Cancel'));
    expect(onBack).not.toHaveBeenCalled();
    await act(async () => fail(failure('stopped')));
    expect(onBack).toHaveBeenCalled();
  });

  test('says why when it can’t', async () => {
    vi.mocked(ipc.chooseImport).mockRejectedValue(failure('locked_archive'));
    begin('import');
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('That zip needs a password');
  });

  test('a full disk says how much room there is', async () => {
    importNotes.mockRejectedValue(failure('no_room', { needed: 1_400_000_000, free: 640_000_000 }));
    begin('import');
    fireEvent.click(await screen.findByRole('button', { name: 'Import 3 notes' }));
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('It needs 1.4 GB, and the disk has 640 MB free.');
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('export', () => {
  test('counts what is chosen and says where the copy is', async () => {
    exportVault.mockImplementation(async () => {
      report({ done: 2_000_000, total: 7_040_000 });
      return { name: 'Notes 2026-12-20.zip', folder: '/home/ana/Documents', size: 6_900_000, skipped: ['Broken.md'] };
    });
    begin('export');
    expect(await screen.findByText('About 7 MB')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch', { name: /Library files/ }));
    expect(screen.getByText('About 340 KB')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch', { name: /Review history/ }));
    expect(screen.getByText(/start from the beginning/)).toBeInTheDocument();
    fireEvent.click(button('Choose where to save…'));
    const ready = await screen.findByRole('heading', { name: 'Your copy is ready' });
    await waitFor(() => expect(ready).toHaveFocus());
    expect(flush).toHaveBeenCalled();
    expect(exportVault).toHaveBeenCalledWith(false, false);
    expect(screen.getByRole('dialog')).toHaveTextContent('Notes 2026-12-20.zip is in ~/Documents. It’s 7 MB.');
    expect(screen.getByRole('alert')).toHaveTextContent('1 file couldn’t be read and isn’t in it: Broken.md');
  });

  test('a new vault has nothing to choose', async () => {
    vi.mocked(ipc.exportSize).mockResolvedValue({ ...size, files: 0, filesSize: 0, reviews: 0, historySize: 0 });
    begin('export');
    expect(await screen.findByText('About 40 KB')).toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    expect(screen.queryByText(/bring back/)).not.toBeInTheDocument();
  });

  test('changing your mind about the place keeps the dialog', async () => {
    exportVault.mockResolvedValue(null);
    begin('export');
    await screen.findByText('About 7 MB');
    fireEvent.click(button('Choose where to save…'));
    await waitFor(() => expect(button('Choose where to save…')).toBeEnabled());
    expect(screen.getByRole('heading', { name: 'Export a copy' })).toBeInTheDocument();
  });
});

describe('restore', () => {
  const snapshots = [
    { name: 'new', at: Date.now(), reviews: 1280, beforeUpdate: false },
    { name: 'old', at: 0, reviews: 1300, beforeUpdate: true },
  ];

  test('says what is lost and goes back to the one picked', async () => {
    vi.mocked(ipc.backups).mockResolvedValue({ reviews: 1284, snapshots });
    begin('restore');
    expect(await screen.findByText('4 reviews')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: /Before an update/ }));
    expect(screen.getByText('16 reviews')).toBeInTheDocument();
    fireEvent.click(button('Restore'));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(restoreBackup).toHaveBeenCalledWith(snapshots[1], expect.any(Function));
  });

  test('without readable backups there is nothing to press', async () => {
    vi.mocked(ipc.backups).mockResolvedValue({ reviews: 3, snapshots: [] });
    begin('restore');
    expect(await screen.findByText('There are no backups that can be read.')).toBeInTheDocument();
    expect(button('Restore')).toBeDisabled();
  });
});
