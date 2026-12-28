import { type PointerEvent, type Ref, useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '../../ui/Icon';
import { justAdded } from './added';
import { CodeEditor } from './CodeEditor';
import { HIGHEST, type Kind, LOWEST, readInfo, withInfo, within } from './info';
import { type Log, useRun } from './useRun';

/** How high a block is before it says so itself. */
const FIRST_HEIGHT = 160;

export interface BlockChange {
  info?: string;
  code?: string;
}

/** An interactive block: what its page shows, its tools and its code. */
export function Block({
  kind,
  info,
  code,
  full = false,
  onChange,
  onOpenTab,
  onDelete,
}: {
  kind: Kind;
  /** What stands behind the language in the fence. */
  info: string;
  code: string;
  /** In a tab of its own, with the code beside the output. */
  full?: boolean;
  onChange: (change: BlockChange) => void;
  onOpenTab?: () => void;
  onDelete?: () => void;
}) {
  const { title, height: fixed, id } = readInfo(info);
  const root = useRef<HTMLElement>(null);
  const leave = useCallback(
    () => root.current?.querySelector<HTMLElement>('.block-tools button, .block-bar button')?.focus(),
    [],
  );
  const { standing, ran, frame, element, problem, log, height, hover, run } = useRun({
    kind,
    code,
    id,
    onId: name => onChange({ info: withInfo(info, 'id', name) }),
    root,
    onLeave: leave,
  });
  const [open, setOpen] = useState(() => justAdded.has(code));
  // A new empty block is there to be written in. One with code shows what it does first.
  const [chosen, setChosen] = useState(() => code === '' && justAdded.has(code));
  useEffect(() => {
    justAdded.delete(code);
  }, [code]);
  const editing = open || full;
  const edit = () => {
    setChosen(true);
    setOpen(true);
  };

  const name = title || 'Untitled block';
  const stale = ran !== null && ran !== code;
  const [dragged, setDragged] = useState<number | null>(null);
  const [splitting, setSplitting] = useState(false);
  const shown = dragged ?? fixed ?? height ?? FIRST_HEIGHT;
  const setHeight = (next: number) => onChange({ info: withInfo(info, 'height', String(within(next))) });

  /** Waiting for the user, with buttons of its own. */
  const notice = !frame && (standing === 'new' || standing === 'off');
  let output = null;
  if (notice && standing === 'off') {
    output = (
      <div className="block-notice">
        <p>
          <strong>This block stopped responding.</strong> Quasar reloaded the page and turned the block off. Your note
          is saved.
        </p>
        <div>
          {!editing && (
            <button type="button" className="secondary small" onClick={edit}>
              Edit code
            </button>
          )}
          <button type="button" className="secondary small" onClick={run}>
            Run again
          </button>
        </div>
      </div>
    );
  } else if (notice) {
    output = (
      <div className="block-notice">
        <p>
          <strong>{name}</strong> hasn’t run on this computer yet. It can’t read your notes or go online.
        </p>
        <div>
          {!editing && (
            <button type="button" className="secondary small" onClick={edit}>
              Show code
            </button>
          )}
          <button type="button" className="primary small" onClick={run}>
            Run
          </button>
        </div>
      </div>
    );
  } else {
    output = (
      <>
        {frame ? (
          <iframe
            key={frame.run}
            ref={element as Ref<HTMLIFrameElement>}
            title={name}
            sandbox="allow-scripts"
            src={frame.url}
            style={full ? undefined : { height: shown }}
          />
        ) : (
          // Keeps the place of a block that isn't loaded, so the text doesn't jump.
          !problem && !full && <div style={{ height: shown }} />
        )}
        {frame && !full && (
          <SizeHandle
            height={shown}
            onDrag={setDragged}
            onDrop={next => {
              setDragged(null);
              setHeight(next);
            }}
            onFit={() => onChange({ info: withInfo(info, 'height', null) })}
          />
        )}
      </>
    );
  }
  const out = (
    <div className="block-out" data-dragging={dragged !== null || undefined}>
      {output}
    </div>
  );
  const trouble = problem && (
    <div className="block-problem" role="alert">
      <p>{problem.message}</p>
      {problem.line && <span>Line {problem.line}</span>}
      {!editing && (
        <button type="button" className="quiet" onClick={edit}>
          Edit code
        </button>
      )}
    </div>
  );
  const bar = (
    <header className="block-bar">
      <input
        aria-label="Block title"
        placeholder="Untitled block"
        value={title}
        onChange={e => onChange({ info: withInfo(info, 'title', e.target.value) })}
      />
      {stale && <span>Changed since it ran</span>}
      {!full && (
        <button type="button" className="quiet" onClick={() => setOpen(false)}>
          Done
        </button>
      )}
      <button type="button" className="run" title="Run (Ctrl Enter)" onClick={run}>
        Run
      </button>
    </header>
  );
  const editor = (
    <CodeEditor
      label={`Code for ${name}`}
      kind={kind}
      value={code}
      badLine={stale ? null : (problem?.line ?? null)}
      focused={chosen && !full}
      onChange={text => onChange({ code: text })}
      onRun={run}
    />
  );
  if (full)
    return (
      <section ref={root} className="block-full" aria-label={name} data-dragging={splitting || undefined}>
        <Split
          onDragging={setSplitting}
          left={
            <>
              {bar}
              {editor}
            </>
          }
          right={
            <>
              {out}
              {trouble}
              <Console log={log} />
            </>
          }
        />
      </section>
    );
  return (
    <section ref={root} className="block-view" aria-label={name} data-hover={hover || undefined}>
      {out}
      {trouble}
      {!editing && (
        <div className="block-tools" role="toolbar" aria-label={`${name} tools`}>
          {!notice && (
            <>
              <button type="button" className="tool" aria-label="Edit code" title="Edit code" onClick={edit}>
                <Icon name="code" />
              </button>
              <button type="button" className="tool" aria-label="Run again" title="Run again" onClick={run}>
                <Icon name="replay" />
              </button>
            </>
          )}
          {onOpenTab && (
            <button type="button" className="tool" aria-label="Open in a tab" title="Open in a tab" onClick={onOpenTab}>
              <Icon name="expand" />
            </button>
          )}
          {onDelete && (
            <button type="button" className="tool" aria-label="Delete block" title="Delete block" onClick={onDelete}>
              <Icon name="trash" />
            </button>
          )}
        </div>
      )}
      {open && (
        <div className="block-edit">
          {bar}
          {editor}
          <Console log={log} />
        </div>
      )}
    </section>
  );
}

function Console({ log }: { log: Log[] }) {
  if (!log.length) return null;
  return (
    <ol className="block-console" aria-label="Console">
      {log.map(({ key, level, text }) => (
        <li key={key} data-level={level}>
          {text}
        </li>
      ))}
    </ol>
  );
}

/** Follows the pointer until it is released, also over a frame. */
function drag(e: PointerEvent<HTMLElement>, onMove: (e: globalThis.PointerEvent) => void, onEnd: () => void) {
  e.preventDefault();
  const target = e.currentTarget;
  target.setPointerCapture(e.pointerId);
  target.addEventListener('pointermove', onMove);
  target.addEventListener(
    'lostpointercapture',
    () => {
      target.removeEventListener('pointermove', onMove);
      onEnd();
    },
    { once: true },
  );
}

function SizeHandle({
  height,
  onDrag,
  onDrop,
  onFit,
}: {
  height: number;
  onDrag: (height: number | null) => void;
  onDrop: (height: number) => void;
  onFit: () => void;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a separator that can be moved isn't a line.
    <div
      className="block-size"
      role="separator"
      aria-orientation="horizontal"
      tabIndex={0}
      aria-label="Block height"
      aria-valuenow={height}
      aria-valuemin={LOWEST}
      aria-valuemax={HIGHEST}
      title="Drag to set the height. Double-click to fit the content."
      onPointerDown={e => {
        const { clientY } = e;
        let next = height;
        drag(
          e,
          move => {
            next = within(height + move.clientY - clientY);
            onDrag(next);
          },
          // A plain click changes nothing.
          () => (next === height ? onDrag(null) : onDrop(next)),
        );
      }}
      onDoubleClick={onFit}
      onKeyDown={e => {
        const by = { ArrowDown: 20, ArrowUp: -20 }[e.key];
        if (!by) return;
        e.preventDefault();
        onDrop(height + by);
      }}
    >
      <i />
    </div>
  );
}

const [NARROWEST, WIDEST] = [25, 75];
const share = (percent: number) => Math.min(WIDEST, Math.max(NARROWEST, percent));

function Split({
  left,
  right,
  onDragging,
}: {
  left: React.ReactNode;
  right: React.ReactNode;
  onDragging: (dragging: boolean) => void;
}) {
  const [width, setWidth] = useState(50);
  return (
    <>
      <div className="block-left" style={{ width: `${width}%` }}>
        {left}
      </div>
      {/* biome-ignore lint/a11y/useSemanticElements: a separator that can be moved isn't a line. */}
      <div
        className="block-split"
        role="separator"
        aria-orientation="vertical"
        tabIndex={0}
        aria-label="Code width"
        aria-valuenow={Math.round(width)}
        aria-valuemin={NARROWEST}
        aria-valuemax={WIDEST}
        onPointerDown={e => {
          const box = e.currentTarget.parentElement?.getBoundingClientRect();
          if (!box) return;
          onDragging(true);
          drag(
            e,
            move => setWidth(share(((move.clientX - box.left) / box.width) * 100)),
            () => onDragging(false),
          );
        }}
        onKeyDown={e => {
          const by = { ArrowLeft: -3, ArrowRight: 3 }[e.key];
          if (!by) return;
          e.preventDefault();
          setWidth(old => share(old + by));
        }}
      />
      <div className="block-right">{right}</div>
    </>
  );
}
