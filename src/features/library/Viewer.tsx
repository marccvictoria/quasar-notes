import type { PDFDocumentProxy } from 'pdfjs-dist';
import { type CSSProperties, Fragment, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { codeOf, type LibraryItem, listenToFrame, playVideo, stopVideo } from '../../ipc';
import type { VaultStore } from '../vault/useVault';
import { Media } from './Card';
import { drawPage, imageUrl, openPdf, textLayer } from './files';
import { findQuote } from './find';
import { HighlightBar } from './HighlightBar';
import { Moments } from './Moments';
import { type Highlight, highlightKey, highlightsOf, momentsOf } from './marks';
import { nameOfItem, youtubeId } from './model';
import type { Spot, Writer } from './passage';
import { useReadingPlace } from './reading';
import { useItemLinks } from './useItemLinks';
import { useKeptPlace } from './useKeptPlace';
import type { Library } from './useLibrary';

interface Props {
  /** What scrolls. */
  pages: RefObject<HTMLElement | null>;
  item: LibraryItem;
  spot: Spot | null;
  library: Library;
  store: VaultStore;
  /** The title of the open note, if there is one to write in. */
  note: string | null;
  writer: RefObject<Writer | null>;
  openNote: (path: string, inNewTab: boolean) => void;
}

/** An item opened beside the notes: PDF pages, a video that plays, or a picture. */
export function Viewer(props: Props) {
  const { item, library } = props;
  const video = item.kind === 'video' ? youtubeId(item.url) : null;
  if (item.missing)
    return (
      <p className="viewer-message" role="alert">
        The file isn’t in the Library folder any more.
      </p>
    );
  if (item.kind === 'pdf') return <Pdf key={item.id} {...props} />;
  if (item.kind === 'recording') return <Media item={item} library={library} />;
  if (video) return <Video key={video} video={video} {...props} />;
  return <Picture key={item.id} item={item} />;
}

const why = (error: unknown, usual: string) =>
  codeOf(error) === 'not_found' ? 'The file isn’t in the Library folder any more.' : usual;

function Message({ problem }: { problem: string }) {
  return (
    <p className="viewer-message" role={problem ? 'alert' : 'status'}>
      {problem || 'Opening…'}
    </p>
  );
}

function Picture({ item }: { item: LibraryItem }) {
  const [url, setUrl] = useState('');
  const [problem, setProblem] = useState('');
  // biome-ignore lint/correctness/useExhaustiveDependencies: the picture only changes with the item.
  useEffect(() => {
    let live = true;
    let mine = '';
    const failed = (error: unknown) => live && setProblem(why(error, 'This picture couldn’t be opened.'));
    imageUrl(item).then(found => {
      mine = found;
      if (live) setUrl(found);
      else URL.revokeObjectURL(found);
    }, failed);
    return () => {
      live = false;
      if (mine) URL.revokeObjectURL(mine);
    };
  }, [item.id]);
  if (!url || problem) return <Message problem={problem} />;
  return (
    <img
      className="viewer-image"
      src={url}
      alt={nameOfItem(item)}
      onError={() => setProblem('This picture couldn’t be opened. The file may be damaged.')}
    />
  );
}

/** The player's page sends nothing but this, and anything else is left out. */
function timeIn(message: unknown): number | null {
  if (typeof message !== 'object' || message === null || !('time' in message)) return null;
  const { time } = message;
  return typeof time === 'number' && time >= 0 && time < 1e7 ? time : null;
}

function Video({ video, item, spot, store, note, writer, openNote }: Props & { video: string }) {
  const [src, setSrc] = useState('');
  const [problem, setProblem] = useState('');
  const [time, setTime] = useState<number | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const first = useRef(spot);
  useEffect(() => {
    let live = true;
    if (!navigator.onLine) setProblem('You’re offline. YouTube videos need a connection.');
    else
      playVideo(video, Math.floor(first.current?.time ?? 0)).then(
        address => live && setSrc(address),
        () => live && setProblem('The video couldn’t be started. Close Quasar and open it again.'),
      );
    return () => {
      live = false;
      void stopVideo().catch(() => {});
    };
  }, [video]);
  useEffect(() => {
    const page = src && frame.current?.contentWindow;
    if (!page) return;
    return listenToFrame(page, message => {
      const now = timeIn(message);
      if (now !== null) setTime(now);
    });
  }, [src]);
  const seek = useCallback(
    (to: number) => {
      if (src) frame.current?.contentWindow?.postMessage({ seek: to }, new URL(src).origin);
    },
    [src],
  );
  // The player starts at the first one by itself.
  useEffect(() => {
    if (spot !== first.current && typeof spot?.time === 'number') seek(spot.time);
  }, [spot, seek]);

  const links = useItemLinks(item, store.vault.revision);
  const moments = useMemo(() => momentsOf(links), [links]);
  if (problem) return <Message problem={problem} />;
  return (
    <>
      <div className="viewer-video">
        {src && (
          <iframe
            ref={frame}
            src={src}
            title={nameOfItem(item)}
            // It can't open windows or lead this one elsewhere.
            sandbox="allow-scripts allow-same-origin allow-presentation"
            allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
            allowFullScreen
          />
        )}
      </div>
      <Moments {...{ item, time, moments, note, writer }} say={store.say} onSeek={seek} onNote={openNote} />
    </>
  );
}

// ---- PDF -----------------------------------------------------------------

const NONE: Highlight[] = [];
/** Dragging through a color picker sends many colors. Only the last one is worth writing down. */
const COLOR_AFTER_MS = 250;

function Pdf({ pages, item, spot, library, store, openNote }: Props) {
  const { id } = item;
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  // First, so that the other one keeps the page this one goes to.
  useReadingPlace(pages, doc, id, spot !== null, library.places);
  useKeptPlace(pages, doc);
  const [ratio, setRatio] = useState(1.3);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let live = true;
    let opened: PDFDocumentProxy | null = null;
    const start = async () => {
      opened = await openPdf(id);
      const { width, height } = (await opened.getPage(1)).getViewport({ scale: 1 });
      if (!live) return void opened.loadingTask.destroy();
      setRatio(height / width);
      setDoc(opened);
    };
    start().catch((error: unknown) => {
      if (!live) return;
      const locked = error instanceof Error && error.name === 'PasswordException';
      setProblem(
        locked
          ? 'This PDF is locked with a password, so Quasar can’t show it.'
          : why(error, 'This PDF couldn’t be opened. The file may be damaged.'),
      );
    });
    return () => {
      live = false;
      void opened?.loadingTask.destroy();
    };
  }, [id]);

  const links = useItemLinks(item, store.vault.revision);
  // A new color shows before the notes have it.
  const [recolored, setRecolored] = useState<{ key: string; color: string } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the links that just arrived have the color.
  useEffect(() => setRecolored(null), [links]);
  const onPage = useMemo(() => {
    const byPage = new Map<number, Highlight[]>();
    for (const found of highlightsOf(links)) {
      const changed = recolored?.key === highlightKey(found);
      const highlight = changed ? { ...found, color: recolored.color } : found;
      byPage.set(found.page, [...(byPage.get(found.page) ?? []), highlight]);
    }
    return byPage;
  }, [links, recolored]);
  const [picked, setPicked] = useState<{ highlight: Highlight; box: DOMRect } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const recolor = (highlight: Highlight, color: string) => {
    setRecolored({ key: highlightKey(highlight), color });
    setPicked(old => old && { ...old, highlight: { ...highlight, color } });
    clearTimeout(timer.current);
    timer.current = setTimeout(
      () => void store.colorPassage(id, highlight.page, highlight.quote, color),
      COLOR_AFTER_MS,
    );
  };
  const pick = useCallback((highlight: Highlight, box: DOMRect) => setPicked({ highlight, box }), []);
  if (!doc) return <Message problem={problem} />;
  const sheets = Array.from({ length: doc.numPages }, (_, i) => (
    <Page
      // biome-ignore lint/suspicious/noArrayIndexKey: pages are known by their number.
      key={i}
      doc={doc}
      number={i + 1}
      ratio={ratio}
      spot={spot && (spot.page ?? 1) === i + 1 ? spot : null}
      highlights={onPage.get(i + 1) ?? NONE}
      onPick={pick}
    />
  ));
  return (
    <>
      {sheets}
      <HighlightBar pages={pages} picked={picked} onColor={recolor} onNote={openNote} onClose={() => setPicked(null)} />
    </>
  );
}

/** Where to draw attention, in shares of the page. */
interface Mark {
  left: number;
  top: number;
  width: number;
  height: number;
}
interface Lines {
  divs: HTMLElement[];
  texts: string[];
}

/** Finds words on a page and measures where they are. */
function measure({ divs, texts }: Lines, quote: string, frame: DOMRect): Mark[] {
  return findQuote(texts, quote).flatMap(({ text, from, to }) => {
    const node = divs[text]?.firstChild;
    if (!(node instanceof Text)) return [];
    const range = document.createRange();
    range.setStart(node, Math.min(from, node.length));
    range.setEnd(node, Math.min(to, node.length));
    const at = range.getBoundingClientRect();
    return {
      left: (at.left - frame.left) / frame.width,
      top: (at.top - frame.top) / frame.height,
      width: at.width / frame.width,
      height: at.height / frame.height,
    };
  });
}

const part = (n: number) => `${n * 100}%`;
const styleOf = (mark: Mark) => ({
  left: part(mark.left),
  top: part(mark.top),
  width: part(mark.width),
  height: part(mark.height),
});

/**
 * Draws itself when it comes near the screen, again when the pane changes width, and lets go of
 * its picture when it is far away, or a long book would fill the memory.
 */
function Page({
  doc,
  number,
  ratio,
  spot,
  highlights,
  onPick,
}: {
  doc: PDFDocumentProxy;
  number: number;
  ratio: number;
  spot: Spot | null;
  highlights: Highlight[];
  onPick: (highlight: Highlight, box: DOMRect) => void;
}) {
  const box = useRef<HTMLElement>(null);
  const picture = useRef<HTMLDivElement>(null);
  const words = useRef<HTMLDivElement>(null);
  const [shape, setShape] = useState(ratio);
  /** The text of the page. Changes when it has been laid out anew. */
  const [lines, setLines] = useState<Lines | null>(null);
  const [marks, setMarks] = useState<Mark[]>([]);
  const [painted, setPainted] = useState<{ highlight: Highlight; marks: Mark[] }[]>([]);

  useEffect(() => {
    const [frame, canvasBox, text] = [box.current, picture.current, words.current];
    if (!frame || !canvasBox || !text) return;
    let [near, drawn, stopped, hasText] = [false, 0, false, false];
    let timer: ReturnType<typeof setTimeout>;
    let task: { cancel: () => void } | null = null;
    const draw = async () => {
      const width = Math.round(frame.clientWidth * devicePixelRatio);
      if (!near || !width || width === drawn) return;
      drawn = width;
      task?.cancel();
      // Drawn off to the side first, so the old page stays up until the sharper one is ready.
      const canvas = document.createElement('canvas');
      try {
        const render = await drawPage(doc, number, width, canvas);
        task = render.task;
        await render.task.promise;
        if (stopped || drawn !== width) return;
        canvas.setAttribute('role', 'img');
        canvas.setAttribute('aria-label', `Page ${number}`);
        canvasBox.replaceChildren(canvas);
        setShape(canvas.height / canvas.width);
        if (hasText) return;
        hasText = true;
        const viewport = render.page.getViewport({ scale: 1 });
        frame.style.setProperty('--page-width', String(viewport.width));
        scale();
        const Layer = await textLayer();
        text.replaceChildren();
        const layer = new Layer({ textContentSource: render.page.streamTextContent(), container: text, viewport });
        await layer.render();
        if (!stopped && hasText) setLines({ divs: layer.textDivs, texts: layer.textContentItemsStr });
      } catch {
        // Cancelled by a newer size, or the document closed.
      }
    };
    const scale = () => {
      const base = Number(frame.style.getPropertyValue('--page-width'));
      if (base) text.style.setProperty('--total-scale-factor', String(frame.clientWidth / base));
    };
    const later = () => {
      scale();
      clearTimeout(timer);
      timer = setTimeout(draw, 160);
    };
    const seen = new IntersectionObserver(
      ([entry]) => {
        near = entry?.isIntersecting ?? false;
        if (near) return later();
        [drawn, hasText] = [0, false];
        task?.cancel();
        canvasBox.replaceChildren();
        text.replaceChildren();
        setLines(null);
      },
      { root: frame.closest('.refscroll'), rootMargin: '800px' },
    );
    const size = new ResizeObserver(later);
    seen.observe(frame);
    size.observe(frame);
    return () => {
      stopped = true;
      clearTimeout(timer);
      task?.cancel();
      seen.disconnect();
      size.disconnect();
    };
  }, [doc, number]);

  useEffect(() => {
    if (!spot?.page && !spot?.quote) return;
    box.current?.scrollIntoView({ block: 'start' });
  }, [spot]);
  useEffect(() => {
    const frame = box.current?.getBoundingClientRect();
    if (!spot?.quote || !lines || !frame?.width) return setMarks([]);
    setMarks(measure(lines, spot.quote, frame));
  }, [spot, lines]);
  useEffect(() => {
    const frame = box.current?.getBoundingClientRect();
    if (!lines || !frame?.width) return setPainted([]);
    setPainted(
      highlights
        .map(highlight => ({ highlight, marks: measure(lines, highlight.quote, frame) }))
        .filter(found => found.marks.length > 0),
    );
  }, [highlights, lines]);
  const first = useRef<HTMLElement>(null);
  useEffect(() => {
    if (marks.length) first.current?.scrollIntoView({ block: 'center' });
  }, [marks]);

  /** The text lies over the highlights, so that it can be selected. Clicks have to be looked up. */
  const under = (e: { clientX: number; clientY: number }) => {
    const frame = box.current?.getBoundingClientRect();
    if (!frame?.width) return undefined;
    const x = (e.clientX - frame.left) / frame.width;
    const y = (e.clientY - frame.top) / frame.height;
    return painted.findLast(({ marks: all }) =>
      all.some(m => x >= m.left && x <= m.left + m.width && y >= m.top && y <= m.top + m.height),
    )?.highlight;
  };
  // A passage that is highlighted needs no second color to be seen.
  const isPainted = painted.some(({ highlight }) => highlight.quote === spot?.quote);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: for the keyboard, each highlight is a button.
    <section
      ref={box}
      className="pdf-page"
      data-page={number}
      style={{ aspectRatio: `1 / ${shape}` }}
      aria-label={`Page ${number}`}
      onPointerMove={e => e.currentTarget.toggleAttribute('data-over', under(e) !== undefined)}
      onClick={e => {
        const highlight = getSelection()?.isCollapsed === false ? undefined : under(e);
        if (highlight) onPick(highlight, new DOMRect(e.clientX, e.clientY - 8, 0, 16));
      }}
    >
      <div ref={picture} className="pdf-picture" />
      {painted.map(({ highlight, marks: [head, ...rest] }) => {
        if (!head) return null;
        const color = { '--mark': highlight.color } as CSSProperties;
        return (
          <Fragment key={highlightKey(highlight)}>
            <button
              type="button"
              className="pdf-highlight"
              style={{ ...styleOf(head), ...color }}
              aria-label={`Highlight: ${highlight.quote}`}
              onClick={e => {
                e.stopPropagation();
                onPick(highlight, e.currentTarget.getBoundingClientRect());
              }}
            />
            {rest.map((mark, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: they are always replaced together.
              <i key={i} className="pdf-highlight" style={{ ...styleOf(mark), ...color }} />
            ))}
          </Fragment>
        );
      })}
      {marks.map((mark, i) => (
        <i
          // biome-ignore lint/suspicious/noArrayIndexKey: they are always replaced together.
          key={i}
          ref={i ? null : first}
          className={isPainted ? 'pdf-mark quiet-mark' : 'pdf-mark'}
          style={styleOf(mark)}
        />
      ))}
      <div ref={words} className="pdf-text" />
    </section>
  );
}
