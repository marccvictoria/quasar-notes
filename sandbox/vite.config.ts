import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { build, type InlineConfig, type Plugin } from 'vite';

// Prepares what Rust serves to interactive blocks: our own small files as they are, and each
// library packed into one file.

const here = import.meta.dirname;
const dist = join(here, 'dist');
const ours = ['frame.js', 'base.css', 'quasar.js'];
const libraries = ['d3', 'plotly', 'three'];

/** An unchanged file must keep its date, or `tauri dev` would rebuild the app forever. */
function write(name: string, text: string) {
  const file = join(dist, name);
  try {
    if (readFileSync(file, 'utf8') === text) return;
  } catch {}
  mkdirSync(dist, { recursive: true });
  writeFileSync(file, text);
}

const writeChanged: Plugin = {
  name: 'write-changed',
  generateBundle(_options, bundle) {
    for (const [name, file] of Object.entries(bundle)) {
      if (file.type === 'chunk') write(name, file.code);
      delete bundle[name];
    }
  },
};

const pack = (name: string): InlineConfig => ({
  configFile: false,
  logLevel: 'warn',
  plugins: [writeChanged],
  build: {
    outDir: dist,
    emptyOutDir: false,
    copyPublicDir: false,
    minify: true,
    chunkSizeWarningLimit: 2000,
    // Vite keeps the spaces in modules, for tools that would pack them again.
    rolldownOptions: { output: { minify: true } },
    lib: { entry: join(here, `libraries/${name}.js`), formats: ['es'], fileName: () => `${name}.js` },
  },
});

const [first, ...others] = libraries;
for (const name of ours) write(name, readFileSync(join(here, name), 'utf8'));
for (const name of others) await build(pack(name));

export default pack(first ?? '');
