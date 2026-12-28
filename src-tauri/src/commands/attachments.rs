//! Pictures and PDFs that are pasted, dropped or picked while writing a note.

use quasar_core::library::{stage, stage_bytes};
use quasar_core::markdown::{LinkStyle, percent_decode};
use quasar_core::vault::NotePath;
use quasar_core::{Attached, Error, Picture};
use serde::Serialize;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Runtime, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

use super::library::{no_vault, open_root, pick};
use super::{CommandError, CommandResult, blocking, with_vault};
use crate::state::AppState;

/// What the system's file picker offers. Files are checked by their contents afterwards.
const EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "pdf"];

/// Finds the picture a note shows. Nothing if the vault doesn't have it.
#[tauri::command]
pub async fn find_picture<R: Runtime>(
    app: AppHandle<R>,
    from: String,
    target: String,
    wiki: bool,
) -> CommandResult<Option<Picture>> {
    with_vault(app, move |workspace| {
        let style = if wiki {
            LinkStyle::Wiki
        } else {
            LinkStyle::Markdown
        };
        workspace.find_picture(&NotePath::new(from)?, &target, style)
    })
    .await
}

/// The contents of a picture in the vault. Any other file is refused.
#[tauri::command]
pub async fn picture<R: Runtime>(app: AppHandle<R>, path: String) -> CommandResult<Response> {
    let file = with_vault(app.clone(), move |workspace| workspace.picture_file(&path)).await?;
    blocking(app, move |_| {
        let bytes = std::fs::read(&file).map_err(|source| Error::Io {
            action: "read",
            path: file,
            source,
        })?;
        Ok(Response::new(bytes))
    })
    .await
}

/// Takes in a file that was pasted or dropped. Its contents are the body, because as JSON a
/// photo would be many times larger. The names are headers, with escapes.
#[tauri::command]
pub async fn attach<R: Runtime>(
    app: AppHandle<R>,
    request: Request<'_>,
) -> CommandResult<Attached> {
    let header = |name: &str| {
        let value = request.headers().get(name).and_then(|v| v.to_str().ok());
        value
            .map(percent_decode)
            .ok_or_else(|| CommandError::new("bad_request", "a header is missing"))
    };
    let (note, name) = (header("quasar-note")?, header("quasar-name")?);
    let bytes = match request.body() {
        InvokeBody::Raw(bytes) => bytes.clone(),
        // How it arrives where the web view can't send bytes.
        InvokeBody::Json(json) => serde_json::from_value(json.clone())
            .map_err(|_| CommandError::new("bad_request", "the body isn't a file"))?,
    };
    blocking(app, move |state| {
        let note = NotePath::new(note)?;
        let root = open_root(state)?;
        let staged = stage_bytes(&root, &name, &bytes)?;
        finish(state, &root, &note, staged)
    })
    .await
}

/// What came of the files the user picked for a note.
#[derive(Debug, Default, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct AttachedFiles {
    added: Vec<Attached>,
    /// Names of files that aren't pictures or PDFs.
    unsupported: Vec<String>,
    too_large: Vec<String>,
}

/// Lets the user pick files for a note and copies them into the vault.
#[tauri::command]
pub async fn attach_files<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    note: String,
) -> CommandResult<AttachedFiles> {
    let dialog = app.dialog().file();
    let dialog = dialog
        .set_parent(&window)
        .set_title("Add to the note")
        .add_filter("Pictures and PDFs", EXTENSIONS);
    blocking(app, move |state| {
        let note = NotePath::new(note)?;
        let mut done = AttachedFiles::default();
        for file in pick(|| dialog.blocking_pick_files()) {
            let root = open_root(state)?;
            // Copying can take a while, so the vault isn't locked for it.
            let added = stage(&root, &file)
                .map_err(CommandError::from)
                .and_then(|staged| finish(state, &root, &note, staged));
            let name = || {
                let name = file.file_name().unwrap_or(file.as_os_str());
                name.to_string_lossy().into_owned()
            };
            match added {
                Ok(added) => done.added.push(added),
                Err(error) if error.is("unsupported_file") => done.unsupported.push(name()),
                Err(error) if error.is("too_large") => done.too_large.push(name()),
                Err(error) => return Err(error),
            }
        }
        Ok(done)
    })
    .await
}

fn finish(
    state: &AppState,
    root: &std::path::Path,
    note: &NotePath,
    staged: quasar_core::library::Staged,
) -> CommandResult<Attached> {
    let mut inner = state.lock();
    // Another vault may have been opened in the meantime.
    let open = inner
        .open
        .as_mut()
        .filter(|open| open.workspace.vault().root() == root)
        .ok_or_else(no_vault)?;
    Ok(open.workspace.attach(note, staged)?)
}

#[cfg(test)]
mod tests {
    use ts_rs::TS;

    #[test]
    fn types_are_exported() {
        let config = ts_rs::Config::from_env();
        super::Picture::export_all(&config).expect("writes the types");
    }
}
