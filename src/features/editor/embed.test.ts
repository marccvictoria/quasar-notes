import { expect, test } from 'vitest';
import { tagOf } from './code';
import { nameOfEmbed, readEmbed, withWidth } from './embed';
import { tokensOf } from './highlighter';

test.each([
  ['![[Pasted image 20300102030406.png]]', 'Pasted image 20300102030406.png', null],
  ['![[Pasted image 20300102030405.png|359]]', 'Pasted image 20300102030405.png', 359],
  ['![[a.gif|Rings|120x80]]', 'Rings', 120],
  ['![A chart|300](<Attachments/a chart.webp> "Growth")', 'A chart', 300],
  ['![](Attachments/a%20b.jpg)', 'a b.jpg', null],
  ['![100](a.png)', 'a.png', 100],
])('%s is a picture', (source, name, width) => {
  const embed = readEmbed(source);
  expect(embed).toMatchObject({ kind: 'picture', web: false, width });
  expect(embed && nameOfEmbed(embed)).toBe(name);
});

test('a PDF is called by its name and page', () => {
  const name = (source: string) => {
    const embed = readEmbed(source);
    return embed?.kind === 'pdf' ? nameOfEmbed(embed) : null;
  };
  expect(name('![[BIO 101 COURSE GUIDE 2nd Semester 2030-2031.pdf]]')).toBe(
    'BIO 101 COURSE GUIDE 2nd Semester 2030-2031',
  );
  expect(name('![[Guides/reader.pdf#page=3]]')).toBe('reader, page 3');
  expect(name('![[reader.pdf|My reader]]')).toBe('My reader');
});

test('only pictures and PDFs are read, and a website’s picture is known as such', () => {
  for (const other of [
    '![[Another note]]',
    '![[song.mp3]]',
    '![[]]',
    '![x](data:image/png;base64,AAAA)',
    '![x](file:///etc/a.png)',
    '![x](a.pdf)',
    '[[a.png]]',
  ])
    expect(readEmbed(other)).toBeNull();
  expect(readEmbed('![x](https://example.com/a.png)')).toMatchObject({ web: true });
});

test.each([
  ['![[a.png]]', 200, '![[a.png|200]]'],
  ['![[a.png|359]]', 200, '![[a.png|200]]'],
  ['![[a.png|Rings|359]]', 200, '![[a.png|Rings|200]]'],
  ['![[a.png|Rings]]', 200, '![[a.png|Rings|200]]'],
  ['![[a.png|359]]', null, '![[a.png]]'],
  ['![[2026.png]]', 200, '![[2026.png|200]]'],
  ['![A chart](<a b.png> "Growth")', 200, '![A chart|200](<a b.png> "Growth")'],
  ['![](a.png)', 200, '![|200](a.png)'],
  ['![|80](a.png)', 200, '![|200](a.png)'],
  ['![|80](a.png)', null, '![](a.png)'],
])('%s at width %s is %s', (source, width, written) => {
  expect(withWidth(source, width)).toBe(written);
  if (width) expect(readEmbed(written)?.width).toBe(width);
});

test('the language is the first word after the fence', () => {
  expect(['py', ' c++ title="a"', '{.python .numberLines}', 'js{1,3}', '', null].map(tagOf)).toEqual([
    'py',
    'c++',
    'python',
    'js',
    '',
    '',
  ]);
});

test('each language colors its own words', () => {
  const colored = (code: string, language: string) =>
    tokensOf(code, language).map(({ from, to, color }) => `${code.slice(from, to)}: ${color}`);
  expect(colored('int main(void) { return 0; } // end', 'c')).toEqual(
    expect.arrayContaining(['int: word', 'main: call', 'return: word', '0: number', '// end: comment']),
  );
  expect(colored('def area(r):\n    return "x"', 'py')).toEqual(
    expect.arrayContaining(['def: word', 'area: call', '"x": string']),
  );
  expect(colored('def x', 'c')).not.toContain('def: word');
  expect(tokensOf('def x', 'no such language')).toEqual([]);
});
