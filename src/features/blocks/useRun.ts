import { type RefObject, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { type Action, actionFor, isPlain, isTabNumber, type Keys, pressed, ShortcutContext } from '../../app/shortcuts';
import * as ipc from '../../ipc';
import { buildPage, type Problem } from './build';
import { addRunning, onTheme, themeCss } from './frames';
import { fitting, identity, type Kind } from './info';
import { BlockContext } from './page';

export interface Log {
  key: number;
  level: string;
  text: string;
}
interface Wanted {
  code: string;
  /** True if the user pressed Run, so the code counts as known from now on. */
  asked: boolean;
}
interface Frame {
  from: Wanted;
  run: string;
  url: string;
}

const MOST_LOGS = 100;
const LONGEST_TEXT = 2000;
/** Rust refuses more. */
const LARGEST_SAVE = 65_536;
const SAVE_AFTER_MS = 300;
const UNLOAD_AFTER_MS = 60_000;
/** A page that keeps asking to be loaded again has to wait this long in between. */
const BETWEEN_RELOADS_MS = 1000;
const NEAR = '400px';

/**
 * Whether a block may pass these keys on. A hostile block can press them itself, so only the
 * window's own shortcuts are among them, except those that act on notes. Letters alone could be
 * something the block's author wrote, so they never count.
 */
const actsOnNotes: Action[] = ['newNote', 'moveNote', 'setStage', 'deleteNote', 'openLink'];
const mayPass = (keys: string, all: Keys) => {
  if (isPlain(keys)) return false;
  const action = actionFor(all, keys);
  return action ? !actsOnNotes.includes(action) : keys === 'Ctrl+S' || isTabNumber(keys);
};

const hoverEvent = 'quasar-block-hover';
let logs = 0;

/**
 * Runs a block and listens to its frame. Everything the frame says is checked, because the
 * code in it may be hostile.
 *
 * A block runs when the user presses Run, and by itself only if exactly this code ran on this
 * computer before. Its frame exists only while the block is near the screen or was lately.
 */
export function useRun({
  kind,
  code,
  id,
  onId,
  root,
  onLeave,
}: {
  kind: Kind;
  code: string;
  /** Names what the block saved, once it saved something. */
  id: string | null;
  onId: (id: string) => void;
  root: RefObject<HTMLElement | null>;
  onLeave: () => void;
}) {
  const { active, save } = useContext(BlockContext);
  /** Null until Rust has answered. */
  const [standing, setStanding] = useState<ipc.Standing | null>(null);
  const [wanted, setWanted] = useState<Wanted | null>(null);
  /** The code that ran last, even if it had a mistake. */
  const [ran, setRan] = useState<string | null>(null);
  const [frame, setFrame] = useState<Frame | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [log, setLog] = useState<Log[]>([]);
  const [height, setHeight] = useState<number | null>(null);
  const [hover, setHover] = useState(false);
  const [near, setNear] = useState(false);
  const element = useRef<HTMLIFrameElement>(null);
  const shortcuts = useContext(ShortcutContext);
  const latest = useRef({ id, onId, onLeave, shortcuts, near: false });
  latest.current = { id, onId, onLeave, shortcuts, near: near && active };
  const atFirst = useRef({ kind, code });
  const loadedAt = useRef(0);

  useEffect(() => {
    let live = true;
    const first = atFirst.current;
    if (!first.code) {
      // The / menu adds blocks empty, and there is nothing in them to fear.
      setStanding('ran');
      setWanted({ code: first.code, asked: true });
      return;
    }
    ipc
      .blockStanding(identity(first.kind, first.code))
      // Not knowing means not running.
      .catch((): ipc.Standing => 'new')
      .then(answer => {
        if (!live) return;
        setStanding(old => old ?? answer);
        // The user may have pressed Run meanwhile.
        if (answer === 'ran') setWanted(old => old ?? { code: first.code, asked: false });
      });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const target = root.current;
    if (!target) return;
    const observer = new IntersectionObserver(entries => setNear(entries.at(-1)?.isIntersecting ?? false), {
      rootMargin: `${NEAR} 0px`,
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, [root]);

  // ---- Starting and stopping ----

  const showing = frame?.from ?? null;
  const shouldLoad = wanted !== null && wanted !== showing && near && active;
  useEffect(() => {
    if (!shouldLoad || !wanted) return;
    let live = true;
    const load = async () => {
      const wait = loadedAt.current + BETWEEN_RELOADS_MS - performance.now();
      if (!wanted.asked && loadedAt.current && wait > 0) await new Promise(done => setTimeout(done, wait));
      const saved = latest.current.id ? await ipc.blockState(latest.current.id).catch(() => null) : null;
      if (!live) return;
      const built = buildPage(kind, wanted.code, { theme: themeCss(), saved });
      setRan(wanted.code);
      setLog([]);
      if ('problem' in built) {
        setProblem(built.problem);
        // What ran before stays on screen.
        setWanted(showing);
        return;
      }
      setProblem(null);
      const run = await ipc.runBlock(identity(kind, wanted.code), built.page, wanted.asked);
      if (!live) return void ipc.endBlock(run).catch(() => {});
      loadedAt.current = performance.now();
      setFrame({ from: wanted, run, url: ipc.blockUrl(run) });
    };
    load().catch(error => {
      if (!live) return;
      setWanted(null);
      if (ipc.codeOf(error) === 'not_allowed') setStanding('new');
      else setProblem({ message: 'This block couldn’t start. Try Run again, or restart Quasar.', line: null });
    });
    return () => {
      live = false;
    };
  }, [shouldLoad, wanted, showing, kind]);

  useEffect(() => {
    if (!frame) return;
    const remove = addRunning({ near: () => latest.current.near, unload: () => setFrame(null) });
    return () => {
      remove();
      ipc.endBlock(frame.run).catch(() => {});
    };
  }, [frame]);

  useEffect(() => {
    if (active || !frame) return;
    const timer = setTimeout(() => setFrame(null), UNLOAD_AFTER_MS);
    return () => clearTimeout(timer);
  }, [active, frame]);

  const run = useCallback(async () => {
    if (!(await save().catch(() => false))) {
      setProblem({ message: 'This note couldn’t be saved, so the block didn’t run.', line: null });
      return;
    }
    setStanding('ran');
    setWanted({ code, asked: true });
  }, [code, save]);

  // ---- What the frame says ----

  useEffect(() => {
    const view = element.current?.contentWindow;
    if (!frame || !view) return;
    let waiting: string | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const store = () => {
      clearTimeout(timer);
      timer = undefined;
      const { id: known, onId: tell } = latest.current;
      if (waiting === null) return;
      const name = known ?? crypto.randomUUID();
      if (!known) {
        latest.current.id = name;
        tell(name);
      }
      ipc
        .saveBlockState(name, waiting)
        .catch(() => setProblem({ message: 'What this block remembers couldn’t be saved.', line: null }));
      waiting = null;
    };
    const stop = ipc.listenToFrame(view, data => {
      if (typeof data !== 'object' || data === null || !('quasar' in data) || data.quasar !== true) return;
      const said = data as Record<string, unknown>;
      switch (said.type) {
        case 'height':
          if (typeof said.height === 'number' && Number.isFinite(said.height)) setHeight(fitting(said.height));
          break;
        case 'error': {
          const message = String(said.message).slice(0, 500);
          const line = Number.isSafeInteger(said.line) && Number(said.line) > 0 ? Number(said.line) : null;
          // The first mistake is usually behind the others.
          setProblem(old => old ?? { message, line });
          break;
        }
        case 'fine':
          setProblem(null);
          break;
        case 'log': {
          const entry = { key: logs++, level: String(said.level), text: String(said.text).slice(0, LONGEST_TEXT) };
          setLog(old => [...old.slice(1 - MOST_LOGS), entry]);
          break;
        }
        case 'save':
          if (typeof said.data !== 'string') break;
          if (new Blob([said.data]).size > LARGEST_SAVE) {
            setProblem({ message: 'A block can save up to 64 KB. This was more, so it wasn’t saved.', line: null });
            break;
          }
          waiting = said.data;
          timer ??= setTimeout(store, SAVE_AFTER_MS);
          break;
        case 'hover':
          // Entering one block means leaving the others.
          if (said.on === true) dispatchEvent(new Event(hoverEvent));
          setHover(said.on === true);
          break;
        case 'leave':
          latest.current.onLeave();
          break;
        case 'focus': {
          // WebKit gives the frame the keys but leaves the editor marked as focused. The pointer
          // has to be there, or a block could take the focus from somewhere else.
          const frameNow = element.current;
          if (frameNow?.matches(':hover') && document.activeElement !== frameNow)
            frameNow.focus({ preventScroll: true });
          break;
        }
        case 'key': {
          if (typeof said.key !== 'string' || typeof said.code !== 'string') break;
          const press = new KeyboardEvent('keydown', {
            key: said.key,
            code: said.code,
            ctrlKey: said.ctrl === true,
            altKey: said.alt === true,
            shiftKey: said.shift === true,
          });
          if (!mayPass(pressed(press), latest.current.shortcuts)) break;
          // Only while the user is in the block.
          if (document.activeElement !== element.current) break;
          dispatchEvent(press);
          break;
        }
        case 'gone':
          // The frame was moved in the page, which loads it again. Its page is handed out once.
          setWanted(old => old && { ...old, asked: false });
          setFrame(null);
          break;
      }
    });
    const stopTheme = onTheme(() => view.postMessage({ theme: themeCss() }, '*'));
    return () => {
      stop();
      stopTheme();
      store();
    };
  }, [frame]);

  // The browser's own :hover goes stale once the pointer enters a frame.
  useEffect(() => {
    const on = (e: PointerEvent) => setHover(e.target instanceof Node && (root.current?.contains(e.target) ?? false));
    const off = () => setHover(false);
    addEventListener('pointermove', on);
    addEventListener(hoverEvent, off);
    return () => {
      removeEventListener('pointermove', on);
      removeEventListener(hoverEvent, off);
    };
  }, [root]);

  return { standing, ran, frame, element, problem, log, height, hover, run };
}
