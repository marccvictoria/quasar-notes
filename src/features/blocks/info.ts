/** What stands behind the language in a block's fence, such as `title="Waves" height="300"`. */

export type Kind = 'html' | 'js';
type Key = 'title' | 'height' | 'id';

const pattern = (key: Key) => new RegExp(`(^|\\s)${key}="([^"]*)"`);

export const LOWEST = 80;
export const HIGHEST = 1600;
/** Content can be lower than a height the user sets, such as a single button, or much higher. */
export const fitting = (height: number) => Math.min(4000, Math.max(24, height));
export const within = (height: number) => Math.round(Math.min(HIGHEST, Math.max(LOWEST, height)));

export function readInfo(info: string) {
  const read = (key: Key) => pattern(key).exec(info)?.[2];
  const height = read('height') ?? '';
  return {
    title: read('title') ?? '',
    /** Null fits the content. */
    height: /^\d+$/.test(height) ? within(Number(height)) : null,
    /** Names what the block saved. Missing until it saves something. */
    id: read('id') || null,
  };
}

/** Changes one value and leaves the rest as it is. Null removes it. */
export function withInfo(info: string, key: Key, value: string | null): string {
  if (value === null) return info.replace(pattern(key), '').trim();
  // These characters would end the value or the fence.
  const text = `${key}="${value.replace(/["`\r\n]/g, '')}"`;
  return pattern(key).test(info) ? info.replace(pattern(key), (_, space) => space + text) : `${info} ${text}`.trim();
}

/** What a block is known by on this computer. The same text means something else in the other kind. */
export const identity = (kind: Kind, code: string) => `${kind}\n${code}`;
