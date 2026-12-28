//! The Library: its items, files, recordings and videos.

use quasar_core::library::{Details, LibraryItem, SoundFormat, stage};
use quasar_core::markdown::LinkStyle;
use quasar_core::vault::NotePath;
use quasar_core::{Added, Error, ItemLink, Place};
use serde::Serialize;
use tauri::ipc::Response;
use tauri::{AppHandle, Runtime, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

use super::{CommandError, CommandResult, blocking, with_vault};
use crate::state::AppState;
use crate::youtube::{self, VideoDetails, VideoId};

/// What the system's file picker offers. Files are checked by their contents afterwards.
const EXTENSIONS: &[&str] = &[
    "pdf", "png", "jpg", "jpeg", "gif", "webp", "mp3", "m4a", "ogg", "oga", "opus", "wav", "flac",
    "webm",
];

#[tauri::command]
pub async fn library<R: Runtime>(app: AppHandle<R>) -> CommandResult<Vec<LibraryItem>> {
    with_vault(app, |workspace| workspace.library()).await
}

#[tauri::command]
pub async fn add_to_library<R: Runtime>(
    app: AppHandle<R>,
    details: Details,
) -> CommandResult<LibraryItem> {
    with_vault(app, move |workspace| workspace.add_to_library(details)).await
}

#[tauri::command]
pub async fn update_library_item<R: Runtime>(
    app: AppHandle<R>,
    id: String,
    details: Details,
) -> CommandResult<()> {
    with_vault(app, move |workspace| {
        workspace.update_library_item(&id, details)
    })
    .await
}

/// Returns the item's name in the trash.
#[tauri::command]
pub async fn remove_from_library<R: Runtime>(
    app: AppHandle<R>,
    id: String,
) -> CommandResult<String> {
    with_vault(app, move |workspace| workspace.remove_from_library(&id)).await
}

/// What came of the files the user picked.
#[derive(Debug, Default, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct AddedFiles {
    added: Vec<LibraryItem>,
    /// Titles of items that have the same file already.
    known: Vec<String>,
    /// Names of files the Library can't show.
    unsupported: Vec<String>,
    too_large: Vec<String>,
}

/// Lets the user pick files and copies them into the vault. The window never learns where
/// they were.
#[tauri::command]
pub async fn add_library_files<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    topic: Option<String>,
) -> CommandResult<AddedFiles> {
    let dialog = app.dialog().file();
    let dialog = dialog
        .set_parent(&window)
        .set_title("Add to the Library")
        .add_filter("PDFs, pictures and sound", EXTENSIONS);
    blocking(app, move |state| {
        let picked = pick(|| dialog.blocking_pick_files());
        let mut done = AddedFiles::default();
        for file in picked {
            let root = open_root(state)?;
            // Copying can take a while, so the vault isn't locked for it.
            let staged = match stage(&root, &file) {
                Ok(staged) => staged,
                Err(Error::UnsupportedFile(name)) => {
                    done.unsupported.push(name);
                    continue;
                }
                Err(Error::TooLarge(name)) => {
                    done.too_large.push(name);
                    continue;
                }
                Err(error) => return Err(error.into()),
            };
            let mut inner = state.lock();
            // Another vault may have been opened in the meantime.
            let open = inner
                .open
                .as_mut()
                .filter(|open| open.workspace.vault().root() == root)
                .ok_or_else(no_vault)?;
            match open.workspace.add_file(staged, topic.clone())? {
                Added::New(item) => done.added.push(item),
                Added::Known(item) => done.known.push(item.details.title),
            }
        }
        Ok(done)
    })
    .await
}

pub(super) type Picked = Option<Vec<tauri_plugin_dialog::FilePath>>;

pub(super) fn pick(ask: impl FnOnce() -> Picked) -> Vec<std::path::PathBuf> {
    // The system's picker is out of the tests' reach.
    #[cfg(feature = "e2e")]
    if let Some(files) = std::env::var_os("QUASAR_E2E_FILES") {
        return std::env::split_paths(&files).collect();
    }
    ask()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|file| file.into_path().ok())
        .collect()
}

pub(super) fn no_vault() -> CommandError {
    CommandError::new("no_vault", "no vault is open")
}

pub(super) fn open_root(state: &AppState) -> CommandResult<std::path::PathBuf> {
    let inner = state.lock();
    let open = inner.open.as_ref().ok_or_else(no_vault)?;
    Ok(open.workspace.vault().root().to_owned())
}

/// The contents of an item's file.
#[tauri::command]
pub async fn library_file<R: Runtime>(app: AppHandle<R>, id: String) -> CommandResult<Response> {
    let file = with_vault(app.clone(), move |workspace| workspace.library_file(&id)).await?;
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

/// The picture on an item's card. Empty if there is none.
#[tauri::command]
pub async fn library_cover<R: Runtime>(app: AppHandle<R>, id: String) -> CommandResult<Response> {
    let cover = with_vault(app, move |workspace| workspace.cover(&id)).await?;
    Ok(Response::new(cover.unwrap_or_default()))
}

#[tauri::command]
pub async fn save_library_cover<R: Runtime>(
    app: AppHandle<R>,
    id: String,
    jpeg: Vec<u8>,
) -> CommandResult<()> {
    with_vault(app, move |workspace| workspace.save_cover(&id, &jpeg)).await
}

/// Finds what a link in a note leads to, if it is in the Library.
#[tauri::command]
pub async fn follow_library_link<R: Runtime>(
    app: AppHandle<R>,
    from: String,
    target: String,
    wiki: bool,
) -> CommandResult<Option<Place>> {
    with_vault(app, move |workspace| {
        let style = if wiki {
            LinkStyle::Wiki
        } else {
            LinkStyle::Markdown
        };
        workspace.follow_library_link(&NotePath::new(from)?, &target, style)
    })
    .await
}

/// Colors a highlighted passage, by changing the links to it in the notes.
#[tauri::command]
pub async fn color_passage<R: Runtime>(
    app: AppHandle<R>,
    id: String,
    page: u32,
    quote: String,
    color: String,
) -> CommandResult<()> {
    with_vault(app, move |workspace| {
        workspace.color_passage(&id, page, &quote, &color)
    })
    .await
}

/// Links to an item, note by note.
#[tauri::command]
pub async fn library_links<R: Runtime>(
    app: AppHandle<R>,
    id: String,
) -> CommandResult<Vec<ItemLink>> {
    with_vault(app, move |workspace| workspace.library_links(&id)).await
}

/// Lets the user pick the file of an item that lost it, and copies it into the vault.
/// Returns nothing if they change their mind.
#[tauri::command]
pub async fn find_library_file<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    id: String,
) -> CommandResult<Option<LibraryItem>> {
    let dialog = app.dialog().file();
    let dialog = dialog
        .set_parent(&window)
        .set_title("Find the file")
        .add_filter("PDFs, pictures and sound", EXTENSIONS);
    blocking(app, move |state| {
        let picked = pick(|| dialog.blocking_pick_file().map(|file| vec![file]));
        let Some(file) = picked.into_iter().next() else {
            return Ok(None);
        };
        let root = open_root(state)?;
        let staged = stage(&root, &file)?;
        let mut inner = state.lock();
        let open = inner
            .open
            .as_mut()
            .filter(|open| open.workspace.vault().root() == root)
            .ok_or_else(no_vault)?;
        Ok(Some(open.workspace.replace_missing_file(&id, staged)?))
    })
    .await
}

/// Starts a recording's file and allows the microphone once.
#[tauri::command]
pub async fn start_recording<R: Runtime>(
    app: AppHandle<R>,
    name: String,
    format: SoundFormat,
) -> CommandResult<()> {
    with_vault(app.clone(), move |workspace| {
        workspace.start_recording(&name, format)
    })
    .await?;
    blocking(app, |state| {
        state.allow_microphone(true);
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn continue_recording<R: Runtime>(
    app: AppHandle<R>,
    sound: Vec<u8>,
) -> CommandResult<()> {
    with_vault(app, move |workspace| workspace.continue_recording(&sound)).await
}

#[tauri::command]
pub async fn finish_recording<R: Runtime>(
    app: AppHandle<R>,
    details: Details,
) -> CommandResult<LibraryItem> {
    with_vault(app, move |workspace| workspace.finish_recording(details)).await
}

/// Deletes the recording that isn't finished.
#[tauri::command]
pub async fn discard_recording<R: Runtime>(app: AppHandle<R>) -> CommandResult<()> {
    blocking(app.clone(), |state| {
        state.allow_microphone(false);
        Ok(())
    })
    .await?;
    with_vault(app, |workspace| workspace.discard_recording()).await
}

/// Asks YouTube for a video's title and author.
#[tauri::command]
pub async fn video_details<R: Runtime>(
    app: AppHandle<R>,
    video: String,
) -> CommandResult<VideoDetails> {
    blocking(app, move |_| youtube::details(&VideoId::new(video)?)).await
}

/// Gets a video's picture from YouTube and keeps it for the item's card.
#[tauri::command]
pub async fn video_cover<R: Runtime>(
    app: AppHandle<R>,
    id: String,
    video: String,
) -> CommandResult<()> {
    let picture = blocking(app.clone(), move |_| {
        youtube::picture(&VideoId::new(video)?)
    })
    .await?;
    with_vault(app, move |workspace| workspace.save_cover(&id, &picture)).await
}

/// Returns the address of a page that plays the video. `start` is in seconds.
#[tauri::command]
pub async fn play_video<R: Runtime>(
    app: AppHandle<R>,
    video: String,
    start: u32,
) -> CommandResult<String> {
    blocking(app, move |state| {
        state.player.play(VideoId::new(video)?, start)
    })
    .await
}

#[tauri::command]
pub async fn stop_video<R: Runtime>(app: AppHandle<R>) -> CommandResult<()> {
    blocking(app, |state| {
        state.player.stop();
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use ts_rs::TS;

    #[test]
    fn types_are_exported() {
        let config = ts_rs::Config::from_env();
        super::LibraryItem::export_all(&config).expect("writes the types");
        super::Place::export_all(&config).expect("writes the types");
        super::ItemLink::export_all(&config).expect("writes the types");
        super::SoundFormat::export_all(&config).expect("writes the types");
        quasar_core::export::ExportSize::export_all(&config).expect("writes the types");
    }
}
