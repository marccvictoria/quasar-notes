//! What the tests in the real window need from native code.
//!
//! The tripwire is for the isolation tests. An escaped call may not be able to read its reply,
//! so the tests look for this side effect instead.

use std::sync::atomic::{AtomicU32, Ordering};

static TRIPS: AtomicU32 = AtomicU32::new(0);

/// Records that a call reached native code.
#[tauri::command]
pub fn e2e_trip() {
    TRIPS.fetch_add(1, Ordering::SeqCst);
}

/// Returns how many calls reached native code.
#[tauri::command]
pub fn e2e_trips() -> u32 {
    TRIPS.load(Ordering::SeqCst)
}

/// Closes the window the way its close button does.
///
/// # Errors
/// If the window is gone already.
#[tauri::command]
pub fn e2e_close(window: tauri::WebviewWindow) -> tauri::Result<()> {
    window.close()
}
