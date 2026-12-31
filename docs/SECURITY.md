# Security

## What we protect

The user's notes and review history, the rest of their computer, and their privacy. Anything in a note or an imported file may be hostile, including block code the user pasted.

## Boundaries

```
App window          strict policy, allowed Tauri commands only
  └ block's frame   quasar-sandbox://, no origin, no network, no storage
```

| Layer | What it stops | Where |
|---|---|---|
| List of known code | Code from elsewhere running without being asked to | `quasar-core/src/blocks.rs`, `features/blocks/useRun.ts` |
| Sandboxed frame without an origin | Reading the app, other blocks or storage, popups, moving the window | `features/blocks/Block.tsx` |
| Sandbox policy | Network requests, remote code, leaving the frame | `src-tauri/src/protocols/sandbox.rs` |
| Web view settings | `<link rel="preconnect">` and DNS lookups, which no policy covers. On Windows, a list of the only names that can be looked up | `src-tauri/src/webview.rs` |
| Gate | A block's messages reaching Tauri | `src/ipc/gate.ts` |
| Launch key and isolation pattern | Forged calls to native code | `isolation/`, `tauri.conf.json` |
| Command list and capability | Commands the window wasn't granted | `src-tauri/build.rs`, `capabilities/main.json` |
| Message checks | Anything a block says that isn't plain, limited data | `features/blocks/useRun.ts` |
| Guard | Blocks that freeze the window or fill the memory | `src-tauri/src/guard.rs` |
| App policy | Injected scripts, unknown frames, remote requests | `tauri.conf.json` |
| Permission handler | Camera and location always, the microphone unless the user just pressed Record | `src-tauri/src/main.rs` |
| Player page | YouTube in the app's policy, where a block could move to it | `src-tauri/src/player.rs` |
| Import checks | Zips that write outside the vault, unpack without end or lie about their size | `quasar-core/src/import.rs` |
| File recognition | Files that aren't what their name says | `quasar-core/src/library.rs` |

Blocks used to be figures that ran in QuickJS without a page. A real page was chosen on 2026-12-20, knowing that it is a weaker boundary: a bug in WebKit itself is now within a block's reach.

**The frame alone is not a boundary.** The gate, the launch key and the command list stand between a frame and native code. Keep all three.

## When a block may run

A block runs when the user presses Run. It runs by itself on opening a note only if exactly this code was run on this computer before, or if the block is empty. `blocks.json` in the app's data folder holds the hashes. It is never in the vault, its backups or `user.db`: a vault from somebody else could otherwise bring its own approval. If the list can't be read, every block asks again. Rust checks the list too, unless the window says that the user pressed Run.

## Blocks that freeze or fill the memory

All frames share one process with the app's page. While blocks run, `guard.rs` checks the memory every 100 ms and asks the page for an answer twice a second. At 1 GB more than before the first block, or after 6 seconds without an answer, it ends the process, turns off the block that started last and loads the page again. If that happens again within 2 minutes, it turns off every block that was running. The note is saved before each Run. If it can't find the page's process in `/proc`, memory isn't limited and it logs a warning.

## What the window can ask for

- A vault can only be opened if the user picked the folder in the system dialog, opened it before, or just created it. The documents folder is allowed too, since new vaults go there. The dialog runs in Rust, and the window gets back only the path.
- Notes are named by their path inside the vault, checked by `NotePath`. No command takes any other file path.
- The dialog and opener plugins are used from Rust only. The window has no permission for them.
- Note text is shown as text, never as HTML. Pasted HTML is reduced to the blocks and marks in `schema.ts`, which has no images, scripts or styles.
- Links never navigate the window: they have no `href`. `open_link` passes only `http` and `https` addresses to the browser, after a click. Remote images don't load.
- Formulas can't load images, open links or add HTML (KaTeX's `trust` is off), and endless macros stop.

## Pictures and PDFs in notes

- What is pasted, dropped or picked goes through the same checks as Library files: the first bytes decide, and the limit is 512 MB. Only PNG, JPEG, GIF and WebP pictures and PDFs are taken. SVG isn't, because it can hold scripts.
- The window sends the bytes and a name. Rust makes the name safe and chooses the folder. The window can ask for a picture only by a path inside the vault, and gets its bytes.
- Tauri's own file dropping is off (`dragDropEnabled`), because it would tell the window the paths of the files. The window gets their contents instead. Files dropped beside a note don't open.
- A file dropped onto an interactive block goes to the block, as on any web page. Its code could read that file, but not send it anywhere, and the app's policy keeps the frame from moving to the file.

## The Library

- **Files.** The user picks them in a dialog that runs in Rust. The first bytes decide what a file is, its name doesn't. Only PDFs, images and sound up to 512 MB are copied in. The window asks for a file by the item's ID and gets its bytes, never a path.
- **PDFs** are drawn by pdf.js inside the app's window, without scripts, WebAssembly or anything from the network.
- **YouTube lookups.** Only Rust asks, only two fixed hosts (titles and thumbnails), without following redirects and with limits on size and time. The window can pass nothing but a video's ID.
- **Player.** YouTube needs a page with an address, and naming YouTube in the app's policy would give blocks a way out. So `player.rs` serves one page on `127.0.0.1`, on a port chosen at launch, and only that port is added to the policy. The page's address has a random part that changes with every video. Any other address, or a request with a foreign `Host`, gets a 404, and so does everything while no video is open. The frame can't open windows or move the app's window.
  The page has one script, so that notes can quote a moment. Its policy allows only that script, by a random mark that changes with every video. The script passes nothing but a number in either direction: the position from YouTube to the window, and the moment to play from the window to YouTube. The window checks the number again.
- **Microphone.** Pressing Record allows one request. The handler can't tell which frame asked, so blocks depend on a second rule: their frames aren't given the microphone, and WebKit refuses them before the handler is asked. The tests check this while a recording runs.

## Updates

- Only `updates.rs` asks for a new version, from Quasar's latest release on GitHub. It does so when the user presses the button, or once a day if they turned that on. It is off at first. The request says nothing about the user or their notes, but GitHub sees the address it comes from, as with any website.
- The window can only say check, download, stop and install. It can't name a version, an address or a file. What changed in a version is shown as text.
- An update must be signed with Quasar's key, and for the version it claims to be (`requireSignedVersion`). So someone who got into the releases on GitHub couldn't install anything of their own, nor an old version with known flaws.
- The private key isn't in the repository or on GitHub. Files are signed on the maintainer's computer with `scripts/release.mjs`. If the key is lost, installed copies can't update themselves any more. If it leaks, a new version with a new key has to be downloaded by hand.
- Nothing installs before the user presses Restart. A Linux package isn't replaced: its files belong to the system's package manager.

## Import and export

- The user picks files and places in dialogs that run in Rust. The window learns the name of what was picked, never opens it, and can't name another path.
- One zip may unpack to 4 GB at most, counted while unpacking, because a zip can lie about its size. Other limits: 512 MB a file, 16 MB a note, 50,000 files, 32 folders deep. A copy starts only if the disk has room.
- Entries that lead outside the folder, hidden files and links to other places are left out. So are programs and everything else Quasar can't show.
- Nothing imported runs. Blocks wait for Run like any others, because the list of known code isn't in the vault.
- An export isn't encrypted, and the dialog says so.

## Rules for changes

- Every command goes in `build.rs` **and** a capability. Never grant a plugin's default permissions without reading them.
- Allowed frames are listed in `default-src`, not `frame-src`. Tauri adds its isolation frame, whose address changes with each build, to `default-src` only. A `frame-src` would override it and every native call would hang. Set every other directive explicitly so nothing falls back to `default-src`.
- Every address in `default-src` is also a place a block's frame can move to, and so a way out for data. Don't add a website there. The player's local page is the only exception, and it must never answer with anything a block could use.
- Never add `unsafe-eval` to the app or the sandbox, or `allow-same-origin` to the sandbox.
- `gate.ts` stays the first import in `main.tsx`. Listen to frames with `listenToFrame`, never with a `message` listener.
- Nothing in `sandbox/` protects the app, because a block can change it. Check on the app's side.
- The `e2e` feature adds a tripwire and a command that closes the window for the tests and lets them choose the app's folders. Release builds must not enable it.
- Validate everything a frame says, and never insert it as HTML.

## Attack tests

`npm run test:e2e` runs `blocks.test.ts`, `library.test.ts` and `transfer.test.ts` in the real Linux window. First it proves that the tripwire and the test server notice a visit; without that, silence would prove nothing. With the preconnect setting switched off, the tests fail. The tests for forged calls aren't in this repository.

Results on 2026-12-20 (Tauri 2.13.1, with WebKitGTK 2.54.3 on Arch and 2.50.4 on Ubuntu 22.04), all passing on both:

| Attack | Result |
|---|---|
| Forged calls to native code | Refused or dropped |
| Native calls by address, the app's bridge, its page or its document | Blocked |
| Storage, databases, cookies, files, camera, microphone, location, clipboard, popups, `eval` | Blocked |
| 27 ways to load something from HTML or CSS, preconnect among them | No connection |
| `fetch`, XHR, sockets, event streams, `import`, workers, beacons, forms, pings | No connection |
| Moving the frame or the window to a website, or refreshing to one | Blocked |
| Reading another block or loading its page | Blocked |
| Running code that was never allowed | Refused |
| Changed copy of known code | Waits for Run |
| Loop that never ends in a script | Stopped after 2 seconds |
| Loop that never ends in an attribute | Page restarted, block off, note intact |
| Asking for the microphone over and over while the user records | Refused |
| A web page named `page.png` added to the Library | Refused |
| A zip with a note that leads outside the vault | Left out |
| An imported note with a block | Waits for Run |
| Filling the memory | Page restarted, block off, note intact |

## Windows

The window there is Edge's (WebView2), so WebKit's settings don't apply. What differs is in `src-tauri/src/webview.rs`:

- Edge is started with a list of the only names it may look up. It covers what policies don't, such as `preconnect`.
- Edge can call other browsers (WebRTC), which WebKitGTK can't and which no policy covers. The policy's own `webrtc 'block'` does nothing in Chrome 147 or Edge 158. A setting at launch allows such calls only through a proxy, and the list above keeps them from finding one.
- `windows-calls.js` does the job of `gate.ts`. Compare it with Tauri's scripts after every update of Tauri.
- The guard finds Edge's processes through the system and ends those that show pages. Edge gives blocks a process of their own, so the page still answers when a block hangs. The guard therefore asks every frame for an answer, not only the page.

The attack tests also run in the real window on Windows. **Don't release a Windows version unless they all pass.**

## What remains

- A video plays YouTube's own code, with its tracking, from `youtube-nocookie.com`. It loads only after a click. Adding a video's link asks YouTube for its title and thumbnail.
- Image, sound and PDF files are read by the system's decoders and pdf.js in the app's process. A bug there is within reach of a hostile file.

- A block shares a process with the app. A bug in WebKit that lets a page control its process would also give it the app's page. WebKit's own sandbox around that process is off in Tauri apps on Linux. Keep the system updated.
- The guard can blame the wrong block. The block that started last may only have been the last of several.
- The memory of the graphics card isn't counted.
- For up to 6 seconds, a block can freeze the window.
- While the user is in a block, it can open search or close a tab, because it can press the shortcuts it passes on. None of them changes a note. Shortcuts that do, such as the one for a new note, belong in `actsOnNotes` in `useRun.ts`, which keeps them from blocks.
- A block can look like part of Quasar and ask for a password. Nothing it learns can leave, except into what the block saves.
- On macOS, nothing stops a block that freezes the window yet.
- On Windows, a block that gets around the policy could still contact this computer and the YouTube and Google names the player needs (`ARGUMENTS` in `webview.rs`).
- Pressing Run is the user's decision. The limits hold for that code too.
