import { useState } from 'react';
import type { LibraryItem } from '../../ipc';
import { count } from '../../lib/words';
import { Dialog } from '../../ui/Dialog';
import { useListKeys } from '../../ui/hooks';
import { UNSORTED } from './model';

/** Finds a topic by typing, however many there are. */
export function TopicPicker({
  prompt,
  items,
  topics,
  current,
  canAdd = false,
  onPick,
  onClose,
}: {
  /** What the topic is for. */
  prompt: string;
  /** To tell how much is in each topic. */
  items: LibraryItem[];
  topics: string[];
  /** The one that is chosen now. Null is Unsorted. */
  current: string | null | undefined;
  /** Whether a name that isn't there makes a new topic. */
  canAdd?: boolean;
  onPick: (topic: string | null) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState('');
  const typed = q.trim();
  const wanted = typed.toLowerCase();
  const begins = (topic: string) => Number(topic.toLowerCase().startsWith(wanted));
  const hits: { topic: string | null; isNew?: boolean }[] = topics
    .filter(topic => topic.toLowerCase().includes(wanted))
    .sort((a, b) => begins(b) - begins(a) || a.localeCompare(b, undefined, { numeric: true }))
    .map(topic => ({ topic }));
  if (UNSORTED.toLowerCase().includes(wanted)) hits.push({ topic: null });
  // The same name in other letters is the same topic.
  if (canAdd && typed && ![...topics, UNSORTED].some(topic => topic.toLowerCase() === wanted))
    hits.push({ topic: typed, isNew: true });

  const pick = (i: number) => {
    const hit = hits[i];
    onClose();
    if (hit) onPick(hit.topic);
  };
  const keys = useListKeys(hits.length, pick, onClose);
  return (
    <Dialog soft className="palette move" label={prompt} onClose={onClose} onKeyDown={keys.onKeyDown}>
      <input
        {...keys.field}
        data-autofocus
        aria-label={prompt}
        placeholder={canAdd ? 'Find a topic or type a new one' : 'Find a topic'}
        maxLength={30}
        value={q}
        onChange={e => {
          setQ(e.target.value);
          keys.setIndex(0);
        }}
      />
      {!hits.length && <p className="nothing">No topic matches “{q}”.</p>}
      <div className="hits" {...keys.list('Topics')}>
        {hits.map(({ topic, isNew }, i) => (
          <button key={isNew ? 'new' : `t:${topic ?? ''}`} {...keys.option(i)} onClick={() => pick(i)}>
            <strong>{isNew ? `New topic “${topic}”` : (topic ?? UNSORTED)}</strong>
            {!isNew && (
              <span>
                {count(items.filter(item => item.topic === topic).length, 'item')}
                {topic === current && ', chosen now'}
              </span>
            )}
          </button>
        ))}
      </div>
    </Dialog>
  );
}
