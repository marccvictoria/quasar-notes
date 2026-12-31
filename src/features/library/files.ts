import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import * as ipc from '../../ipc';
import { toPeaks, youtubeId } from './model';

/** pdf.js is large, so it loads with the first PDF. */
const pdf = () => import('./pdf');

export async function openPdf(id: string): Promise<PDFDocumentProxy> {
  const [{ open }, data] = await Promise.all([pdf(), ipc.libraryFile(id)]);
  return open(data);
}
export const textLayer = async () => (await pdf()).TextLayer;

/** Draws a page at a width in real pixels. */
export async function drawPage(doc: PDFDocumentProxy, number: number, width: number, canvas: HTMLCanvasElement) {
  const page = await doc.getPage(number);
  const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const task: RenderTask = page.render({ canvas, viewport });
  return { page, task };
}

const MIME = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

const addressOf = (bytes: ArrayBuffer, path: string) => {
  const type = MIME[(path.split('.').pop()?.toLowerCase() ?? '') as keyof typeof MIME] ?? 'image/jpeg';
  return URL.createObjectURL(new Blob([bytes], { type }));
};

/** An address for an image's file. The caller has to release it. */
export const imageUrl = async (item: ipc.LibraryItem) => addressOf(await ipc.libraryFile(item.id), item.file ?? '');
/** The same for a picture that isn't in the Library, by its path in the vault. */
export const pictureUrl = async (path: string) => addressOf(await ipc.picture(path), path);

// ---- Pictures for cards --------------------------------------------------

const COVER_WIDTH = 480;
const PICTURE_SIZE = 900;

async function jpegOf(canvas: HTMLCanvasElement) {
  const blob = await new Promise<Blob | null>(done => canvas.toBlob(done, 'image/jpeg', 0.82));
  if (!blob) throw new Error('could not make a picture');
  return new Uint8Array(await blob.arrayBuffer());
}

/** How many pages each PDF has that was opened for its cover. */
const lengths = new Map<string, number>();

async function coverOfPdf(id: string) {
  const doc = await openPdf(id);
  try {
    lengths.set(id, doc.numPages);
    const canvas = document.createElement('canvas');
    await (await drawPage(doc, 1, COVER_WIDTH, canvas)).task.promise;
    return await jpegOf(canvas);
  } finally {
    void doc.loadingTask.destroy();
  }
}

async function coverOfImage(item: ipc.LibraryItem) {
  const url = await imageUrl(item);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const k = Math.min(1, PICTURE_SIZE / Math.max(image.naturalWidth, image.naturalHeight, 1));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * k));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * k));
    const g = canvas.getContext('2d');
    if (!g) throw new Error('no canvas');
    // JPEG has no transparency and would turn it black.
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await jpegOf(canvas);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function makeCover(item: ipc.LibraryItem, again: boolean): Promise<ArrayBuffer | null> {
  const stored = again ? new ArrayBuffer(0) : await ipc.libraryCover(item.id);
  if (stored.byteLength) return stored;
  const video = item.kind === 'video' && youtubeId(item.url);
  if (video) {
    await ipc.videoCover(item.id, video);
    const picture = await ipc.libraryCover(item.id);
    if (!picture.byteLength) throw new Error('the picture is gone again');
    return picture;
  }
  if (!item.file || item.missing) return null;
  const jpeg =
    item.kind === 'pdf' ? await coverOfPdf(item.id) : item.kind === 'image' ? await coverOfImage(item) : null;
  if (!jpeg) return null;
  // It can be made again, so failing to keep it loses nothing.
  ipc.saveLibraryCover(item.id, jpeg).catch(() => {});
  return jpeg.buffer;
}

const covers = new Map<string, { video: string | null; url: Promise<string | null> }>();
let line: Promise<unknown> = Promise.resolve();

/** For an item that got another file. */
export const forgetCover = (id: string) => {
  covers.delete(id);
  lengths.delete(id);
};

/** The address of an item's picture, or null. Pictures are made one at a time, so a full shelf doesn't slow typing. */
export function coverOf(item: ipc.LibraryItem): Promise<string | null> {
  const video = item.kind === 'video' ? youtubeId(item.url) : null;
  const known = covers.get(item.id);
  if (known && known.video === video) return known.url;
  const made = line.then(() => makeCover(item, known !== undefined));
  line = made.catch(() => {});
  const url = made.then(
    bytes => bytes && URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' })),
    () => {
      // Without a connection, try again the next time the card is shown.
      covers.delete(item.id);
      return null;
    },
  );
  covers.set(item.id, { video, url });
  return url;
}

/** How many pages a PDF has. Null if it can't be opened. Waits its turn behind the pictures. */
export async function pagesOf({ id }: ipc.LibraryItem): Promise<number | null> {
  const known = lengths.get(id);
  if (known !== undefined) return known || null;
  const read = line.then(async () => {
    const doc = await openPdf(id);
    lengths.set(id, doc.numPages);
    void doc.loadingTask.destroy();
  });
  // 0 keeps it from being tried again and again.
  line = read.catch(() => void lengths.set(id, 0));
  await line;
  return lengths.get(id) || null;
}

// ---- Sound ---------------------------------------------------------------

/** Taking a longer file apart would need hundreds of megabytes. It plays without its waves. */
const LARGEST_MEASURED = 40 * 1024 * 1024;
/** Enough to see the waves, and it keeps long recordings small in memory. */
const SAMPLE_RATE = 8000;

/** How long a sound is and how loud over time. Null if it is too large or can't be read. */
export async function measure(sound: ArrayBuffer): Promise<{ seconds: number; peaks: number[] } | null> {
  if (sound.byteLength > LARGEST_MEASURED) return null;
  try {
    const decoded = await new OfflineAudioContext(1, 1, SAMPLE_RATE).decodeAudioData(sound.slice(0));
    return { seconds: decoded.duration, peaks: toPeaks(decoded.getChannelData(0)) };
  } catch {
    return null;
  }
}
