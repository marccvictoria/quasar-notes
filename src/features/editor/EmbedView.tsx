import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { type KeyboardEvent, use, useEffect, useRef, useState } from 'react';
import * as ipc from '../../ipc';
import { Icon } from '../../ui/Icon';
import { pictureUrl } from '../library/files';
import { type Embed, EmbedContext, nameOfEmbed, readEmbed, withWidth } from './embed';

const NARROWEST = 80;
const STEP = 20;

export function EmbedView(props: ReactNodeViewProps) {
  const { node, selected } = props;
  const source: string = node.attrs.source;
  const { open } = use(EmbedContext);
  const embed = readEmbed(source);
  if (!embed) return <NodeViewWrapper as="span">{source}</NodeViewWrapper>;
  if (embed.kind === 'pdf')
    return (
      <NodeViewWrapper as="span" className="embed" data-selected={selected}>
        <button type="button" className="link" data-open data-to="pdf" onClick={() => open(embed.target)}>
          {nameOfEmbed(embed)}
        </button>
      </NodeViewWrapper>
    );
  return (
    <NodeViewWrapper as="span" className="embed" data-picture data-selected={selected}>
      {embed.web ? <OnTheWeb embed={embed} /> : <Picture {...{ props, embed, source }} />}
    </NodeViewWrapper>
  );
}

function OnTheWeb({ embed }: { embed: Embed }) {
  const host = URL.parse(embed.target)?.host ?? 'a website';
  return (
    <span className="no-image">
      <Icon name="image" />
      <span>
        <strong>This image is on {host}</strong> Quasar doesn’t load pictures from the web, because that tells the site
        when you read this note.
      </span>
      <button type="button" className="secondary small" onClick={() => ipc.openLink(embed.target).catch(() => {})}>
        Open in browser
      </button>
    </span>
  );
}

type State = { url: string } | 'loading' | 'missing' | 'broken';

/** The picture's address, which follows the file when it changes. */
function usePicture({ target, wiki }: Embed): [State, () => void] {
  const { note, revision } = use(EmbedContext);
  const [state, setState] = useState<State>('loading');
  const shown = useRef<{ key: string; url: string } | null>(null);
  const forget = () => {
    if (shown.current) URL.revokeObjectURL(shown.current.url);
    shown.current = null;
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new revision means the file may have changed.
  useEffect(() => {
    let live = true;
    const show = async () => {
      const found = await ipc.findPicture(note, target, wiki);
      if (!live) return;
      if (!found) {
        forget();
        return setState('missing');
      }
      const key = `${found.path}\n${found.version}`;
      if (shown.current?.key === key) return;
      const url = await pictureUrl(found.path);
      if (!live) return URL.revokeObjectURL(url);
      forget();
      shown.current = { key, url };
      setState({ url });
    };
    show().catch(() => {
      if (!live) return;
      forget();
      setState('broken');
    });
    return () => {
      live = false;
    };
  }, [note, target, wiki, revision]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the picture leaves the note.
  useEffect(() => forget, []);
  return [state, () => setState('broken')];
}

function Picture({ props, embed, source }: { props: ReactNodeViewProps; embed: Embed; source: string }) {
  const { updateAttributes, selected } = props;
  const [state, fail] = usePicture(embed);
  const box = useRef<HTMLSpanElement>(null);
  /** While it is dragged. The note changes once, at the end. */
  const [dragged, setDragged] = useState<number | null>(null);
  const grab = useRef<{ x: number; width: number } | null>(null);
  const name = nameOfEmbed(embed);
  if (state === 'missing' || state === 'broken')
    return (
      <span className="no-image">
        <Icon name="image" />
        <span>
          {state === 'missing' ? (
            <>
              <strong>{name} isn’t in this vault</strong> The note still names it. Put the file back and it shows again.
            </>
          ) : (
            <>
              <strong>{name} can’t be shown</strong> The file is there, but it isn’t a picture Quasar can read.
            </>
          )}
        </span>
      </span>
    );
  const most = () => box.current?.closest('p, h1, h2, h3, h4, h5, h6')?.clientWidth || 680;
  const inReach = (width: number) => Math.round(Math.max(NARROWEST, Math.min(most(), width)));
  const save = (width: number | null) => {
    if (width !== embed.width) updateAttributes({ source: withWidth(source, width) });
  };
  const now = () => box.current?.offsetWidth ?? NARROWEST;
  const onKeyDown = (e: KeyboardEvent) => {
    const by = e.key === 'ArrowRight' ? STEP : e.key === 'ArrowLeft' ? -STEP : 0;
    if (!by) return;
    e.preventDefault();
    e.stopPropagation();
    save(inReach(now() + by));
  };
  const width = dragged ?? embed.width;
  return (
    <span ref={box} className="figure" style={width ? { width } : undefined}>
      {typeof state === 'object' && <img src={state.url} alt={name} draggable={false} onError={fail} />}
      {typeof state === 'object' && (
        <button
          type="button"
          className="grip"
          role="slider"
          aria-label={`Width of ${name}`}
          aria-valuenow={width ?? now()}
          aria-valuemin={NARROWEST}
          aria-valuemax={most()}
          title="Drag to resize. Double-click for full size."
          onDoubleClick={() => save(null)}
          onKeyDown={onKeyDown}
          onPointerDown={e => {
            e.currentTarget.setPointerCapture(e.pointerId);
            grab.current = { x: e.clientX, width: now() };
          }}
          onPointerMove={e => {
            const from = grab.current;
            if (from && (dragged !== null || Math.abs(e.clientX - from.x) > 2))
              setDragged(inReach(from.width + e.clientX - from.x));
          }}
          onPointerUp={() => {
            grab.current = null;
            if (dragged !== null) save(dragged);
            setDragged(null);
          }}
          onPointerCancel={() => {
            grab.current = null;
            setDragged(null);
          }}
        />
      )}
      {(selected || dragged !== null) && <code>{withWidth(source, width)}</code>}
    </span>
  );
}
