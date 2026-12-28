import { all, createLowlight } from 'lowlight';

// Every language, which is why this file loads only once a note has code in it.
const lowlight = createLowlight(all);

export type Color = 'word' | 'string' | 'number' | 'call' | 'type' | 'comment';
export interface Token {
  from: number;
  to: number;
  color: Color;
}

/** highlight.js tells dozens of things apart. Six colors are as many as can be told apart at a glance. */
const colors: Record<string, Color> = {
  comment: 'comment',
  quote: 'comment',
  string: 'string',
  regexp: 'string',
  char: 'string',
  link: 'string',
  code: 'string',
  deletion: 'string',
  number: 'number',
  symbol: 'number',
  keyword: 'word',
  literal: 'word',
  meta: 'word',
  doctag: 'word',
  name: 'word',
  section: 'word',
  bullet: 'word',
  language_: 'word',
  'selector-tag': 'word',
  built_in: 'call',
  function_: 'call',
  title: 'call',
  addition: 'call',
  class_: 'type',
  attr: 'type',
  attribute: 'type',
  'selector-class': 'type',
  'selector-id': 'type',
  'selector-attr': 'type',
  'selector-pseudo': 'type',
  'template-tag': 'type',
};
/** Code within something colored that has no color itself, such as `{x}` in a string. */
const plain = ['subst', 'params', 'punctuation', 'operator'];

function colorOf(names: string[], text: string, around: Color | null): Color | null {
  if (names.some(name => plain.includes(name))) return null;
  // `int` is a word of the language, `Vec` is a type.
  if (names.includes('type')) return /^[a-z]/.test(text) ? 'word' : 'type';
  if (names.includes('built_in') && /^[A-Z][a-z]/.test(text)) return 'type';
  // `title class_` is a type and not a call, so the more exact name decides.
  const found = names.toReversed().find(name => name in colors);
  return found ? (colors[found] ?? null) : around;
}

type Tree = ReturnType<typeof lowlight.highlight>;

/** Where the colors go. Nothing for a language it doesn't know. */
export function tokensOf(code: string, language: string): Token[] {
  if (!lowlight.registered(language)) return [];
  const tokens: Token[] = [];
  let at = 0;
  const walk = (node: Tree | Tree['children'][number], color: Color | null) => {
    if (node.type === 'text') {
      const from = at;
      at += node.value.length;
      if (color) tokens.push({ from, to: at, color });
    } else if (node.type === 'element' || node.type === 'root') {
      const classes = node.type === 'element' ? node.properties.className : [];
      const names = (Array.isArray(classes) ? classes : []).map(name => String(name).replace(/^hljs-/, ''));
      const [first] = node.children;
      const own = names.length ? colorOf(names, first?.type === 'text' ? first.value : '', color) : color;
      for (const child of node.children) walk(child, own);
    }
  };
  walk(lowlight.highlight(language, code), null);
  return tokens;
}
