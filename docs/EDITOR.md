# Editor

The rule: opening and saving a note changes nothing the user didn't edit.

## From file to screen and back

1. Rust splits the file into its properties (`head`) and Markdown (`body`), and sends a hash of the whole.
2. `markdown/read.ts` parses the Markdown into blocks. Each block keeps the text it came from, and so do the gaps between blocks.
3. `NoteEditor.tsx` shows the blocks in TipTap.
4. `markdown/write.ts` compares the edited document with the original blocks. Equal blocks are written back letter for letter. Edited ones are written anew, in the style the note already uses.
5. Each edited line is parsed again before it is accepted. Backslashes are added only if it would mean something else without them.

Markdown the editor doesn't know appears as source and is kept exactly: HTML, footnotes, embedded notes, comments. Notes over 200,000 characters open as source, because parsing them would freeze the window.

`schema.ts` says what a note can hold. `blocks.tsx` says how it looks. The reader, the writer and the editor must use the same schema, or unedited blocks would look edited; a test checks this.

## What blocks look like in a file

| Block | Markdown |
|---|---|
| Formula in a line | `$x^2$` |
| Formula block | `$$`, the LaTeX, `$$` |
| Callout | `> [!note] Title` |
| Flashcard, question | Fences named `quasar-card` and `quasar-question`, with YAML inside |
| Interactive block | A fence named `quasar-html title="…" height="…"`. Older figures are `quasar-js` |
| Note link | `[[Name]]` or `[[Name\|shown text]]`; a relative link if brackets can't hold the name |
| Link to a Library file | `[label](../Library/reader.pdf#page=113&quote=…&color=ffd84d)` opens beside the note and marks the words in the highlighter's color. Other apps open the page |
| Moment in a video | `[2:14](https://www.youtube.com/watch?v=…&t=134)`. Plays beside the note from there if the video is in the Library |
| Picture | `![[name.png]]`, with a width as `![[name.png\|359]]`. `![label\|359](folder/name.png)` works too |
| PDF | `![[guide.pdf]]` or `![[guide.pdf#page=3]]`. Shows as a link that opens it beside the note |
| Table | GitHub's: `\| a \| b \|` with `\|---\|:-:\|` below the heading |
| Code | A fence with the language: `c`, `py`, `js`… |
| Link to a Library item without a file | `[title](https://…)`. A video that is in the Library plays beside the note |

Quasar keeps the text of a picture or PDF as it is in the file (`embed.ts`). Resizing a picture changes the number in it and nothing else.

As in Obsidian, "$5 and $6" is money: the first dollar sign can't be followed by a space, and the last can't follow a space or come before a digit. A `$$` without an end is plain text.

A formula is drawn when its last `$` is typed, or, if both signs were there first, when the cursor leaves them (`enclosed.ts`). Text that was already in the note is never turned into a formula by moving the cursor.

KaTeX draws the formulas. Commands that load images, open links or add HTML are off, and size and repetition have limits. Only its `woff2` fonts are packed.

Card YAML is edited in place, so comments and unknown keys survive. Broken YAML is shown with a message and never replaced.

Interactive blocks are described in [INTERACTIVE-BLOCKS](INTERACTIVE-BLOCKS.md). Running one changes the note only when it saves something for the first time, which adds an `id` to its fence.

A line without indentation right below a list stands on its own and ends the list, as in Obsidian. Markdown itself counts it as part of the last item, and so does the index in Rust, where it makes no difference. Below such a line a list may go on with any number. Quotes keep unindented lines (`endOfList` in `syntax.ts`).

Each blank line beyond the usual one between two blocks is an empty paragraph, and so is each beyond the usual line ending at the top or bottom of the note (`emptiesIn` in `read.ts`, `withEmpties` in `write.ts`). Inside lists and quotes, empty paragraphs aren't saved. The editor keeps an empty line below a last block that isn't text, so a single one there isn't saved either.

## Headings

The heading with the cursor shows its `#` signs (`heading.ts`). With the cursor in front of the words, `#` adds a sign and Backspace takes one away; below one, the heading is a normal line. The signs are drawn and aren't part of the text, so nothing is saved until the level changes. They wait for the mouse button to come up, because they move the words.

## Tables

`table.ts` has the blocks, keys and menu, on top of `prosemirror-tables`, which comes with TipTap. `/table` makes one. Tab and Enter move between cells and add rows, and Enter in an empty last row leaves the table. In a cell, `/` lists what can be done with its row and column; the button at the corner has the same menu.

- Markdown allows one heading row, one line per cell and one alignment per column. After each change `straighten` restores that, and what is pasted into a cell becomes one line.
- Only edited rows are written anew. Adding, removing or aligning a column changes every row.
- In the file, `|` in a cell is `\|`, also inside links, code and formulas, and a line break is `<br>` (`markdown/rows.ts`). `\|` in LaTeX becomes `\Vert`.
- A table with a row longer than its heading shows as source, because the extra cells would be lost.

## Saving

`drafts.ts` holds every open note outside React, so closing a tab can't lose text.

- Notes save 400 ms after the last change, when the cursor leaves the text, and before anything else happens to the vault, such as a rename. Closing the window or opening another vault saves first and asks if that fails.
- A save names the version it was based on. If the file changed meanwhile, nothing is written.

| What happened | What the user sees |
|---|---|
| File changed, no edits here | The new text |
| Only the properties changed | Nothing; the text is saved below the new properties |
| Both changed | A notice, then both versions side by side. The one not kept goes to the trash |
| File gone | A notice; the text can be saved again |
| Saving failed | A notice with the reason; the text stays open and can be copied |

Two tabs on one note share a draft. While both are shown, in a split, every change reaches the other one at once; otherwise typing there would overwrite it. After a change from outside, undo starts over, so it can't bring back the old file.

## Things to know before changing this

- WebKit reports the old cursor position if the editor is focused before the cursor moves. Use `focusAt`, not TipTap's `focus` command.
- A parser rule must not search ahead for its end. Lists and quotes on the lines it passes would be lost. `closes` in `syntax.ts` checks first.
- `markdown.test.ts` edits thousands of random documents. `RUNS=40000 npm test -- markdown.test --testTimeout 200000` looks for new failures.
- An empty list marker right below indented code shows as plain text, a quirk of the parser. The file stays correct.

## Pictures and PDFs

`![[…]]` is read the way Obsidian does it: a name on its own is looked up in the whole vault, and a path from its top. `index/files.rs` finds the file, and also the shortest way to name one.

- **Pictures** that are pasted, dropped or picked with `/` go to the Attachments folder. If the same picture is there already, it is used again. A copied picture is called `Pasted image 20300102030406.png`. Some web views on Linux, such as Ubuntu 24.04's, leave it out of the paste, so `missingPicture` asks the clipboard for it.
- **PDFs** go to the Library, with the note's folder as topic. A PDF anywhere in the vault comes to the Library once a note names it with `[[…]]` or `![[…]]`. Its file stays where it is.
- Attachments is hidden in the sidebar until it is turned on in Settings, like Atomic. Neither can be renamed, moved or deleted.
- Moving a file or folder updates the notes that name what is in it.
- Pictures on websites aren't loaded, because that would tell the site when a note is read. The note shows a button that opens them in the browser.
- An import puts pictures in Attachments and leaves PDFs next to the notes. If a name then means another file, it is changed in the imported notes.

## Colors in code

`code.ts` colors code with highlight.js (through `lowlight`), which is large and loads with the first code. The colors are drawn over the text and never saved. Only code that changed is colored again. Fences without a language, with one it doesn't know, or with more than 30,000 characters stay plain. The colors are `--c-*` in `tokens.css`.

## Links to the Library

Selecting words in a PDF offers Link, Quote and Copy link (`features/library/PassageBar.tsx`). `passage.ts` reads the selection, and `features/editor/passage.ts` writes into the note. A link goes after the cursor, never into a word or another link, because clicking a link to open the PDF leaves the cursor inside it. A quote goes below the block with the cursor. In a note the user hasn't clicked into, both go to the end.

The quote in a link is at most 240 characters, and only from the page where the selection starts. That is enough to find it again. A copied link starts at the top of the vault, because it can be pasted into any note.

## Highlights and moments

They are kept in the notes and nowhere else. A passage is highlighted in the PDF because a note links to it, and it stops being highlighted when the link goes. The same goes for the list of moments below a video. `Workspace::library_links` finds the links, and `marks.ts` finds the words on the page.

The color is part of the link. A link without one is yellow. Changing the color of a highlight (`Workspace::color_passage`) rewrites the color in every link to that passage and nothing else in those notes.
