import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as ipc from '../../ipc';
import { explain } from '../../lib/words';

export type BlockType = ipc.Block['type'];
export type BlockOf<T extends BlockType> = Extract<ipc.Block, { type: T }>;
export type Size = ipc.Block['size'];

const SAVE_AFTER_MS = 400;

export const newId = () => crypto.randomUUID().slice(0, 8);

interface Entry {
  name: string;
  detail: string;
  size: Size;
  /** Can appear only once. */
  single?: true;
  content: () => { type: BlockType } & Record<string, unknown>;
}
/** New kinds of blocks go here, in `dashboard.rs`, and in Widget. */
export const catalog = {
  todo: {
    name: 'To-do list',
    detail: 'Tasks you can check off',
    size: 'small',
    content: () => ({ type: 'todo', title: 'To do', tasks: [{ id: newId(), text: '', done: false }] }),
  },
  text: {
    name: 'Sticky note',
    detail: 'A few lines to keep in view',
    size: 'small',
    content: () => ({ type: 'text', text: '' }),
  },
  countdown: {
    name: 'Countdown',
    detail: 'Days until an exam or deadline',
    size: 'small',
    content: () => ({ type: 'countdown', title: '', date: '' }),
  },
  constellation: {
    name: 'Constellation',
    detail: 'Your notes and their links',
    size: 'large',
    single: true,
    content: () => ({ type: 'constellation' }),
  },
  rhythm: {
    name: 'Rhythm',
    detail: 'Your review streak',
    size: 'small',
    single: true,
    content: () => ({ type: 'rhythm' }),
  },
  due: {
    name: 'Due by note',
    detail: 'Where today’s cards come from',
    size: 'small',
    single: true,
    content: () => ({ type: 'due' }),
  },
  recent: {
    name: 'Recently edited',
    detail: 'Pick up where you left off',
    size: 'small',
    single: true,
    content: () => ({ type: 'recent' }),
  },
} as const satisfies Record<BlockType, Entry>;
export const blockTypes = Object.keys(catalog) as BlockType[];
export const isSingle = (type: BlockType) => 'single' in catalog[type];

const make = (type: BlockType): ipc.Block => ({ id: newId(), size: catalog[type].size, ...catalog[type].content() });
const starting = () => (['constellation', 'rhythm', 'due', 'recent'] as const).map(make);

interface State {
  /** Nothing until it is read. */
  blocks: ipc.Block[] | null;
  undo: { blocks: ipc.Block[]; label: string } | null;
}

/** The dashboard's blocks, shared by every tab that shows it and saved shortly after each change. */
export function useBoard(say: (text: string) => void) {
  const [state, setState] = useState<State>({ blocks: null, undo: null });
  const [problem, setProblem] = useState('');
  /** What is in the database. Only something else has to be saved. */
  const saved = useRef<ipc.Block[] | null>(null);
  const latest = useRef<ipc.Block[] | null>(null);
  latest.current = state.blocks;
  const saving = useRef<Promise<boolean>>(Promise.resolve(true));

  const load = useCallback(async () => {
    try {
      const blocks = (await ipc.dashboard()) ?? starting();
      saved.current = blocks;
      setProblem('');
      setState({ blocks, undo: null });
    } catch (error) {
      // Showing the usual blocks instead would end in saving them over the user's own.
      setProblem(explain(error));
    }
  }, []);
  useEffect(() => void load(), [load]);

  /** Returns false if the latest changes aren't saved. */
  const flush = useCallback(() => {
    saving.current = saving.current.then(async () => {
      const blocks = latest.current;
      if (!blocks || blocks === saved.current) return true;
      try {
        await ipc.saveDashboard(blocks);
        saved.current = blocks;
        return true;
      } catch (error) {
        say(`Your dashboard couldn’t be saved. ${explain(error)}`);
        return false;
      }
    });
    return saving.current;
  }, [say]);
  useEffect(() => {
    if (!state.blocks || state.blocks === saved.current) return;
    const timer = setTimeout(() => void flush(), SAVE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [state.blocks, flush]);

  const actions = useMemo(() => {
    const edit = (change: (blocks: ipc.Block[]) => ipc.Block[]) =>
      setState(s => (s.blocks ? { ...s, blocks: change(s.blocks) } : s));
    return {
      /** Returns the new block's ID. */
      add: (type: BlockType) => {
        const block = make(type);
        edit(blocks => (isSingle(type) && blocks.some(b => b.type === type) ? blocks : [...blocks, block]));
        return block.id;
      },
      put: (block: ipc.Block) => edit(blocks => blocks.map(b => (b.id === block.id ? block : b))),
      move: (id: string, to: number) =>
        edit(blocks => {
          const from = blocks.findIndex(b => b.id === id);
          const block = blocks[from];
          const at = Math.max(0, Math.min(blocks.length - 1, to));
          return block && from !== at ? blocks.filter(b => b !== block).toSpliced(at, 0, block) : blocks;
        }),
      /** Puts a task at a place in a list, its own or another one. */
      moveTask: (id: string, list: string, at: number) =>
        edit(blocks => {
          const home = blocks.find((b): b is BlockOf<'todo'> => b.type === 'todo' && b.tasks.some(t => t.id === id));
          const task = home?.tasks.find(t => t.id === id);
          const there = blocks.some(b => b.type === 'todo' && b.id === list);
          if (!home || !task || !there || (home.id === list && home.tasks.indexOf(task) === at)) return blocks;
          return blocks.map(b => {
            if (b !== home && b.id !== list) return b;
            if (b.type !== 'todo') return b;
            const others = b.tasks.filter(t => t !== task);
            return { ...b, tasks: b.id === list ? others.toSpliced(at, 0, task) : others };
          });
        }),
      remove: (id: string) =>
        setState(s => {
          const gone = s.blocks?.find(b => b.id === id);
          if (!s.blocks || !gone) return s;
          const undo = { blocks: s.blocks, label: `${catalog[gone.type].name} removed` };
          return { blocks: s.blocks.filter(b => b !== gone), undo };
        }),
      reset: () =>
        setState(s => (s.blocks ? { blocks: starting(), undo: { blocks: s.blocks, label: 'Dashboard reset' } } : s)),
      undo: () => setState(s => (s.undo ? { blocks: s.undo.blocks, undo: null } : s)),
      forget: () => setState(s => (s.undo ? { ...s, undo: null } : s)),
    };
  }, []);
  return { blocks: state.blocks, undoLabel: state.undo?.label ?? null, problem, load, flush, ...actions };
}
export type Board = ReturnType<typeof useBoard>;
