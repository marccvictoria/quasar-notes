# Interactive blocks

An interactive block is a small web page inside a note: HTML, CSS and JavaScript that the user can read, edit and run. Read [SECURITY](SECURITY.md) before changing how it runs.

````
```quasar-html title="Counter" height="200"
<button id="add">Add</button> <output id="n">0</output>
<script>
  let n = 0;
  document.getElementById('add').onclick = () => { document.getElementById('n').textContent = ++n; };
</script>
```
````

| In the fence | |
|---|---|
| `title` | Shown on the block's tab and read by screen readers |
| `height` | Set by dragging the block's lower edge. Without it, the block is as high as its content |
| `id` | Names what the block saved. Quasar adds it the first time a block saves something |

Anything else in the fence is kept. `quasar-js` blocks are figures from before blocks could hold HTML. They hold only JavaScript and get `plot`, `slider` and `print` without an import.

## What a block can use

Everything a web page can, except the network, storage, and other pages. Each block has its own page, so two blocks never share variables or styles.

| Import | |
|---|---|
| `d3` | D3 7 |
| `plotly` | Plotly's basic bundle: lines, scatter, bars and pies |
| `three` | Three.js |
| `quasar` | `figure(({ plot, slider, print }) => …)`. The function runs again when a slider moves |

They come with Quasar and work offline. Any other library can be pasted into the block.

| Also there | |
|---|---|
| `quasar.save(data)`, `quasar.saved` | Remembers up to 64 KB of JSON between visits. A copy of a block shares it, because the ID is copied too |
| `var(--ink)`, `--accent`, … | The app's colors, listed in `frames.ts`. A `themechange` event fires when they change |
| `console.log` | Shown under the code |

`quasar.figure` takes: `slider(label, { min, max, step, value })`, which returns the slider's value; `plot(f, { from, to, bars, dots })`, with bars as `{ x, width, height }` and dots as `[x, y]`; and `print(label, ...values)`.

WebKit leaves traces of old frames when a canvas is cleared by setting its width again. Use `clearRect`.

## From code to screen

1. `Block.tsx` shows the block, its tools and its code. `useRun.ts` decides when it runs: after Run, or by itself if this exact code ran on this computer before. The note is saved first.
2. `build.ts` turns the code into a page. It reads each script with `acorn`, adds a time check to every loop, and refuses imports Quasar doesn't have. Scripts move into `data:` addresses, because WebKit hides the error messages of other scripts in a page without an origin. Line numbers stay the same.
3. `run_block` hands the page to Rust and returns a random name. The frame loads `quasar-sandbox://localhost/run/<name>`, which works once.
4. `sandbox/frame.js` runs first in the frame. It reports errors, console lines, the height and what the block saves.
5. `src/ipc/gate.ts` takes every message and passes it to the block it came from. `useRun.ts` checks it.

A block starts when it is within 400 pixels of the screen. Its frame is dropped after a minute in a background tab, and the oldest ones out of sight are dropped when more than 12 run, because WebKit keeps only about 16 3D scenes alive. A dropped block starts again from the beginning when it comes back.

`BlockTab.tsx` shows a block in its own tab. It edits the same draft as the note and finds its block by its code and place (`find.ts`).

## Keys

Escape moves from a block to its tools. `frame.js` passes on keys pressed with Ctrl or Alt, and F keys. `useRun.ts` accepts the window's own shortcuts as the user has set them, except those that act on notes, Ctrl with a number, and Ctrl S. It ignores the rest, because a block can press them itself.

## When a block goes wrong

| | |
|---|---|
| Mistake in the code | Message with the line. What ran before stays on screen if the code can't be read at all |
| Loop in a script that never ends | Stopped after 2 seconds by the time check |
| Anything else that freezes the window, or 1 GB more memory than before | `guard.rs` restarts the page and turns the block off until the user runs it again |

## Building the sandbox

`npm run build:sandbox` copies `frame.js`, `base.css` and `quasar.js` and packs the libraries into `sandbox/dist/`, 2.2 MB in all, which Rust compiles into the app. It runs by itself after `npm install` and before `dev` and `build`. After changing `sandbox/` while `tauri dev` is running, run it by hand.

D3 (ISC), Plotly and Three.js (MIT) are pinned to one version each. To add a library, add it to `sandbox/libraries`, `sandbox/vite.config.ts`, `src-tauri/src/protocols/sandbox.rs` and `build.ts`.
