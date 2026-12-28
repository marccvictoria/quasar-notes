import { type Node, parse } from 'acorn';
import type { Kind } from './info';

// Turns a block's code into the page its frame loads. Nothing here runs the code.

export interface Problem {
  message: string;
  line: number | null;
}
interface Import {
  name: string;
  line: number;
}

/** The modules Rust serves to blocks. */
const libraries = ['d3', 'plotly', 'three', 'quasar'];
const importMap = JSON.stringify({ imports: Object.fromEntries(libraries.map(name => [name, `/lib/${name}.js`])) });

const loops = /^(For|ForIn|ForOf|While|DoWhile)Statement$/;
const importing = /^(ImportDeclaration|ImportExpression|ExportAllDeclaration|ExportNamedDeclaration)$/;

const isNode = (value: object): value is Node => 'type' in value && typeof value.type === 'string';
const linesIn = (text: string) => text.split('\n').length - 1;
const escapeAttribute = (text: string) => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;');

/** Adds a time check to every loop, without moving any line, and collects what is imported. */
function guard(code: string, isModule: boolean, imports: Import[]): string {
  const inserts: { at: number; text: string }[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (typeof value !== 'object' || value === null || !isNode(value)) return;
    const node: Node & { body?: Node; source?: { value?: unknown } } = value;
    if (loops.test(node.type) && node.body) {
      const { type, start, end } = node.body;
      if (type === 'BlockStatement') inserts.push({ at: start + 1, text: '__tick();' });
      else inserts.push({ at: start, text: '{__tick();' }, { at: end, text: '}' });
    }
    const name = importing.test(node.type) ? node.source?.value : undefined;
    if (typeof name === 'string') imports.push({ name, line: node.loc?.start.line ?? 1 });
    Object.values(node).forEach(visit);
  };
  visit(
    parse(code, {
      ecmaVersion: 'latest',
      sourceType: isModule ? 'module' : 'script',
      allowAwaitOutsideFunction: isModule,
      locations: true,
    }),
  );
  // Stable, so a loop that ends where its parent ends closes first.
  inserts.sort((a, b) => a.at - b.at);
  let out = '';
  let from = 0;
  for (const { at, text } of inserts) {
    out += code.slice(from, at) + text;
    from = at;
  }
  return out + code.slice(from);
}

/** Older figures are plain JavaScript that calls plot, slider and print. */
const asHtml = (kind: Kind, code: string) =>
  kind === 'html'
    ? code
    : `<script type="module">import { figure } from 'quasar'; await figure(async ({ plot, slider, print }) => {${code.replace(
        /<\/(?=script)/gi,
        '<\\/',
      )}\n});</script>`;

/** These do nothing on a script in the page, but would delay one with an address. */
const delays = /(^|\s)(?:async|defer)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?(?=\s|$)/gi;

/**
 * Puts a script into its own address. In a page without an origin, WebKit hides what went
 * wrong in scripts from anywhere but a `data:` address. Empty lines keep the line numbers.
 */
function scriptTag(attributes: string, code: string, isModule: boolean, linesBefore: number): string {
  const source = encodeURIComponent('\n'.repeat(linesBefore) + code);
  const rest = isModule ? attributes : attributes.replace(delays, '$1');
  return `<script${rest} crossorigin src="data:text/javascript;charset=utf-8,${source}">${'\n'.repeat(linesIn(code))}`;
}

const scripts = /(<script\b([^>]*)>)([\s\S]*?)(<\/script\s*>)/gi;

/** `theme` is CSS on one line. `saved` is the JSON the block saved before. */
export function buildPage(
  kind: Kind,
  code: string,
  { theme, saved }: { theme: string; saved: string | null },
): { page: string } | { problem: Problem } {
  const imports: Import[] = [];
  let problem: Problem | null = null;
  const fail = (message: string, line: number | null) => {
    problem ??= { message, line };
  };
  const body = asHtml(kind, code).replace(
    scripts,
    (whole, open: string, attributes: string, script: string, close: string, at: number, all: string) => {
      const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attributes)?.[1] ?? '';
      if (problem || !/^(|module|text\/javascript)$/i.test(type)) return whole;
      const before = linesIn(all.slice(0, at) + open);
      if (/\bsrc\s*=/i.test(attributes)) {
        fail(
          'Blocks can’t load scripts from the internet. Import a library that comes with Quasar, or paste the code here.',
          before + 1,
        );
        return whole;
      }
      const first = imports.length;
      try {
        const isModule = type.toLowerCase() === 'module';
        const safe = guard(script, isModule, imports);
        for (const found of imports.slice(first)) found.line += before;
        return scriptTag(attributes, safe, isModule, before) + close;
      } catch (error) {
        const { message, loc } = error as Error & { loc?: { line: number } };
        fail(`SyntaxError: ${message.replace(/ \(\d+:\d+\)$/, '')}`, loc ? before + loc.line : null);
        return whole;
      }
    },
  );
  const unknown = imports.find(({ name }) => !libraries.includes(name));
  if (unknown)
    fail(
      `Quasar doesn’t come with “${unknown.name}”. You can import d3, plotly or three, or paste the library’s code into the block.`,
      unknown.line,
    );
  if (problem) return { problem };

  // All on one line, so that line numbers in errors match the block's code.
  const head = [
    '<!doctype html><html lang="en"><head><meta charset="utf-8">',
    '<link rel="stylesheet" href="/lib/base.css">',
    `<style id="quasar-theme">${theme}</style>`,
    `<script src="/lib/frame.js" crossorigin data-saved="${escapeAttribute(saved ?? '')}"></script>`,
    `<script type="importmap">${importMap}</script>`,
    '</head><body>',
  ].join('');
  return { page: head + body };
}
