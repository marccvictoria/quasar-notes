// This file ships inside the app as it is, without explanations.
//
// Adapted from `ipc-protocol.js` and `process-ipc-message-fn.js` in Tauri 2.13.1. Compare them
// again after updating Tauri.
// Copyright 2019-2024 Tauri Programme within The Commons Conservancy
// SPDX-License-Identifier: Apache-2.0
// SPDX-License-Identifier: MIT
(() => {
  if (window !== window.top) return;
  const key = __INVOKE_KEY__;

  let fromTauri = null;
  addEventListener('message', event => {
    const frame = document.getElementById('__tauri_isolation__');
    const own = frame instanceof HTMLIFrameElement && event.source && event.source === frame.contentWindow;
    fromTauri = own ? event.data : null;
  });

  const asText = message =>
    JSON.stringify(message, (_name, value) => {
      if (value instanceof Map) return Object.fromEntries(value.entries());
      if (value instanceof Uint8Array) return Array.from(value);
      if (value instanceof ArrayBuffer) return Array.from(new Uint8Array(value));
      if (typeof value === 'object' && value !== null && '__TAURI_TO_IPC_KEY__' in value)
        return value.__TAURI_TO_IPC_KEY__();
      return value;
    });

  const send = async ({ cmd, callback, error, payload, options }) => {
    const raw = payload instanceof ArrayBuffer || ArrayBuffer.isView(payload) || Array.isArray(payload);
    const headers = new Headers(options?.headers ?? {});
    headers.set('Content-Type', raw ? 'application/octet-stream' : 'application/json');
    headers.set('Tauri-Callback', callback);
    headers.set('Tauri-Error', error);
    headers.set('Tauri-Invoke-Key', key);
    const internals = window.__TAURI_INTERNALS__;
    try {
      const response = await fetch(internals.convertFileSrc(cmd, 'ipc'), {
        method: 'POST',
        body: raw ? payload : asText(payload),
        headers,
      });
      const type = (response.headers.get('content-type') ?? '').split(',')[0];
      const answer =
        type === 'application/json'
          ? await response.json()
          : type === 'text/plain'
            ? await response.text()
            : await response.arrayBuffer();
      internals.runCallback(response.headers.get('Tauri-Response') === 'ok' ? callback : error, answer);
    } catch (reason) {
      internals.runCallback(error, String(reason));
    }
  };
  Object.defineProperty(window.__TAURI_INTERNALS__, 'postMessage', {
    value: message => {
      if (!message || message !== fromTauri) return;
      fromTauri = null;
      void send(message);
    },
  });
})();
