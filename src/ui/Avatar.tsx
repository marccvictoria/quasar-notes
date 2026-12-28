import { useEffect, useRef } from 'react';
import { characterOf, type Layer, windowViews } from './characters';
import { type AvatarLight, useLight } from './daylight';

/** Below this, only the face fits. */
const SMALL = 44;
/** The rest moves with the head. */
const still: Layer['part'][] = ['back', 'body'];

interface AvatarProps {
  id: string;
  photo?: string | null;
  size: number;
  /** The time of day in the window behind them. */
  light: AvatarLight;
}
export function Avatar({ id, photo, size, light }: AvatarProps) {
  if (photo) return <img className="avatar" src={photo} alt="" width={size} height={size} />;
  return <Painting id={characterOf(id).id} size={size} light={light} />;
}

/**
 * When the pointer comes in, the character blinks and their loose hair moves. Their eyes follow the
 * pointer until it leaves, and a click makes them nod. In a button, the whole button counts.
 */
function Painting({ id, size, light }: { id: string; size: number; light: AvatarLight }) {
  const now = useLight(light);
  const root = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const over = el.closest('button') ?? el;
    let timer = 0;
    const blink = (again: boolean) => {
      clearTimeout(timer);
      el.dataset.blink = '';
      timer = window.setTimeout(() => {
        delete el.dataset.blink;
        if (again) timer = window.setTimeout(() => blink(false), 130);
      }, 130);
    };
    const greet = () => {
      el.dataset.awake = '';
      // Now and then twice, as people do.
      blink(Math.random() < 0.35);
    };
    const follow = (e: PointerEvent) => {
      const box = el.getBoundingClientRect();
      const x = (e.clientX - box.x) / box.width - 0.5;
      const y = (e.clientY - box.y) / box.height - 0.5;
      const far = Math.max(0.5, Math.hypot(x, y));
      el.style.setProperty('--gaze-x', `${(x / far) * size * 0.026}px`);
      el.style.setProperty('--gaze-y', `${(y / far) * size * 0.018}px`);
      el.style.setProperty('--lean', String(x / far));
    };
    const leave = () => {
      delete el.dataset.awake;
      el.style.removeProperty('--gaze-x');
      el.style.removeProperty('--gaze-y');
      el.style.removeProperty('--lean');
    };
    const nod = () => {
      el.dataset.nod = '';
    };
    const rest = (e: AnimationEvent) => {
      // The hair's movement ends too, and must not cut the nod short.
      if (e.target instanceof Element && e.target.matches('.lean')) delete el.dataset.nod;
    };
    const stop = new AbortController();
    const { signal } = stop;
    over.addEventListener('pointerenter', greet, { signal });
    over.addEventListener('pointermove', follow, { signal });
    over.addEventListener('pointerleave', leave, { signal });
    over.addEventListener('click', nod, { signal });
    el.addEventListener('animationend', rest, { signal });
    over.addEventListener('focus', greet, { signal });
    over.addEventListener('blur', leave, { signal });
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [size]);
  const { layers, root: hair } = characterOf(id);
  // Decoded at once, so a face never appears before its eyes.
  const draw = ({ src, part }: Layer) => (
    <img
      key={src}
      src={src}
      alt=""
      className={part}
      decoding="sync"
      style={part === 'wiggle' ? { transformOrigin: hair } : undefined}
    />
  );
  return (
    <span
      ref={root}
      className="avatar painted"
      aria-hidden="true"
      data-who={id}
      data-small={size < SMALL || undefined}
      style={{ width: size, height: size }}
    >
      <span className="scene">
        <span className="view">
          {now.map(({ time, opacity }) => (
            <img key={time} src={windowViews[time]} alt="" decoding="sync" data-time={time} style={{ opacity }} />
          ))}
        </span>
        {now.map(({ time, opacity }) => (
          <span key={time} className="person" style={{ opacity }}>
            {layers[time].filter(({ part }) => still.includes(part)).map(draw)}
            <span className="lean">{layers[time].filter(({ part }) => !still.includes(part)).map(draw)}</span>
          </span>
        ))}
      </span>
    </span>
  );
}

/** Shrinks a picked image to a small square, so it fits in the settings file. */
export async function readPhoto(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 192;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('no canvas');
  context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 192, 192);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.88);
}
