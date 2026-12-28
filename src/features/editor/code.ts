import { Extension } from '@tiptap/core';
import type { Node } from '@tiptap/pm/model';
import { type EditorState, Plugin, PluginKey, type Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

/** Longer code stays plain, because every key pressed in it colors it again. */
const LONGEST = 30_000;

const names: Record<string, string> = {
  bash: 'Shell',
  c: 'C',
  'c++': 'C++',
  cpp: 'C++',
  cs: 'C#',
  csharp: 'C#',
  css: 'CSS',
  go: 'Go',
  h: 'C',
  haskell: 'Haskell',
  hs: 'Haskell',
  html: 'HTML',
  java: 'Java',
  javascript: 'JavaScript',
  js: 'JavaScript',
  json: 'JSON',
  jsx: 'JSX',
  julia: 'Julia',
  kotlin: 'Kotlin',
  kt: 'Kotlin',
  latex: 'LaTeX',
  lua: 'Lua',
  make: 'Makefile',
  makefile: 'Makefile',
  markdown: 'Markdown',
  matlab: 'MATLAB',
  md: 'Markdown',
  php: 'PHP',
  py: 'Python',
  python: 'Python',
  r: 'R',
  rb: 'Ruby',
  rs: 'Rust',
  ruby: 'Ruby',
  rust: 'Rust',
  scala: 'Scala',
  sh: 'Shell',
  shell: 'Shell',
  sql: 'SQL',
  swift: 'Swift',
  tex: 'LaTeX',
  toml: 'TOML',
  ts: 'TypeScript',
  tsx: 'TSX',
  typescript: 'TypeScript',
  x86asm: 'Assembly',
  xml: 'XML',
  yaml: 'YAML',
  yml: 'YAML',
  zsh: 'Shell',
};

/** The language after the fence. Some programs write more behind it, or `{.python}`. */
export const tagOf = (info: unknown): string =>
  /^\{?\.?([^\s{}:,]+)/.exec(typeof info === 'string' ? info.trim() : '')?.[1] ?? '';
export const languageName = (tag: string): string => names[tag.toLowerCase()] ?? tag;

type Highlighter = typeof import('./highlighter');
let highlighter: Highlighter | null = null;
let loading: Promise<Highlighter> | null = null;
/** It is large, so it loads with the first code. */
const load = () => {
  loading ??= import('./highlighter').then(module => {
    highlighter = module;
    return module;
  });
  return loading;
};

const key = new PluginKey<DecorationSet>('code');
const isCode = (node: Node) => node.type.name === 'codeBlock' && tagOf(node.attrs.language) !== '';

function colorsFor(node: Node, pos: number): Decoration[] {
  const tag = tagOf(node.attrs.language);
  const caption = Decoration.node(pos, pos + node.nodeSize, { 'data-language': languageName(tag) });
  if (!highlighter || node.content.size > LONGEST) return [caption];
  const tokens = highlighter.tokensOf(node.textContent, tag.toLowerCase());
  return [
    caption,
    ...tokens.map(({ from, to, color }) => Decoration.inline(pos + 1 + from, pos + 1 + to, { class: `c-${color}` })),
  ];
}

function codeIn(doc: Node): { node: Node; pos: number }[] {
  const found: { node: Node; pos: number }[] = [];
  doc.descendants((node, pos) => {
    if (isCode(node)) found.push({ node, pos });
    return !node.isTextblock;
  });
  return found;
}

const colorAll = (doc: Node) =>
  DecorationSet.create(
    doc,
    codeIn(doc).flatMap(({ node, pos }) => colorsFor(node, pos)),
  );

/** Colors only the code that changed. The rest moves along. */
function recolor(tr: Transaction, old: DecorationSet, before: EditorState): DecorationSet {
  const { doc } = tr;
  const back = tr.mapping.invert();
  let set = old.map(tr.mapping, doc);
  for (const { node, pos } of codeIn(doc)) {
    const from = back.map(pos);
    if (from <= before.doc.content.size && before.doc.nodeAt(from) === node) continue;
    set = set.remove(set.find(pos, pos + node.nodeSize)).add(doc, colorsFor(node, pos));
  }
  return set;
}

/** Colors code by its language and says which one it is. */
export const CodeColors = Extension.create({
  name: 'codeColors',
  addProseMirrorPlugins: () => [
    new Plugin<DecorationSet>({
      key,
      state: {
        init: (_config, { doc }) => colorAll(doc),
        apply(tr, old, before) {
          if (tr.getMeta(key)) return colorAll(tr.doc);
          return tr.docChanged ? recolor(tr, old, before) : old;
        },
      },
      view(view) {
        let gone = false;
        const wake = () => {
          if (highlighter || gone || !codeIn(view.state.doc).length) return;
          load().then(
            () => !gone && view.dispatch(view.state.tr.setMeta(key, true).setMeta('addToHistory', false)),
            // Without colors the code can still be read.
            () => {},
          );
        };
        wake();
        return {
          update: (_view, before) => {
            if (before.doc !== view.state.doc) wake();
          },
          destroy: () => {
            gone = true;
          },
        };
      },
      props: { decorations: state => key.getState(state) },
    }),
  ],
});
