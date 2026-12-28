import { createContext } from 'react';

/** What a block needs from the note it is in. */
export interface BlockPage {
  /** False in a tab that is in the background. */
  active: boolean;
  /**
   * Saves the note. A block can freeze the window, so this comes before running one.
   * Returns false if something is in the way.
   */
  save: () => Promise<boolean>;
  /** Shows a block in a tab of its own. `index` counts the blocks in the note. */
  openTab?: (block: { index: number; title: string; code: string }) => void;
}
export const BlockContext = createContext<BlockPage>({ active: true, save: async () => true });
