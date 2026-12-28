import { fireEvent, renderHook } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { useScrolledAway } from './useScrolledAway';

test('tells scrolling from a nudge by the web view', () => {
  const current = document.createElement('div');
  current.scrollTop = 100;
  const pages = { current };
  const away = vi.fn();
  const scrollTo = (top: number) => {
    current.scrollTop = top;
    fireEvent.scroll(current);
  };
  const { rerender } = renderHook(({ open }) => useScrolledAway(pages, open, away), { initialProps: { open: false } });
  scrollTo(200);
  expect(away).not.toHaveBeenCalled();

  rerender({ open: true });
  scrollTo(199);
  scrollTo(201);
  expect(away).not.toHaveBeenCalled();
  // Slow scrolling adds up.
  scrollTo(203);
  scrollTo(206);
  expect(away).toHaveBeenCalledTimes(1);
});
