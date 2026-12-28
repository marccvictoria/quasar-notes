import type { RefObject } from 'react';
import type { LibraryItem } from '../../ipc';
import { opener } from '../../ui/hooks';
import type { Moment } from './marks';
import { clock } from './model';
import { momentText, type Writer } from './passage';

/** The player reports its time a little after the moment it was sent to. */
const CLOSE_ENOUGH = 0.5;

/** Under a video: takes the current moment into a note, and lists those that notes have. */
export function Moments({
  item,
  time,
  moments,
  note,
  writer,
  say,
  onSeek,
  onNote,
}: {
  item: LibraryItem;
  /** Where the video is. Nothing until the player says so. */
  time: number | null;
  moments: Moment[];
  /** The title of the open note, if there is one to write in. */
  note: string | null;
  writer: RefObject<Writer | null>;
  say: (text: string) => void;
  onSeek: (time: number) => void;
  onNote: (path: string, inNewTab: boolean) => void;
}) {
  const now = time === null ? undefined : moments.filter(moment => moment.time <= time + CLOSE_ENOUGH).at(-1);
  const copy = () => {
    if (time === null) return;
    navigator.clipboard.writeText(momentText(item, time)).then(
      () => say(`Link to ${clock(time)} copied. Paste it in any note.`),
      () => say('The link couldn’t be copied'),
    );
  };
  return (
    <>
      <div className="moment-bar">
        {note !== null && (
          <button
            type="button"
            className="primary small"
            disabled={time === null}
            title={`Adds a line with this moment to “${note}”`}
            onClick={() => time !== null && writer.current?.moment(item, time)}
          >
            Add {clock(time ?? 0)} to “{note}”
          </button>
        )}
        <button type="button" className="secondary small" disabled={time === null} onClick={copy}>
          Copy link
        </button>
      </div>
      {moments.length > 0 && (
        <section className="moments">
          <h3>In your notes</h3>
          {moments.map((moment, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: two lines of a note can say the same about a moment.
            <div key={`${i}-${moment.path}`} data-now={moment === now || undefined}>
              <button
                type="button"
                className="time"
                aria-label={`Play from ${clock(moment.time)}`}
                onClick={() => onSeek(moment.time)}
              >
                {clock(moment.time)}
              </button>
              <button type="button" className="what" {...opener(inNewTab => onNote(moment.path, inNewTab))}>
                <span>{moment.words || 'No words yet'}</span>
                <small>{moment.title}</small>
              </button>
            </div>
          ))}
        </section>
      )}
    </>
  );
}
