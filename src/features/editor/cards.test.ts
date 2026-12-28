import { describe, expect, test } from 'vitest';
import { newFlashcard, newQuestion, readFlashcard, readQuestion, withFields } from './cards';

describe('card YAML', () => {
  test('is read as text, whatever it looks like', () => {
    expect(readFlashcard('q: yes\na: 1.0')).toEqual({ question: 'yes', answer: '1.0' });
    expect(readFlashcard('q: a\na: |\n  one\n\n  two\n')).toEqual({ question: 'a', answer: 'one\n\ntwo' });
    expect(readFlashcard('')).toEqual({ question: '', answer: '' });
  });

  test('broken or hostile YAML is refused, not guessed at', () => {
    for (const source of ['q: "open', 'just text', '- a', 'a: 1\na: 2', `a: ${'x'.repeat(70_000)}`, '[[[['])
      expect(readFlashcard(source), source.slice(0, 20)).toBeNull();
    let bomb = 'a0: &a0 [x, x]\n';
    for (let n = 1; n < 40; n++) bomb += `a${n}: &a${n} [*a${n - 1}, *a${n - 1}]\n`;
    expect(readFlashcard(bomb)).toBeNull();
    expect(readQuestion('q: a\noptions: [[b], c]')).toBeNull();
  });

  test('an edit keeps everything else', () => {
    const source = '# mine\nid: k7\nq: Old?  # why\na: "It is"\nextra: [1, 2]';
    expect(withFields(source, { q: 'New: yes?' })).toBe(
      '# mine\nid: k7\nq: "New: yes?" # why\na: "It is"\nextra: [1, 2]',
    );
    expect(withFields('q: "open', { q: 'x' })).toBe('q: "open');
  });

  test('anything typed comes back', () => {
    for (const value of [
      'true',
      '- x',
      '# no',
      'a: b',
      'two\nlines',
      '"quoted"',
      "it's",
      ' spaced ',
      '{',
      '$x_1$ \\frac',
    ])
      expect(readFlashcard(withFields(newFlashcard(), { q: value }))?.question).toBe(value);
  });

  test('questions', () => {
    const source = withFields(newQuestion(), { q: 'Which?', options: ['a', '2'], answer: 1, why: 'So.' });
    expect(readQuestion(source)).toEqual({ question: 'Which?', options: ['a', '2'], answer: 1, why: 'So.' });
    expect(withFields(source, { why: '' })).not.toContain('why');
    expect(readQuestion('q: a')?.answer).toBe(-1);
  });
});

test('a new card is written without quotes it doesn’t need', () => {
  const typed = ['W', 'What ', 'What is $x$?'].reduce((source, q) => withFields(source, { q }), newFlashcard());
  expect(typed).toMatch(/^id: c[\da-f]{12}\nq: What is \$x\$\?\na: ""$/);
  expect(withFields(typed, { q: 'a: b' })).toContain('q: "a: b"');
});
