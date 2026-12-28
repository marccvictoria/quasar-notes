import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { expect, test } from 'vitest';
import { Shortcuts } from './Shortcuts';

let saved: Record<string, string | null> = {};
function Screen() {
  const [changes, setChanges] = useState({});
  saved = changes;
  return <Shortcuts changes={changes} onChange={setChanges} />;
}
const record = (name: string) => fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${name}:`) }));
const press = (key: string, more = {}) => fireEvent.keyDown(document.activeElement ?? document.body, { key, ...more });
const ctrlKey = true;

test('pressing keys changes a shortcut, and it can be reset', () => {
  render(<Screen />);
  // On the key itself, which leaves the page with the click.
  fireEvent.click(screen.getByText('K'));
  press('Control', { ctrlKey });
  press('p', { ctrlKey });
  expect(saved).toEqual({ search: 'Ctrl+P' });
  fireEvent.click(screen.getByRole('button', { name: 'Reset Search' }));
  expect(saved).toEqual({});
});

test('keys in use move only when asked, with undo', () => {
  render(<Screen />);
  record('Split view');
  press('t', { ctrlKey });
  expect(saved).toEqual({});
  fireEvent.click(screen.getByRole('button', { name: 'Use it here instead' }));
  expect(saved).toEqual({ split: 'Ctrl+T', newTab: null });
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  expect(saved).toEqual({});
});

test('its own keys are no clash, taken keys are refused, and Escape keeps the old ones', () => {
  render(<Screen />);
  record('Search');
  press('b', { ctrlKey });
  expect(screen.getByText(/makes text bold/)).toBeVisible();
  press('Escape');
  expect(screen.getByRole('button', { name: 'Search: Ctrl K. Change' })).toBeVisible();
  record('Search');
  press('k', { ctrlKey });
  expect(screen.queryByText(/is the shortcut for/)).toBeNull();
  expect(saved).toEqual({});
  record('Search');
  press('Backspace');
  expect(saved).toEqual({ search: null });
});
