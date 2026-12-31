# Data and storage

The core is in `crates/quasar-core` since Phase 1.

| Data | Where | If lost |
|---|---|---|
| Notes, cards, questions, interactive blocks | Markdown in the vault | The truth |
| PDFs, recordings, images | `Library/` in the vault | The truth |
| Pictures in notes | `Attachments/` in the vault | The truth |
| Review history, test results, dashboard, what interactive blocks saved, Library details, the bookshelf, where PDFs were left | `user.db` in app data, one per vault | **Real data** |
| Search, links, tags, cards, Library covers | `index.db` and cache | Rebuilt |
| Order of notes and folders | `.quasar/order.json` in the vault | Sorted by name |
| Open tabs, pinned tabs, tab groups, closed folders | `session.json` in app data | The dashboard |
| Interactive blocks that may run by themselves | `blocks.json` in app data | Each asks once more |
| Theme, name, recent vaults, the last check for updates | `settings.json` in app config | Defaults |

Two database files, so clearing the index can't touch review history.

## Where files are

```
vault/
  .quasar/vault.json       the vault's ID
  .quasar/backups/         snapshots of user.db
  .quasar/order.json       the order the user dragged things into
  .quasar/trash/<id>/      a deleted note or folder, with .item.json saying where it was
  .quasar/tmp/             files being written
app data/vaults/<id>/      user.db, session.json, location, replaced-*.db
app cache/vaults/<id>/     index.db, covers/
app data/blocks.json       hashes of the interactive blocks run on this computer
app config/                settings.json
```

`location` records where the vault was last opened. If the same ID turns up elsewhere while the old folder still exists, the new one is a copy and gets its own ID. Otherwise the vault was moved and keeps its history.

## Rules

- Never drop or rebuild `user.db`. Every schema change is a new numbered file in `crates/quasar-core/migrations/`, run in a transaction after an automatic snapshot. Never edit a released one. A database from a newer Quasar is refused.
- `user.db` lives outside the vault, because folder-sync tools can corrupt a live database. Snapshots are single files made with SQLite's backup API: taken on opening and closing a vault and every hour if something changed, keeping the last of each day: 7 daily, 4 weekly and 3 from before updates.
- A day's last snapshot replaces earlier ones only if it contains all their reviews. After starting over, or with two computers on one vault, both histories stay. The same goes for one with a dashboard and one without. An empty database is never saved.
- Restoring a snapshot or starting over sets the old database aside as `replaced-*.db`. Nothing deletes it.
- Restoring while the vault is open first takes a snapshot of the current state, then copies the chosen one into the open database. Undo restores the snapshot it took.
- If a vault has snapshots but this computer has no history for it, opening stops and asks.
- Card text lives in the note, and the database holds only its schedule. Removing a card marks it missing and keeps its history.
- A card without an ID gets one at its first review, never during a scan. If two cards share an ID, the one in the older note keeps it.
- `review_log` is append-only.
- What an interactive block saved is one row under the `id` in its fence, at most 64 KB. A deleted block keeps its row, so undo and the trash bring it back.
- Which blocks may run is never stored in `user.db`, because its snapshots travel with the vault.
- A Library item is a row in `library_items`, with its file in `Library/`. Titles, notes, topics and colors are real data and exist only there.
- Files that appear in `Library/` become items by themselves. A file moved or renamed inside it is found again by its hash. If it is gone, the item stays and says so, and the user can pick the file again. The new copy takes the old one's place, so links keep working.
- A removed item keeps its row and its file waits in the trash. Restoring brings back both. Emptying the trash deletes both.
- A recording is written to its file every second. After a crash it turns up as an item.
- The dashboard is one row with its blocks as JSON, typed in `dashboard.rs`. No row means the user never changed it, so an emptied dashboard stays empty. A dashboard that can't be read is reported and never saved over. `width` and `height` are only there for blocks whose sides were dragged; `size` is always there, for versions that don't know them.
- The bookshelf is one row too, typed in `bookshelf.rs`. No row means the user never changed it. It holds what stands on each shelf, the order, the user's own arrangement while another order is chosen, the decorations and the pets. A narrower tab moves books to other shelves on screen only; the row changes when the user changes something.
- `reading` has the length of each PDF and the page the user stopped at. It has no foreign key, because changing a Library item replaces its row. Emptying the trash deletes its rows with the items.
- Star positions aren't stored. The layout gives the same notes the same sky each time.
- The index also keeps links that lead outside the notes (`outside`). "Linked from" on a Library item comes from there. A link whose file was moved within `Library/` is matched by file name if only one item has that name.
- Raise `VERSION` in `index/mod.rs` when the index or what goes into it changes. Old indexes are then rebuilt.

- Only the user empties the trash. Restoring never overwrites: a taken name gets a number.
- A settings file that can't be read is set aside, and the defaults are used.
- Files that can't be read as text aren't in the index, but the sidebar still lists them.

## Import and export

An import has three steps:

1. **Look.** Counts notes, cards and files, and lists what stays behind and why. Zips are unpacked into `.quasar/tmp/`.
2. **Copy.** Files go to `.quasar/tmp/` and are checked there. It can be stopped, and needs no lock.
3. **Take in.** Files move to their places, and links follow if a name had to change. Undo moves what was added to the trash and brings replaced files back.

A file that is already there with the same contents is skipped. For other taken names the user chooses: keep both, skip or replace. Replaced files go to the trash. PDFs and recordings can be added to the Library without moving them.

An export holds every note and folder as they are, the order of the sidebar, and, if the user wants, all other files and the review history. History comes twice: as a snapshot in `.quasar/backups/`, and as `review-history.json` for reading without Quasar. The vault's ID and the trash stay out. Opening the unzipped folder finds the snapshot and asks, like any vault from another computer.

## Saving and renaming

A save carries the hash of the version it started from. If the file has changed since, it is refused and nothing is written. Otherwise the text goes to a temporary file, is flushed to disk and takes the note's place in one step.

Renaming rewrites only the links that would otherwise lead somewhere else, and only the target inside them. If one note can't be updated, the rename still stands and the report names that note.

Names resolve like this: exact path, same folder as the link, closest to the top, alphabetical. Upper and lower case count as the same. Markdown links are tried as relative paths first.

## Tables

The migrations and `SCHEMA` in `index/mod.rs` are the reference.

## Limits

- Two programs saving the same note in the same instant can't be ruled out by any ordinary file system.
- Notes over 16 MB aren't opened.
- Search splits text into words at spaces and punctuation, so it can't find a word inside unbroken Chinese, Japanese or Thai text.
- A wikilink can't name a note whose file name contains `#`, `|`, `[` or `]`. Quasar never creates such names, but other programs can.

## Speed

10,000 notes with 200,000 links, release build (`tests/scale.rs`):

| Action | Time |
|---|---|
| First opening | 1.6 s |
| Opening again | 0.3 s |
| Saving a note | 30 ms |
| Creating a note | 0.45 s |
| Renaming, 20 notes updated | 0.7 s |
| Search | 2–14 ms |
| Listing 10,000 due cards | 29 ms |
| Rating a card that has an ID | 26 ms |

Creating and renaming check every link again, because a new name can change what existing links mean.
