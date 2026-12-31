/** What a spine takes from its book's cover: a cloth color, a trim color and a strip of the picture. */
type RGB = [number, number, number];
export interface Look {
  url: string;
  cloth: { base: string; lit: string; shade: string; ink: string; trim: string };
  /** The colors of a strip of the picture, row by row. */
  strip: (w: number, h: number) => string[];
}

const each = (c: RGB, change: (v: number, i: number) => number): RGB => [
  change(c[0], 0),
  change(c[1], 1),
  change(c[2], 2),
];
const css = (c: RGB) =>
  `#${c
    .map(v =>
      Math.round(Math.max(0, Math.min(255, v)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
const mix = (a: RGB, b: RGB, t: number) => each(a, (v, i) => v + ((b[i] ?? 0) - v) * t);
const far = (a: RGB, b: RGB) => (a[0] - b[0]) ** 2 * 0.3 + (a[1] - b[1]) ** 2 * 0.59 + (a[2] - b[2]) ** 2 * 0.11;
const luminance = (color: RGB) => {
  const [r, g, b] = each(color, v => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: RGB, b: RGB) => {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
const vivid = (c: RGB, by: number) => {
  const grey = (c[0] + c[1] + c[2]) / 3;
  return each(c, v => Math.max(0, Math.min(240, grey + (v - grey) * by)));
};

function shrink(image: HTMLImageElement, from: [number, number, number, number], w: number, h: number): RGB[] {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const c = canvas.getContext('2d', { willReadFrequently: true });
  if (!c) return [];
  c.imageSmoothingQuality = 'high';
  c.drawImage(image, ...from, 0, 0, w, h);
  const { data } = c.getImageData(0, 0, w, h);
  return Array.from({ length: w * h }, (_, i) => [data[i * 4] ?? 0, data[i * 4 + 1] ?? 0, data[i * 4 + 2] ?? 0]);
}

const nearest = (color: RGB, all: RGB[]) => {
  let [best, least] = [0, Number.POSITIVE_INFINITY];
  for (const [i, other] of all.entries()) {
    const distance = far(color, other);
    if (distance < least) [best, least] = [i, distance];
  }
  return best;
};
/** The few colors that stand for all of them, and how common each is. */
function palette(cells: RGB[], count: number): { color: RGB; n: number }[] {
  let centers = cells.slice(0, 1);
  while (centers.length < count) {
    const distance = (c: RGB) => Math.min(...centers.map(m => far(c, m)));
    const next = cells.reduce((a, b) => (distance(b) > distance(a) ? b : a));
    centers.push(next);
  }
  let sizes: number[] = [];
  for (let round = 0; round < 8; round++) {
    const groups = centers.map((): RGB[] => []);
    for (const cell of cells) groups[nearest(cell, centers)]?.push(cell);
    sizes = groups.map(group => group.length);
    centers = centers.map((center, i) => {
      const group = groups[i] ?? [];
      return group.length
        ? each(center, (_, k) => group.reduce((sum, c) => sum + (c[k] ?? 0), 0) / group.length)
        : center;
    });
  }
  return centers.map((color, i) => ({ color, n: sizes[i] ?? 0 }));
}

const CREAM: RGB = [252, 239, 206];
const DARK: RGB = [43, 26, 26];

/** Reads a cover that is already on this computer. */
export async function lookOf(url: string): Promise<Look | null> {
  const image = new Image();
  image.src = url;
  await image.decode();
  const { naturalWidth: width, naturalHeight: height } = image;
  const cells = shrink(image, [0, 0, width, height], 32, 48);
  if (!cells.length) return null;
  const colors = palette(cells, 10);
  // The color people remember is a strong one, even when black or paper covers more of the page.
  const strength = ({ color, n }: { color: RGB; n: number }) => {
    const [high, low] = [Math.max(...color), Math.min(...color)];
    return n ** 0.75 * (0.04 + (high - low) / 255) * (high < 60 ? 0.4 : 1);
  };
  let base = colors.reduce((a, b) => (strength(b) > strength(a) ? b : a)).color;
  // Cloth is dyed: cleaner than the average of brush strokes. Greys stay grey.
  if (Math.max(...base) - Math.min(...base) > 22) base = vivid(base, 1.45);
  if (Math.max(...base) < 62) base = mix(base, [120, 110, 130], 0.3);
  const ink = contrast(base, CREAM) >= contrast(base, DARK) ? CREAM : DARK;
  // The cloth moves away from the lettering until the title reads well.
  for (let i = 0; i < 12 && contrast(base, ink) < 5; i++)
    base = mix(base, ink === CREAM ? [20, 14, 32] : [255, 246, 222], 0.08);
  const usual: RGB = ink === CREAM ? [224, 172, 84] : [124, 47, 51];
  const seen = colors.map(({ color }) => color).filter(color => contrast(color, base) > 1.8);
  const trim = seen.length ? seen.reduce((a, b) => (far(b, base) > far(a, base) ? b : a)) : usual;
  const all = colors.map(({ color }) => color);
  return {
    url,
    cloth: {
      base: css(base),
      lit: css(mix(base, [255, 230, 184], 0.22)),
      shade: css(mix(base, [26, 18, 50], 0.36)),
      ink: css(ink),
      trim: css(trim),
    },
    // A piece of the upper middle, where covers keep their picture.
    strip: (w, h) => {
      const sw = width * 0.62;
      const sh = Math.min(height * 0.6, (sw * h) / w);
      const from: [number, number, number, number] = [(width - sw) / 2, Math.max(0, height * 0.36 - sh / 2), sw, sh];
      return shrink(image, from, w, h).map(c => css(vivid(all[nearest(c, all)] ?? c, 1.2)));
    },
  };
}
