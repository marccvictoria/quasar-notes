// Every call to native code passes through here and is encrypted with a key made at launch.
// A frame that forges a call without the key is refused. Keep this file free of dependencies.
window.__TAURI_ISOLATION_HOOK__ = payload => payload;
