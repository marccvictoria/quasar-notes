import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ipc from '../../ipc';
import { About } from './About';
import releases from './releases.json';
import { useUpdates } from './useUpdates';

vi.mock('../../ipc', async original => {
  const real = await original<typeof ipc>();
  const none = Object.fromEntries(Object.keys(real).map(name => [name, vi.fn()]));
  return { ...none, codeOf: real.codeOf };
});

const HOUR = 60 * 60 * 1000;
const newer: ipc.ReleaseNotes = {
  version: '9.1.0',
  date: '2027-03-04',
  added: ['Notes can sing.', '<b>Not bold</b>'],
  fixed: ['They sang out of tune.'],
};
const facts: ipc.About = {
  version: '9.0.0',
  way: 'appImage',
  system: 'Example Linux 5',
  engine: 'WebKitGTK 2.50.4',
  lastCheck: null,
};
const install = vi.fn();
let report: (progress: ipc.UpdateProgress) => void = () => {};

function Page({ daily }: { daily: boolean }) {
  const updates = useUpdates(daily);
  return (
    <About
      updates={updates}
      daily={daily}
      onDaily={() => {}}
      onInstall={() => {
        install();
        updates.install();
      }}
    />
  );
}
const show = async (known: Partial<ipc.About> = {}, daily = false) => {
  vi.mocked(ipc.about).mockResolvedValue({ ...facts, ...known });
  render(<Page daily={daily} />);
  await screen.findByText('Version 9.0.0');
};
const button = (name: string) => screen.getByRole('button', { name });

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(ipc.onUpdateProgress).mockImplementation(callback => {
    report = callback;
    return () => {};
  });
  vi.mocked(ipc.openLink).mockResolvedValue();
  vi.mocked(ipc.stopUpdate).mockResolvedValue();
});
afterEach(() => vi.useRealTimers());

test('goes online only when asked to', async () => {
  vi.mocked(ipc.checkForUpdate).mockResolvedValue({ at: Date.now(), found: null });
  await show();
  expect(screen.getByRole('status')).toHaveTextContent('Not checked yet.');
  expect(ipc.checkForUpdate).not.toHaveBeenCalled();
  fireEvent.click(button('Check for updates'));
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Quasar is up to date'));
  expect(screen.getByRole('status')).toHaveTextContent('Checked just now.');
});

test.each([
  ['no_connection', 'Check your internet connection'],
  ['no_release', 'GitHub answered'],
])('a check that fails with %s says why', async (code, words) => {
  vi.mocked(ipc.checkForUpdate).mockRejectedValue({ code });
  await show();
  fireEvent.click(button('Check for updates'));
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(words));
});

test('the daily check waits for a day, says nothing when it fails, and tries again', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.mocked(ipc.checkForUpdate).mockRejectedValue({ code: 'no_connection' });
  await show({ lastCheck: { at: Date.now() - 23.5 * HOUR, found: null } }, true);
  expect(ipc.checkForUpdate).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(HOUR));
  expect(ipc.checkForUpdate).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('status')).toHaveTextContent('Quasar is up to date');
  await act(() => vi.advanceTimersByTimeAsync(HOUR));
  expect(ipc.checkForUpdate).toHaveBeenCalledTimes(2);
});

test('downloads an update, shows how far it is, and starts it', async () => {
  let arrive = () => {};
  vi.mocked(ipc.downloadUpdate).mockReturnValue(
    new Promise(done => {
      arrive = done;
    }),
  );
  vi.mocked(ipc.installUpdate).mockRejectedValue({ code: 'not_installed' });
  await show({ lastCheck: { at: 0, found: newer } });
  expect(screen.getByText('Notes can sing.')).toBeInTheDocument();
  expect(screen.getByText('<b>Not bold</b>')).toBeInTheDocument();
  expect(screen.getByText('4 March 2027')).toBeInTheDocument();
  fireEvent.click(button('Update'));
  act(() => report({ done: 30, total: 120 }));
  expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25');
  await act(async () => arrive());
  expect(screen.getByRole('status')).toHaveTextContent('Quasar 9.1.0 is ready');
  expect(ipc.installUpdate).not.toHaveBeenCalled();
  fireEvent.click(button('Restart Quasar'));
  expect(install).toHaveBeenCalled();
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Couldn’t install Quasar 9.1.0'));
  expect(button('Open download page')).toBeInTheDocument();
});

test.each([
  ['stopped', 'Quasar 9.1.0 is available'],
  ['no_connection', 'The download didn’t finish'],
  ['bad_update', 'thrown away'],
])('a download that ends with %s', async (code, text) => {
  vi.mocked(ipc.downloadUpdate).mockRejectedValue({ code });
  await show({ lastCheck: { at: 0, found: newer } });
  fireEvent.click(button('Update'));
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(text));
});

test('a package is not replaced, only its page opened', async () => {
  await show({ way: 'package', lastCheck: { at: 0, found: newer } });
  expect(screen.queryByRole('button', { name: 'Update' })).not.toBeInTheDocument();
  fireEvent.click(button('Open download page'));
  expect(ipc.openLink).toHaveBeenCalledWith(expect.stringMatching(/\/releases\/latest$/));
  expect(ipc.downloadUpdate).not.toHaveBeenCalled();
});

test('says what went wrong with a check', async () => {
  vi.mocked(ipc.checkForUpdate).mockRejectedValue({ code: 'no_connection' });
  await show();
  fireEvent.click(button('Check for updates'));
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Couldn’t check for updates'));
  expect(button('Try again')).toBeInTheDocument();
});

test('copies the details for a report', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  await show();
  fireEvent.click(screen.getByRole('radio', { name: 'Details' }));
  fireEvent.click(button('Copy details'));
  await screen.findByRole('button', { name: 'Copied' });
  expect(writeText).toHaveBeenCalledWith(
    'Version: 9.0.0\nInstalled with: AppImage\nSystem: Example Linux 5\nWeb engine: WebKitGTK 2.50.4\nLicense: AGPL-3.0',
  );
  vi.unstubAllGlobals();
});

test('the newest version in the list is this one', async () => {
  const { version } = await import('../../../package.json');
  expect(releases[0]?.version).toBe(version);
});
