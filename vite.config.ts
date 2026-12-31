import { readdirSync, readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

/** KaTeX lists each font in three formats. Every webview Tauri supports reads the smallest. */
const smallFonts: Plugin = {
  name: 'small-fonts',
  enforce: 'pre',
  transform(code, id) {
    if (!/katex[^/]*\.css/.test(id)) return null;
    return { code: code.replace(/,url\([^)]+\.(?:woff|ttf)\) format\("[^"]+"\)/g, ''), map: null };
  },
};

/** What pdf.js loads for some PDFs: fonts, character maps and picture decoders. */
const pdfFiles = (): Plugin => {
  const folders = ['cmaps', 'standard_fonts', 'wasm'];
  const home = new URL('./node_modules/pdfjs-dist/', import.meta.url);
  const all = new Map<string, URL>(
    folders.flatMap(folder =>
      readdirSync(new URL(folder, home))
        // The app's policy forbids WebAssembly, and nothing in a PDF may run.
        .filter(name => !/\.wasm$|quickjs/i.test(name))
        .map(name => [`pdfjs/${folder}/${name}`, new URL(`${folder}/${name}`, home)] as const),
    ),
  );
  return {
    name: 'pdf-files',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const path = decodeURI((request.url ?? '').split('?')[0] ?? '').slice(1);
        const file = all.get(path);
        if (!file) return next();
        if (path.endsWith('.js')) response.setHeader('Content-Type', 'text/javascript');
        response.end(readFileSync(file));
      });
    },
    generateBundle() {
      for (const [fileName, file] of all) this.emitFile({ type: 'asset', fileName, source: readFileSync(file) });
    },
  };
};

export default defineConfig({
  plugins: [react(), smallFonts, pdfFiles()],
  // Tauri reads Rust errors from the same terminal.
  clearScreen: false,
  // Small fonts would become data: URLs, which the app's security policy blocks.
  build: { assetsInlineLimit: 0 },
  // Vite would otherwise scan the prototypes' pages too and load their copy of React.
  optimizeDeps: { entries: ['index.html'] },
  // `prototypes/` and Rust's build output are separate projects.
  server: { host: '127.0.0.1', port: 1420, strictPort: true, watch: { ignored: ['**/target/**', '**/prototypes/**'] } },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          environment: 'jsdom',
          include: ['src/**/*.test.{ts,tsx}', 'sandbox/**/*.test.ts'],
          setupFiles: ['tests/setup.ts'],
          // GitHub's computers stop for seconds now and then.
          testTimeout: process.env.CI ? 30_000 : 5_000,
        },
      },
      {
        extends: true,
        test: {
          name: 'e2e',
          environment: 'node',
          include: ['tests/e2e/**/*.test.ts'],
          fileParallelism: false,
          testTimeout: 60_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
