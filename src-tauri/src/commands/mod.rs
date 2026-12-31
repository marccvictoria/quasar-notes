//! Commands the interface can call. Each one needs a permission in `capabilities/main.json`
//! and an entry in `build.rs`.
//!
//! They only pass requests on to `quasar-core`. Work runs off the main thread, because a
//! slow disk must not freeze the window.

pub mod app;
pub mod attachments;
pub mod blocks;
pub mod bookshelf;
pub mod dashboard;
#[cfg(feature = "e2e")]
pub mod e2e;
pub mod library;
pub mod review;
pub mod transfer;
pub mod updates;
pub mod vault;

use quasar_core::{Error, Workspace};
use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime};

use crate::state::AppState;

/// Why a command failed. The interface chooses its wording by `code`.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct CommandError {
    code: &'static str,
    /// For the log and for errors the interface has no wording for.
    message: String,
    /// Set if the disk has too little room.
    room: Option<Room>,
}

/// Room on a disk, in bytes.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct Room {
    #[cfg_attr(test, ts(type = "number"))]
    needed: u64,
    #[cfg_attr(test, ts(type = "number"))]
    free: u64,
}

impl CommandError {
    pub fn new(code: &'static str, message: impl ToString) -> Self {
        Self {
            code,
            message: message.to_string(),
            room: None,
        }
    }

    pub fn is(&self, code: &str) -> bool {
        self.code == code
    }
}

impl From<Error> for CommandError {
    fn from(error: Error) -> Self {
        // Messages name files but never contain note text.
        tracing::warn!(%error, code = error.code(), "a command failed");
        let code = match &error {
            Error::Io { source, .. } => match source.kind() {
                std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::ReadOnlyFilesystem => {
                    "no_permission"
                }
                std::io::ErrorKind::StorageFull => "disk_full",
                std::io::ErrorKind::NotFound => "not_found",
                _ => "io",
            },
            error => error.code(),
        };
        let room = match &error {
            Error::NoRoom { needed, free } => Some(Room {
                needed: *needed,
                free: *free,
            }),
            _ => None,
        };
        Self {
            room,
            ..Self::new(code, error)
        }
    }
}

pub type CommandResult<T> = Result<T, CommandError>;

/// Runs blocking work on another thread.
pub async fn blocking<R: Runtime, T: Send + 'static>(
    app: AppHandle<R>,
    work: impl FnOnce(&AppState) -> CommandResult<T> + Send + 'static,
) -> CommandResult<T> {
    tauri::async_runtime::spawn_blocking(move || work(&app.state::<AppState>()))
        .await
        .map_err(|error| CommandError::new("internal", error))?
}

/// Runs work on the open vault.
pub async fn with_vault<R: Runtime, T: Send + 'static>(
    app: AppHandle<R>,
    work: impl FnOnce(&mut Workspace) -> quasar_core::Result<T> + Send + 'static,
) -> CommandResult<T> {
    blocking(app, move |state| {
        let mut inner = state.lock();
        let open = inner.open.as_mut();
        let open = open.ok_or_else(|| CommandError::new("no_vault", "no vault is open"))?;
        Ok(work(&mut open.workspace)?)
    })
    .await
}
