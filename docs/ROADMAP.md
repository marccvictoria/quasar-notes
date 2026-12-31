# Roadmap

Each phase ends with `npm run check`, the app tests.

| # | Phase | Status |
|---|---|---|
| 0 | Foundation and risk tests | Done |
| 1 | Vault and data core: files, index, user database, snapshots | Done |
| 2 | Shell and design system, first launch, note and folder management | Done |
| 3 | Editor | Done |
| 4 | Active recall | Done |
| 5 | Dashboard and constellation | Done |
| 6 | Interactive blocks | Done |
| 7 | Library | Done |
| 8 | Import, export, restore, accessibility, speed, Linux release | Done |

Screens the prototype doesn't have get a small prototype and approval before the phase that needs them.

## Decided for Phase 2 (2026-12-19)

- Existing notes can be moved into Atomic. If the folder is hidden, a message says links and search still find the note.
- Folders and notes are sorted by name until the user drags them into another order.
- The trash is emptied only by the user.

## Decided for Phase 3 (2026-12-19)

- Formulas are written in LaTeX and drawn by KaTeX: `$...$` inside a line, `$$...$$` for a block.

## Decided for Phase 4 (2026-12-19)

- Practice tests are created from a folder's menu.
- At most 20 new cards a day, adjustable in Settings.

## Decided for Phase 5 (2026-12-19)

- Star positions aren't remembered after a restart. Replay resets them.
- The constellation's animation plays once per launch, and whenever Replay is pressed.

## Decided for Phase 7 (2026-12-20)

- Notes link to Library items with ordinary Markdown links, made from words selected in a PDF or from the `[[` menu. Books without a file or an address aren't in that menu.
- An item lists the notes that link to it, and a missing file can be pointed to again.

## Decided for Phase 8 (2026-12-20)

- The blocks are called "interactive blocks", without a brand name.
- The license is AGPL-3.0-only: later versions of it do not apply by themselves.

## Decided after Phase 8 (2026-12-20)

- The first stage is Fleeting. It was Inbox; notes that say `stage: inbox` count as Fleeting and aren't rewritten.
- There is no Inbox folder. A new vault has no folders, and new notes go to the top of the vault.
- Empty lines in a note show no hint.
- A review covers today's cards or one topic. Topics are the folders at the top of the vault.
- Scheduling can be turned off. Cards then come in any order, as often as the user likes, and nothing is recorded.
- Stages have colors, shown on note icons and adjustable in Settings.
- Two notes can be open side by side.
- A tab is dragged into the window to split it. There is no button for it, only a shortcut.
- In the sidebar, Ctrl+click selects rows one by one and Shift+click a range. Moving and deleting then act on all of them. A middle click opens a new tab.
- Choosing a note's stage again takes it away.
- The shortcuts that work everywhere can be changed in Settings. Keys for writing and reviewing can't.
- The constellation can show folders, and hide links, names, unlinked notes and effects. Settings has a section for it.
- The `/` menu offers one interactive block, which starts empty. The ready-made ones were removed on 2026-12-20.
- A list in the sidebar is sorted by name or in the user's own order, chosen from a menu. Each folder has its own choice, and sorting by name keeps the order for later.
- Ctrl+N makes a note in Atomic. The sidebar's + makes one at the top of the vault. Ctrl+Shift+M moves the open one, or what is selected. Blocks can't press either.
- The avatar can be hidden.
- Two painted characters are the avatars. They sit at a window whose view follows the computer's clock, and are painted in the light of each time of day, at the same hours all year. Settings can keep one time of day instead. They have no names in the app; screen readers hear how they look.
- Highlights in PDFs and moments in videos are links in notes, not a list of their own.
- The Atomic folder can't be renamed, moved or deleted. The notes in it can.
- Ctrl+Shift+E sets the stage of the open note, or of the selected ones. So does the menu of several selected notes.
- Library items can be selected with a button, Ctrl+click or Shift+click, and moved to the trash together.

## Decided after Phase 8 (2026-12-21)

- Pictures and PDFs in notes are written as in Obsidian: `![[name.png|359]]`.
- Pictures are kept in the Attachments folder, apart from the Library. It can be hidden and can't be renamed, moved or deleted.
- A PDF that a note names is in the Library, with its folder as topic, and opens beside the note.
- Code is colored by its language.
- The constellation is round: linked notes in the middle, the others in rings around them. Larger dots have more links.
- Notes in a hidden folder show in the constellation if they are linked. The folder itself doesn't.
- A dashboard block is small, medium or large, or as wide as the user drags it, in twelfths of a row. The constellation can be dragged taller too; it starts at 320 pixels.
- Following a `[[link]]` to a missing note creates it in Atomic, or in the folder the link names.
- After following a link or opening a search result, the cursor is at the first character of the note.
- Right-clicking a tab opens a menu to split the view, close tabs and delete the note. Ctrl+Shift+D deletes the open note, or what the keyboard is on in the sidebar. Blocks can't press it. The tab closes, and Undo opens it again.

## Decided for the bookshelf (2026-12-30)

- The Library has a third view, a pixel art bookcase. It shows only PDFs. Everything else stays in Cards and List, and EPUB may come later.
- Spines get their colors from the cover. Clicking a book shows the cover, with buttons to read it and to see its details.
- Books are sorted by topic, author or progress, or stand where the user puts them (My order). Cards and List are sorted the same way, wherever it was chosen. Two orders exist only there: none, and by type.
- Ctrl+click and Shift+click select books, which then move together. The selection is the same in every view. Selected items can get a topic or go to the trash together, also with a right click.
- Topics are found by typing, because there can be many. The Library shows the 8 largest as buttons, and the others behind More….
- Pets sleep at night, from 20:30 to 5:30 by the computer's clock. If they don't roam, they stay where the user put them, also after a restart. A lamp in the hand is off.
- While a book is in the hand its topic label is hidden. It shows once the book is placed.
- Decorations: a bust of David, a plant, a lamp and an hourglass. Pets: a cat, a corgi and a duck. Lamps give light in dark mode.
- A PDF opens at the page where the user stopped. Opening one from a link in a note goes to the linked page and doesn't change that place.

## Decided for tabs and to-dos (2026-12-31)

- Pinned tabs come first and keep their names. A pinned tab stays on its note: links from it open in another tab, and closing it takes unpinning first.
- A group has a name, one of eight colors and a line under its tabs. A click on the name folds it. Holding a tab over another one starts a group.
- Pins and groups belong to one side of a split view and come back after a restart.
- Ctrl+click and Shift+click select tabs, which can then be moved, grouped, pinned or closed together.
- To-dos are dragged by their grip, within a list or to another one. Alt with an arrow key moves them with the keyboard, within their list.

## Decided for updates (2026-12-31)

- Settings has an About section: the version, what changed in each one, what Quasar can do, and details to copy into a report.
- Quasar looks for updates when asked to. A daily check can be turned on and is off at first.
- An update is a dot beside Settings, never a message over the notes. It installs only after a click.
- The Windows installer and the AppImage update themselves. For a `.deb` or another package, Quasar opens the download page.

## Accessibility

`tests/e2e/access.test.ts` checks every screen in light and dark with axe, and goes through the window with Tab. Not tried yet: listening to it with a screen reader.

## Left for later phases

- Not editable as rich text yet, with no phase set: footnotes. They show as source and are kept.
- `[[Note#Heading]]` opens the note at its top. `[[#Heading]]` scrolls.
- Undoing an answer in a review.

Not planned yet: sync, accounts, plugins, Python, AI features, Notion and Anki import.
