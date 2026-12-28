import { useEffect, useState } from 'react';
import { type ItemLink, type LibraryItem, libraryLinks } from '../../ipc';

const NONE: ItemLink[] = [];

/** The links to an item in all notes. They are read again whenever the vault changes. */
export function useItemLinks(item: LibraryItem, revision: number): ItemLink[] {
  const [found, setFound] = useState<{ id: string; links: ItemLink[] } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new revision means that notes may have changed.
  useEffect(() => {
    let live = true;
    // The item can be used without them, and Rust logs why they couldn't be read.
    libraryLinks(item.id).then(
      links => live && setFound({ id: item.id, links }),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [item.id, item.file, item.url, revision]);
  return found?.id === item.id ? found.links : NONE;
}
