import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { isNight, lightAt, times, useLight } from './daylight';

afterEach(() => void vi.useRealTimers());

test.each([
  [0, 'night'],
  [3, 'night'],
  [8, 'morning'],
  [13, 'day'],
  [18, 'evening'],
  [22, 'night'],
  [23.99, 'night'],
])('at %s only the %s is drawn', (hour, time) => {
  expect(lightAt(hour)).toEqual([{ time, opacity: 1 }]);
});

test.each([
  [6.25, ['morning', 'night']],
  [10.25, ['morning', 'day']],
  [16.75, ['day', 'evening']],
  [19.75, ['evening', 'night']],
])('at %s one goes over into the other', (hour, both) => {
  const light = lightAt(hour);
  expect(light.map(({ time }) => time)).toEqual(both);
  expect(light.map(({ opacity }) => opacity)).toEqual([1, 0.5]);
});

/** How much of each time is seen, whatever lies above it. */
function share(hour: number) {
  const seen = new Map(times.map(time => [time, 0]));
  let left = 1;
  for (const { time, opacity } of lightAt(hour).reverse()) {
    seen.set(time, left * opacity);
    left *= 1 - opacity;
  }
  return [...seen.values()];
}

test('the light never jumps, not even at midnight', () => {
  for (let minute = 0; minute < 24 * 60; minute++) {
    const before = share(minute / 60);
    const after = share(((minute + 1) % (24 * 60)) / 60);
    before.forEach((part, i) => {
      expect(Math.abs(part - (after[i] ?? 0))).toBeLessThan(0.02);
    });
  }
});

test('follows the clock, unless a time was chosen', () => {
  vi.useFakeTimers({ now: new Date(2026, 0, 5, 16, 0) });
  const clock = renderHook(() => useLight('clock'));
  const chosen = renderHook(() => useLight('morning'));
  expect(clock.result.current).toEqual(lightAt(16));
  act(() => void vi.advanceTimersByTime(3 * 60 * 60_000));
  expect(clock.result.current).toEqual(lightAt(19));
  expect(chosen.result.current).toEqual(lightAt(8));
});

test('night is from half past eight to half past five', () => {
  expect([20.4, 20.5, 23.9, 0, 5.4, 6, 12].map(isNight)).toEqual([false, true, true, true, true, false, false]);
});
