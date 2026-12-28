// The legacy build also runs in the older web engines some systems come with.
import { GlobalWorkerOptions, getDocument, TextLayer } from 'pdfjs-dist/legacy/build/pdf.mjs';
import worker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = worker;

/** vite.config.ts puts these files there. */
const files = new URL('/pdfjs/', location.href).href;

export { TextLayer };
/** Scripts inside PDFs never run: nothing here loads the part of pdf.js that would do it. */
export const open = (data: ArrayBuffer) =>
  getDocument({
    data: new Uint8Array(data),
    // The app's policy forbids WebAssembly. This uses the slower versions in JavaScript.
    useWasm: false,
    wasmUrl: `${files}wasm/`,
    standardFontDataUrl: `${files}standard_fonts/`,
    cMapUrl: `${files}cmaps/`,
    cMapPacked: true,
  }).promise;
