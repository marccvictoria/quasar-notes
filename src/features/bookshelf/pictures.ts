import petsUrl from './pets.png';
import { Sheet } from './pixels';
import thingsUrl from './things.png';

/** A picture with many small drawings on it. */
class Picture {
  private pixels: ImageData | null = null;
  constructor(private readonly url: string) {}
  async load() {
    const image = new Image();
    image.src = this.url;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const c = canvas.getContext('2d', { willReadFrequently: true });
    c?.drawImage(image, 0, 0);
    this.pixels = c?.getImageData(0, 0, canvas.width, canvas.height) ?? null;
  }
  cut(left: number, top: number, w: number, h: number): Sheet {
    const sheet = new Sheet(w, h);
    if (!this.pixels) return sheet;
    const { data, width } = this.pixels;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const at = ((top + y) * width + left + x) * 4;
        if (data[at + 3]) sheet.dot(x, y, `rgb(${data[at]} ${data[at + 1]} ${data[at + 2]})`);
      }
    return sheet;
  }
}
export const petPicture = new Picture(petsUrl);
export const thingPicture = new Picture(thingsUrl);

let loading: Promise<void> | undefined;
let ready = false;
export const picturesReady = () => ready;
/** Resolves once the pictures can be used. Without them the books still work, so it never fails. */
export const loadPictures = () => {
  loading ??= Promise.allSettled([petPicture.load(), thingPicture.load()]).then(() => {
    ready = true;
  });
  return loading;
};
