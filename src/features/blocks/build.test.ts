import { describe, expect, test } from 'vitest';
import { buildPage } from './build';
import { blocksIn, changeBlock, locate } from './find';
import { identity, readInfo, withInfo } from './info';

const build = (code: string, kind: 'html' | 'js' = 'html', saved: string | null = null) =>
  buildPage(kind, code, { theme: ':root {}', saved });
const bodyOf = (code: string, kind: 'html' | 'js' = 'html') => {
  const built = build(code, kind);
  if ('problem' in built) throw new Error(built.problem.message);
  return built.page.slice(built.page.indexOf('<body>') + 6);
};
const problemOf = (code: string, kind: 'html' | 'js' = 'html') => {
  const built = build(code, kind);
  return 'problem' in built ? built.problem : null;
};

/** The code of each script, as the web view would see it. */
const scriptsIn = (body: string) =>
  [...new DOMParser().parseFromString(body, 'text/html').querySelectorAll('script')].map(script =>
    decodeURIComponent(script.src.replace('data:text/javascript;charset=utf-8,', '')),
  );

describe('a block’s page', () => {
  test('leaves HTML, CSS and data alone', () => {
    const code =
      '<p onclick="x()">A</p>\n<style>p { color: red }</style>\n<script type="application/json">for(;;)</script>';
    expect(bodyOf(code)).toBe(code);
  });

  test('checks the time in every loop without moving a line', () => {
    const script = (code: string) => scriptsIn(bodyOf(`<script>${code}</script>`))[0];
    expect(script('while (a) {\n  b();\n}')).toBe('while (a) {__tick();\n  b();\n}');
    expect(script('for (;;);')).toBe('for (;;){__tick();;}');
    expect(script('do x(); while (1)')).toBe('do {__tick();x();} while (1)');
    expect(script('for (const a of b) for (const c in a) d(c);')).toBe(
      'for (const a of b) {__tick();for (const c in a) {__tick();d(c);}}',
    );
    expect(script('const s = "for (;;) {}", f = () => { while (1) y() };')).toBe(
      'const s = "for (;;) {}", f = () => { while (1) {__tick();y()} };',
    );
  });

  test('puts everything before the code on the first line, so errors name the right one', () => {
    const built = build('<p>1</p>\n<p>2</p>', 'html', '{"a":"\\n\\"&<"}');
    const page = 'page' in built ? built.page : '';
    expect(page.split('\n')).toHaveLength(2);
    const parsed = new DOMParser().parseFromString(page, 'text/html');
    expect(parsed.querySelector('script')?.dataset.saved).toBe('{"a":"\\n\\"&<"}');
  });

  test('keeps every script on its lines and in its order', () => {
    const body = bodyOf(
      '<p>\n</p><script async data-async="x">\na();\n</script>\n<script type="module" async>b()</script>',
    );
    expect(body.split('\n')).toHaveLength(5);
    expect(scriptsIn(body)).toEqual(['\n\na();\n', '\n\n\n\nb()']);
    const [plain, module] = new DOMParser().parseFromString(body, 'text/html').querySelectorAll('script');
    expect(plain?.getAttributeNames()).toEqual(['data-async', 'crossorigin', 'src']);
    expect(module?.hasAttribute('async')).toBe(true);
  });

  test('says where a mistake is', () => {
    expect(problemOf('<p>\n</p>\n<script>\nlet a = 1;\nlet a = 2;\n</script>')).toEqual({
      message: "SyntaxError: Identifier 'a' has already been declared",
      line: 5,
    });
    expect(problemOf('let a = 1;\nplot(;', 'js')?.line).toBe(2);
  });

  test('refuses code from the internet and unknown libraries', () => {
    expect(problemOf('<p></p>\n<script src="https://x.test/a.js"></script>')?.line).toBe(2);
    for (const code of [`import a from 'lodash'`, `await import('lodash')`, `export * from 'lodash'`])
      expect(problemOf(`<script type="module">\n${code}</script>`)).toMatchObject({
        message: expect.stringContaining('“lodash”'),
        line: 2,
      });
    expect(problemOf(`<script type="module">import * as d3 from 'd3'; import P from 'plotly';</script>`)).toBeNull();
  });

  test('runs older figures with their helpers', () => {
    const body = bodyOf(`plot(x => x);\nprint('</script>');`, 'js');
    expect(body.match(/<\/script>/g)).toHaveLength(1);
    expect(scriptsIn(body)[0]).toMatch(
      /^import { figure } from 'quasar'; .*plot\(x => x\);\nprint\('<\\\/script>'\);\n}\);$/s,
    );
  });
});

describe('the fence', () => {
  test('keeps what it doesn’t know', () => {
    const info = 'title="Waves" mine=1 height="300"';
    expect(readInfo(info)).toEqual({ title: 'Waves', height: 300, id: null });
    expect(withInfo(info, 'height', null)).toBe('title="Waves" mine=1');
    expect(withInfo(info, 'title', 'A "$&" `b`\n')).toBe('title="A $& b" mine=1 height="300"');
    expect(withInfo('', 'id', 'x')).toBe('id="x"');
    expect(withInfo('id="x"', 'id', null)).toBe('');
  });
  test('ignores heights that make no sense', () => {
    expect(readInfo('height="5"').height).toBe(80);
    expect(readInfo('height="99999"').height).toBe(1600);
    expect(readInfo('height="tall" subtitle="no"')).toEqual({ title: '', height: null, id: null });
  });
  test('the same text in the other kind is another block', () => {
    expect(identity('js', 'a')).not.toBe(identity('html', 'a'));
  });
});

describe('finding a block in its note', () => {
  const block = (code: string) => ({ type: 'interactive', attrs: { kind: 'html', info: '', code } });
  const text = { type: 'paragraph' };
  const quote = { type: 'blockquote', content: [block('b'), text] };
  const doc = { type: 'doc', content: [block('a'), text, quote, block('a')] };

  test('prefers the same code, and the closest of several', () => {
    const blocks = blocksIn(doc);
    expect(blocks.map(b => b.code)).toEqual(['a', 'b', 'a']);
    expect(locate(blocks, { index: 0, code: 'b' })).toBe(1);
    expect(locate(blocks, { index: 2, code: 'a' })).toBe(2);
    expect(locate(blocks, { index: 1, code: 'edited' })).toBe(1);
    expect(locate(blocks, { index: 3, code: 'edited' })).toBeNull();
  });
  test('changes one block and nothing else', () => {
    const changed = changeBlock(doc, 1, { code: 'c' });
    expect(blocksIn(changed).map(b => b.code)).toEqual(['a', 'c', 'a']);
    expect(changed.content?.[0]).toBe(doc.content[0]);
    expect(changed.content?.[2]?.content?.[1]).toBe(text);
  });
});
