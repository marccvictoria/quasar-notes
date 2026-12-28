import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { accentInk, accents, contrast, families, onAccent, surfaces } from './theme';

test('text in any accent color can be read on every theme', () => {
  for (const { hex } of [...accents, { hex: '#ffff00' }, { hex: '#000080' }]) {
    expect(contrast(onAccent(hex), hex)).toBeGreaterThanOrEqual(4.5);
    for (const { id } of families) {
      expect(contrast(accentInk(hex, id, 'light'), '#ffffff')).toBeGreaterThanOrEqual(4.5);
      expect(contrast(accentInk(hex, id, 'dark'), '#1c1c1e')).toBeGreaterThanOrEqual(4.5);
    }
  }
});

test('the stylesheet uses the same backgrounds', () => {
  const css = readFileSync('src/styles/tokens.css', 'utf8');
  for (const { id } of families) {
    for (const theme of ['light', 'dark'] as const) {
      const selector = `[data-theme="${theme}"]${id === 'quasar' ? '' : `[data-family="${id}"]`} {`;
      const rule = css.slice(css.indexOf(selector)).split('}')[0];
      expect(rule).toContain(`--bg: ${surfaces[id][theme][1]};`);
    }
  }
});
