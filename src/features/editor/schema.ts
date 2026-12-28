import { Extension, type Extensions, getSchema, InputRule, Mark, mergeAttributes, Node } from '@tiptap/core';
import { Code } from '@tiptap/extension-code';
import { HardBreak } from '@tiptap/extension-hard-break';
import { ListItem } from '@tiptap/extension-list';
import StarterKit from '@tiptap/starter-kit';
import { readEmbed } from './embed';
import { iconOfLink } from './links';
import { Table, TableCell, TableHeader, TableRow } from './table';

/** What a note can hold. How blocks look and behave is added in `blocks.tsx`. */

/** Kept in a `data-` attribute, so it survives copying and pasting. */
const data = (key: string, value: string) => ({
  default: value,
  parseHTML: (el: HTMLElement) => el.getAttribute(`data-${key}`) ?? value,
  renderHTML: (attrs: Record<string, unknown>) => (attrs[key] === value ? {} : { [`data-${key}`]: attrs[key] }),
});

/** Blocks whose content isn't edited as rich text. */
const atom = (name: string, attributes: Record<string, string>) =>
  Node.create({
    name,
    group: 'block',
    atom: true,
    addAttributes: () => Object.fromEntries(Object.entries(attributes).map(([key, value]) => [key, data(key, value)])),
    parseHTML: () => [{ tag: `div[data-block="${name}"]` }],
    renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { 'data-block': name })],
  });

export const MathBlock = atom('mathBlock', { tex: '' });
/** `source` is the YAML between the fences, so keys Quasar doesn't know survive. */
export const Flashcard = atom('flashcard', { source: '' });
export const Question = atom('question', { source: '' });
/** `kind` is `html`, or `js` for figures from before blocks could hold HTML. */
export const Interactive = atom('interactive', { kind: 'html', info: '', code: '' });

export const MathInline = Node.create({
  name: 'mathInline',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes: () => ({
    tex: {
      default: '',
      parseHTML: el => el.getAttribute('data-tex') ?? '',
      renderHTML: attrs => ({ 'data-tex': attrs.tex }),
    },
    display: {
      default: false,
      parseHTML: el => el.hasAttribute('data-display'),
      renderHTML: attrs => (attrs.display ? { 'data-display': '' } : {}),
    },
  }),
  parseHTML: () => [{ tag: 'span[data-tex]' }],
  renderHTML: ({ HTMLAttributes }) => ['span', HTMLAttributes],
});

/** A picture or PDF. `source` is the text in the file, such as `![[name.png|300]]`. */
export const Embed = Node.create({
  name: 'embed',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes: () => ({
    source: {
      default: '',
      parseHTML: el => el.getAttribute('data-embed') ?? '',
      renderHTML: attrs => ({ 'data-embed': attrs.source }),
    },
  }),
  // Pasted text could hold anything, and what is in here goes into the file as it is.
  parseHTML: () => [
    { tag: 'span[data-embed]', getAttrs: el => (readEmbed(el.getAttribute('data-embed') ?? '') ? null : false) },
  ],
  renderHTML: ({ HTMLAttributes }) => ['span', HTMLAttributes],
});

export const Callout = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,
  addAttributes: () => ({ kind: data('kind', 'note'), fold: data('fold', ''), title: data('title', '') }),
  parseHTML: () => [{ tag: 'aside' }],
  renderHTML: ({ HTMLAttributes }) => ['aside', mergeAttributes(HTMLAttributes, { class: 'callout' }), 0],
});

/** Markdown the editor doesn't know, such as HTML. It is written back letter for letter. */
export const Source = Node.create({
  name: 'source',
  group: 'block',
  content: 'text*',
  marks: '',
  code: true,
  defining: true,
  parseHTML: () => [{ tag: 'pre[data-source]', preserveWhitespace: 'full' }],
  renderHTML: () => ['pre', { class: 'source', 'data-source': '' }, 0],
});

export const NoteLink = Mark.create({
  name: 'noteLink',
  inclusive: false,
  excludes: 'noteLink webLink raw',
  addAttributes: () => ({
    target: {
      default: '',
      parseHTML: el => el.getAttribute('data-note') ?? '',
      renderHTML: attrs => ({ 'data-note': attrs.target }),
    },
  }),
  parseHTML: () => [{ tag: 'a[data-note]', priority: 60 }],
  renderHTML: ({ HTMLAttributes }) => ['a', mergeAttributes(HTMLAttributes, { class: 'link', role: 'link' }), 0],
});

/** `form` tells `[text](address)` from `<address>` and a bare address. */
export const WebLink = Mark.create({
  name: 'webLink',
  inclusive: false,
  excludes: 'webLink noteLink',
  addAttributes: () => ({
    // Not `href`: the webview must never follow a link by itself.
    href: {
      default: '',
      parseHTML: el => el.getAttribute('data-href') ?? el.getAttribute('href') ?? '',
      // Shows where the link leads before it is clicked.
      renderHTML: attrs => ({ 'data-href': attrs.href, 'data-to': iconOfLink(attrs.href), title: attrs.href }),
    },
    title: data('title', ''),
    form: data('form', 'inline'),
  }),
  parseHTML: () => [{ tag: 'a[data-href]' }, { tag: 'a[href]' }],
  renderHTML: ({ HTMLAttributes }) => ['a', mergeAttributes(HTMLAttributes, { class: 'link', role: 'link' }), 0],
});

/** Markdown within a line that the editor doesn't know, such as a footnote mark. */
export const Raw = Mark.create({
  name: 'raw',
  inclusive: false,
  parseHTML: () => [{ tag: 'span[data-raw]' }],
  renderHTML: () => ['span', { class: 'raw', 'data-raw': '' }, 0],
});

const CheckItem = ListItem.extend({
  // Items may start with any block, as in Markdown.
  content: 'block+',
  addAttributes: () => ({
    checked: {
      default: null,
      keepOnSplit: true,
      parseHTML: el => (el.hasAttribute('data-checked') ? el.getAttribute('data-checked') === 'true' : null),
      renderHTML: attrs => (attrs.checked === null ? {} : { 'data-checked': String(attrs.checked) }),
    },
  }),
  addNodeView() {
    return ({ node, editor, getPos }) => {
      const dom = document.createElement('li');
      const contentDOM = document.createElement('div');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.setAttribute('aria-label', 'Done');
      box.contentEditable = 'false';
      box.addEventListener('change', () => {
        const pos = getPos();
        if (pos !== undefined) editor.view.dispatch(editor.state.tr.setNodeAttribute(pos, 'checked', box.checked));
      });
      const show = ({ checked }: Record<string, unknown>) => {
        if (checked === null) {
          delete dom.dataset.checked;
          box.remove();
          return;
        }
        dom.dataset.checked = String(checked);
        box.checked = checked === true;
        if (!box.isConnected) dom.prepend(box);
      };
      dom.append(contentDOM);
      show(node.attrs);
      return {
        dom,
        contentDOM,
        update(next) {
          if (next.type !== node.type) return false;
          show(next.attrs);
          return true;
        },
        stopEvent: event => event.target === box,
        ignoreMutation: mutation => mutation.type !== 'selection' && !contentDOM.contains(mutation.target),
      };
    };
  },
  addInputRules() {
    return [
      new InputRule({
        find: /^\[([ xX]?)\]\s$/,
        handler: ({ state, range, match }) => {
          const $from = state.doc.resolve(range.from);
          if ($from.depth < 2 || $from.node(-1).type !== this.type || $from.index(-1) !== 0) return null;
          state.tr
            .delete(range.from, range.to)
            .setNodeAttribute($from.before(-1), 'checked', (match[1] ?? '').trim() !== '');
        },
      }),
    ];
  },
});

export const starterOptions = {
  link: false,
  underline: false,
  hardBreak: false,
  code: false,
  listItem: false,
} as const;

const Break = HardBreak.extend({
  // A line break in the file that isn't marked as one. Shown as a break, as in Obsidian.
  addAttributes: () => ({
    soft: {
      default: false,
      parseHTML: el => el.hasAttribute('data-soft'),
      renderHTML: attrs => (attrs.soft ? { 'data-soft': '' } : {}),
    },
  }),
});

/** Code can be a link or bold too, as in Markdown. */
const InlineCode = Code.extend({ excludes: 'code' });

const webAddress = /^https?:\/\/[^\s<>]+$/i;
export const isWebAddress = (text: string) => webAddress.test(text);

/** Typing Markdown works for links and formulas as well. */
export const Typing = Extension.create({
  name: 'typing',
  addInputRules() {
    const { schema } = this.editor;
    return [
      new InputRule({
        find: /^\$\$$/,
        handler: ({ state, range }) => {
          const $from = state.doc.resolve(range.from);
          // Only on a line of its own, where the `$$` is all there is.
          if ($from.parent.type.name !== 'paragraph' || $from.parent.content.size !== range.to - range.from)
            return null;
          // A cell of a table holds a line of text and no blocks.
          if ($from.node(-1).type.name.startsWith('table')) return null;
          state.tr.replaceWith($from.before(), $from.after(), schema.node('mathBlock'));
        },
      }),
      new InputRule({
        find: /(^|[^$\\])\$([^\s$](?:[^$\n]*[^\s$\\])?)\$$/,
        handler: ({ state, range, match }) => {
          const from = range.from + (match[1]?.length ?? 0);
          state.tr.replaceWith(from, range.to, schema.node('mathInline', { tex: match[2] }));
        },
      }),
      new InputRule({
        find: /(^|[^\\])(!\[(?:\[[^[\]\n]+\]\]|[^[\]\n]*\]\([^()\s]+\)))$/,
        handler: ({ state, range, match }) => {
          const source = match[2] ?? '';
          if (!readEmbed(source)) return null;
          const from = range.from + (match[1]?.length ?? 0);
          state.tr.replaceWith(from, range.to, schema.node('embed', { source }));
        },
      }),
      new InputRule({
        find: /(^|[^!\\])\[([^[\]\n]+)\]\(([^()\s]+)\)$/,
        handler: ({ state, range, match }) => {
          const from = range.from + (match[1]?.length ?? 0);
          const mark = schema.mark('webLink', { href: match[3] });
          state.tr.replaceWith(from, range.to, schema.text(match[2] ?? '', [mark])).removeStoredMark(mark);
        },
      }),
      new InputRule({
        find: /(^|[^!\\])\[\[([^[\]|\n]+)(?:\|([^[\]\n]+))?\]\]$/,
        handler: ({ state, range, match }) => {
          const target = match[2]?.trim();
          if (!target) return null;
          const from = range.from + (match[1]?.length ?? 0);
          const mark = schema.mark('noteLink', { target });
          state.tr.replaceWith(from, range.to, schema.text(match[3] ?? target, [mark])).removeStoredMark(mark);
        },
      }),
    ];
  },
});

export const blocks = {
  MathBlock,
  MathInline,
  Embed,
  Flashcard,
  Question,
  Interactive,
  Callout,
  Source,
  CheckItem,
  Table,
  TableRow,
  TableHeader,
  TableCell,
};

/** Everything that doesn't need a view of its own. */
export const marks: Extensions = [InlineCode, Break, NoteLink, WebLink, Raw];

export const noteSchema = getSchema([StarterKit.configure(starterOptions), ...marks, ...Object.values(blocks)]);
