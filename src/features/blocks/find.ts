import type { JSONContent } from '@tiptap/core';

/** Where a block stands in its note. Blocks have no names, so a tab finds its block by this. */
export interface Place {
  /** Counts the interactive blocks above it. */
  index: number;
  /** Its code when it was last seen. */
  code: string;
}
export interface Found {
  kind: 'html' | 'js';
  info: string;
  code: string;
}

export function blocksIn(node: JSONContent): Found[] {
  if (node.type === 'interactive') {
    const { kind, info, code } = node.attrs ?? {};
    return [{ kind: kind === 'js' ? 'js' : 'html', info: String(info ?? ''), code: String(code ?? '') }];
  }
  return (node.content ?? []).flatMap(blocksIn);
}

/** The block with the same code that is closest to its old place, or else the one in that place. */
export function locate(blocks: Found[], { index, code }: Place): number | null {
  const same = blocks.flatMap((block, i) => (block.code === code ? [i] : []));
  const nearest = same.sort((a, b) => Math.abs(a - index) - Math.abs(b - index))[0];
  return nearest ?? (index < blocks.length ? index : null);
}

/** The note with one block changed. Everything else keeps its identity. */
export function changeBlock(doc: JSONContent, index: number, change: Partial<Found>): JSONContent {
  let at = 0;
  const visit = (node: JSONContent): JSONContent => {
    if (node.type === 'interactive') return at++ === index ? { ...node, attrs: { ...node.attrs, ...change } } : node;
    if (!node.content) return node;
    const content = node.content.map(visit);
    return content.some((child, i) => child !== node.content?.[i]) ? { ...node, content } : node;
  };
  return visit(doc);
}
