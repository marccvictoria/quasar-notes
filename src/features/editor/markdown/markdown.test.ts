import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { JSONContent } from '@tiptap/core';
import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { noteSchema } from '../schema';
import { documentOf, readNote, textOf } from './read';
import { writeNote } from './write';

/** What the editor holds after opening a note. */
const open = (text: string) => {
  const original = readNote(text);
  const doc: JSONContent = noteSchema.nodeFromJSON(documentOf(original)).toJSON();
  return { original, doc, save: (edited: JSONContent = doc) => writeNote(edited, original) };
};
const types = (text: string) => (open(text).doc.content ?? []).map(block => block.type);

/** Changes the first text that contains `from`. */
function edit(json: JSONContent, from: string, to: string): JSONContent {
  let done = false;
  const walk = (node: JSONContent): JSONContent => {
    if (!done && node.text?.includes(from)) {
      done = true;
      return { ...node, text: node.text.replace(from, () => to) };
    }
    return node.content ? { ...node, content: node.content.map(walk) } : node;
  };
  const edited = walk(json);
  if (!done) throw new Error(`no “${from}”`);
  return edited;
}
/** Everything a reader would see, ignoring spaces. */
const words = ({ text, attrs, content = [] }: JSONContent): string =>
  (text ?? attrs?.tex ?? attrs?.source ?? attrs?.code ?? content.map(words).join('')).replace(/\s+/g, '');
const p = (...content: JSONContent[]): JSONContent => ({ type: 'paragraph', content });
const t = (text: string, ...marks: string[]): JSONContent => ({
  type: 'text',
  text,
  ...(marks.length && { marks: marks.map(type => ({ type })) }),
});
const fresh = (...content: JSONContent[]) => open('').save(noteSchema.nodeFromJSON({ type: 'doc', content }).toJSON());

const vault = join(process.cwd(), 'tests/fixtures/vaults/awkward');
/** Rust keeps the byte order mark to itself. */
const bodyOf = (file: string) => readFileSync(join(vault, file), 'utf8').replace(/^\uFEFF/, '');
const files = readdirSync(vault, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.md'));

/** Tests with thousands of notes take seconds, and longer on a busy computer. */
const PATIENCE = 30_000;

describe('opening and saving', () => {
  test.each(files)('%s comes back byte for byte', file => {
    const text = bodyOf(file);
    expect(open(text).save()).toBe(text);
  });

  test.each(files)('adding a paragraph to %s leaves the rest alone', file => {
    const text = bodyOf(file);
    const { doc, save } = open(text);
    const first = save({ ...doc, content: [p(t('New')), ...(doc.content ?? [])] });
    expect(first.replace(/^(\s*)New(\r?\n){1,2}/, '$1').trim()).toBe(text.trim());
    const last = save({ ...doc, content: [...(doc.content ?? []), p(t('New'))] });
    expect(last.startsWith(text.trimEnd())).toBe(true);
  });

  // The same texts every time, so a change is what makes these fail. Set RUNS to search for new ones.
  const seed = process.env.RUNS ? {} : { seed: 1 };

  const messy = () => {
    const bits = [
      '# ',
      '- ',
      '1. ',
      '> ',
      '    ',
      '\t',
      '\n',
      '\n\n',
      '\r\n',
      '```',
      '$$',
      '$',
      '%%',
      '[[a]]',
      '|',
      '---',
    ];
    const more = [
      '*',
      '**',
      '_',
      '`',
      '<b>',
      '[x](y)',
      '[^1]',
      '[^1]: ',
      '[r]: z',
      '\\',
      'word',
      ' ',
      '- [ ] ',
      '> [!tip] ',
      '![[a.png]]',
      '![[a.png|80]]',
      '![b](c.png)',
      '![[d.pdf]]',
      '!',
    ];
    return fc.array(fc.constantFrom(...bits, ...more), { maxLength: 24 }).map(parts => parts.join(''));
  };

  test(
    'any text at all comes back unchanged',
    async () => {
      await fc.assert(
        fc.property(messy(), value => {
          expect(open(value).save()).toBe(value);
        }),
        { numRuns: Number(process.env.RUNS ?? 3000), ...seed },
      );
    },
    PATIENCE,
  );

  // The parser takes an empty list marker right below indented code for text. The file stays
  // correct, but the marker reads differently once the code above it has fences.
  const quirk = /(?:\t| {4}).*(?:\r?\n[ \t>]*)+(?:(?:[-+*]|\d+[.)])[ \t]*)+(?:\r?\n|$)/;

  test(
    'an edit to messy text reads back as that edit',
    async () => {
      await fc.assert(
        fc.property(messy(), value => {
          fc.pre(!quirk.test(value));
          const { doc, save } = open(value);
          fc.pre(textOf(doc).includes('word'));
          const edited = edit(doc, 'word', 'new');
          expect(words(open(save(edited)).doc)).toBe(words(edited));
        }),
        { numRuns: Number(process.env.RUNS ?? 2000), ...seed },
      );
    },
    PATIENCE,
  );
});

test('a sign without an end doesn’t change what comes below it', () => {
  const blocks = (text: string) => open(text).doc.content?.map(block => block.type);
  expect(blocks('$$5\n\n- a\n\n> b\n')).toEqual(['paragraph', 'bulletList', 'blockquote']);
  expect(blocks('%%a\n\n- \n- b\n')).toEqual(['paragraph', 'bulletList']);
  expect(blocks('$$\na\n\nb\n$$\n\n- c\n')).toEqual(['mathBlock', 'bulletList']);
});

describe('editing one thing', () => {
  const cases: [string, string, string, string, string][] = [
    ['a paragraph', 'One *two*  \nthree\n\n\n\n* four\n', 'One', 'Uno', 'Uno *two*  \nthree\n\n\n\n* four\n'],
    ['underscores', 'An _old_ __way__ here\n', 'here', 'there', 'An _old_ __way__ there\n'],
    ['a heading right above text', '# Top\ntext\n', 'text', 'words', '# Top\nwords\n'],
    ['one item', '* a\n* b\n\n  more\n* c\n', 'b', 'x', '* a\n* x\n\n  more\n* c\n'],
    ['a nested item', '- a\n\t- b\n\t\t- c\n\t- d\n', 'c', 'x', '- a\n\t- b\n\t\t- x\n\t- d\n'],
    ['a wide list', '1)  a\n2)  b\n    - c\n', 'b', 'x', '1)  a\n2)  x\n    - c\n'],
    ['a task', '- [x] done\n- [ ] open\n', 'open', 'shut', '- [x] done\n- [ ] shut\n'],
    ['a quote', '> a\n>\n> b\n> - c\n', 'b', 'x', '> a\n>\n> x\n> - c\n'],
    ['a callout', '> [!tip]- Title *x*\n> body\n', 'body', 'text', '> [!tip]- Title *x*\n> text\n'],
    ['code', '~~~~js {1}\na\n~~~~\n', 'a', '~~~', '~~~~js {1}\n~~~\n~~~~\n'],
    ['code in a list', '- a\n\n  ```\n  b\n\n  c\n  ```\n', 'b', 'x', '- a\n\n  ```\n  x\n\n  c\n  ```\n'],
    ['a table', '| a |\n|--:|\n| b |\n\nend\n', 'b', 'x', '| a |\n|--:|\n| x |\n\nend\n'],
    ['Windows lines', 'a\r\nb\r\n\r\nc\r\n', 'a', 'x', 'x\r\nb\r\n\r\nc\r\n'],
    ['a marker that isn’t one', '- one\n2\\. b\n', 'one', 'x', '- x\n2\\. b\n'],
    ['text below a definition', '[r]: z\nword\n---\n', 'word', 'x', '[r]: z\n## x\n'],
    ['dollar signs above a formula', '\\$$ a\n\n$$\nx\n$$\n', 'a', 'b', '\\$$ b\n\n$$\nx\n$$\n'],
    ['dollar signs below others', '$$\n\na\\$$\n', 'a', 'b', '$$\n\nb\\$\\$\n'],
    ['code behind a tab', '*\t    a\n', 'a', 'b', '*\t```\n      b\n    ```\n'],
    ['a line without an end', 'a', 'a', 'b', 'b'],
    ['a link label', 'See [[Plain]] and [[A#b|c]].\n', 'Plain', 'it', 'See [[Plain|it]] and [[A#b|c]].\n'],
    [
      'text beside a footnote',
      'a[^1] ![x](y.png) <br> ![[z]] %%c%%\n\n[^1]: n\n',
      'a',
      'b',
      'b[^1] ![x](y.png) <br> ![[z]] %%c%%\n\n[^1]: n\n',
    ],
    ['text beside a reference', 'a [r][x] end\n\n[x]: Plain.md\n', 'end', 'fin', 'a [r][x] fin\n\n[x]: Plain.md\n'],
    [
      'text beside addresses',
      'a https://x.org/?a=1&b=2 <https://y.org> z\n',
      'z',
      'b',
      'a https://x.org/?a=1&b=2 <https://y.org> b\n',
    ],
    ['text beside formulas', 'a $x_1$ and $$y$$ costs $5 and 6$\n', 'a', 'b', 'b $x_1$ and $$y$$ costs $5 and 6$\n'],
    ['a line right below a list', '- a\nb\n- c\n', 'b', 'x', '- a\nx\n- c\n'],
    ['a list above such a line', '1. a\nb\n2. c\n', 'a', 'x', '1. x\nb\n2. c\n'],
    ['a list below such a line', '* a\nb\n* c\nd\n', 'c', 'x', '* a\nb\n* x\nd\n'],
    ['a second line in an item', '- a\n  b\nc\n', 'b', 'x', '- a\n  x\nc\n'],
    ['text beside tags', '#tag ==mark== ^id 2 * 3 [x] a_b\n', 'mark', 'm', '#tag ==m== ^id 2 * 3 [x] a_b\n'],
  ];
  test.each(cases)('%s', (_, before, from, to, after) => {
    const { doc, save } = open(before);
    expect(save(edit(doc, from, to))).toBe(after);
  });

  test('a block can be removed, moved or added between others', () => {
    const { doc, save } = open('a\n\n\nb\n***\nc\n');
    const [a, , b, rule, c] = doc.content as [JSONContent, JSONContent, JSONContent, JSONContent, JSONContent];
    expect(save({ ...doc, content: [a, c] })).toBe('a\n\nc\n');
    expect(save({ ...doc, content: [b, rule, c, a] })).toBe('b\n***\nc\n\na\n');
    expect(save({ ...doc, content: [a, p(t('x')), b, rule, c] })).toBe('a\n\nx\n\nb\n***\nc\n');
    expect(save({ ...doc, content: [] })).toBe('');
  });

  test('a line right below a list stays apart from what is around it', () => {
    const { doc, save } = open('1. a\nb\n2. c\n');
    const [first, line, second] = doc.content as [JSONContent, JSONContent, JSONContent];
    // On its own, the line would swallow a list that starts at 2.
    expect(save({ ...doc, content: [line, second] })).toBe('b\n\n2. c\n');
    const quote = { type: 'blockquote', content: [p(t('q'))] };
    const quoted = { ...first, content: [{ type: 'listItem', attrs: { checked: null }, content: [quote] }] };
    expect(save({ ...doc, content: [quoted, line, second] })).toBe('1. > q\n\nb\n\n2. c\n');
    const marker = { ...line, content: [t('b'), { type: 'hardBreak', attrs: { soft: true } }, t('3. x')] };
    expect(save({ ...doc, content: [first, marker, second] })).toBe('1. a\nb\n3\\. x\n2. c\n');
  });

  test('items renumber when one is added, and new lists follow the note’s indentation', () => {
    const { doc, save } = open('1. a\n2. b\n\n- c\n\t- d\n- e\n');
    const [numbers, bullets] = doc.content as [JSONContent, JSONContent];
    const item = (text: string, ...more: JSONContent[]): JSONContent => ({
      type: 'listItem',
      attrs: { checked: null },
      content: [p(t(text)), ...more],
    });
    const nested = { type: 'bulletList', content: [item('y')] };
    const edited = {
      ...doc,
      content: [
        { ...numbers, content: [item('x'), ...(numbers.content ?? [])] },
        { ...bullets, content: [...(bullets.content ?? []), item('z', nested)] },
      ],
    };
    expect(save(edited)).toBe('1. x\n2. a\n3. b\n\n- c\n\t- d\n- e\n- z\n\t- y\n');
  });
});

describe('tables', () => {
  const cells = (json: JSONContent) =>
    (json.content?.[0]?.content ?? []).map(row => (row.content ?? []).map(cell => cell.content?.[0]?.content ?? []));
  const cell = (text: string, type = 'tableCell'): JSONContent => ({
    type,
    content: [p(...(text ? [t(text)] : []))],
  });
  const row = (type: string, ...texts: string[]) => ({
    type: 'tableRow',
    content: texts.map(text => cell(text, type)),
  });

  test('cells hold the same things as other lines', () => {
    const { doc } = open(
      '| [[Plain\\|x]] | `a\\|b` |\n|:-:|---|\n| $\\|x\\|$ | one<br>**two** |\n| ![[a.png\\|80]] |\n',
    );
    const [head, first, second] = cells(doc);
    expect(head?.[0]).toMatchObject([{ text: 'x', marks: [{ type: 'noteLink', attrs: { target: 'Plain' } }] }]);
    expect(head?.[1]).toMatchObject([{ text: 'a|b', marks: [{ type: 'code' }] }]);
    expect(first?.[0]).toMatchObject([{ type: 'mathInline', attrs: { tex: '|x|' } }]);
    expect(first?.[1]).toMatchObject([
      { text: 'one' },
      { type: 'hardBreak' },
      { text: 'two', marks: [{ type: 'bold' }] },
    ]);
    expect(second).toMatchObject([[{ type: 'embed', attrs: { source: '![[a.png|80]]' } }], []]);
    expect(doc.content?.[0]?.content?.[1]?.content?.map(c => c.attrs?.align)).toEqual(['center', null]);
  });

  test('a table with more cells than its heading stays as source', () => {
    expect(types('| a |\n|---|\n| b | c |\n')).toEqual(['source']);
  });

  test('only the edited row changes, and its columns stay in line', () => {
    const text = 'Name | Size\n:--- | ---:\nshort | 1\nlonger  | 2\n\nend\n';
    const { doc, save } = open(text);
    expect(save(edit(doc, 'short', 'it'))).toBe(text.replace('short |', 'it    |'));
    expect(save(edit(doc, 'longer', 'longest'))).toBe(text.replace('longer  |', 'longest |'));
    const inList = '- a\n\n  | b | c |\n  |---|---|\n  | d | e |\n';
    expect(save(doc)).toBe(text);
    const list = open(inList);
    expect(list.save(edit(list.doc, 'd', 'x|y'))).toBe(inList.replace('| d |', '| x\\|y |'));
  });

  test('rows and columns can be added and removed', () => {
    const { doc, save } = open('| a   | *b* |\n| --- | :-: |\n|c|d|\n| e   | f   |\n');
    const [table] = doc.content as [JSONContent];
    const [head, first, second] = table.content as [JSONContent, JSONContent, JSONContent];
    const withRows = (...content: JSONContent[]) =>
      save(noteSchema.nodeFromJSON({ ...doc, content: [{ ...table, content }] }).toJSON());
    expect(withRows(head, first, row('tableCell', 'x', ''), second)).toBe(
      '| a   | *b* |\n| --- | :-: |\n|c|d|\n| x   |     |\n| e   | f   |\n',
    );
    expect(withRows(head, second)).toBe('| a   | *b* |\n| --- | :-: |\n| e   | f   |\n');
    const without = (r: JSONContent) => ({ ...r, content: r.content?.slice(1) ?? [] });
    expect(withRows(without(head), without(first), without(second))).toBe('| *b* |\n| :-: |\n| d   |\n| f   |\n');
  });

  test('a new one is written with its columns in line', () => {
    const table = { type: 'table', content: [row('tableHeader', '', 'Size'), row('tableCell', 'a | b', '')] };
    expect(fresh(table)).toBe('|        | Size |\n| ------ | ---- |\n| a \\| b |      |\n');
    const empty = { type: 'table', content: [row('tableHeader', '', ''), row('tableCell', '', '')] };
    expect(types(fresh(empty))).toEqual(['table']);
    // LaTeX for a norm would end the cell.
    const norm: JSONContent = { type: 'mathInline', attrs: { tex: '\\|x\\|' } };
    const held = { type: 'tableHeader', content: [p(norm, { type: 'hardBreak' }, t('<br>'))] };
    expect(fresh({ type: 'table', content: [{ type: 'tableRow', content: [held] }] })).toMatch(
      /^\| \$\\Vert x\\Vert\$<br>\\<br\\> \|\n/,
    );
  });

  test(
    'whatever is typed into a cell reads back as the same words',
    async () => {
      const bit = fc.constantFrom(
        'a',
        'b c',
        '|',
        '\\',
        '`',
        '*',
        '_',
        '$',
        '[[',
        ']]',
        '#',
        '- ',
        '1. ',
        '<br>',
        '~~',
        '%%',
        '=',
        '>',
        ' ',
      );
      const mark = fc.subarray(['bold', 'italic', 'code'], { maxLength: 2 });
      const run = fc.tuple(fc.array(bit, { minLength: 1, maxLength: 5 }), mark).map(([w, m]) => t(w.join(''), ...m));
      const before = '| a \\| b | [[c\\|d]] |\n|---|:-:|\n| kept   | ';
      await fc.assert(
        fc.property(fc.array(run, { minLength: 1, maxLength: 4 }), runs => {
          const { doc, save } = open(`${before}middle |\n| _x_ | y |\n`);
          const walk = (node: JSONContent): JSONContent =>
            node.type === 'paragraph' && textOf(node) === 'middle'
              ? p(...runs)
              : node.content
                ? { ...node, content: node.content.map(walk) }
                : node;
          const saved = save(noteSchema.nodeFromJSON(walk(doc)).toJSON());
          expect(saved.startsWith(before)).toBe(true);
          expect(saved.endsWith('|\n| _x_ | y |\n')).toBe(true);
          const plain = (nodes: JSONContent[]) => nodes.map(textOf).join('').replace(/\s+/g, ' ').trim();
          expect(plain(cells(open(saved).doc)[1]?.[1] ?? [])).toBe(plain(runs));
        }),
        { numRuns: Number(process.env.RUNS ?? 500), ...(process.env.RUNS ? {} : { seed: 1 }) },
      );
    },
    PATIENCE,
  );
});

describe('new text', () => {
  test.each([
    ['1. Not a list', '1\\. Not a list'],
    ['# Not a heading', '\\# Not a heading'],
    ['#tag stays', '#tag stays'],
    ['2 * 3 * 4', '2 * 3 * 4'],
    ['a *b* c', 'a \\*b\\* c'],
    ['[[Not a link]]', '\\[[Not a link]]'],
    ['$5 and $6', '$5 and $6'],
    ['- dash', '\\- dash'],
    ['<b>', '\\<b>'],
    ['a\\*b', 'a\\\\\\*b'],
    ['---', '\\---'],
  ])('%s is written so it stays text', (text, markdown) => {
    expect(fresh(p(t(text)))).toBe(`${markdown}\n`);
  });

  test('blocks are written in their usual form', () => {
    const block = (type: string, attrs: object): JSONContent => ({ type, attrs });
    expect(
      fresh(
        { type: 'horizontalRule' },
        { type: 'heading', attrs: { level: 2 }, content: [t('H')] },
        block('mathBlock', { tex: 'x^2\n+ 1' }),
        p(t('a '), { type: 'mathInline', attrs: { tex: 'y' } }, t('2 '), t('b ', 'bold'), t('c', 'italic')),
        { type: 'codeBlock', attrs: { language: 'md' }, content: [t('```\nx\n```')] },
        block('flashcard', { source: 'q: a\na: b' }),
        { type: 'callout', content: [p(t('Note'))] },
        block('interactive', { kind: 'js', info: 'title="T"', code: 'plot()' }),
      ),
    ).toBe(
      '***\n\n## H\n\n$$\nx^2\n+ 1\n$$\n\na $y$&#50; **b** *c*\n\n````md\n```\nx\n```\n````\n\n' +
        '```quasar-card\nq: a\na: b\n```\n\n> [!note]\n> Note\n\n```quasar-js title="T"\nplot()\n```\n',
    );
  });

  test(
    'whatever is typed reads back as the same words, and other blocks stay as they were',
    async () => {
      const word = fc.constantFrom(
        'a',
        'b c',
        '*',
        '_',
        '`',
        '$',
        '[',
        ']',
        '<i>',
        '#',
        '1.',
        '-',
        '|',
        '\\',
        '&amp;',
        '~~',
        '%%',
        '!',
        '>',
        '(',
        ')',
        '=',
        'http://x.org',
        '\u00e9',
        '3',
        ' ',
      );
      const mark = fc.subarray(['bold', 'italic', 'strike', 'code'], { maxLength: 2 });
      const run = fc.tuple(fc.array(word, { minLength: 1, maxLength: 4 }), mark).map(([w, m]) => t(w.join(''), ...m));
      const before = '* one\n+ two\n\n_kept_ \\*as\\* is  \nhere\n===\n\n';
      const after = '\n\n| t |\n|---|\n';
      await fc.assert(
        fc.property(fc.array(run, { minLength: 1, maxLength: 5 }), runs => {
          const { doc, save } = open(`${before}middle${after}`);
          const at = (doc.content ?? []).findIndex(block => textOf(block) === 'middle');
          const edited = noteSchema.nodeFromJSON({ ...doc, content: doc.content?.with(at, p(...runs)) }).toJSON();
          const saved = save(edited);
          expect(saved.startsWith(before)).toBe(true);
          expect(saved.endsWith(after.trimStart())).toBe(true);
          const words = textOf(p(...runs))
            .replace(/\s+/g, ' ')
            .trim();
          const again = open(saved).doc.content?.filter(block => block.type === 'paragraph') ?? [];
          expect(again.map(textOf).join('').replace(/\s+/g, ' ').trim()).toBe(words);
        }),
        { numRuns: 2000 },
      );
    },
    PATIENCE,
  );
});

describe('empty lines', () => {
  const none = p();
  const lines = (text: string) => (open(text).doc.content ?? []).map(textOf);

  test('stay where they were made', () => {
    const { doc, save } = open('One.\n\nTwo.\n');
    const [one = none, two = none] = doc.content ?? [];
    const saved = save({ ...doc, content: [none, one, none, none, none, two, none] });
    expect(saved).toBe('\n\nOne.\n\n\n\n\nTwo.\n\n');
    expect(lines(saved)).toEqual(['', 'One.', '', '', '', 'Two.', '']);
    expect(open(saved).save({ ...doc, content: [one, two] })).toBe('\nOne.\n\nTwo.\n');
  });
  test('a note can be only empty lines', () => {
    const { doc, save } = open('');
    expect(save()).toBe('');
    expect(lines(save({ ...doc, content: [none, none, none] }))).toEqual(['', '', '']);
  });
  test('the one the editor puts below other blocks isn’t saved', () => {
    for (const text of ['# One\n', '# One', '# One\n\n']) {
      const { doc, save } = open(text);
      expect(save({ ...doc, content: [...(doc.content ?? []).slice(0, 1), none] })).toBe(text);
    }
  });
  test('Windows line endings stay', () => {
    const { doc, save } = open('One.\r\n\r\nTwo.\r\n');
    const [one = none, two = none] = doc.content ?? [];
    expect(save({ ...doc, content: [one, none, two] })).toBe('One.\r\n\r\n\r\nTwo.\r\n');
  });
  test(
    'any number of them comes back, between any text',
    async () => {
      const count = fc.integer({ min: 0, max: 4 });
      await fc.assert(
        fc.property(fc.array(fc.tuple(count, fc.boolean()), { minLength: 1, maxLength: 5 }), count, (parts, end) => {
          const blocks = (n: number) => Array.from({ length: n }, () => none);
          const content = parts.flatMap(([n, title], i) => [
            ...blocks(n),
            title ? { type: 'heading', attrs: { level: 2 }, content: [t(`h${i}`)] } : p(t(`p${i}`)),
          ]);
          const { doc, save } = open('p0\n\n\n\n## h1\np1\n');
          const all = [...content, ...blocks(end), p(t('end'))];
          expect(lines(save({ ...doc, content: all }))).toEqual(all.map(textOf));
        }),
        { numRuns: 2000 },
      );
    },
    PATIENCE,
  );
});

describe('reading', () => {
  test('what the editor can’t show stays as Markdown', () => {
    expect(types('<div>\n\n[^1]: n\n\n%%\na\n\nb\n%%\n\n[r]: x\n')).toEqual(['source', 'source', 'source', 'source']);
  });
  test('formulas', () => {
    expect(types('$$\na\n\nb\n$$\n\n$$c$$\n\n$$never closed\n')).toEqual(['mathBlock', 'mathBlock', 'paragraph']);
  });
  test('an unindented line right below a list ends the list, as in Obsidian', () => {
    const shape = (text: string) => (open(text).doc.content ?? []).map(b => `${b.type}: ${textOf(b)}`);
    expect(shape('- a\nb\n- c\n- d\ne\n')).toEqual(['bulletList: a', 'paragraph: b', 'bulletList: cd', 'paragraph: e']);
    expect(shape('- a\n  - b\nc\n')).toEqual(['bulletList: ab', 'paragraph: c']);
    expect(shape('1. a\nb\n2. c\n')).toEqual(['orderedList: a', 'paragraph: b', 'orderedList: c']);
    // Indented lines belong to the item, and quotes keep theirs.
    expect(shape('- a\n  b\n')).toEqual(['bulletList: ab']);
    expect(shape('> a\nb\n')).toEqual(['blockquote: ab']);
    expect(shape('- > a\nb\n')).toEqual(['bulletList: ab']);
    // Elsewhere a number still can't interrupt text.
    expect(shape('b\n2. c\n')).toEqual(['paragraph: b2. c']);
  });
  test('a very large note opens as source', () => {
    const text = '- a\n'.repeat(60_000);
    expect(types(text)).toEqual(['source']);
    expect(open(text).save()).toBe(text);
  });
});
