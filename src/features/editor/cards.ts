import { type Document, isScalar, parseDocument } from 'yaml';

/** Larger than any real card. Rust ignores longer ones too. */
const LARGEST = 64 * 1024;

/** The YAML of a card, or null if it is broken. Every value is read as text, as in Rust. */
function parse(source: string): Document | null {
  if (source.length > LARGEST) return null;
  try {
    const yaml = parseDocument(source, { schema: 'failsafe', logLevel: 'silent' });
    const broken =
      yaml.errors.length || (yaml.contents !== null && !('items' in yaml.contents && yaml.has !== undefined));
    if (broken || (yaml.contents && !isFields(yaml.toJS({ maxAliasCount: 100 })))) return null;
    return yaml;
  } catch {
    return null;
  }
}
const isFields = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const textIn = (fields: Record<string, unknown>, key: string) => {
  const value = fields[key];
  return typeof value === 'string' ? value.replace(/\n$/, '') : '';
};

export interface Flashcard {
  question: string;
  answer: string;
}
export interface Question {
  question: string;
  options: string[];
  /** The place of the right option. */
  answer: number;
  why: string;
}

const read = (source: string): Record<string, unknown> | null => {
  const yaml = parse(source);
  return yaml && ((yaml.toJS({ maxAliasCount: 100 }) ?? {}) as Record<string, unknown>);
};

export function readFlashcard(source: string): Flashcard | null {
  const fields = read(source);
  return fields && { question: textIn(fields, 'q'), answer: textIn(fields, 'a') };
}

export function readQuestion(source: string): Question | null {
  const fields = read(source);
  if (!fields) return null;
  const options = Array.isArray(fields.options) ? fields.options : [];
  if (!options.every(option => typeof option === 'string')) return null;
  return {
    question: textIn(fields, 'q'),
    options,
    answer: /^\d+$/.test(textIn(fields, 'answer')) ? Number(textIn(fields, 'answer')) : -1,
    why: textIn(fields, 'why'),
  };
}

/** The ID a card or question has in its note. */
export const cardId = (source: string): string | null => textIn(read(source) ?? {}, 'id').trim() || null;

/** True if a question can be answered. */
export const isComplete = ({ question, options, answer }: Question) =>
  question.trim() !== '' && options.length >= 2 && answer >= 0 && answer < options.length;

/** Changes some fields and leaves the rest of the YAML, such as comments, as it was. */
export function withFields(source: string, fields: Record<string, string | string[] | number>): string {
  const yaml = parse(source);
  if (!yaml) return source;
  for (const [key, value] of Object.entries(fields)) {
    const old = yaml.get(key, true);
    // Nothing, or a space at the end, needs quotes. They can go with the next letter.
    if (isScalar(old) && typeof old.value === 'string' && (!old.value || old.value !== old.value.trim()))
      delete old.type;
    if (value === '' && key === 'why') yaml.delete(key);
    else yaml.set(key, typeof value === 'number' ? String(value) : value);
  }
  return yaml.toString({ lineWidth: 0, flowCollectionPadding: /[[{] /.test(source) }).trimEnd();
}

/** Starts with a letter, so YAML never takes it for a number. Rust makes the same kind. */
const newId = () =>
  `c${[...crypto.getRandomValues(new Uint8Array(6))].map(n => n.toString(16).padStart(2, '0')).join('')}`;

export const newFlashcard = () => `id: ${newId()}\nq: ""\na: ""`;
export const newQuestion = () => `id: ${newId()}\nq: ""\noptions:\n  - ""\n  - ""\nanswer: 0`;
