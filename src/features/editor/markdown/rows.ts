// A table's row is one line, with a `|` between cells. In a cell, `\|` stands for the sign itself.

/** Where the text of a cell is in its line. */
export interface Span {
  from: number;
  to: number;
}

export function splitRow(line: string): Span[] {
  const bars: number[] = [];
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\') i++;
    else if (line[i] === '|') bars.push(i);
  }
  const [first, last] = [line.length - line.trimStart().length, line.trimEnd().length - 1];
  // The signs at both ends are optional.
  const start = bars[0] === first ? bars.shift() : undefined;
  const end = bars.at(-1) === last ? bars.pop() : undefined;
  const edges = [start ?? -1, ...bars, end ?? line.length];
  return edges.slice(1).map((to, i) => {
    const from = (edges[i] ?? 0) + 1;
    const text = line.slice(from, to);
    const trimmed = text.trim();
    // What is written into an empty cell goes behind its first space.
    if (!trimmed) return { from: from + Math.min(1, text.length), to: from + Math.min(1, text.length) };
    const at = from + text.indexOf(trimmed);
    return { from: at, to: at + trimmed.length };
  });
}

/** What a cell would say outside of a table. */
export const fromCell = (text: string) => text.replace(/\\([\\|])/g, (both, sign) => (sign === '|' ? '|' : both));

/** The other way around. A sign that already has a backslash doesn't need a second one. */
export const toCell = (text: string) =>
  text.replace(/(\\*)\|/g, (_, slashes: string) => `${slashes.slice(slashes.length % 2)}\\|`);
