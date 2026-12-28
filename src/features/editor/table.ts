import { type Editor, mergeAttributes, Node } from '@tiptap/core';
import { type Node as DocNode, Fragment, Slice } from '@tiptap/pm/model';
import { type EditorState, Plugin, Selection, TextSelection, type Transaction } from '@tiptap/pm/state';
import {
  addColumn,
  addRow,
  CellSelection,
  deleteColumn,
  deleteRow,
  goToNextCell,
  isInTable,
  selectedRect,
  TableMap,
  tableEditing,
} from '@tiptap/pm/tables';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import { type IconName, paths } from '../../ui/Icon';

/**
 * Tables, as GitHub's Markdown has them: the first row is the heading, every cell is one line,
 * and alignment belongs to a whole column. `markdown/` reads and writes them.
 */

type Align = 'left' | 'center' | 'right';
const isAlign = (value: unknown): value is Align => value === 'left' || value === 'center' || value === 'right';

/** What `prosemirror-tables` calls each part. */
const roles: Record<string, string> = {
  table: 'table',
  tableRow: 'row',
  tableHeader: 'header_cell',
  tableCell: 'cell',
};
const roleOf = (node: DocNode | null | undefined): string | undefined => node?.type.spec.tableRole;

const cell = (name: string, tag: 'td' | 'th') =>
  Node.create({
    name,
    content: 'paragraph',
    isolating: true,
    addAttributes: () => ({
      align: {
        default: null,
        parseHTML: el => {
          const align = el.getAttribute('data-align') ?? el.style.textAlign;
          return isAlign(align) ? align : null;
        },
        renderHTML: attrs => (attrs.align ? { 'data-align': attrs.align } : {}),
      },
      // Markdown has no merged cells. The library needs these to be there.
      colspan: { default: 1, parseHTML: () => 1, rendered: false },
      rowspan: { default: 1, parseHTML: () => 1, rendered: false },
      colwidth: { default: null, parseHTML: () => null, rendered: false },
    }),
    parseHTML: () => [{ tag }],
    renderHTML: ({ HTMLAttributes }) => [tag, mergeAttributes(HTMLAttributes, tag === 'th' ? { scope: 'col' } : {}), 0],
  });
export const TableHeader = cell('tableHeader', 'th');
export const TableCell = cell('tableCell', 'td');

export const TableRow = Node.create({
  name: 'tableRow',
  content: '(tableCell | tableHeader)+',
  parseHTML: () => [{ tag: 'tr' }],
  renderHTML: () => ['tr', 0],
});

export const Table = Node.create({
  name: 'table',
  group: 'block',
  content: 'tableRow+',
  isolating: true,
  // Before lists, which also use Tab and Enter.
  priority: 200,
  extendNodeSchema: ({ name }) => (roles[name] ? { tableRole: roles[name] } : {}),
  parseHTML: () => [{ tag: 'table' }],
  renderHTML: () => ['table', ['tbody', 0]],
  addNodeView: () => tableView,
  addKeyboardShortcuts() {
    const run = (command: (state: EditorState, dispatch: (tr: Transaction) => void) => boolean) =>
      command(this.editor.state, tr => this.editor.view.dispatch(tr));
    return {
      Tab: () => isInTable(this.editor.state) && (run(goToNextCell(1)) || run(nextRow)),
      // Nothing comes before the first cell, and the keyboard shouldn't leave the note.
      'Shift-Tab': () => isInTable(this.editor.state) && (run(goToNextCell(-1)) || true),
      Enter: () => isInTable(this.editor.state) && run(enter),
      Backspace: () => run(removeWhole),
      Delete: () => run(removeWhole),
    };
  },
  addProseMirrorPlugins: () => [behavior(), tableEditing()],
});

// ---- Commands ----------------------------------------------------------

type Grid = Pick<ReturnType<typeof selectedRect>, 'map' | 'table' | 'tableStart'>;
type Dispatch = (tr: Transaction) => void;

const gridAt = (doc: DocNode, pos: number): Grid | null => {
  const table = doc.nodeAt(pos);
  return table && roleOf(table) === 'table' ? { table, map: TableMap.get(table), tableStart: pos + 1 } : null;
};

/** Puts the cursor in a cell. */
function cursorIn(tr: Transaction, tableStart: number, row: number, column: number): Transaction {
  const grid = gridAt(tr.doc, tableStart - 1);
  if (!grid) return tr;
  const at = tableStart + grid.map.positionAt(row, column, grid.table);
  return tr.setSelection(TextSelection.near(tr.doc.resolve(at + 1))).scrollIntoView();
}

function insertRow(tr: Transaction, grid: Grid, row: number, column = 0) {
  return cursorIn(addRow(tr, { ...grid, left: 0, top: 0, right: 0, bottom: 0 }, row), grid.tableStart, row, column);
}
function insertColumn(tr: Transaction, grid: Grid, column: number, row = 0) {
  return cursorIn(
    addColumn(tr, { ...grid, left: 0, top: 0, right: 0, bottom: 0 }, column),
    grid.tableStart,
    row,
    column,
  );
}

function nextRow(state: EditorState, dispatch: Dispatch): boolean {
  const rect = selectedRect(state);
  dispatch(insertRow(state.tr, rect, rect.map.height));
  return true;
}

const isBlank = (node: DocNode) => {
  let blank = true;
  node.descendants(child => {
    if (child.isText || (child.isInline && child.isLeaf)) blank = false;
    return blank;
  });
  return blank;
};

/** Goes down a row. At the end that makes a new one, and an empty one there ends the table, as in lists. */
function enter(state: EditorState, dispatch: Dispatch): boolean {
  const rect = selectedRect(state);
  const { map, table, tableStart, bottom, left } = rect;
  const last = table.lastChild;
  if (bottom < map.height) dispatch(cursorIn(state.tr, tableStart, bottom, left));
  else if (map.height > 1 && last && isBlank(last)) {
    const end = tableStart - 1 + table.nodeSize;
    const tr = state.tr.delete(end - 1 - last.nodeSize, end - 1);
    const below = end - last.nodeSize;
    if (tr.doc.resolve(below).nodeAfter?.type.name !== 'paragraph') tr.insert(below, state.schema.node('paragraph'));
    dispatch(tr.setSelection(TextSelection.create(tr.doc, below + 1)).scrollIntoView());
  } else dispatch(insertRow(state.tr, rect, map.height, left));
  return true;
}

function dropTable(tr: Transaction, { table, tableStart }: Grid): Transaction {
  const pos = tableStart - 1;
  const $pos = tr.doc.resolve(pos);
  // A list item or a quote with nothing else in it needs a line in its place.
  if ($pos.parent.childCount === 1) tr.replaceWith(pos, pos + table.nodeSize, tr.doc.type.schema.node('paragraph'));
  else tr.delete(pos, pos + table.nodeSize);
  return tr.setSelection(Selection.near(tr.doc.resolve(Math.min(pos + 1, tr.doc.content.size)))).scrollIntoView();
}

/** Removes a table that is selected as a whole, or that has nothing in it. */
function removeWhole(state: EditorState, dispatch: Dispatch): boolean {
  if (!isInTable(state)) return false;
  const { selection } = state;
  const all = selection instanceof CellSelection && selection.isRowSelection() && selection.isColSelection();
  const rect = selectedRect(state);
  if (!all && !(selection.empty && isBlank(rect.table))) return false;
  dispatch(dropTable(state.tr, rect));
  return true;
}

/** A new table takes the place of an empty line, or goes below the block with the cursor. */
export function insertTable({ view }: Editor) {
  const { state } = view;
  const { schema, tr } = state;
  const row = (type: string) =>
    schema.node(
      'tableRow',
      null,
      [0, 1].map(() => schema.node(type, null, schema.node('paragraph'))),
    );
  const table = schema.node('table', null, [row('tableHeader'), row('tableCell'), row('tableCell')]);
  const { $from } = state.selection;
  const empty = $from.parent.type.name === 'paragraph' && !$from.parent.content.size;
  const from = empty ? $from.before() : $from.after();
  tr.replaceWith(from, $from.after(), table);
  view.dispatch(cursorIn(tr, from + 1, 0, 0));
  view.focus();
}

export interface TableAction {
  name: string;
  act: () => void;
  checked?: boolean;
  bad?: boolean;
  /** Actions with the same one belong together. */
  group: 'add' | 'align' | 'remove';
}

/** What can be done with the row, the column and the table the cursor is in. */
export function tableActions({ view }: Editor): TableAction[] {
  if (!isInTable(view.state)) return [];
  const { map, table, top, left } = selectedRect(view.state);
  // The table may have changed since the menu opened, so each looks again.
  const change = (edit: (state: EditorState, dispatch: Dispatch) => unknown) => () => {
    if (isInTable(view.state)) edit(view.state, tr => view.dispatch(tr));
    view.focus();
  };
  const add = (edit: (tr: Transaction, rect: ReturnType<typeof selectedRect>) => Transaction) =>
    change((state, dispatch) => dispatch(edit(state.tr, selectedRect(state))));
  const now = table.firstChild?.child(left).attrs.align ?? 'left';
  const align = (to: Align): TableAction => ({
    name: `Align ${to}`,
    checked: now === to,
    group: 'align',
    act: add((tr, rect) => {
      for (let row = 0; row < rect.map.height; row++)
        for (let i = rect.left; i < rect.right; i++)
          tr.setNodeAttribute(
            rect.tableStart + rect.map.positionAt(row, i, rect.table),
            'align',
            to === 'left' ? null : to,
          );
      return tr;
    }),
  });
  const actions: (TableAction | false)[] = [
    // The heading always comes first.
    top > 0 && { name: 'Add row above', group: 'add', act: add((tr, r) => insertRow(tr, r, r.top, r.left)) },
    { name: 'Add row below', group: 'add', act: add((tr, r) => insertRow(tr, r, r.bottom, r.left)) },
    { name: 'Add column before', group: 'add', act: add((tr, r) => insertColumn(tr, r, r.left, r.top)) },
    { name: 'Add column after', group: 'add', act: add((tr, r) => insertColumn(tr, r, r.right, r.top)) },
    align('left'),
    align('center'),
    align('right'),
    map.height > 1 && { name: 'Delete row', group: 'remove', act: change(deleteRow) },
    map.width > 1 && { name: 'Delete column', group: 'remove', act: change(deleteColumn) },
    {
      name: 'Delete table',
      group: 'remove',
      bad: true,
      act: add((tr, rect) => dropTable(tr, rect)),
    },
  ];
  return actions.filter(action => action !== false);
}

// ---- Keeping tables whole ----------------------------------------------

/** After a change, the first row is the heading again, and each column is aligned like its heading. */
function straighten(state: EditorState): Transaction | null {
  const { tr, doc, schema } = state;
  doc.descendants((table, pos) => {
    if (table.isTextblock) return false;
    if (roleOf(table) !== 'table') return true;
    const heads = table.firstChild;
    table.forEach((row, rowAt, i) => {
      row.forEach((cell, cellAt, k) => {
        const type = schema.nodes[i ? 'tableCell' : 'tableHeader'];
        const align = heads?.maybeChild(k)?.attrs.align ?? null;
        if (cell.type !== type || cell.attrs.align !== align)
          tr.setNodeMarkup(pos + 1 + rowAt + 1 + cellAt, type, { ...cell.attrs, align });
      });
    });
    return false;
  });
  return tr.docChanged ? tr : null;
}

/** A cell holds one line, so what is pasted there becomes one. */
function inOneLine(slice: Slice, { state }: EditorView): Slice {
  if (!isInTable(state)) return slice;
  // Cells go into cells, which the library does.
  if (slice.content.childCount === 1 && roleOf(slice.content.firstChild)) return slice;
  let line = Fragment.empty;
  let blocks = 0;
  const add = (nodes: Fragment) => {
    if (line.size && nodes.size) line = line.addToEnd(state.schema.text(' '));
    line = line.append(nodes);
  };
  slice.content.descendants(node => {
    if (!node.isTextblock) return !node.isInline;
    blocks++;
    add(node.content);
    return false;
  });
  return blocks ? new Slice(line, 0, 0) : slice;
}

const behavior = () =>
  new Plugin({
    appendTransaction: (all, _before, state) => (all.some(tr => tr.docChanged) ? straighten(state) : null),
    props: {
      transformPasted: inOneLine,
      /** Elsewhere these draw a line across the note, which a cell can't hold. */
      handleTextInput({ state, dispatch }, from, to, text) {
        const { parent, parentOffset } = state.doc.resolve(from);
        if (!isInTable(state) || !/^(?:---|—-|___\s|\*\*\*\s)$/.test(parent.textBetween(0, parentOffset) + text))
          return false;
        dispatch(state.tr.insertText(text, from, to));
        return true;
      },
      /** Shows the buttons of the table that is in use. */
      decorations({ doc, selection }) {
        const { $from } = selection;
        for (let depth = $from.depth; depth > 0; depth--)
          if (roleOf($from.node(depth)) === 'table')
            return DecorationSet.create(doc, [
              Decoration.node($from.before(depth), $from.after(depth), { class: 'in-use' }),
            ]);
        return null;
      },
    },
  });

// ---- What it looks like ------------------------------------------------

/** Asks the note to open the menu of a table, at a place on the screen. */
export const TABLE_MENU = 'tablemenu';
export type TableMenuEvent = CustomEvent<{ x: number; y: number }>;

function button(label: string, icon: IconName, press: () => void) {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = `table-${icon}`;
  el.title = label;
  el.setAttribute('aria-label', label);
  // Everything here also works from the cells, with Tab, Enter and the `/` menu.
  el.tabIndex = -1;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', paths[icon]);
  svg.append(path);
  el.append(svg);
  // Keeps the cursor in the note.
  el.addEventListener('mousedown', e => e.preventDefault());
  el.addEventListener('click', press);
  return el;
}

function tableView({ editor, getPos }: { editor: Editor; getPos: () => number | undefined }) {
  const make = (tag: string, name: string) => Object.assign(document.createElement(tag), { className: name });
  const dom = make('div', 'table');
  const scroll = make('div', 'table-scroll');
  const table = document.createElement('table');
  const contentDOM = document.createElement('tbody');
  const tools = make('div', 'table-tools');
  tools.contentEditable = 'false';

  const edit = (change: (tr: Transaction, grid: Grid) => Transaction) => {
    const { view } = editor;
    const pos = getPos();
    const grid = pos === undefined ? null : gridAt(view.state.doc, pos);
    if (grid) view.dispatch(change(view.state.tr, grid));
    view.focus();
  };
  const menu = button('Table options', 'more', () => {
    // The menu is about the cell with the cursor, so there has to be one.
    if (!dom.classList.contains('in-use')) edit((tr, { tableStart }) => cursorIn(tr, tableStart, 0, 0));
    const { left, bottom } = menu.getBoundingClientRect();
    const detail = { x: left, y: bottom + 4 };
    dom.dispatchEvent(new CustomEvent(TABLE_MENU, { bubbles: true, detail }));
  });
  const row = button('Add row', 'plus', () => edit((tr, grid) => insertRow(tr, grid, grid.map.height)));
  row.dataset.adds = 'row';
  const column = button('Add column', 'plus', () => edit((tr, grid) => insertColumn(tr, grid, grid.map.width)));
  column.dataset.adds = 'column';

  tools.append(menu, column, row);
  table.append(contentDOM);
  scroll.append(table);
  dom.append(scroll, tools);
  return {
    dom,
    contentDOM,
    stopEvent: (event: Event) => event.target instanceof globalThis.Node && tools.contains(event.target),
    ignoreMutation: (mutation: { type: string; target: globalThis.Node }) =>
      mutation.type !== 'selection' && !contentDOM.contains(mutation.target),
  };
}
