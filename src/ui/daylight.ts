import { useSyncExternalStore } from 'react';
import type { Preferences } from '../ipc';

export type AvatarLight = Preferences['avatarLight'];

/** The room and the people in it are painted once for each of these. Each one covers those before it. */
export const times = ['morning', 'day', 'evening', 'night'] as const;
export type Time = (typeof times)[number];

/** How visible each painting is, in the order of `times`. */
type Mix = [number, number, number, number];

const morning: Mix = [1, 0, 0, 0];
const day: Mix = [1, 1, 0, 0];
const evening: Mix = [1, 1, 1, 0];
const night: Mix = [1, 1, 1, 1];
/** The night again, with only the morning behind it, so that dawn doesn't pass through the evening. */
const beforeDawn: Mix = [1, 0, 0, 1];

/** From one hour to the next, the light goes over into the next one. */
const hours: [number, Mix][] = [
  [0, beforeDawn],
  [5.5, beforeDawn],
  [7, morning],
  [9.5, morning],
  [11, day],
  [16, day],
  [17.5, evening],
  [19, evening],
  [20.5, night],
  [24, night],
];

interface Layer {
  time: Time;
  opacity: number;
}

/** What has to be drawn, from the back to the front: one time, or two while one goes over into the other. */
function visible(mix: Mix): Layer[] {
  const layers = times.map((time, i) => ({ time, opacity: mix[i] ?? 0 }));
  return layers.slice(mix.lastIndexOf(1)).filter(({ opacity }) => opacity > 0);
}

/** The light at an hour of the day, from 0 to 24. */
export function lightAt(hour: number): Layer[] {
  const next = hours.findIndex(([start]) => start > hour);
  const from = hours[next - 1];
  const to = hours[next];
  if (!from || !to) return visible(night);
  const part = (hour - from[0]) / (to[0] - from[0]);
  const between = (i: 0 | 1 | 2 | 3) => from[1][i] + (to[1][i] - from[1][i]) * part;
  return visible([between(0), between(1), between(2), between(3)]);
}

const minute = () => {
  const now = new Date();
  return now.getHours() * 60 + now.getMinutes();
};
/** One timer for all avatars. */
const listeners = new Set<() => void>();
let timer = 0;
const tell = () => {
  for (const listener of listeners) listener();
};
function subscribe(listener: () => void) {
  if (!listeners.size) {
    timer = window.setInterval(tell, 60_000);
    // Timers sleep with the computer.
    document.addEventListener('visibilitychange', tell);
    addEventListener('focus', tell);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    clearInterval(timer);
    document.removeEventListener('visibilitychange', tell);
    removeEventListener('focus', tell);
  };
}

/** Whether it is fully night outside at an hour of the day, from 0 to 24. */
export const isNight = (hour: number) => {
  const light = lightAt(hour);
  return light.at(-1)?.time === 'night' && light.at(-1)?.opacity === 1;
};
/** Whether it is night by the clock of this computer. */
export const useNight = () => useSyncExternalStore(subscribe, () => isNight(minute() / 60));

/** The light the user chose, or the one for the time on this computer. */
export function useLight(choice: AvatarLight): Layer[] {
  const now = useSyncExternalStore(subscribe, minute);
  return choice === 'clock' ? lightAt(now / 60) : [{ time: choice, opacity: 1 }];
}
