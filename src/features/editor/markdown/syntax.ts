import type { Literal } from 'mdast';
import type { CompileContext, Extension as FromMarkdown, Handle, Token } from 'mdast-util-from-markdown';
import type { Code, Construct, Effects, Extension, State, TokenizeContext, TokenType } from 'micromark-util-types';

// What Obsidian-style notes have on top of GitHub's Markdown: formulas, wikilinks and comments.

export interface MathNode extends Literal {
  type: 'math' | 'inlineMath';
}
export interface WikiLink extends Literal {
  type: 'wikiLink';
}
/** Kept as it is written: comments and embedded files. */
export interface Verbatim extends Literal {
  type: 'verbatim' | 'verbatimBlock';
}

declare module 'mdast' {
  interface RootContentMap {
    math: MathNode;
    inlineMath: MathNode;
    wikiLink: WikiLink;
    verbatim: Verbatim;
    verbatimBlock: Verbatim;
  }
  interface PhrasingContentMap {
    inlineMath: MathNode;
    wikiLink: WikiLink;
    verbatim: Verbatim;
  }
}
declare module 'micromark-util-types' {
  interface TokenTypeMap {
    math: 'math';
    inlineMath: 'inlineMath';
    wikiLink: 'wikiLink';
    verbatim: 'verbatim';
    verbatimBlock: 'verbatimBlock';
    syntaxMark: 'syntaxMark';
    syntaxText: 'syntaxText';
  }
}

const DOLLAR = 36;
const PERCENT = 37;
const BANG = 33;
const BACKSLASH = 92;
const OPEN = 91;
const CLOSE = 93;
const isEnd = (code: Code): code is number => code !== null && code < -2;
const isSpace = (code: Code) => code === -2 || code === -1 || code === 32;
const isDigit = (code: Code) => code !== null && code >= 48 && code <= 57;

function lineEnd(effects: Effects, code: Code) {
  effects.enter('lineEnding');
  effects.consume(code);
  effects.exit('lineEnding');
}

/** Moves to the next line if it still belongs to the same list item. */
const nextLine: Construct = {
  partial: true,
  tokenize(effects, ok, nok) {
    return code => {
      if (code === null) return nok(code);
      lineEnd(effects, code);
      return after => (this.parser.lazy[this.now().line] ? nok(after) : ok(after));
    };
  },
};

/**
 * Whether the double mark at `from` has an end: the next one, with nothing after it on its
 * line. Known before the parser goes looking, because it can't open lists or quotes on lines
 * that it only looked at.
 */
function closes(source: string, from: number): boolean {
  const mark = source[from];
  for (let i = from + 2; i < source.length; i++) {
    if (source[i] === '\\') i++;
    else if (source[i] === mark && source[i + 1] === mark)
      return /^[ \t]*(?:[\r\n]|$)/.test(source.slice(i + 2, i + 200));
  }
  return false;
}

/**
 * A block between two double marks. It may hold blank lines, which Markdown would otherwise
 * split. Without an end it isn't a block, so one stray mark can't swallow the note.
 */
const fenced = (mark: number, type: TokenType, source: string): Construct => ({
  name: type,
  concrete: true,
  tokenize(this: TokenizeContext, effects, ok, nok) {
    const interrupting = this.interrupt;
    const start: State = code => {
      if (!closes(source, this.now().offset)) return nok(code);
      effects.enter(type);
      effects.enter('syntaxMark');
      effects.consume(code);
      return second;
    };
    const second: State = code => {
      if (code !== mark) return nok(code);
      effects.consume(code);
      effects.exit('syntaxMark');
      return first;
    };
    const first: State = code => (code === mark ? nok(code) : text(code));
    const text: State = code => {
      if (code === null) return nok(code);
      if (isEnd(code)) return interrupting ? ok(code) : effects.attempt(nextLine, text, nok)(code);
      if (code === mark) return effects.attempt(closing, done, inside)(code);
      return inside(code);
    };
    const inside: State = code => {
      effects.enter('syntaxText');
      effects.consume(code);
      return code === BACKSLASH ? escaped : more;
    };
    const escaped: State = code => {
      if (code === null || isEnd(code)) return more(code);
      effects.consume(code);
      return more;
    };
    const more: State = code => {
      if (code === null || isEnd(code) || code === mark) {
        effects.exit('syntaxText');
        return text(code);
      }
      effects.consume(code);
      return code === BACKSLASH ? escaped : more;
    };
    const done: State = code => {
      if (isSpace(code)) {
        effects.enter('whitespace');
        return blank(code);
      }
      return finish(code);
    };
    const blank: State = code => {
      if (isSpace(code)) {
        effects.consume(code);
        return blank;
      }
      effects.exit('whitespace');
      return finish(code);
    };
    const finish: State = code => {
      if (code !== null && !isEnd(code)) return nok(code);
      effects.exit(type);
      return ok(code);
    };
    return start;
  },
});

const closing: Construct = {
  partial: true,
  tokenize(effects, ok, nok) {
    return code => {
      effects.enter('syntaxMark');
      effects.consume(code);
      return next => {
        if (next !== code) return nok(next);
        effects.consume(next);
        effects.exit('syntaxMark');
        return ok;
      };
    };
  },
};

/**
 * `$…$` within a line of text. As in Obsidian, "$5 and $6" is money: the first mark can't be
 * followed by a space, and the last can't follow a space or come before a digit.
 */
const inlineMath: Construct = {
  name: 'inlineMath',
  previous(code) {
    return code !== DOLLAR || this.events.at(-1)?.[1].type === 'characterEscape';
  },
  tokenize(effects, ok, nok) {
    let size = 0;
    let before: Code = null;
    let full = false;
    const open: State = code => {
      if (code === DOLLAR) {
        if (size === 2) return nok(code);
        effects.consume(code);
        size++;
        return open;
      }
      effects.exit('syntaxMark');
      if (code === null || (size === 1 && (isSpace(code) || isEnd(code)))) return nok(code);
      return text(code);
    };
    const text: State = code => {
      if (code === null) return nok(code);
      if (isEnd(code)) {
        before = code;
        lineEnd(effects, code);
        return text;
      }
      if (code === DOLLAR) {
        if (size === 2) return effects.attempt(closing, done, inside)(code);
        if (before === null || isSpace(before) || isEnd(before)) return nok(code);
        effects.enter('syntaxMark');
        effects.consume(code);
        effects.exit('syntaxMark');
        return done;
      }
      return inside(code);
    };
    const inside: State = code => {
      effects.enter('syntaxText');
      return take(code);
    };
    const take: State = code => {
      effects.consume(code);
      before = code;
      if (!isSpace(code)) full = true;
      return code === BACKSLASH ? escaped : more;
    };
    const escaped: State = code => {
      if (code === null || isEnd(code)) return more(code);
      effects.consume(code);
      before = code;
      return more;
    };
    const more: State = code => {
      if (code === null || isEnd(code) || code === DOLLAR) {
        effects.exit('syntaxText');
        return text(code);
      }
      return take(code);
    };
    const done: State = code => {
      if (!full || code === DOLLAR || (size === 1 && isDigit(code))) return nok(code);
      effects.exit('inlineMath');
      return ok(code);
    };
    return code => {
      effects.enter('inlineMath');
      effects.enter('syntaxMark');
      return open(code);
    };
  },
};

/** `[[Name]]`, or `![[Name]]` for an embedded file. */
const brackets = (type: 'wikiLink' | 'verbatim'): Construct => ({
  name: type,
  tokenize(effects, ok, nok) {
    let marks = type === 'verbatim' ? -1 : 0;
    let full = false;
    const open: State = code => {
      if (marks < 0 ? code !== BANG : code !== OPEN) return nok(code);
      effects.consume(code);
      marks++;
      if (marks < 2) return open;
      effects.exit('syntaxMark');
      return first;
    };
    const first: State = code => {
      if (code === CLOSE) return nok(code);
      effects.enter('syntaxText');
      return text(code);
    };
    const text: State = code => {
      if (code === null || isEnd(code) || code === OPEN) return nok(code);
      if (code === CLOSE) {
        effects.exit('syntaxText');
        return full ? effects.attempt(closing, end, nok)(code) : nok(code);
      }
      if (!isSpace(code)) full = true;
      effects.consume(code);
      return text;
    };
    const end: State = code => {
      effects.exit(type);
      return ok(code);
    };
    return code => {
      effects.enter(type);
      effects.enter('syntaxMark');
      return open(code);
    };
  },
});

/** `%%…%%` within a line of text. */
const inlineComment: Construct = {
  name: 'verbatim',
  tokenize(effects, ok, nok) {
    const text: State = code => {
      if (code === null) return nok(code);
      if (isEnd(code)) {
        lineEnd(effects, code);
        return text;
      }
      if (code === PERCENT) return effects.attempt(closing, end, inside)(code);
      return inside(code);
    };
    const inside: State = code => {
      effects.enter('syntaxText');
      effects.consume(code);
      return more;
    };
    const more: State = code => {
      if (code === null || isEnd(code) || code === PERCENT) {
        effects.exit('syntaxText');
        return text(code);
      }
      effects.consume(code);
      return more;
    };
    const end: State = code => {
      effects.exit('verbatim');
      return ok(code);
    };
    return code => {
      effects.enter('verbatim');
      return effects.attempt(closing, text, nok)(code);
    };
  },
};

/**
 * Ends a list where a line without indentation follows it, as Obsidian shows it. Markdown
 * itself would count that line as part of the last item. Quotes keep such lines.
 */
function endOfList(source: string): Pick<Extension, 'document' | 'flow'> {
  /** Where the last line that ended a list starts. */
  let ended: number | null = null;
  /** The paragraph being read starts with that line. */
  let apart = false;
  const line: Construct = {
    partial: true,
    tokenize(this: TokenizeContext, _effects, ok, nok) {
      return code => {
        const { line, offset } = this.now();
        if (!this.interrupt) {
          apart = offset === ended;
          return nok(code);
        }
        if (!this.parser.lazy[line] || isSpace(this.previous)) return nok(code);
        const start = this.events.findLast(([kind, token]) => kind === 'enter' && token.type === 'content')?.[1].start;
        // What stands before a paragraph on its first line are the marks of all it is in.
        if (!start || /(?:^|[\r\n])[^\r\n]*>[^\r\n]*$/.test(source.slice(0, start.offset))) return nok(code);
        ended = offset;
        return ok(code);
      };
    },
  };
  /** Below such a line the list can go on with any number, which can't interrupt other text. */
  const marker: Construct = {
    partial: true,
    tokenize(this: TokenizeContext, _effects, _ok, nok) {
      return code => {
        if (this.interrupt && apart) this.interrupt = false;
        return nok(code);
      };
    },
  };
  const signs = [...'-+*0123456789'].map(sign => [sign.charCodeAt(0), marker]);
  return { document: Object.fromEntries(signs), flow: { null: line } };
}

export const syntaxFor = (source: string): Extension[] => [endOfList(source), marksFor(source)];

const marksFor = (source: string): Extension => ({
  flow: { [DOLLAR]: fenced(DOLLAR, 'math', source), [PERCENT]: fenced(PERCENT, 'verbatimBlock', source) },
  text: {
    [DOLLAR]: inlineMath,
    [PERCENT]: inlineComment,
    [OPEN]: brackets('wikiLink'),
    [BANG]: brackets('verbatim'),
  },
});

type Kind = 'math' | 'inlineMath' | 'wikiLink' | 'verbatim' | 'verbatimBlock';
const begin = (type: Kind): Handle =>
  function (this: CompileContext, token: Token) {
    this.enter({ type, value: '' }, token);
    this.buffer();
  };
const end: Handle = function (token) {
  const value = this.resume();
  const node = this.stack.at(-1);
  if (node && 'value' in node) node.value = value;
  this.exit(token);
};
const kinds: Kind[] = ['math', 'inlineMath', 'wikiLink', 'verbatim', 'verbatimBlock'];

export const syntaxFromMarkdown: FromMarkdown = {
  enter: {
    ...Object.fromEntries(kinds.map(kind => [kind, begin(kind)])),
    syntaxText(token) {
      this.config.enter.data?.call(this, token);
    },
  },
  exit: {
    ...Object.fromEntries(kinds.map(kind => [kind, end])),
    syntaxText(token) {
      this.config.exit.data?.call(this, token);
    },
  },
};
