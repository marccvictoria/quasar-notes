import { type AnimationPlaybackControls, animate, motion, useMotionValue, useReducedMotion } from 'motion/react';
import {
  createContext,
  type PointerEvent as Press,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import type { Task } from '../../ipc';
import { Icon } from '../../ui/Icon';
import { spring } from '../../ui/motion';

/** Further than this, a press is a drag. */
const SLIP_PX = 4;
/** A list this near takes the task. */
const REACH_PX = 60;
/** This near the top or bottom, the page scrolls. */
const EDGE_PX = 48;

interface TaskDrag {
  /** The task in the hand, whose place in its list is empty meanwhile. */
  held: string | null;
  lift: (e: Press, task: Task) => void;
}
export const TaskDragContext = createContext<TaskDrag>({ held: null, lift: () => {} });

export const Grip = () => (
  <svg viewBox="0 0 8 14" aria-hidden="true">
    {[2, 7, 12].flatMap(y => [2, 6].map(x => <circle key={`${x} ${y}`} cx={x} cy={y} r="1.15" />))}
  </svg>
);

/** Where an element is laid out inside another, whatever it is sliding from. */
export function topWithin(el: HTMLElement, root: HTMLElement) {
  let top = 0;
  for (let at: Element | null = el; at instanceof HTMLElement && at !== root; at = at.offsetParent) top += at.offsetTop;
  return top;
}

/** Lets tasks be dragged into order, within a to-do list and from one to another. */
export function TaskDragArea({
  area,
  onMove,
  children,
}: {
  /** Holds the lists. */
  area: RefObject<HTMLElement | null>;
  onMove: (task: string, list: string, at: number) => void;
  children: ReactNode;
}) {
  const settle = useReducedMotion() ? { duration: 0 } : spring;
  const [held, setHeld] = useState<{ task: Task; width: number } | null>(null);
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  /** Ends a drag, or the way back into the list after one. */
  const end = useRef<(() => void) | null>(null);
  useEffect(() => () => end.current?.(), []);

  const rowOf = (id: string) => area.current?.querySelector<HTMLElement>(`[data-task="${CSS.escape(id)}"]`) ?? null;
  /** Where a task stands now, among the others of its list. */
  const placeOf = (id: string) => {
    const list = rowOf(id)?.closest<HTMLElement>('[data-list]');
    if (!list) return null;
    const rows = [...list.querySelectorAll<HTMLElement>('[data-task]')];
    return { list: list.dataset.list ?? '', at: rows.findIndex(row => row.dataset.task === id) };
  };

  const lift = (e: Press, task: Task) => {
    if (e.button) return;
    // Or it would select text.
    e.preventDefault();
    end.current?.();
    const row = rowOf(task.id);
    const home = placeOf(task.id);
    if (!row || !home) return;
    const box = row.getBoundingClientRect();
    const page = row.closest<HTMLElement>('.content');
    const from = { x: e.clientX, y: e.clientY };
    let [px, py] = [from.x, from.y];
    let dragging = false;
    let frame = 0;

    const aim = () => {
      const middle = y.get() + box.height / 2;
      const lists = [...(area.current?.querySelectorAll<HTMLElement>('[data-list]') ?? [])];
      const near = lists
        .map(list => {
          const { left, right, top, bottom } = list.getBoundingClientRect();
          const off = Math.max(left - px, px - right, 0) + Math.max(top - middle, middle - bottom, 0);
          return { list, top, off };
        })
        .sort((a, b) => a.off - b.off)[0];
      if (!near || near.off > REACH_PX) return;
      const above = [...near.list.querySelectorAll<HTMLElement>('[data-task]')].filter(
        other =>
          other.dataset.task !== task.id && near.top + topWithin(other, near.list) + other.offsetHeight / 2 < middle,
      );
      const now = placeOf(task.id);
      const list = near.list.dataset.list ?? '';
      if (now?.list !== list || now.at !== above.length) onMove(task.id, list, above.length);
    };
    const follow = () => {
      x.set(box.left + px - from.x);
      y.set(box.top + py - from.y);
      aim();
    };
    const roll = () => {
      if (page) {
        const { top, bottom } = page.getBoundingClientRect();
        const by = Math.min(0, py - top - EDGE_PX) || Math.max(0, py - bottom + EDGE_PX);
        const before = page.scrollTop;
        if (by) page.scrollTop += Math.max(-10, Math.min(10, by / 4));
        if (page.scrollTop !== before) aim();
      }
      frame = requestAnimationFrame(roll);
    };
    const move = (m: PointerEvent) => {
      [px, py] = [m.clientX, m.clientY];
      if (!dragging) {
        if (Math.hypot(px - from.x, py - from.y) < SLIP_PX) return;
        dragging = true;
        document.documentElement.dataset.dragging = '';
        setHeld({ task, width: box.width });
        frame = requestAnimationFrame(roll);
      }
      follow();
    };
    const stop = () => {
      end.current = null;
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', drop);
      removeEventListener('pointercancel', cancel);
      removeEventListener('keydown', key, true);
      cancelAnimationFrame(frame);
      if (dragging) delete document.documentElement.dataset.dragging;
      return dragging;
    };
    const drop = () => {
      if (!stop()) return;
      let runs: AnimationPlaybackControls[] = [];
      const finish = () => {
        end.current = null;
        cancelAnimationFrame(wait);
        for (const run of runs) run.stop();
        setHeld(null);
      };
      // Once React has put the empty place where it belongs.
      const wait = requestAnimationFrame(() => {
        const to = rowOf(task.id)?.getBoundingClientRect();
        if (!to) return finish();
        runs = [animate(x, to.left, settle), animate(y, to.top, settle)];
        void Promise.all(runs).then(() => end.current === finish && finish());
      });
      end.current = finish;
    };
    const cancel = () => {
      if (dragging) onMove(task.id, home.list, home.at);
      drop();
    };
    const key = (k: KeyboardEvent) => {
      if (k.key !== 'Escape' || !dragging) return;
      k.stopPropagation();
      cancel();
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', drop);
    addEventListener('pointercancel', cancel);
    addEventListener('keydown', key, true);
    end.current = () => {
      if (stop()) setHeld(null);
    };
  };

  return (
    <TaskDragContext value={{ held: held?.task.id ?? null, lift }}>
      {children}
      {held &&
        createPortal(
          <motion.div
            className="held-task todo"
            data-done={held.task.done || undefined}
            style={{ x, y, width: held.width }}
            aria-hidden="true"
          >
            <span className="task-grip">
              <Grip />
            </span>
            {/* biome-ignore lint/a11y/useSemanticElements: only a picture of the real one. */}
            {/* biome-ignore lint/a11y/useFocusableInteractive: only a picture of the real one. */}
            <span role="checkbox" aria-checked={held.task.done}>
              <Icon name="check" />
            </span>
            <span className="held-text">{held.task.text || 'New task'}</span>
          </motion.div>,
          document.body,
        )}
    </TaskDragContext>
  );
}
