/**
 * Keeps messages from interactive blocks away from Tauri.
 *
 * Only its isolation frame may talk to it. This has to be loaded before any block can exist, so
 * keep it the first import in `main.tsx`. On Windows, `src-tauri/src/windows-calls.js` does this.
 */

/** The ID Tauri gives its frame. */
const TAURI = '__tauri_isolation__';

type Listener = (data: unknown) => void;
const frames = new Map<MessageEventSource, Listener>();

addEventListener(
  'message',
  event => {
    const tauri = document.getElementById(TAURI);
    if (event.source && tauri instanceof HTMLIFrameElement && event.source === tauri.contentWindow) return;
    event.stopImmediatePropagation();
    const listener = event.source && frames.get(event.source);
    listener?.(event.data);
  },
  { capture: true },
);

/** Calls back with every message from one frame. Returns a function that stops it. */
export function listenToFrame(frame: Window, listener: Listener) {
  frames.set(frame, listener);
  return () => {
    if (frames.get(frame) === listener) frames.delete(frame);
  };
}
