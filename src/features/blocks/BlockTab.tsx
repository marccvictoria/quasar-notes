import { useEffect, useMemo, useReducer, useState, useSyncExternalStore } from 'react';
import type { Draft } from '../editor/drafts';
import { Safety } from '../editor/Safety';
import { stem } from '../vault/model';
import type { VaultStore } from '../vault/useVault';
import { Block, type BlockChange } from './Block';
import { blocksIn, changeBlock, locate, type Place } from './find';
import { readInfo } from './info';
import { BlockContext } from './page';

export interface BlockPlace extends Place {
  path: string;
  title: string;
}

/** A block in a tab of its own. It edits the same note as the note's tab. */
export function BlockTab({
  store,
  place,
  active,
  onPlace,
  onClose,
}: {
  store: VaultStore;
  place: BlockPlace;
  active: boolean;
  /** Called when the block moved in its note or got another title. */
  onPlace: (place: BlockPlace) => void;
  onClose: () => void;
}) {
  const { vault, drafts } = store;
  const { path } = place;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [failed, setFailed] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new revision means the note may have changed.
  useEffect(() => {
    if (!active) return;
    let live = true;
    drafts.load(path).then(
      found => {
        if (!live) return;
        setDraft(found);
        setFailed(false);
      },
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [active, path, vault.revision, drafts]);
  useEffect(() => (draft ? drafts.hold(draft) : undefined), [draft, drafts]);
  if (failed) return <Missing onClose={onClose} />;
  return draft && <Open {...{ store, draft, place, active, onPlace, onClose }} />;
}

function Missing({ onClose }: { onClose: () => void }) {
  return (
    <div className="content">
      <div className="unreadable" role="alert">
        <h1>This block isn’t here any more</h1>
        <p>It was deleted, or its note was moved or deleted.</p>
        <button type="button" className="secondary" onClick={onClose}>
          Close tab
        </button>
      </div>
    </div>
  );
}

function Open({
  store,
  draft,
  place,
  active,
  onPlace,
  onClose,
}: {
  store: VaultStore;
  draft: Draft;
  place: BlockPlace;
  active: boolean;
  onPlace: (place: BlockPlace) => void;
  onClose: () => void;
}) {
  useSyncExternalStore(draft.subscribe, draft.getVersion);
  // The draft doesn't announce edits, and the ones made here have to show.
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const blocks = blocksIn(draft.doc());
  const index = locate(blocks, place);
  const block = index === null ? undefined : blocks[index];
  const title = block && readInfo(block.info).title;
  useEffect(() => {
    // In the background, the note's own editor may be in the middle of something.
    if (!active || index === null || !block || title === undefined) return;
    if (index !== place.index || block.code !== place.code || title !== place.title)
      onPlace({ path: draft.path, index, code: block.code, title });
  });
  const page = useMemo(() => ({ active, save: () => draft.save() }), [active, draft]);
  if (!block || index === null) return <Missing onClose={onClose} />;
  const change = (patch: BlockChange) => {
    const doc = changeBlock(draft.doc(), index, patch);
    draft.edited(() => doc);
    refresh();
  };
  const note = store.vault.note(draft.path);
  return (
    <div className="block-tab">
      <Safety
        store={store}
        draft={draft}
        title={note?.title ?? stem(draft.path)}
        modified={note?.modified}
        onClose={onClose}
      />
      <BlockContext value={page}>
        <Block full kind={block.kind} info={block.info} code={block.code} onChange={change} />
      </BlockContext>
    </div>
  );
}
