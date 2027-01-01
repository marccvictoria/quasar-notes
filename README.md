<p align="center">
  <img src="assets/quasar-icon.svg" width="96" alt="">
</p>

<h1 align="center">Quasar</h1>

<p align="center"><b>Local-first Zettelkasten with active recall</b> <i>(and notes you can interact with)</i></p>

<p align="center">
  Link your ideas, review them with flashcards and practice tests, and run live examples inside the text. Everything is kept as plain Markdown files in a folder you choose.
</p>

<p align="center">
  <a href="https://quasarnotes.com">quasarnotes.com</a> ·
  <a href="https://quasarnotes.com/install/">Install</a> ·
  <a href="#features">Features</a> ·
  <a href="https://quasarnotes.com/developers/">Docs</a> ·
  <a href="https://github.com/marccvictoria/quasar-notes/releases">Releases</a>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-123A33?labelColor=555" alt="license: AGPL-3.0"></a>
  <a href="https://github.com/marccvictoria/quasar-notes/releases/latest"><img src="https://img.shields.io/badge/release-v0.2.0-123A33?labelColor=555" alt="release: v0.2.0"></a>
  <a href="#other-linux-distributions"><img src="https://img.shields.io/badge/Linux-x86__64-123A33?labelColor=555" alt="Linux: x86_64"></a>
  <a href="#windows"><img src="https://img.shields.io/badge/Windows-x86__64-123A33?labelColor=555" alt="Windows: x86_64"></a>
</p>

---

> **0.2.0** adds the bookshelf, pinned tabs, tab groups and updates from Settings. It runs on Linux and, newer and less tried, Windows 10 and 11. [Install it](#installation) or [build it from source](#prerequisites). macOS is untested.

![The dashboard, with cards due today, a review streak and a constellation of linked notes](docs/images/dashboard.png)

Study material tends to end up in several programs: notes in one, flashcards in another, demos and PDFs somewhere else. Quasar keeps them in one folder on your computer. It needs no account, and you can open the notes in any other editor.

## Installation

Download Quasar from the [latest release](https://github.com/marccvictoria/quasar-notes/releases/latest). It runs on 64-bit Intel and AMD computers.

| System | File |
|---|---|
| Windows 10 and 11 | `Quasar_0.2.0_x64-setup.exe` |
| Ubuntu 22.04 or later, Debian 12 or later | `Quasar_0.2.0_amd64.deb` |
| Arch, Fedora and other Linux distributions | `Quasar_0.2.0_amd64.AppImage` |

On Linux, run the commands below in the folder you saved the file to.

### Windows

Open the installer and follow its steps. It isn't signed, so Windows may say it protected your PC. Click **More info**, then **Run anyway**.

### Ubuntu and Debian

```sh
sudo apt install ./Quasar_0.2.0_amd64.deb
```

Quasar then appears among your applications.

### Other Linux distributions

The AppImage runs without being installed:

```sh
chmod +x Quasar_0.2.0_amd64.AppImage
./Quasar_0.2.0_amd64.AppImage
```

If it reports a problem with FUSE, start it this way:

```sh
./Quasar_0.2.0_amd64.AppImage --appimage-extract-and-run
```

### Check your download

This step is optional. `SHA256SUMS.txt`, in the same release, lists the checksum of each file.

On Linux, save it next to your download and run:

```sh
sha256sum -c --ignore-missing SHA256SUMS.txt
```

On Windows, run this in PowerShell and compare the result with the list:

```powershell
Get-FileHash Quasar_0.2.0_x64-setup.exe
```

### Update

Open **Settings → About** and choose **Check for updates**. The Windows version and the AppImage then update themselves. If you installed the `.deb`, Quasar opens the download page, and you install the new file the same way.

Version 0.1.0 can't do this. Close it, download the new version and install it the same way. With the AppImage, replace the old file.

## Features

### Notes

- Open any folder of Markdown files. Saving a note keeps the text you didn't edit exactly as it was.
- Link notes with `[[Note name]]`, see which notes link back, and search the full text.
- Write formulas in LaTeX, with `$…$` inside a line or `$$…$$` on their own.
- Use tabs, pin them or gather them in groups, or put two notes side by side.
- If another program changes a note while you're editing it, compare both versions and choose.

![A note about Riemann sums with formulas and an interactive block](docs/images/note.png)

### Review

- Write flashcards inside your notes. Quasar schedules them with [FSRS-6](https://github.com/open-spaced-repetition/fsrs-rs), or you can turn scheduling off and practice freely.
- Review everything due today, or a single topic.
- Take practice tests, which are Markdown files too.

![A practice test with multiple-choice questions](docs/images/practice-test.png)

### Interactive blocks

A note can contain a small page written in HTML, CSS and JavaScript, such as a simulation or a plot with sliders. D3, Plotly and Three.js are included. Blocks run in a sandbox without access to the network, your files or the rest of the app. [How the sandbox works](docs/SECURITY.md).

### Library

Keep PDFs, images, recordings, YouTube videos, books and articles next to your notes. PDFs can also stand on a bookshelf, and they open at the page where you stopped.

![The Library, with a book in PDF, a picture of a quasar, a video, a recording and an article](docs/images/library.png)

Select words in a PDF to highlight them and put them in the open note, as a quote or a link. Clicking the link brings you back to the passage. You can also link to a moment in a video.

![A passage highlighted in a PDF, quoted in the note beside it, with the bar for choosing a color and adding a quote or link](docs/images/quote.png)

The page shown is from [*Astronomy 2e*](https://openstax.org/details/books/astronomy-2e) by OpenStax, licensed under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/). Access for free at openstax.org.

### Your data

- Notes and Library files stay in your folder. Review history is in a local database, with backups saved in the same folder as the notes.
- Export everything as a zip file, or import notes from files, folders and zip files.
- Quasar goes online only for YouTube (titles, thumbnails and playing videos) and, when you ask for it, to look for updates on GitHub.

## Status

The parts above are implemented. Known limits:

- macOS is untested.
- Footnotes are kept in the file, but the editor shows them as Markdown source.
- A link to a heading, such as `[[Note#Heading]]`, opens the top of the note.
- An answer given in a review can't be undone.
- Quasar hasn't been tried with a screen reader yet.

The [roadmap](docs/ROADMAP.md) lists decisions and what is left for later.

## Built with

| Part | Technology |
|---|---|
| Desktop app | [Tauri 2](https://tauri.app), Rust |
| Interface | React, TypeScript, Vite |
| Editor | TipTap, KaTeX |
| Data | Markdown files, SQLite with FTS5 |
| PDFs | pdf.js |
| Tests and linting | Vitest, Biome, Clippy, tauri-driver |

## Prerequisites

- Linux with the [system packages Tauri needs](https://tauri.app/start/prerequisites/#linux)
- GStreamer with its base, good, bad and libav plugins, for videos and recordings
- [Rust](https://rustup.rs) 1.97 or later
- [Node.js](https://nodejs.org) 22.22.2 or later in version 22, 24.15 or later in version 24, or 26 and up

[`scripts/linux-packages.sh`](scripts/linux-packages.sh) has the full list of package names for Ubuntu 22.04.

## Development

```sh
git clone https://github.com/marccvictoria/quasar-notes.git
cd quasar-notes
npm install
npm run tauri dev
```

The app opens and reloads as you change the code. The first start takes longer because Rust compiles everything.

To try Quasar with content in it, create a vault in the app, close Quasar, and fill the vault with sample notes:

```sh
npm run sample -- add /path/to/vault
npm run sample -- remove /path/to/vault
```

## Build

```sh
npm run tauri build
```

This creates a `.deb` and an AppImage in `target/release/bundle/`. They start only on systems at least as new as the one they were built on.

```sh
npm run packages
```

This builds the same packages inside Ubuntu 22.04, so they also start on older systems, and puts them in `dist-packages/`. It needs `bwrap` (bubblewrap) and user namespaces.

## Tests

| Command | Runs |
|---|---|
| `npm run check` | Linting, type checks, interface tests and Rust tests |
| `npm test` | Interface tests |
| `npm run check:rust` | Rust formatting, Clippy and tests |
| `npm run test:e2e` | Tests in the real app window, including attacks on the sandbox |

The app window tests need Xvfb, WebKitWebDriver and `cargo install tauri-driver`. One of them fills the memory on purpose, so run them with a limit:

```sh
systemd-run --user --scope -p MemoryMax=10G -p MemorySwapMax=0 npm run test:e2e
```

## Project structure

| Folder | Contents |
|---|---|
| `src` | Interface |
| `src-tauri` | App window, commands and permissions |
| `crates/quasar-core` | Files, search index, database, scheduling and backups, independent of Tauri |
| `sandbox` | What interactive blocks load |
| `isolation` | Tauri's isolation page, which encrypts every call to native code |
| `tests` | App window tests and sample files for the parsers |
| `scripts` | Packaging, licenses and sample notes |
| `docs` | Design and technical documentation |

Start with [Architecture](docs/ARCHITECTURE.md). There are separate documents for the [database](docs/DATABASE.md), [editor](docs/EDITOR.md), [review](docs/REVIEW.md), [interactive blocks](docs/INTERACTIVE-BLOCKS.md) and [security](docs/SECURITY.md).

## License

[AGPL-3.0-only](LICENSE), except for the textbook page in [`docs/images/quote.png`](docs/images/quote.png), which has its own license.
