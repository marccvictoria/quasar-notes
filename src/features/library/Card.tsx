import { type CSSProperties, type MouseEvent, useEffect, useRef, useState } from 'react';
import { type LibraryItem, openLink } from '../../ipc';
import { Icon } from '../../ui/Icon';
import { usePlayer } from './audio';
import { coverOf } from './files';
import { added, clock, kinds, nameOfItem, opensIn, UNSORTED, youtubeId } from './model';
import type { Library } from './useLibrary';

/** The card a dialog grows out of. */
export interface From {
  x: number;
  y: number;
  width: number;
}
export interface Shelf {
  library: Library;
  /** Opens an item's details. */
  onOpen: (id: string, from: From | null) => void;
  /** Shows an item beside the notes. */
  onShow: (item: LibraryItem) => void;
  /** Set while things are being selected: whether this one is. */
  picked?: boolean | undefined;
  /** How deep the title is as a heading: 2 when no topic is named above it. */
  level?: 2 | 3;
}
interface Props extends Shelf {
  item: LibraryItem;
}

const originOf = (e: MouseEvent<HTMLElement>): From | null => {
  const box = e.currentTarget.closest('.res')?.getBoundingClientRect();
  return box ? { x: box.x + box.width / 2, y: box.y + box.height / 2, width: box.width } : null;
};

const useSound = (item: LibraryItem, library: Library) => usePlayer(item, library.update);

export function Pin({ item, library }: { item: LibraryItem; library: Library }) {
  return (
    <button
      type="button"
      className="tool pin"
      aria-pressed={item.pinned}
      aria-label={`Pin ${nameOfItem(item)}`}
      title={item.pinned ? 'Unpin' : 'Pin'}
      onClick={() => library.update(item.id, { pinned: !item.pinned })}
    >
      <Icon name="pin" />
    </button>
  );
}

/** The title opens the thing itself. The rest of the card opens its details. */
function CardTitle({ item, library, onOpen, onShow, level = 3 }: Props) {
  const sound = useSound(item, library);
  const how = opensIn(item);
  const hint = {
    sound: sound.on ? 'Pause' : 'Play',
    pane: item.kind === 'video' ? 'Play beside your notes' : 'Open beside your notes',
    browser: 'Open in your browser',
    details: 'Details',
  }[how ?? 'details'];
  const open = (e: MouseEvent<HTMLElement>) => {
    if (how === 'sound') void sound.toggle();
    else if (how === 'pane') onShow(item);
    else if (how === 'browser' && item.url) openLink(item.url).catch(() => onOpen(item.id, null));
    else onOpen(item.id, originOf(e));
  };
  return (
    <h3 aria-level={level}>
      <button type="button" className="res-title" title={hint} onClick={open}>
        {nameOfItem(item)}
      </button>
    </h3>
  );
}

function OpenDetails({ item, onOpen, picked }: Pick<Props, 'item' | 'onOpen' | 'picked'>) {
  if (picked !== undefined)
    // The shelf handles the click, because all of the card counts.
    return (
      <button type="button" className="res-open" aria-pressed={picked} aria-label={`Select ${nameOfItem(item)}`}>
        <i className="res-check">{picked && <Icon name="check" />}</i>
      </button>
    );
  return (
    <button
      type="button"
      className="res-open"
      aria-label={`Details of ${nameOfItem(item)}`}
      onClick={e => onOpen(item.id, originOf(e))}
    />
  );
}

export function Card(props: Props) {
  const { item, library, onOpen, picked } = props;
  return (
    <article className="res card" data-tint={item.tint} data-kind={item.kind}>
      <OpenDetails item={item} onOpen={onOpen} picked={picked} />
      <Media item={item} library={library} />
      <div className="res-text">
        <CardTitle {...props} />
        {item.by && <p className="by">{item.by}</p>}
        {item.note && <p className="res-note">{item.note}</p>}
        <p className="meta">
          <Icon name={item.kind} />
          {item.missing ? 'File missing' : kinds[item.kind].one}
          {item.topic && `, ${item.topic}`}
        </p>
      </div>
      <Pin item={item} library={library} />
    </article>
  );
}

export function Row(props: Props) {
  const { item, library, onOpen, picked } = props;
  return (
    <article className="res list-row" data-tint={item.tint} data-kind={item.kind}>
      <OpenDetails item={item} onOpen={onOpen} picked={picked} />
      <div className="thumb">
        {item.kind === 'recording' ? (
          <PlayButton item={item} library={library} />
        ) : item.kind === 'book' || item.kind === 'article' ? (
          <Icon name={item.kind} />
        ) : (
          <Picture item={item} />
        )}
      </div>
      <div className="row-title">
        <CardTitle {...props} />
        {item.by && <p className="by">{item.by}</p>}
      </div>
      <span>{item.missing ? 'File missing' : kinds[item.kind].one}</span>
      <span className="row-topic">{item.topic ?? UNSORTED}</span>
      <span>{added(item.added)}</span>
      <Pin item={item} library={library} />
    </article>
  );
}

/** What the item looks like. `large` is for its details. */
export function Media({ item, library, large = false }: { item: LibraryItem; library: Library; large?: boolean }) {
  if (item.kind === 'recording') return <Player item={item} library={library} />;
  if (item.kind === 'article') return null;
  if (item.kind === 'book')
    return (
      <div className="media book" aria-hidden="true">
        <div className="cover">
          <b>{nameOfItem(item)}</b>
          <i>{item.by}</i>
        </div>
      </div>
    );
  return (
    <div className={`media ${item.kind}`}>
      <Picture item={item} large={large} />
    </div>
  );
}

/** Loads when it comes near the screen. Without a picture, the card keeps its shape. */
function Picture({ item, large = false }: { item: LibraryItem; large?: boolean }) {
  const place = useRef<HTMLSpanElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const video = item.kind === 'video' ? youtubeId(item.url) : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: these are what a picture depends on. The title isn't.
  useEffect(() => {
    if (!place.current) return;
    let live = true;
    const seen = new IntersectionObserver(
      entries => {
        if (!entries.some(entry => entry.isIntersecting)) return;
        seen.disconnect();
        coverOf(item).then(found => live && setUrl(found));
      },
      { rootMargin: '400px' },
    );
    seen.observe(place.current);
    return () => {
      live = false;
      seen.disconnect();
    };
  }, [item.id, video, item.missing]);

  const alt = !large ? '' : item.kind === 'pdf' ? 'First page' : item.kind === 'image' ? nameOfItem(item) : '';
  if (url)
    return (
      <>
        <img src={url} alt={alt} draggable={false} onError={() => setUrl(null)} />
        {item.kind === 'video' && (
          <span className="play-mark">
            <Icon name="play" />
          </span>
        )}
      </>
    );
  if (item.kind === 'pdf' && !large)
    return (
      <span ref={place} className="page" aria-hidden="true">
        <b>{nameOfItem(item)}</b>
        <u />
        <u />
        <u />
        <u />
      </span>
    );
  return (
    <span ref={place} className="no-picture">
      <Icon name={item.kind} />
    </span>
  );
}

// ---- Sound ---------------------------------------------------------------

export function Wave({ peaks, done = 0 }: { peaks: number[]; done?: number }) {
  return (
    <span className="wave" aria-hidden="true">
      {peaks.map((peak, i) => (
        <i
          // biome-ignore lint/suspicious/noArrayIndexKey: each bar is a place in time.
          key={i}
          data-done={(i + 0.5) / peaks.length < done || undefined}
          style={{ '--h': Math.max(0.08, peak) } as CSSProperties}
        />
      ))}
    </span>
  );
}

const FLAT: number[] = Array(56).fill(0.3);

function PlayButton({ item, library }: { item: LibraryItem; library: Library }) {
  const sound = useSound(item, library);
  return (
    <button
      type="button"
      className="play"
      disabled={opensIn(item) !== 'sound'}
      aria-label={`${sound.on ? 'Pause' : 'Play'} ${nameOfItem(item)}`}
      onClick={() => void sound.toggle()}
    >
      <Icon name={sound.on ? 'pause' : 'play'} />
    </button>
  );
}

function Player({ item, library }: { item: LibraryItem; library: Library }) {
  const sound = useSound(item, library);
  const total = item.seconds || 1;
  return (
    <div className="media player">
      <PlayButton item={item} library={library} />
      <div className="scrub">
        <Wave peaks={item.peaks ?? FLAT} done={sound.at / total} />
        <input
          type="range"
          aria-label="Position"
          aria-valuetext={clock(sound.at)}
          min={0}
          max={total}
          step={0.1}
          value={Math.min(sound.at, total)}
          disabled={opensIn(item) !== 'sound' || item.seconds === null}
          onChange={e => void sound.seek(Number(e.target.value))}
        />
      </div>
      <span className="time">
        {item.seconds !== null || sound.at ? clock(sound.on || sound.at ? sound.at : total) : ''}
      </span>
      {sound.failed && (
        <p className="error" role="alert">
          This recording couldn’t be played.
        </p>
      )}
    </div>
  );
}
