import type { LocalTime } from '../ipc/generated/LocalTime';

/** Rust leaves time zones to the webview, which follows the system's. */
export function localTime(date = new Date()): LocalTime {
  const [year, month, day] = [date.getFullYear(), date.getMonth(), date.getDate()];
  const two = (n: number) => String(n).padStart(2, '0');
  return {
    now: date.getTime(),
    day: `${String(year).padStart(4, '0')}-${two(month + 1)}-${two(day)}`,
    dayEnds: new Date(year, month, day + 1).getTime(),
  };
}
