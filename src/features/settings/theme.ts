import type { Preferences } from '../../ipc';

export type Theme = 'light' | 'dark';
type Family = Preferences['family'];

export const families: { id: Family; name: string }[] = [
  { id: 'quasar', name: 'Quasar' },
  { id: 'ember', name: 'Ember' },
  { id: 'nebula', name: 'Nebula' },
];

export const accents = [
  { name: 'Amber', hex: '#f59a23' },
  { name: 'Coral', hex: '#f2644b' },
  { name: 'Rose', hex: '#e8559a' },
  { name: 'Violet', hex: '#8f6bf0' },
  { name: 'Blue', hex: '#3f8cf5' },
  { name: 'Teal', hex: '#1fa9a3' },
  { name: 'Green', hex: '#46a758' },
  { name: 'Graphite', hex: '#85858d' },
];

/** Surfaces text sits on, hardest case first. Keep in step with styles/tokens.css. */
export const surfaces: Record<Family, Record<'light' | 'dark', string[]>> = {
  quasar: { light: ['#d8d8da', '#ffffff'], dark: ['#444447', '#1c1c1e'] },
  ember: { light: ['#dad2c9', '#fdfaf6'], dark: ['#453e39', '#1c1713'] },
  nebula: { light: ['#d4d4df', '#fafaff'], dark: ['#3b3d59', '#14152a'] },
};

type RGB = [number, number, number];
const rgb = (hex: string): RGB => {
  const part = (at: number) => Number.parseInt(hex.slice(at, at + 2), 16);
  return [part(1), part(3), part(5)];
};
const hex = (color: RGB) => `#${color.map(value => Math.round(value).toString(16).padStart(2, '0')).join('')}`;
const mix = ([r, g, b]: RGB, [toR, toG, toB]: RGB, t: number): RGB => [
  r + (toR - r) * t,
  g + (toG - g) * t,
  b + (toB - b) * t,
];
/** Relative luminance and contrast as WCAG defines them. */
const luminance = ([r, g, b]: RGB) => {
  const linear = (value: number) => {
    const s = value / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
};
export const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(rgb(a)), luminance(rgb(b))];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

/** Shift the accent toward black or white until it reads as text on every surface. */
export function accentInk(accent: string, family: Family, theme: 'light' | 'dark') {
  const end: RGB = theme === 'light' ? [0, 0, 0] : [255, 255, 255];
  for (let t = 0; t <= 1; t += 0.04) {
    const c = hex(mix(rgb(accent), end, t));
    if (surfaces[family][theme].every(s => contrast(c, s) >= 4.5)) return c;
  }
  return hex(end);
}
export const onAccent = (accent: string) =>
  contrast(accent, '#000000') >= contrast(accent, '#ffffff') ? '#000000' : '#ffffff';
