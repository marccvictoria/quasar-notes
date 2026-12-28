import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { Avatar } from './Avatar';
import { characters, windowViews } from './characters';
import { times } from './daylight';

test('blinks and looks at the pointer, anywhere on its button', () => {
  vi.useFakeTimers();
  vi.spyOn(Math, 'random').mockReturnValue(0.9);
  const { container } = render(
    <button type="button">
      <Avatar light="clock" id="glasses" size={84} />
      Change
    </button>,
  );
  const avatar = container.querySelector<HTMLElement>('.avatar');
  const button = screen.getByRole('button', { name: 'Change' });
  fireEvent.pointerEnter(button);
  expect(avatar).toHaveAttribute('data-blink');
  expect(avatar).toHaveAttribute('data-awake');
  act(() => void vi.advanceTimersByTime(200));
  expect(avatar).not.toHaveAttribute('data-blink');
  fireEvent.click(button);
  expect(avatar).toHaveAttribute('data-nod');
  fireEvent.animationEnd(avatar?.querySelector('.lean') as Element);
  expect(avatar).not.toHaveAttribute('data-nod');
  fireEvent.pointerLeave(button);
  expect(avatar).not.toHaveAttribute('data-awake');
  vi.useRealTimers();
});

test('an avatar from an older version becomes the first one', () => {
  const { container } = render(<Avatar light="clock" id="astronaut" size={30} />);
  expect(container.querySelector('[data-who="glasses"]')).toBeInTheDocument();
});

test.each([
  ['kit', 'glasses'],
  ['ren', 'glasses'],
  ['navy', 'glasses'],
  ['tweed', 'glasses'],
  ['odile', 'scarf'],
  ['purple', 'scarf'],
  ['juno', 'scarf'],
  ['marta', 'scarf'],
  ['mustard', 'scarf'],
])('whoever picked “%s” before gets “%s”', (before, now) => {
  const { container } = render(<Avatar light="clock" id={before} size={30} />);
  expect(container.querySelector(`[data-who="${now}"]`)).toBeInTheDocument();
});

test('a photo replaces the painting', () => {
  const { container } = render(<Avatar light="clock" id="glasses" photo="data:image/jpeg;base64,AA==" size={30} />);
  expect(container.querySelector('img.avatar')).toBeInTheDocument();
  expect(container.querySelector('.painted')).toBeNull();
});

test.each(characters.flatMap(({ looks, layers }) => times.map(time => ({ looks, time, layers: layers[time] }))))(
  '“$looks” has every layer for the $time, with the eyes behind the face',
  ({ layers }) => {
    expect(layers.map(layer => layer.part)).toEqual(['back', 'body', 'whites', 'gaze', 'head', 'shut', 'wiggle']);
    expect(layers.every(layer => layer.src)).toBe(true);
  },
);

test('the room and the person are painted for the chosen time of day', () => {
  const { container } = render(<Avatar id="scarf" light="day" size={92} />);
  expect(times.every(time => windowViews[time])).toBe(true);
  expect([...container.querySelectorAll<HTMLElement>('.view img')].map(img => img.dataset.time)).toEqual(['day']);
  expect(container.querySelectorAll('.person')).toHaveLength(1);
});
