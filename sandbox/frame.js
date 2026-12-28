// Runs first inside every block's frame. The block can change anything in here, so nothing
// in this file protects Quasar. The app checks every message it gets.
(() => {
  const { saved } = document.currentScript.dataset;
  const send = (type, rest) => parent.postMessage({ quasar: true, type, ...rest }, '*');

  // ---- Errors and console ----
  const text = value => {
    if (typeof value === 'string') return value;
    if (value instanceof Error) return `${value.name}: ${value.message}`;
    try {
      return JSON.stringify(value) ?? String(value);
    } catch {
      return String(value);
    }
  };
  // build.ts puts each script into an address that starts like this and has no colon after it.
  const lineIn = error => Number(/data:text\/javascript[^:\s]*:(\d+)/.exec(error?.stack ?? '')?.[1] ?? 0);
  const hidden =
    'Something failed, but the web view doesn’t say what. It was in a library or in an attribute such as onclick.';
  const report = (message, line) =>
    send('error', { message: message === 'Script error.' ? hidden : message, line: line > 0 ? line : null });
  addEventListener('error', e => {
    if (e.error || e.message)
      report(e.error ? text(e.error) : e.message, e.filename.startsWith('data:') ? e.lineno : lineIn(e.error));
  });
  addEventListener('unhandledrejection', e => report(text(e.reason), lineIn(e.reason)));
  for (const level of ['log', 'info', 'warn', 'error'])
    console[level] = (...args) => send('log', { level, text: args.map(text).join(' ').slice(0, 2000) });

  // ---- Loops that never end ----
  // The app puts a call to this in every loop. The clock starts again with each new task.
  let began = 0;
  let counting = false;
  let calls = 0;
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => {
    counting = false;
  };
  globalThis.__tick = () => {
    if (!counting) {
      counting = true;
      calls = 0;
      began = performance.now();
      port2.postMessage(0);
    } else if ((++calls & 127) === 0 && performance.now() - began > 2000) {
      const error = new Error('Stopped after 2 seconds. Check for a loop that never ends.');
      // WebKit would hide this one, because it starts in this file.
      report(text(error), lineIn(error));
      throw error;
    }
  };

  // ---- What a block can ask Quasar for ----
  globalThis.quasar = Object.freeze({
    saved: saved ? JSON.parse(saved) : null,
    save: data => send('save', { data: JSON.stringify(data) }),
  });

  // ---- Fitting into the note ----
  const measure = () => send('height', { height: Math.ceil(document.documentElement.getBoundingClientRect().height) });
  addEventListener('DOMContentLoaded', () => {
    new ResizeObserver(measure).observe(document.documentElement);
    measure();
  });
  addEventListener('keydown', e => {
    if (e.defaultPrevented) return;
    if (e.key === 'Escape') send('leave');
    // Quasar's own shortcuts would otherwise stop working once the user clicked in here.
    // Letters alone stay here, because they may be text.
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl || e.altKey || /^F\d+$/.test(e.key))
      send('key', { key: e.key, code: e.code, ctrl, alt: e.altKey, shift: e.shiftKey });
  });
  addEventListener('pointerdown', () => send('focus'), { passive: true, capture: true });
  // The note can't see the pointer while it is in here.
  let told = 0;
  addEventListener(
    'pointermove',
    e => {
      if (e.timeStamp - told < 150) return;
      told = e.timeStamp;
      send('hover', { on: true });
    },
    { passive: true, capture: true },
  );
  document.documentElement.addEventListener('pointerleave', () => {
    told = 0;
    send('hover', { on: false });
  });
  addEventListener('message', e => {
    if (e.source !== parent || typeof e.data?.theme !== 'string') return;
    document.getElementById('quasar-theme').textContent = e.data.theme;
    dispatchEvent(new Event('themechange'));
  });
})();
