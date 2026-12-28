import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import * as ipc from '../../ipc';
import { justAdded } from './added';
import { Block } from './Block';
import { BlockContext } from './page';

vi.mock('../../ipc');

const say = new Map<Window, (data: unknown) => void>();
const save = vi.fn();
let runs = 0;
beforeEach(() => {
  vi.resetAllMocks();
  say.clear();
  save.mockResolvedValue(true);
  vi.mocked(ipc.runBlock).mockImplementation(async () => `run-${++runs}`);
  vi.mocked(ipc.endBlock).mockResolvedValue();
  vi.mocked(ipc.blockState).mockResolvedValue(null);
  vi.mocked(ipc.saveBlockState).mockResolvedValue();
  vi.mocked(ipc.blockUrl).mockReturnValue('about:blank');
  vi.mocked(ipc.listenToFrame).mockImplementation((frame, listener) => {
    say.set(frame, listener);
    return () => say.delete(frame);
  });
});

let info = '';
function Note({ code: start, info: first = '', active = true }: { code: string; info?: string; active?: boolean }) {
  const [block, setBlock] = useState({ code: start, info: first });
  info = block.info;
  return (
    <BlockContext value={{ active, save }}>
      <Block kind="html" {...block} onChange={change => setBlock(old => ({ ...old, ...change }))} onDelete={() => {}} />
    </BlockContext>
  );
}
const show = async (standing: ipc.Standing | Error, code = '<p>hi</p>', first = '') => {
  if (standing instanceof Error) vi.mocked(ipc.blockStanding).mockRejectedValue(standing);
  else vi.mocked(ipc.blockStanding).mockResolvedValue(standing);
  const page = render(<Note code={code} info={first} />);
  await act(async () => {});
  return page;
};
const frame = () => document.querySelector('iframe');
const press = (name: string) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));
const hear = (type: string, more = {}) =>
  act(async () => {
    for (const listener of say.values()) listener({ quasar: true, type, ...more });
  });

describe('when a block runs', () => {
  test.each([['new'], [new Error('no answer')]] as const)('unknown code waits for Run: %s', async standing => {
    await show(standing);
    expect(frame()).toBeNull();
    expect(ipc.runBlock).not.toHaveBeenCalled();
    await press('Run');
    expect(save).toHaveBeenCalledTimes(1);
    expect(ipc.runBlock).toHaveBeenCalledWith('html\n<p>hi</p>', expect.stringContaining('<p>hi</p>'), true);
    expect(frame()).toHaveAttribute('sandbox', 'allow-scripts');
    expect(screen.queryByText(/hasn’t run on this computer/)).toBeNull();
  });

  test('known code runs by itself, without claiming that the user asked', async () => {
    await show('ran');
    expect(frame()).not.toBeNull();
    expect(ipc.runBlock).toHaveBeenCalledWith('html\n<p>hi</p>', expect.any(String), false);
  });

  test('a block that froze the page waits', async () => {
    await show('off');
    expect(frame()).toBeNull();
    expect(screen.getByText(/stopped responding/)).toBeInTheDocument();
    await press('Run again');
    expect(frame()).not.toBeNull();
  });

  test('Rust has the last word', async () => {
    vi.mocked(ipc.codeOf).mockReturnValue('not_allowed');
    vi.mocked(ipc.runBlock).mockRejectedValue({ code: 'not_allowed' });
    await show('ran');
    expect(frame()).toBeNull();
    expect(screen.getByText(/hasn’t run on this computer/)).toBeInTheDocument();
  });

  test('a new block from the menu runs and opens ready to be edited', async () => {
    justAdded.add('');
    await show('new', '');
    expect(frame()).not.toBeNull();
    expect(screen.getByLabelText('Code for Untitled block')).toHaveValue('');
    expect(justAdded.size).toBe(0);
  });

  test('a block in a tab in the background starts only when the tab is shown', async () => {
    vi.mocked(ipc.blockStanding).mockResolvedValue('ran');
    const page = render(<Note code="a" active={false} />);
    await act(async () => {});
    expect(frame()).toBeNull();
    await act(async () => page.rerender(<Note code="a" />));
    expect(frame()).not.toBeNull();
  });

  test('changed code waits, and a mistake leaves what ran on screen', async () => {
    await show('ran');
    const old = frame();
    await press('Edit code');
    await act(
      async () =>
        void fireEvent.change(screen.getByLabelText('Code for Untitled block'), {
          target: { value: '<script>let = ;</script>' },
        }),
    );
    expect(screen.getByText('Changed since it ran')).toBeInTheDocument();
    expect(ipc.runBlock).toHaveBeenCalledTimes(1);
    await press('Run');
    expect(screen.getByRole('alert')).toHaveTextContent(/SyntaxError.*Line 1/);
    expect(frame()).toBe(old);
    expect(ipc.runBlock).toHaveBeenCalledTimes(1);
  });

  test('a note that can’t be saved comes first', async () => {
    await show('new');
    save.mockResolvedValue(false);
    await press('Run');
    expect(ipc.runBlock).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('couldn’t be saved');
  });

  test('closing the note ends the run', async () => {
    const page = await show('ran');
    page.unmount();
    expect(ipc.endBlock).toHaveBeenCalledWith(`run-${runs}`);
  });
});

describe('what a frame says', () => {
  test('is ignored unless it makes sense', async () => {
    await show('ran');
    await act(async () => {
      for (const listener of say.values()) for (const data of [null, 1, 'x', [], { type: 'error' }]) listener(data);
    });
    await hear('height', { height: Number.NaN });
    await hear('height', { height: 'x' });
    expect(frame()?.style.height).toBe('160px');
    expect(screen.queryByRole('alert')).toBeNull();
    await hear('height', { height: 1e9 });
    expect(frame()?.style.height).toBe('4000px');
  });

  test('errors and console lines are shown as text and cut short', async () => {
    await show('ran');
    await hear('error', { message: `<b>${'x'.repeat(9999)}`, line: -1 });
    await hear('error', { message: 'second' });
    const alert = screen.getByRole('alert');
    expect(alert.querySelector('p')?.textContent).toHaveLength(500);
    expect(alert.querySelector('b')).toBeNull();
    expect(alert).not.toHaveTextContent('Line');
    const [edit] = screen.getAllByRole('button', { name: 'Edit code' });
    if (edit) fireEvent.click(edit);
    for (let i = 0; i < 120; i++) await hear('log', { level: 'log', text: `line ${i}` });
    expect(screen.getAllByRole('listitem')).toHaveLength(100);
    await hear('fine');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('can be one of Quasar’s shortcuts, if the user is in the block', async () => {
    await show('ran');
    const pressed: string[] = [];
    const on = (e: KeyboardEvent) => pressed.push(`${e.ctrlKey} ${e.key}`);
    addEventListener('keydown', on);
    const ctrl = { ctrl: true, code: '' };
    await hear('key', { key: 'k', ...ctrl });
    expect(pressed).toEqual([]);
    const active = vi.spyOn(document, 'activeElement', 'get').mockReturnValue(frame());
    for (const key of ['k', 'z', 'Enter', 'kk', 5, '2']) await hear('key', { key, ...ctrl });
    // Review's letter, which could as well be text.
    await hear('key', { key: 'r', code: 'KeyR' });
    expect(pressed).toEqual(['true k', 'true 2']);
    active.mockRestore();
    removeEventListener('keydown', on);
  });

  test('is saved under an ID the block gets the first time', async () => {
    vi.useFakeTimers();
    try {
      await show('ran', '<p>hi</p>', 'title="Quiz"');
      expect(ipc.blockState).not.toHaveBeenCalled();
      await hear('save', { data: '{"picked":1}' });
      await hear('save', { data: '{"picked":2}' });
      await act(async () => void vi.advanceTimersByTime(400));
      const id = /^title="Quiz" id="([\w-]{36})"$/.exec(info)?.[1];
      expect(id).toBeDefined();
      expect(vi.mocked(ipc.saveBlockState).mock.calls).toEqual([[id, '{"picked":2}']]);
      await hear('save', { data: 'x'.repeat(65_537) });
      await act(async () => void vi.advanceTimersByTime(400));
      expect(ipc.saveBlockState).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('alert')).toHaveTextContent('up to 64 KB');
    } finally {
      vi.useRealTimers();
    }
  });

  test('what was saved goes into the page', async () => {
    vi.mocked(ipc.blockState).mockResolvedValue('{"picked":2}');
    await show('ran', '<p>hi</p>', 'id="abc"');
    expect(ipc.blockState).toHaveBeenCalledWith('abc');
    expect(vi.mocked(ipc.runBlock).mock.calls[0]?.[1]).toContain('data-saved="{&quot;picked&quot;:2}"');
  });
});

test('the height is set with the keys and fits the content again after a double click', async () => {
  await show('ran');
  const handle = screen.getByRole('separator', { name: 'Block height' });
  fireEvent.keyDown(handle, { key: 'ArrowDown' });
  expect(info).toBe('height="180"');
  fireEvent.doubleClick(handle);
  expect(info).toBe('');
});
