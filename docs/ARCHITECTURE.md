# Architecture

| Part | Job |
|---|---|
| `crates/quasar-core` | All application logic. Must not depend on Tauri |
| `src-tauri` | Window, permissions, protocols. Commands stay thin and call `quasar-core` |
| `src` | React interface. Components call feature hooks, hooks call `src/ipc` |
| `sandbox` | What every interactive block's page loads: a small script, a stylesheet and the libraries. Rust serves it. See [INTERACTIVE-BLOCKS.md](INTERACTIVE-BLOCKS.md) |
| `isolation` | The script every native call passes through. No dependencies |


`src/ipc` is the only place that may import `@tauri-apps/api`; the linter enforces it.

Files and databases hold the truth. React shows a view of them and refreshes when Rust reports a change. Storage is described in [DATABASE.md](DATABASE.md), the editor in [EDITOR.md](EDITOR.md), boundaries in [SECURITY.md](SECURITY.md).

## Inside `quasar-core`

| Module | Job |
|---|---|
| `vault` | Note files: safe paths, saving, moving, trash |
| `markdown` | Reads titles, links, tags and cards. Changes text only to update a link, add a card ID, or set a title or stage |
| `index` | Search, backlinks, tags, cards. A cache |
| `store` | Review history, test results, the dashboard, the bookshelf, where PDFs were left. Real data |
| `dashboard` | The kinds of dashboard blocks |
| `bookshelf` | What stands on the bookshelf, and how far PDFs were read |
| `review` | When cards come back, streaks. No files or database. See [REVIEW.md](REVIEW.md) |
| `library` | Library items: their kinds, recognizing files and copying them in |
| `backup` | Snapshots of `store` |
| `import` | Looks through a folder, files or zips and copies what it can use. Nothing in the vault changes until `workspace` takes it in |
| `export` | Writes the vault and the review history into one zip |
| `watch` | Reports changes made by other programs |
| `order` | The order the user dragged notes and folders into |
| `preferences` | Settings and recent vaults |
| `blocks` | Interactive blocks the user has run on this computer. Outside the vault |
| `updates` | What is known about newer versions |
| `workspace` | Combines the above and keeps them in step. Commands use this one |

The vault never writes outside its own folder, even through links on disk.

## Inside `src-tauri`

`state.rs` holds the settings and the open vault behind one lock. Every command runs on another thread through `blocking` or `with_vault`, so a slow disk can't freeze the window. Failures reach the interface as `{ code, message }`. The interface picks its wording by `code` (`src/lib/words.ts`). Messages go to standard error, name files, and never contain note text.

`commands/transfer.rs` runs imports and exports. They can take minutes, so files are copied and zips written without holding the vault's lock, and the user can stop them. Closing the app ends them and waits until their unfinished files are gone.

`youtube.rs` looks up titles and thumbnails. `player.rs` serves the page a video plays in. Files reach the window as raw bytes through a command, so no extra protocol or policy entry is needed.

`updates.rs` finds, downloads and installs new versions with Tauri's updater, whose own commands the window may not call. How Quasar was installed (`Way`) decides what happens: the Windows installer and the AppImage are replaced, a package only gets a link to the download. Before that, the window saves everything as it does when closing. See [SECURITY.md](SECURITY.md).

When another program changes the vault, the watcher updates the index and sends `vault-changed`. If the system can't watch the folder, the vault is checked when the window gets focus.

On Windows, every copy of the app shares one Edge process, which ends a moment after the last window closed. A window opened right then fails, so `open_window` in `main.rs` tries again for 5 seconds.

Closing the window sends `closing` and waits, so the interface can save. It answers with `close_window` or `keep_open`. A second attempt without an answer closes the window, so a broken page can't keep it open.

## Inside `src`

| Folder | Job |
|---|---|
| `app` | Start, tabs, shortcuts, the window around the notes |
| `features` | One folder per part: sidebar, search, settings, trash and so on |
| `features/vault` | `useVault`: everything the user can do to the vault, one action at a time, each with its undo |
| `features/editor` | Reading and writing Markdown, blocks, saving, conflicts. See [EDITOR.md](EDITOR.md) |
| `features/review` | Reviewing, practice tests, celebrations. See [REVIEW.md](REVIEW.md) |
| `features/blocks` | Shows interactive blocks, decides when they run, builds their pages and checks what they say |
| `features/dashboard` | `useBoard`: the blocks, shared by every tab and saved shortly after a change. `widgets.tsx` draws them, `taskDrag.tsx` moves to-dos within a list and between lists |
| `features/library` | `useLibrary`: the items, saved shortly after a change. `Viewer` shows PDFs, pictures and videos in the pane, `audio.ts` plays and records. pdf.js loads with the first PDF. `reading.ts` remembers the page the user stopped at, `arrange.ts` sorts Cards and List like the bookshelf |
| `features/bookshelf` | The Library's PDFs on pixel art shelves. `layout.ts` decides what stands where, `spines.ts` draws a spine from the colors of the cover, `pets.png` and `things.png` have the pets and decorations, `scene.ts` draws the case and the lamplight, `Roam.tsx` moves the pets |
| `features/transfer` | The import, export and restore dialogs, opened from Settings |
| `features/constellation` | `stars.ts` decides which stars and lines there are, `layout.ts` gives them places, `sky.ts` moves them and the camera, `paint.ts` draws them |
| `ui` | Shared pieces: icons, menu, dialog, message. `Avatar.tsx` stacks the layers of a character, so the eyes can blink. Each layer is a WebP file in `ui/avatar`, and its name says where it goes and what it does. `daylight.ts` decides which view from the window is seen at which hour |
| `styles` | `tokens.css` holds the themes. The rest comes from the approved prototypes |
| `ipc` | Commands and events. `cargo test` writes `ipc/generated` from the Rust types |

- After each action the vault is read again from Rust, so the window can't drift from the files.
- `Tree.tsx` holds the sidebar's selection as keys. Only rows that can be seen count as selected, so nothing hidden is ever deleted. `useVault` takes a list for `move`, `place` and `remove`, with one undo for all of it.
- Split view: each tab belongs to a side, and each side has a tab in front (`useTabs.ts`). Moving a tab across or closing the last one on a side goes through there too. `session.json` remembers the split.
- Tab strip: each side has pinned tabs, then loose tabs and groups. `strip.ts` holds that arrangement as pure functions, and `TabStrip.tsx` works on a copy while a tab is dragged and hands it to `useTabs` on release. Panes stay in their own order, so moving a tab doesn't restart what is open in it.
- Shortcuts that work everywhere are listed in `app/shortcuts.ts`. Nothing else may name their keys, because the user can change them: read them from `ShortcutContext`. `settings.json` keeps only the changes. `refusal` lists the keys that can't be taken, and a test compares it with the editor's.
- A note is identified by its path. When it moves, `onMoved` updates open tabs, closed folders and drafts.
- Folders with more than 40 notes draw only the rows near the visible part (`LongList`).
- Menus, dialogs and the dragged row are drawn outside the sidebar, because `position: fixed` doesn't work inside an element that moves.

- The constellation is drawn on a canvas, because thousands of page elements would be too slow. Only the chosen star is an element, so the keyboard and screen readers can reach it. `sky.ts` asks for no frames once nothing moves.
- Stars keep the places the user drags them to until the vault closes. Replay puts them back. A new note waits at the edge, and moves next to the notes it links to once it has a link. The others don't move.
- `layout.ts` pushes notes apart and pulls linked ones together until they form a disc. Distant notes push as a group, so that thousands stay quick.
- Folders in the constellation are stars too, with the folder's path and a slash as ID. They are off until the user turns them on in Settings.

Constellation with 2,000 notes and 4,200 links, test build, in the real window: replaying, panning and dragging take 17 ms per frame, the slowest 34 ms. Working out the places takes about 0.3 s once, and about 1.7 s for 10,000 notes.

Interface speed with 10,000 notes, release build: the dashboard appears 0.8 s after the app starts (0.65 s with 2,000 notes, 0.6 s with 10). The first time a vault this size is opened takes 1.2 s. Measured on 2026-12-24 without a graphics card, with the files already in memory. Opening a note or the search panel takes 30 ms, and reading the vault again after a change takes 60 ms (measured on 2026-12-19).

Memory of all three processes together, release build, measured on 2026-12-20. Every open tab stays in memory:

| Notes in the vault | Dashboard | 10 notes open | 30 notes open |
|---|---|---|---|
| 0 | 350 MB | | |
| 2,000 | 500 MB | 660 MB | 690 MB |
| 10,000 | 570 MB | 690 MB | 760 MB |

That is on a computer with 30 GB. The web engine cleans up sooner on smaller ones: told it had 4 to 16 GB, it used about 100 MB less with 20 tabs open. Closing tabs gives little back, but opening them again reuses it.

Nothing may move all the time, because each change redraws the window. The twinkling stars used to take up to a third of a processor core for as long as the dashboard was open. Now they change in small steps, and rest in hidden tabs and while another window is in use. A note uses nothing while it is only being read.

The web engine keeps no files on the disk (`CacheModel::DocumentViewer` in `webview.rs`). The app's own are in the program, and YouTube's player is loaded again after a restart.

Without a graphics card, on Ubuntu 22.04 with its older web engine, the constellation with 2,000 notes takes 29 to 43 ms per frame.

A note of 26 kB with 800 formulas, debug build: opening takes 0.5 s, and the slowest frame while typing and saving took 35 ms.

## Linux findings from Phase 0

Measured in the real window (WebKitGTK 2.54.3).

**Recording.** Works, with two conditions: Rust must allow the microphone request, and `MediaRecorder` must be given `audio/webm;codecs=opus`. Without an explicit format it returns 0 bytes without an error, and `audio/mp4` is reported as supported but produces nothing. No native recorder is needed. Ubuntu 22.04 (WebKitGTK 2.50.4) is the other way round: no WebM, but MP4 with Opus works. So `audio.ts` asks for WebM first and then MP4.

**YouTube player.** Refuses to play from the app's own pages (error 153, `embedder.identity.missing.referrer`), because they send no referrer. A small page served from `http://127.0.0.1` that contains the player works. This needs a local server while a video is open and a matching policy entry. Decided on 2026-12-19: videos play inside the app this way. Built in Phase 7. The server keeps its port while the app runs, because the policy names it, but answers only while a video is open.

**Smoothness.** The Workbench prototype at 930×1072:

| Action | Typical frame | Slowest 5% | Frames over 33 ms |
|---|---|---|---|
| Idle | 17 ms | 18 ms | 0 of 149 |
| Constellation replay | 17 ms | 19 ms | 0 of 239 |
| Dragging a star | 17 ms | 19 ms | 0 of 210 |
| Full screen, open and close | 17 ms | 23 ms | 1 of 150 |
| Search panel, 4 times | 17 ms | 20 ms | 1 of 193 |
| Reference pane, 6 moves | 17 ms | 34 ms | 9 of 155 |

The reference pane resizes the page on every frame, so it was the one to improve. In the app, dragging it beside a short note took 16 ms per frame and 23 ms at worst over 93 frames (Phase 7). Only its width changes while it moves, and PDF pages are redrawn once it rests.

**Markdown round trip.** Splitting by source position rebuilt 345 real markdown files exactly.
- Remove a byte-order mark before parsing and put it back on save. Otherwise every block is cut one character off.
- Formulas (`$$`) and Obsidian comments (`%%`) that contain blank lines are split into several blocks unless the parser knows them.
- 100 kB of prose parses in 79 ms. 280 kB of nothing but short lists took 4.8 s, so very large notes need a limit or a source view.

## Packages

`npm run packages` builds a `.deb` (11 MB) and an AppImage (138 MB, because it carries the web engine and its sound formats) inside Ubuntu 22.04 and puts them in `dist-packages/`. `npm run tauri build` makes them too, but those only start on systems as new as the one they were built on.

The AppImage takes only the GStreamer plugins listed in `scripts/linux-packages.sh`. If a sound or video doesn't play there but does with the `.deb`, look at that list first. Checked with it on 2026-12-23: MP3, M4A, Ogg, Opus, WAV, FLAC and WebM, the formats YouTube uses, and recording.

`scripts/release.mjs` signs the three files of a release and writes `latest.json`, where Quasar looks for updates. `src/features/settings/releases.json` lists what changed in each version. Settings shows it, and `latest.json` carries the newest entry to older versions. `tests/e2e/package.test.ts` updates an installed version to a real package.

`scripts/notices.mjs` collects the licenses of everything inside. They go into the packages next to Quasar's own.

Tried on 2026-12-20 on systems with nothing else installed: the `.deb` on Ubuntu 22.04, the AppImage on 24.04. The AppImage expects what every desktop has: fonts, OpenGL and X11 or Wayland.
