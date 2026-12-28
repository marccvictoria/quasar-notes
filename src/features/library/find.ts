/** A place in a list of texts. */
export interface Spot {
  text: number;
  from: number;
  to: number;
}

/**
 * Finds words that run over several pieces of text, as they do in a PDF, where every line is a
 * piece. Spaces, line breaks, hyphens at line ends and letter case don't count.
 */
export function findQuote(texts: string[], quote: string): Spot[] {
  const plain = (c: string) => (/[\s\u00ad\u2010-]/.test(c) ? '' : c.normalize('NFKC').toLowerCase());
  const wanted = [...quote].map(plain).join('');
  if (!wanted) return [];
  let all = '';
  /** For each letter of `all`, where it came from. */
  const origin: [text: number, at: number, length: number][] = [];
  texts.forEach((text, i) => {
    let at = 0;
    for (const c of text) {
      const letters = plain(c);
      for (let n = 0; n < letters.length; n++) origin.push([i, at, c.length]);
      all += letters;
      at += c.length;
    }
  });
  const start = all.indexOf(wanted);
  if (start < 0) return [];
  const spots: Spot[] = [];
  for (const [text, at, length] of origin.slice(start, start + wanted.length)) {
    const last = spots.at(-1);
    if (last?.text === text) last.to = at + length;
    else spots.push({ text, from: at, to: at + length });
  }
  return spots;
}
