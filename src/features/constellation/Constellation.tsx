import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  type KeyboardEvent,
  type PointerEvent,
  type Ref,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import * as ipc from '../../ipc';
import { count } from '../../lib/words';
import { Icon, type IconName } from '../../ui/Icon';
import { spring } from '../../ui/motion';
import type { ReviewStore } from '../review/useReviews';
import { nameOf, type Vault } from '../vault/model';
import { useComets } from './comets';
import type { Link, Places, Point, Star } from './layout';
import { type Glow, type Look, Painter } from './paint';
import { Sky, type View } from './sky';
import { isFolder, starsFor } from './stars';

const words: Record<Glow, string> = {
  bright: 'reviewed',
  due: 'cards due',
  plain: 'nothing reviewed',
  folder: 'folder',
};
const scales = { small: 0.7, medium: 1, large: 1.4 };
/** The toolbar above the tab stays visible in full screen. */
const TOOLBAR = 52;
const CLICK_PX = 4;
const NUDGE = 18;

/** The animation plays by itself the first time a sky is seen after Quasar starts. */
let grown = false;

const speck = (text: string, seed: number) => {
  let h = seed;
  for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return ((h >>> 0) % 10007) / 10007;
};
const dust = Array.from({ length: 110 }, (_, i) => ({
  x: speck(`x${i}`, 2166136261) * 100,
  y: speck(`y${i}`, 16777619) * 100,
  r: 0.4 + speck(`r${i}`, 99991) * 0.9,
  twinkles: i % 14 === 0,
}));

interface Stars {
  stars: Star[];
  /** Every line counts for the places, so hiding the lines doesn't move the stars. */
  links: readonly Link[];
  drawn: readonly Link[];
  looks: Map<string, Look>;
}

/** The notes as stars. Nothing until the links are known, because they decide the places. */
function useStars(
  vault: Vault,
  reviews: ReviewStore,
  hidden: string[],
  { folders, loose, links: lines }: ipc.SkyOptions,
): Stars | null {
  const [found, setFound] = useState<readonly Link[] | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new revision means the links may have changed.
  useEffect(() => {
    let live = true;
    ipc.connections().then(
      all => live && setFound(old => (JSON.stringify(old) === JSON.stringify(all) ? old : all)),
      // Stars without lines are better than none. Rust logs why it failed.
      () => live && setFound(old => old ?? []),
    );
    return () => {
      live = false;
    };
  }, [vault.revision]);

  // Saving a note makes a new list. The sky only has to change if the notes in it did.
  const ids = JSON.stringify(vault.notes.map(n => n.path));
  const unseen = JSON.stringify(hidden);
  const sky = useMemo(() => {
    if (!found) return null;
    const { stars, links } = starsFor(JSON.parse(ids) as string[], found, {
      folders,
      loose,
      hidden: JSON.parse(unseen) as string[],
    });
    return { stars, links, drawn: lines ? links : links.filter(([id, to]) => isFolder(id) || isFolder(to)) };
  }, [ids, unseen, found, folders, loose, lines]);
  const looks = useMemo(() => {
    const [due, known] = [new Set(reviews.due.map(card => card.note)), new Set(reviews.known)];
    return new Map([
      ...vault.notes.map(({ path, title }): [string, Look] => [
        path,
        { title, glow: due.has(path) ? 'due' : known.has(path) ? 'bright' : 'plain' },
      ]),
      ...vault.folders.map((path): [string, Look] => [`${path}/`, { title: nameOf(path), glow: 'folder' }]),
    ]);
  }, [vault.notes, vault.folders, reviews.due, reviews.known]);
  return useMemo(() => sky && { ...sky, looks }, [sky, looks]);
}

interface Props {
  vault: Vault;
  reviews: ReviewStore;
  hidden: string[];
  options: ipc.SkyOptions;
  places: Places;
  /** False in a tab that isn't in front. */
  active: boolean;
  openNote: (path: string, inNewTab: boolean) => void;
}
type Insets = Record<'top' | 'left' | 'right' | 'bottom', number>;

/** The panel on the dashboard. Full screen is a second sky that grows out of it and fills the tab. */
export function Constellation({ vault, reviews, hidden, ...props }: Props) {
  const still = !!useReducedMotion();
  const { options } = props;
  const data = useStars(vault, reviews, hidden, options);
  const panel = useRef<HTMLElement>(null);
  const small = useRef<Sky>(null);
  const [full, setFull] = useState<{ pane: HTMLElement; start: View } | null>(null);
  const [from, setFrom] = useState<Insets>({ top: 0, left: 0, right: 0, bottom: 0 });
  const [pane, setPane] = useState<HTMLElement | null>(null);

  const measure = (around: HTMLElement) => {
    const [a, b] = [panel.current?.getBoundingClientRect(), around.getBoundingClientRect()];
    if (a)
      setFrom({ top: a.top - b.top, left: a.left - b.left, right: b.right - a.right, bottom: b.bottom - a.bottom });
  };
  const open = () => {
    const around = panel.current?.closest<HTMLElement>('.pane');
    if (!around || !small.current) return;
    measure(around);
    setPane(around); // still needed while it shrinks back
    setFull({ pane: around, start: small.current.view });
  };
  const close = () => {
    if (!full) return;
    measure(full.pane);
    small.current?.fit();
    setFull(null);
  };
  useEffect(() => {
    const under = full?.pane.querySelector<HTMLElement>(':scope > .content');
    if (!under) return;
    under.inert = true;
    const button = panel.current?.querySelector<HTMLElement>('[data-full]');
    return () => {
      under.inert = false;
      button?.focus({ preventScroll: true });
    };
  }, [full]);

  if (data && !data.stars.length)
    return (
      <section className="sky-panel" aria-label="Constellation">
        <div className="sky">
          <p className="sky-empty">
            {options.loose || !vault.notes.length
              ? 'Each note you write becomes a star here, and links draw lines between them.'
              : 'None of these notes are linked yet. Notes without links are hidden in Settings.'}
          </p>
        </div>
      </section>
    );
  const edge = { top: TOOLBAR, left: 0, right: 0, bottom: 0, borderRadius: 0, opacity: 1 };
  return (
    <>
      <Panel {...props} data={data} ref={panel} api={small} onFull={open} />
      {pane &&
        createPortal(
          <AnimatePresence custom={from}>
            {full && (
              <motion.div
                key="full"
                className="sky-full"
                custom={from}
                variants={{
                  panel: (insets: Insets) =>
                    still ? { ...edge, opacity: 0 } : { ...insets, borderRadius: 18, opacity: 1 },
                  full: edge,
                }}
                initial="panel"
                animate="full"
                exit="panel"
                transition={still ? { duration: 0.18 } : spring}
                onKeyDown={e => {
                  // Portals pass keys on to the dashboard, which has its own use for Escape.
                  if (e.key !== 'Escape') return;
                  e.stopPropagation();
                  close();
                }}
              >
                <Panel {...props} data={data} start={full.start} onFull={close} />
              </motion.div>
            )}
          </AnimatePresence>,
          pane,
        )}
    </>
  );
}

interface Trace extends Point {
  t: number;
}
/** What the pointer holds: a star, or the sky itself. */
interface Hand extends Point {
  star: string | null;
  from: Point;
  moved: boolean;
  trace: Trace[];
}
/** Pixels per second over the last moments. */
const speedOf = (trace: Trace[], now: number): Point => {
  const recent = trace.filter(p => now - p.t < 80);
  const [a, b] = [recent[0], recent.at(-1)];
  const s = a && b ? (b.t - a.t) / 1000 : 0;
  return a && b && s > 0 ? { x: (b.x - a.x) / s, y: (b.y - a.y) / s } : { x: 0, y: 0 };
};

function Panel({
  data,
  options,
  places,
  active: seen,
  openNote,
  ref,
  api,
  start,
  onFull,
}: Pick<Props, 'options' | 'places' | 'active' | 'openNote'> & {
  data: Stars | null;
  ref?: Ref<HTMLElement>;
  api?: Ref<Sky>;
  /** Only for full screen: the view to start from. */
  start?: View;
  onFull: () => void;
}) {
  const full = start !== undefined;
  const still = !!useReducedMotion();
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const marker = useRef<HTMLDivElement>(null);
  const trails = useRef<HTMLCanvasElement>(null);
  const backdrop = useRef<SVGSVGElement>(null);
  const painter = useRef<Painter>(null);
  const [sky] = useState(() => new Sky(places));
  const [star, setStar] = useState<string | null>(null);
  const [grip, setGrip] = useState<'star' | 'sky' | null>(null);
  const hand = useRef<Hand | null>(null);
  const clicked = useRef(true);
  const comet = useComets(trails, still);
  useImperativeHandle(api, () => sky, [sky]);

  const first = useRef(start);
  useLayoutEffect(() => {
    const [el, at] = [root.current, canvas.current];
    if (!el || !at) return;
    const paint = new Painter(at);
    painter.current = paint;
    sky.draw = dt => {
      // The dust moves a little with the view, so it seems further away.
      el.style.setProperty('--vx', `${Math.tanh(sky.view.x / 500) * 36}px`);
      el.style.setProperty('--vy', `${Math.tanh(sky.view.y / 500) * 36}px`);
      const body = paint.active === null ? undefined : sky.bodies.get(paint.active);
      if (body && marker.current) {
        const { x, y } = sky.at(body);
        marker.current.style.transform = `translate(${x}px, ${y}px)`;
      }
      return paint.paint(sky, dt);
    };
    const measure = () => sky.resize(el.clientWidth, el.clientHeight, first.current);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    const stop = places.subscribe(() => sky.settle());
    // Colors come from the theme.
    const theme = new MutationObserver(() => sky.wake());
    theme.observe(document.documentElement, { attributes: true });
    return () => {
      observer.disconnect();
      theme.disconnect();
      stop();
      sky.stop();
      sky.size = { w: 0, h: 0 };
    };
  }, [sky, places]);

  // Nobody watches the dust twinkle while another window is in use.
  useEffect(() => {
    const look = () => backdrop.current?.toggleAttribute('data-away', !document.hasFocus());
    look();
    window.addEventListener('focus', look);
    window.addEventListener('blur', look);
    return () => {
      window.removeEventListener('focus', look);
      window.removeEventListener('blur', look);
    };
  }, []);

  const ready = data !== null;
  useLayoutEffect(() => {
    sky.still = still;
    if (!data) return;
    places.add(data.stars, data.links);
    const empty = !sky.bodies.size;
    sky.show(data.stars, data.drawn);
    if (empty && root.current) {
      // The size was known before the stars were.
      sky.size = { w: 0, h: 0 };
      sky.resize(root.current.clientWidth, root.current.clientHeight, first.current);
    }
  }, [sky, places, data, still]);
  useLayoutEffect(() => {
    if (!ready || !seen || grown) return;
    grown = true;
    if (options.animate) sky.grow();
  }, [sky, ready, seen, options.animate]);
  useLayoutEffect(() => {
    const paint = painter.current;
    if (!paint) return;
    paint.looks = data?.looks ?? new Map();
    paint.active = star;
    if (star === null) paint.ring = false;
    paint.names = options.names;
    paint.scale = scales[options.size];
    sky.wake();
  }, [sky, data, star, options.names, options.size]);

  // Scrolling over the panel still scrolls the dashboard. Ctrl+scroll and pinching zoom, and in
  // full screen plain scrolling does too.
  useEffect(() => {
    const el = root.current;
    const onWheel = (e: WheelEvent) => {
      if (!full && !e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      if (hand.current) return;
      const by = Math.max(-120, Math.min(120, e.deltaY * (e.deltaMode === 1 ? 33 : 1)));
      sky.zoom(Math.exp(-by * (e.ctrlKey && Math.abs(by) < 40 ? 0.01 : 0.0022)), pointIn(el, e));
    };
    el?.addEventListener('wheel', onWheel, { passive: false });
    return () => el?.removeEventListener('wheel', onWheel);
  }, [full, sky]);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    clicked.current = true;
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const at = pointIn(e.currentTarget, e);
    const body = sky.reachable ? sky.under(at) : undefined;
    sky.catchView();
    const from = body ? sky.at(body) : sky.view;
    hand.current = { ...at, star: body?.id ?? null, from: { x: from.x, y: from.y }, moved: false, trace: [] };
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const at = pointIn(el, e);
    const held = hand.current;
    if (!held) {
      const body = sky.under(at);
      if (painter.current && body) painter.current.ring = false;
      setStar(body?.id ?? null);
      if (still) return;
      el.style.setProperty('--px', `${(at.x / el.clientWidth - 0.5) * -10}px`);
      el.style.setProperty('--py', `${(at.y / el.clientHeight - 0.5) * -8}px`);
      return;
    }
    const [dx, dy] = [at.x - held.x, at.y - held.y];
    if (!held.moved) {
      if (Math.hypot(dx, dy) < CLICK_PX) return;
      held.moved = true;
      clicked.current = false;
      setGrip(held.star ? 'star' : 'sky');
      setStar(held.star);
      if (held.star) sky.grab(held.star);
    }
    held.trace = [...held.trace.slice(-5), { ...at, t: e.timeStamp }];
    const to = { x: held.from.x + dx, y: held.from.y + dy };
    if (held.star) sky.drag(to);
    else sky.pan(to.x, to.y);
  };
  const letGo = (e: PointerEvent, thrown: boolean) => {
    const held = hand.current;
    hand.current = null;
    if (!held?.moved) return;
    setGrip(null);
    const speed = thrown ? speedOf(held.trace, e.timeStamp) : { x: 0, y: 0 };
    if (held.star) sky.drop(speed);
    else sky.throwView(speed);
  };
  /** A folder has no page, so the view goes to its notes. */
  const enter = (id: string, inNewTab: boolean) => (isFolder(id) ? sky.gather(id) : openNote(id, inNewTab));
  const openAt = (e: { clientX: number; clientY: number }, inNewTab: boolean) => {
    const body = sky.under(pointIn(root.current, e));
    if (body) enter(body.id, inNewTab);
    return body !== undefined;
  };

  const choose = (to: string | undefined) => {
    if (to === undefined) return;
    if (painter.current) painter.current.ring = true;
    setStar(to);
    sky.reveal(to);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const arrow = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (e.altKey) return;
    if (arrow && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      const [dx = 0, dy = 0] = arrow;
      if (e.shiftKey && star) sky.nudge(star, dx * NUDGE, dy * NUDGE);
      else choose(sky.beside(star, dx, dy)?.id);
    } else if (e.key === 'Enter' && star) {
      e.preventDefault();
      enter(star, e.ctrlKey || e.metaKey);
    }
  };
  const inside = (id: string) => data?.links.filter(([from, to]) => to === id && !isFolder(from)).length ?? 0;
  const look = star === null ? undefined : data?.looks.get(star);
  return (
    <section
      ref={ref}
      className="sky-panel"
      aria-label={full ? 'Constellation, full screen' : 'Constellation'}
      onKeyDown={e => {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const act = {
          '+': () => sky.zoom(1.3),
          '=': () => sky.zoom(1.3),
          '-': () => sky.zoom(1 / 1.3),
          '0': () => sky.fit(),
        }[e.key];
        if (!act) return;
        e.preventDefault();
        act();
      }}
    >
      <div
        ref={root}
        className="sky"
        role="listbox"
        tabIndex={0}
        aria-label="Notes"
        aria-describedby={`${id}-help`}
        aria-activedescendant={look ? `${id}-star` : undefined}
        data-grip={grip ?? undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={e => letGo(e, true)}
        onPointerCancel={e => letGo(e, false)}
        onPointerLeave={e => {
          if (hand.current) return;
          e.currentTarget.style.setProperty('--px', '0px');
          e.currentTarget.style.setProperty('--py', '0px');
          if (!painter.current?.ring) setStar(null);
        }}
        onClick={e => {
          if (!clicked.current) return;
          if (!openAt(e, e.ctrlKey || e.metaKey) && options.comets) comet(pointIn(root.current, e));
        }}
        onMouseDown={e => {
          // Stops the webview's own middle-click scrolling and pasting.
          if (e.button === 1) e.preventDefault();
        }}
        onAuxClick={e => {
          if (e.button === 1) openAt(e, true);
        }}
        onFocus={e => {
          if (e.currentTarget.matches(':focus-visible') && !hand.current) choose(star ?? sky.beside(null, 0, 0)?.id);
        }}
        onBlur={() => setStar(null)}
        onKeyDown={onKeyDown}
      >
        {options.dust && (
          <svg ref={backdrop} className="dust" aria-hidden="true">
            {dust.map((d, i) => (
              <circle
                key={`${d.x} ${d.y}`}
                cx={`${d.x}%`}
                cy={`${d.y}%`}
                r={d.r}
                className={d.twinkles ? 'twinkle' : undefined}
                style={d.twinkles ? { animationDelay: `${-i / 6}s` } : undefined}
              />
            ))}
          </svg>
        )}
        <canvas ref={canvas} />
        <canvas ref={trails} />
        {star !== null && look && (
          // Keyed, so that screen readers announce each star.
          <div
            key={star}
            ref={marker}
            id={`${id}-star`}
            className="star"
            role="option"
            aria-selected="true"
            data-path={star}
            tabIndex={-1}
          >
            <span className="sr-only">
              {look.title}, {words[look.glow]}
              {isFolder(star) && ` with ${count(inside(star), 'note')}`}
            </span>
          </div>
        )}
      </div>
      <p id={`${id}-help`} className="sr-only">
        Arrow keys go from note to note and Enter opens one. On a folder, Enter shows its notes. Shift and an arrow key
        move the star.
      </p>
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset is for forms. */}
      <div className="sky-tools" role="group" aria-label="Constellation view">
        <div className="legend-wrap">
          <button type="button" className="tool" aria-label="What the stars mean" aria-describedby={`${id}-legend`}>
            <Icon name="info" />
          </button>
          <ul className="legend" id={`${id}-legend`} role="tooltip">
            <li>
              <Dot glow="bright" />
              Reviewed
            </li>
            <li>
              <Dot glow="due" />
              Cards due
            </li>
            <li>
              <Dot glow="plain" />
              Nothing reviewed
            </li>
            {options.folders && (
              <li>
                <Dot glow="folder" />
                Folder
              </li>
            )}
            <li className="note">
              Larger dots have more links.
              {options.loose && <> Notes without links gather at the edge.</>}
            </li>
          </ul>
        </div>
        <Tool
          name="Replay"
          hint="Replay from the start"
          icon="replay"
          act={() => {
            if (data) places.reset(data.stars, data.links);
            sky.grow();
          }}
        />
        <Tool
          name="Zoom out"
          hint={full ? 'Zoom out (scroll down)' : 'Zoom out (Ctrl and scroll down)'}
          icon="minus"
          act={() => sky.zoom(1 / 1.35)}
        />
        <Tool
          name="Zoom in"
          hint={full ? 'Zoom in (scroll up)' : 'Zoom in (Ctrl and scroll up)'}
          icon="plus"
          act={() => sky.zoom(1.35)}
        />
        <Tool name="Show all stars" hint="Show all stars (0)" icon="fit" act={() => sky.fit()} />
        <button
          ref={full ? button => button?.focus({ preventScroll: true }) : undefined}
          type="button"
          className="tool"
          data-full
          aria-label={full ? 'Exit full screen' : 'Full screen'}
          title={full ? 'Exit full screen (Esc)' : 'Full screen'}
          onClick={onFull}
        >
          <Icon name={full ? 'shrink' : 'expand'} />
        </button>
      </div>
    </section>
  );
}

const pointIn = (el: HTMLElement | null, e: { clientX: number; clientY: number }): Point => {
  const box = el?.getBoundingClientRect();
  return { x: e.clientX - (box?.left ?? 0), y: e.clientY - (box?.top ?? 0) };
};

const Tool = ({ name, hint, icon, act }: { name: string; hint: string; icon: IconName; act: () => void }) => (
  <button type="button" className="tool" aria-label={name} title={hint} onClick={act}>
    <Icon name={icon} />
  </button>
);

const Dot = ({ glow }: { glow: Glow }) => (
  <svg className="dot" viewBox="-22 -22 44 44" aria-hidden="true" data-glow={glow}>
    {glow === 'folder' ? (
      <rect className="core" x={-4.5} y={-4.5} width={9} height={9} rx={2.5} />
    ) : (
      <>
        <circle className="halo" r={glow === 'bright' ? 10 : 8} />
        <circle className="core" r={glow === 'bright' ? 5 : glow === 'due' ? 3.5 : 2.5} />
      </>
    )}
  </svg>
);
