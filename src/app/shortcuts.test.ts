import { describe, expect, test } from 'vitest';
import { actionFor, changesIn, defaults, keysFrom, pressed, refusal } from './shortcuts';

const press = (key: string, more: Partial<KeyboardEvent> = {}) =>
  pressed({ key, code: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...more });

describe('shortcuts', () => {
  test('are written the same way however the keys arrive', () => {
    expect(press('k', { ctrlKey: true })).toBe('Ctrl+K');
    expect(press('|', { ctrlKey: true, shiftKey: true })).toBe('Ctrl+Shift+\\');
    // A key of its own on other keyboards.
    expect(press('<', { ctrlKey: true })).toBe('Ctrl+<');
    expect(press('&', { ctrlKey: true, shiftKey: true, code: 'Digit7' })).toBe('Ctrl+Shift+7');
    // What WebKit on Linux says.
    expect(press('Unidentified', { ctrlKey: true, shiftKey: true, code: 'Tab' })).toBe('Ctrl+Shift+Tab');
    expect(press('+', { ctrlKey: true })).toBe('Ctrl+Plus');
    expect(press('ArrowLeft', { altKey: true })).toBe('Alt+Left');
  });

  test('never take keys that are needed', () => {
    for (const keys of Object.values(defaults)) expect(refusal(keys)).toBeNull();
    for (const keys of ['Ctrl+P', 'Alt+Left', 'F5', 'G', 'Ctrl+Alt+R', 'Ctrl+Tab', 'Ctrl+Plus'])
      expect(refusal(keys)).toBeNull();
    for (const keys of [
      'Ctrl+C',
      'Ctrl+3',
      'Enter',
      'Ctrl+Enter',
      'Ctrl+Left',
      'Alt+Up',
      'M',
      'F2',
      '3',
      'Space',
      '-',
      'Tab',
    ])
      expect(refusal(keys), keys).not.toBeNull();
  });

  test('keep the user’s changes and only those', () => {
    const keys = keysFrom({ search: 'Ctrl+P', back: null });
    expect(actionFor(keys, 'Ctrl+P')).toBe('search');
    expect(actionFor(keys, 'Ctrl+K')).toBeUndefined();
    expect(keys.back).toBeNull();
    expect(changesIn(keys)).toEqual({ search: 'Ctrl+P', back: null });
    expect(changesIn(keysFrom({}))).toEqual({});
  });

  test('survive a file that makes no sense', () => {
    const keys = keysFrom({ search: 'Ctrl+C', review: 'Ctrl+T', split: 'Ctrl+T', toString: 'Ctrl+G', later: 'Ctrl+H' });
    expect(keys.search).toBe('Ctrl+K');
    // No keys do two things: the first change wins, and the usual owner goes without.
    expect(keys).toMatchObject({ review: 'Ctrl+T', split: defaults.split, newTab: null });
    expect(Object.keys(keys)).toEqual(Object.keys(defaults));
  });
});
