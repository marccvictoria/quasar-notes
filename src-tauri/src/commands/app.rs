//! Starting up, settings, and choosing a vault.

use std::path::{Path, PathBuf};

use quasar_core::preferences::Preferences;
use quasar_core::vault::file_name_for;
use quasar_core::{Error, History, Opened, Recoverable, Workspace};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

use super::{CommandError, CommandResult, blocking};
use crate::state::{AppState, Open};

/// What the interface needs before a vault is open.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct Start {
    version: &'static str,
    preferences: Preferences,
    /// Latest first. The first one opens by itself.
    recent: Vec<RecentVault>,
    /// Where new vaults go unless the user picks another place.
    default_folder: Option<String>,
    /// The user's home folder, to shorten paths on screen.
    home: Option<String>,
}

/// A vault that was opened before.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct RecentVault {
    path: String,
    name: String,
    /// False if the folder isn't there, for example on an unplugged drive.
    available: bool,
}

/// How to handle review history when opening a vault.
#[derive(Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(tag = "use", rename_all = "camelCase")]
pub enum HistoryChoice {
    Ask,
    Fresh,
    Restore { snapshot: String },
}

/// What came of opening a vault.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum OpenResult {
    Ready,
    HistoryFound { snapshots: Vec<SnapshotInfo> },
    HistoryDamaged { snapshots: Vec<SnapshotInfo> },
}

/// A backup of the review history.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct SnapshotInfo {
    name: String,
    #[cfg_attr(test, ts(type = "number"))]
    at: i64,
    #[cfg_attr(test, ts(type = "number"))]
    reviews: i64,
    /// True if it was made because a new version changed the format.
    before_update: bool,
}

/// Notes read so far while opening a vault.
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct Progress {
    read: usize,
    total: usize,
}

#[tauri::command]
pub async fn start<R: Runtime>(app: AppHandle<R>) -> CommandResult<Start> {
    blocking(app, |state| {
        // The page asks this when it loads, and no frame is left from before.
        state.running.forget();
        let mut inner = state.lock();
        if let Some(folder) = state.documents.clone() {
            inner.allowed.insert(folder);
        }
        let recent = inner.settings.recent.iter().filter_map(|path| {
            Some(RecentVault {
                path: path.to_str()?.to_owned(),
                name: path.file_name()?.to_str()?.to_owned(),
                available: path.is_dir(),
            })
        });
        Ok(Start {
            version: env!("CARGO_PKG_VERSION"),
            preferences: inner.settings.preferences.clone(),
            recent: recent.collect(),
            default_folder: state.documents.as_deref().and_then(text),
            home: state.home.as_deref().and_then(text),
        })
    })
    .await
}

fn text(path: &Path) -> Option<String> {
    path.to_str().map(str::to_owned)
}

#[tauri::command]
pub async fn save_preferences<R: Runtime>(
    app: AppHandle<R>,
    preferences: Preferences,
) -> CommandResult<()> {
    blocking(app, |state| {
        let mut inner = state.lock();
        inner.settings.set_preferences(preferences);
        Ok(inner.settings.save(&state.settings_file)?)
    })
    .await
}

/// Shows the system's folder picker. Returns nothing if the user cancels.
#[tauri::command]
pub async fn pick_folder<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
) -> CommandResult<Option<String>> {
    let dialog = app.dialog().file();
    let dialog = dialog.set_parent(&window).set_title("Choose a folder");
    blocking(app, move |state| {
        let Some(picked) = dialog.blocking_pick_folder() else {
            return Ok(None);
        };
        let path = picked
            .into_path()
            .map_err(|error| CommandError::new("not_found", error))?;
        let shown = text(&path)
            .ok_or_else(|| CommandError::new("invalid_path", "the path is not readable text"))?;
        state.lock().allowed.insert(path);
        Ok(Some(shown))
    })
    .await
}

/// Creates an empty folder for a new vault and returns its path.
#[tauri::command]
pub async fn create_vault<R: Runtime>(
    app: AppHandle<R>,
    parent: String,
    name: String,
) -> CommandResult<String> {
    blocking(app, move |state| {
        let mut inner = state.lock();
        let parent = PathBuf::from(parent);
        if !inner.allowed.contains(&parent) {
            return Err(not_allowed());
        }
        if file_name_for(&name) != name {
            return Err(Error::InvalidName(name).into());
        }
        let folder = parent.join(&name);
        std::fs::create_dir(&folder).map_err(|error| match error.kind() {
            std::io::ErrorKind::AlreadyExists => Error::AlreadyExists(name.clone()),
            _ => Error::Io {
                action: "create",
                path: folder.clone(),
                source: error,
            },
        })?;
        let shown = text(&folder)
            .ok_or_else(|| CommandError::new("invalid_path", "the path is not readable text"))?;
        inner.allowed.insert(folder);
        Ok(shown)
    })
    .await
}

/// The interface may only open folders the user picked or opened before, so a flaw in it
/// can't be used to read the rest of the disk.
fn not_allowed() -> CommandError {
    CommandError::new("not_allowed", "the user did not choose this folder")
}

/// Opens a web page in the user's browser. Notes can come from anywhere, so nothing but web
/// addresses gets through: other kinds can start programs.
#[tauri::command]
pub async fn open_link(url: String) -> CommandResult<()> {
    if !is_web_address(&url) {
        return Err(CommandError::new(
            "not_allowed",
            "only web pages can be opened",
        ));
    }
    tauri_plugin_opener::open_url(url, None::<&str>)
        .map_err(|error| CommandError::new("no_browser", error))
}

fn is_web_address(url: &str) -> bool {
    tauri::Url::parse(url).is_ok_and(|url| {
        matches!(url.scheme(), "http" | "https") && url.host_str().is_some_and(|h| !h.is_empty())
    })
}

/// What has to be done before the program ends.
pub async fn wrap_up<R: Runtime>(app: AppHandle<R>) -> CommandResult<()> {
    blocking(app, |state| {
        state.transfer.end();
        let inner = state.lock();
        if let Some(Err(error)) = inner.open.as_ref().map(|open| open.workspace.snapshot()) {
            tracing::warn!(%error, "could not back up the review history");
        }
        Ok(())
    })
    .await
}

/// Closes the window after the interface has saved what was open.
#[tauri::command]
pub async fn close_window<R: Runtime>(
    app: AppHandle<R>,
    window: tauri::WebviewWindow<R>,
) -> CommandResult<()> {
    wrap_up(app).await?;
    window
        .destroy()
        .map_err(|error| CommandError::new("internal", error))
}

/// The user chose to keep the window open, so the next request to close asks again.
#[tauri::command]
pub async fn keep_open<R: Runtime>(app: AppHandle<R>) -> CommandResult<()> {
    app.state::<AppState>().answer_close();
    Ok(())
}

#[tauri::command]
pub async fn open_vault<R: Runtime>(
    app: AppHandle<R>,
    path: String,
    history: HistoryChoice,
) -> CommandResult<OpenResult> {
    let handle = app.clone();
    blocking(app, move |state| {
        let mut inner = state.lock();
        let path = PathBuf::from(path);
        if !inner.allowed.contains(&path) && !inner.settings.recent.contains(&path) {
            return Err(not_allowed());
        }
        // Closed first: restoring replaces the database, which may belong to this very vault.
        inner.open = None;
        state.transfer.forget();
        let history = match history {
            HistoryChoice::Ask => History::Ask,
            HistoryChoice::Fresh => History::StartFresh,
            HistoryChoice::Restore { snapshot } => History::Restore(snapshot),
        };
        let mut reported = std::time::Instant::now();
        let opened =
            Workspace::open_with(&path, &state.data, &state.cache, &history, |read, total| {
                if reported.elapsed().as_millis() > 50 {
                    reported = std::time::Instant::now();
                    let _ = handle.emit("vault-progress", Progress { read, total });
                }
            })?;
        Ok(match opened {
            Opened::Ready(workspace) => {
                inner
                    .settings
                    .remember(dunce::simplified(workspace.vault().root()));
                if let Err(error) = inner.settings.save(&state.settings_file) {
                    tracing::warn!(%error, "could not remember this vault");
                }
                if let Err(error) = workspace.snapshot_if_due() {
                    tracing::warn!(%error, "could not back up the review history");
                }
                inner.open = Some(Open::new(*workspace, &handle));
                OpenResult::Ready
            }
            Opened::HistoryFound(found) => OpenResult::HistoryFound {
                snapshots: found.into_iter().map(SnapshotInfo::from).collect(),
            },
            Opened::HistoryDamaged(found) => OpenResult::HistoryDamaged {
                snapshots: found.into_iter().map(SnapshotInfo::from).collect(),
            },
        })
    })
    .await
}

/// Takes a vault off the list of recent ones. Nothing in its folder changes.
#[tauri::command]
pub async fn forget_vault<R: Runtime>(app: AppHandle<R>, path: String) -> CommandResult<()> {
    blocking(app, move |state| {
        let mut inner = state.lock();
        inner.settings.forget(Path::new(&path));
        Ok(inner.settings.save(&state.settings_file)?)
    })
    .await
}

impl From<Recoverable> for SnapshotInfo {
    fn from(found: Recoverable) -> Self {
        Self {
            name: found.snapshot.name,
            at: found.snapshot.at,
            before_update: found.snapshot.before_migration,
            reviews: found.reviews,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::is_web_address;

    #[test]
    fn only_web_pages_open() {
        assert!(is_web_address("https://example.com/a?b=c#d"));
        assert!(is_web_address("HTTP://example.com"));
        for url in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "ssh://host",
            "/etc/passwd",
            "-flag",
            "https://",
            "example.com",
            "",
        ] {
            assert!(!is_web_address(url), "{url}");
        }
    }
}
