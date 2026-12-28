//! Importing, exporting and going back to a backup of the review history.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Instant;

use quasar_core::export::ExportSize;
use quasar_core::import::{Found, Left, Source, look};
use quasar_core::library::Kind;
use quasar_core::vault::file_name_for;
use quasar_core::{Clash, Error, Workspace};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Runtime, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

use super::app::SnapshotInfo;
use super::library::{no_vault, open_root, pick};
use super::{CommandError, CommandResult, blocking, with_vault};
use crate::state::AppState;

const PROGRESS: &str = "transfer-progress";
/// More names than anyone reads. The rest are only counted.
const MOST_NAMES: usize = 200;

/// What an import or export needs between commands. The interface never handles paths of
/// files outside the vault.
#[derive(Debug, Default)]
pub struct Transfer {
    stop: AtomicBool,
    /// Held while files are read or written.
    busy: Mutex<()>,
    /// What the user picked, with the vault it is for.
    found: Mutex<Option<(PathBuf, Arc<Found>)>>,
    exported: Mutex<Option<PathBuf>>,
}

fn lock<T>(value: &Mutex<T>) -> MutexGuard<'_, T> {
    value.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Transfer {
    /// Drops what was picked, and with it everything that was unpacked.
    pub fn forget(&self) {
        *lock(&self.found) = None;
    }

    /// Ends whatever is running and waits for it, so that closing leaves no unfinished files.
    pub fn end(&self) {
        self.stop.store(true, Ordering::Relaxed);
        drop(lock(&self.busy));
        self.forget();
    }

    fn begin(&self) -> MutexGuard<'_, ()> {
        let busy = lock(&self.busy);
        self.stop.store(false, Ordering::Relaxed);
        busy
    }

    fn picked(&self) -> CommandResult<(PathBuf, Arc<Found>)> {
        let found = lock(&self.found).clone();
        found.ok_or_else(|| CommandError::new("not_found", "nothing was picked"))
    }
}

/// Files done so far, or bytes for an export.
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct TransferProgress {
    #[cfg_attr(test, ts(type = "number"))]
    done: u64,
    #[cfg_attr(test, ts(type = "number"))]
    total: u64,
}

/// Tells the interface how far it is, but not more often than it can show.
fn reporter<R: Runtime>(app: AppHandle<R>) -> impl FnMut(u64, u64) {
    let mut last: Option<Instant> = None;
    move |done, total| {
        if last.is_none_or(|last| last.elapsed().as_millis() > 50) {
            last = Some(Instant::now());
            let _ = app.emit(PROGRESS, TransferProgress { done, total });
        }
    }
}

/// What the user wants to import from.
#[derive(Clone, Copy, Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub enum ImportFrom {
    Folder,
    Files,
}

/// What there is to import.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct ImportView {
    name: String,
    from: String,
    /// True for single files, which need no folder of their own.
    loose: bool,
    notes: usize,
    folders: usize,
    cards: usize,
    with_blocks: usize,
    pdfs: usize,
    recordings: usize,
    images: usize,
    /// The first files that stay behind.
    left: Vec<Left>,
    left_count: usize,
}

impl From<&Found> for ImportView {
    fn from(found: &Found) -> Self {
        Self {
            name: found.name().to_owned(),
            from: found.from().display().to_string(),
            loose: found.is_loose(),
            notes: found.notes(),
            folders: found.folders(),
            cards: found.cards(),
            with_blocks: found.with_blocks(),
            pdfs: found.files(Kind::Pdf),
            recordings: found.files(Kind::Recording),
            images: found.files(Kind::Image),
            left: found.left().iter().take(MOST_NAMES).cloned().collect(),
            left_count: found.left().len(),
        }
    }
}

/// Lets the user pick what to import and looks through it. Returns nothing if they change
/// their mind. Nothing is imported yet.
#[tauri::command]
pub async fn choose_import<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    from: ImportFrom,
) -> CommandResult<Option<ImportView>> {
    let dialog = app.dialog().file().set_parent(&window);
    blocking(app.clone(), move |state| {
        let source = match from {
            ImportFrom::Folder => {
                let dialog = dialog.set_title("Choose a folder to import");
                let picked = pick(|| dialog.blocking_pick_folder().map(|folder| vec![folder]));
                picked
                    .into_iter()
                    .find(|path| path.is_dir())
                    .map(Source::Folder)
            }
            ImportFrom::Files => {
                let dialog = dialog
                    .set_title("Choose notes or a zip to import")
                    .add_filter("Notes, zips and files", FILES);
                let mut picked = pick(|| dialog.blocking_pick_files());
                picked.retain(|path| !path.is_dir());
                (!picked.is_empty()).then_some(Source::Files(picked))
            }
        };
        let Some(source) = source else {
            return Ok(None);
        };
        // The picker has closed, and looking can take a moment.
        let _ = app.emit(PROGRESS, TransferProgress { done: 0, total: 0 });
        let transfer = &state.transfer;
        let _busy = transfer.begin();
        transfer.forget();
        let root = open_root(state)?;
        let found = look(&root, &source, &transfer.stop)?;
        let view = ImportView::from(&found);
        *lock(&transfer.found) = Some((root, Arc::new(found)));
        Ok(Some(view))
    })
    .await
}

const FILES: &[&str] = &[
    "md", "zip", "pdf", "png", "jpg", "jpeg", "gif", "webp", "mp3", "m4a", "ogg", "oga", "opus",
    "wav", "flac", "webm",
];

/// Runs work on the vault an import was picked for.
fn on_vault<T>(
    state: &AppState,
    root: &Path,
    work: impl FnOnce(&mut Workspace) -> quasar_core::Result<T>,
) -> CommandResult<T> {
    let mut inner = state.lock();
    let open = inner
        .open
        .as_mut()
        .filter(|open| open.workspace.vault().root() == root)
        .ok_or_else(no_vault)?;
    Ok(work(&mut open.workspace)?)
}

/// Paths that are taken by something different in a folder of the vault. `""` is its top.
#[tauri::command]
pub async fn import_clashes<R: Runtime>(
    app: AppHandle<R>,
    folder: String,
) -> CommandResult<Vec<String>> {
    blocking(app, move |state| {
        let (root, found) = state.transfer.picked()?;
        on_vault(state, &root, |workspace| {
            workspace.import_clashes(&found, Some(&folder))
        })
    })
    .await
}

/// What to do with names that are taken.
#[derive(Clone, Copy, Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub enum ClashChoice {
    Both,
    Skip,
    Replace,
}

/// What an import did.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct ImportResult {
    folder: String,
    notes: usize,
    files: usize,
}

/// Imports what was picked. Without a folder, it gets a new one.
#[tauri::command]
pub async fn import_notes<R: Runtime>(
    app: AppHandle<R>,
    folder: Option<String>,
    clash: ClashChoice,
    library: bool,
) -> CommandResult<ImportResult> {
    blocking(app.clone(), move |state| {
        let transfer = &state.transfer;
        let _busy = transfer.begin();
        let (root, found) = transfer.picked()?;
        let mut report = reporter(app);
        // Copying can take a while, so the vault isn't locked for it.
        let staged = found.stage(&root, &transfer.stop, |done, total| {
            report(done as u64, total as u64);
        })?;
        let clash = match clash {
            ClashChoice::Both => Clash::Both,
            ClashChoice::Skip => Clash::Skip,
            ClashChoice::Replace => Clash::Replace,
        };
        let done = on_vault(state, &root, |workspace| {
            workspace.import(staged, folder.as_deref(), clash, library)
        })?;
        transfer.forget();
        Ok(ImportResult {
            folder: done.folder,
            notes: done.notes,
            files: done.files,
        })
    })
    .await
}

/// Stops looking, copying or exporting. The command that does it then fails with `stopped`.
#[tauri::command]
pub async fn stop_transfer<R: Runtime>(app: AppHandle<R>) -> CommandResult<()> {
    blocking(app, |state| {
        state.transfer.stop.store(true, Ordering::Relaxed);
        Ok(())
    })
    .await
}

/// The user doesn't want to import what they picked.
#[tauri::command]
pub async fn forget_import<R: Runtime>(app: AppHandle<R>) -> CommandResult<()> {
    blocking(app, |state| {
        state.transfer.stop.store(true, Ordering::Relaxed);
        state.transfer.forget();
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn undo_import<R: Runtime>(app: AppHandle<R>) -> CommandResult<()> {
    with_vault(app, Workspace::undo_import).await
}

#[tauri::command]
pub async fn export_size<R: Runtime>(app: AppHandle<R>) -> CommandResult<ExportSize> {
    with_vault(app, |workspace| workspace.export_size()).await
}

/// A finished export.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct ExportResult {
    name: String,
    /// The folder it is in.
    folder: String,
    #[cfg_attr(test, ts(type = "number"))]
    size: u64,
    /// Notes and files that couldn't be read.
    skipped: Vec<String>,
}

/// Lets the user choose a place and writes the zip. Returns nothing if they change their mind.
/// `day` is the user's date, for the name.
#[tauri::command]
pub async fn export_vault<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    files: bool,
    history: bool,
    day: String,
) -> CommandResult<Option<ExportResult>> {
    let dialog = app.dialog().file().set_parent(&window);
    blocking(app.clone(), move |state| {
        let root = open_root(state)?;
        let name = root.file_name().unwrap_or_default().to_string_lossy();
        let name = format!("{}.zip", file_name_for(&format!("{name} {day}")));
        let dialog = dialog
            .set_title("Export a copy")
            .set_file_name(&name)
            .add_filter("Zip", &["zip"]);
        let Some(target) = save_place(&name, || dialog.blocking_save_file()) else {
            return Ok(None);
        };
        let transfer = &state.transfer;
        let _busy = transfer.begin();
        let mut report = reporter(app);
        report(0, 1);
        let plan = on_vault(state, &root, |workspace| {
            workspace.plan_export(files, history)
        })?;
        let done = plan.write(&target, &transfer.stop, report)?;
        let shown = |part: Option<&std::ffi::OsStr>| {
            part.unwrap_or_default().to_string_lossy().into_owned()
        };
        let result = ExportResult {
            name: shown(target.file_name()),
            folder: shown(target.parent().map(Path::as_os_str)),
            size: done.size,
            skipped: done.skipped.into_iter().take(MOST_NAMES).collect(),
        };
        *lock(&transfer.exported) = Some(target);
        Ok(Some(result))
    })
    .await
}

fn save_place(
    name: &str,
    ask: impl FnOnce() -> Option<tauri_plugin_dialog::FilePath>,
) -> Option<PathBuf> {
    #[cfg(feature = "e2e")]
    if let Some(folder) = std::env::var_os("QUASAR_E2E_SAVE") {
        return Some(Path::new(&folder).join(name));
    }
    #[cfg(not(feature = "e2e"))]
    let _ = name;
    let target = ask()?.into_path().ok()?;
    if target
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("zip"))
    {
        return Some(target);
    }
    // The system only asked about replacing the name without the ending.
    let stem = target.file_name()?.to_string_lossy().into_owned();
    (1..1000)
        .map(|n| match n {
            1 => target.with_file_name(format!("{stem}.zip")),
            n => target.with_file_name(format!("{stem} {n}.zip")),
        })
        .find(|target| !target.exists())
}

/// Shows the last export in the file manager.
#[tauri::command]
pub async fn show_export<R: Runtime>(app: AppHandle<R>) -> CommandResult<()> {
    blocking(app, |state| {
        let target = lock(&state.transfer.exported)
            .clone()
            .filter(|target| target.exists())
            .ok_or_else(|| Error::NotFound("the exported file".to_owned()))?;
        tauri_plugin_opener::reveal_item_in_dir(target)
            .map_err(|error| CommandError::new("no_file_manager", error))
    })
    .await
}

/// The backups of the review history, and how many reviews there are now.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct Backups {
    #[cfg_attr(test, ts(type = "number"))]
    reviews: i64,
    snapshots: Vec<SnapshotInfo>,
}

#[tauri::command]
pub async fn backups<R: Runtime>(app: AppHandle<R>) -> CommandResult<Backups> {
    with_vault(app, |workspace| {
        Ok(Backups {
            reviews: workspace.reviews_done()?,
            snapshots: workspace
                .recoverable()?
                .into_iter()
                .map(SnapshotInfo::from)
                .collect(),
        })
    })
    .await
}

/// Goes back to a backup. Returns the name of the one with everything up to now.
#[tauri::command]
pub async fn restore_backup<R: Runtime>(
    app: AppHandle<R>,
    snapshot: String,
) -> CommandResult<String> {
    with_vault(app, move |workspace| workspace.restore_history(&snapshot)).await
}
