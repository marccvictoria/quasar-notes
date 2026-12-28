//! Notes, folders, search and the trash.

use std::collections::{BTreeMap, HashSet};

use quasar_core::index::{Match, NoteInfo};
use quasar_core::library::Kind;
use quasar_core::markdown::LinkStyle;
use quasar_core::vault::ContentHash;
use quasar_core::vault::{Entry, NotePath, Restored, Trashed};
use quasar_core::{Deleted, Error, Moved, RenameReport, Session, Side, markdown};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Runtime};

use super::{CommandError, CommandResult, with_vault};

const MOST_RESULTS: usize = 50;

/// Everything the sidebar shows.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct VaultView {
    name: String,
    path: String,
    notes: Vec<Note>,
    folders: Vec<String>,
    /// Paths of the pictures in the Attachments folder.
    pictures: Vec<String>,
    /// For each rearranged folder, its names from top to bottom. Folders end in `/`.
    /// A folder's path with a `/` after it holds an order that waits while names decide.
    order: BTreeMap<String, Vec<String>>,
    trash: usize,
    session: Session,
    /// The latest backup of the review history.
    #[cfg_attr(test, ts(type = "number | null"))]
    backup: Option<i64>,
}

/// A note in a list.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct Note {
    path: String,
    title: String,
    is_test: bool,
    stage: Option<String>,
    #[cfg_attr(test, ts(type = "number"))]
    modified: i64,
}

impl From<NoteInfo> for Note {
    fn from(note: NoteInfo) -> Self {
        Self {
            path: note.path.to_string(),
            title: note.title,
            is_test: note.is_test,
            stage: note.stage,
            modified: note.modified,
        }
    }
}

/// An open note.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct NoteContent {
    /// The frontmatter, if any. Saving needs it back unchanged.
    head: String,
    /// The markdown below it.
    body: String,
    /// Stands for this exact version of the file.
    hash: String,
    /// Notes that link here.
    backlinks: Vec<Hit>,
}

/// A note with some of its text.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct Hit {
    path: String,
    title: String,
    excerpt: String,
}

impl From<Match> for Hit {
    fn from(found: Match) -> Self {
        Self {
            path: found.path.to_string(),
            title: found.title,
            excerpt: found.excerpt,
        }
    }
}

/// Where something went, and what happened to links to it.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct MoveResult {
    to: String,
    /// How many notes had their links updated.
    updated: usize,
    /// Notes that still have an old link.
    failed: Vec<String>,
}

impl MoveResult {
    fn new(to: String, links: RenameReport) -> Self {
        Self {
            to,
            updated: links.updated.len(),
            failed: links
                .failed
                .into_iter()
                .map(|(note, _)| note.to_string())
                .collect(),
        }
    }
}

/// A note or folder.
#[derive(Debug, Deserialize, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct Item {
    path: String,
    is_folder: bool,
}

/// Something in the trash.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct TrashItem {
    id: String,
    path: String,
    is_folder: bool,
    notes: usize,
    #[cfg_attr(test, ts(type = "number"))]
    at: i64,
    /// Set if it was in the Library.
    library: Option<TrashedResource>,
}

/// What was in the Library.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct TrashedResource {
    title: String,
    kind: Kind,
}

impl From<Trashed> for TrashItem {
    fn from(item: Trashed) -> Self {
        Self {
            library: None,
            id: item.id,
            path: item.path,
            is_folder: item.is_folder,
            notes: item.notes,
            at: item.at,
        }
    }
}

/// The index leaves out files it can't read, such as damaged ones. They belong in the sidebar
/// all the same, or they would seem to be gone.
fn with_unreadable(indexed: Vec<NoteInfo>, files: Vec<Entry>) -> Vec<Note> {
    let known: HashSet<NotePath> = indexed.iter().map(|note| note.path.clone()).collect();
    let unreadable = files
        .into_iter()
        .filter(|file| !known.contains(&file.path))
        .map(|file| Note {
            title: file.path.name().to_owned(),
            path: file.path.to_string(),
            is_test: false,
            stage: None,
            modified: file.modified_ns / 1_000_000,
        });
    indexed
        .into_iter()
        .map(Note::from)
        .chain(unreadable)
        .collect()
}

#[tauri::command]
pub async fn vault<R: Runtime>(app: AppHandle<R>) -> CommandResult<VaultView> {
    with_vault(app, |workspace| {
        let root = dunce::simplified(workspace.vault().root());
        let shown = |part: Option<&std::ffi::OsStr>| {
            part.unwrap_or(root.as_os_str())
                .to_string_lossy()
                .into_owned()
        };
        let listing = workspace.vault().list()?;
        let folders = workspace.note_folders(&listing);
        let notes = with_unreadable(workspace.index().notes()?, listing.notes);
        Ok(VaultView {
            name: shown(root.file_name()),
            path: shown(None),
            notes,
            folders,
            pictures: workspace.pictures(),
            order: workspace.order().folders().clone(),
            trash: workspace.trashed()?.len(),
            session: workspace.session(),
            backup: workspace.snapshots()?.first().map(|snapshot| snapshot.at),
        })
    })
    .await
}

#[tauri::command]
pub async fn save_session<R: Runtime>(app: AppHandle<R>, session: Session) -> CommandResult<()> {
    with_vault(app, move |workspace| workspace.save_session(&session)).await
}

#[tauri::command]
pub async fn read_note<R: Runtime>(app: AppHandle<R>, path: String) -> CommandResult<NoteContent> {
    with_vault(app, move |workspace| {
        let path = NotePath::new(path)?;
        let note = workspace.vault().read(&path)?;
        let (head, body) = markdown::split(&note.text);
        Ok(NoteContent {
            head: head.to_owned(),
            body: body.to_owned(),
            hash: note.hash.as_str().to_owned(),
            backlinks: workspace
                .index()
                .backlinks(&path)?
                .into_iter()
                .map(Hit::from)
                .collect(),
        })
    })
    .await
}

/// Saves a note that was read with the hash `base`. Returns the new hash.
#[tauri::command]
pub async fn save_note<R: Runtime>(
    app: AppHandle<R>,
    path: String,
    text: String,
    base: String,
) -> CommandResult<String> {
    with_vault(app, move |workspace| {
        let hash = workspace.save(
            &NotePath::new(path)?,
            &text,
            &ContentHash::from_stored(base),
        )?;
        Ok(hash.as_str().to_owned())
    })
    .await
}

/// What to do with two versions of a note.
#[derive(Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub enum Keep {
    Mine,
    Theirs,
    Both,
}

/// Ends a conflict. Returns the path of the user's version if it became a note of its own.
#[tauri::command]
pub async fn settle_conflict<R: Runtime>(
    app: AppHandle<R>,
    path: String,
    text: String,
    keep: Keep,
) -> CommandResult<Option<String>> {
    with_vault(app, move |workspace| {
        let path = NotePath::new(path)?;
        let side = match keep {
            Keep::Both => return Ok(Some(workspace.save_copy(&path, &text)?.to_string())),
            Keep::Mine => Side::Mine,
            Keep::Theirs => Side::Theirs,
        };
        workspace.settle_conflict(&path, &text, side)?;
        Ok(None)
    })
    .await
}

/// Writes a note again whose file is gone. Returns its path.
#[tauri::command]
pub async fn put_back<R: Runtime>(
    app: AppHandle<R>,
    path: String,
    text: String,
) -> CommandResult<String> {
    with_vault(app, move |workspace| {
        Ok(workspace
            .put_back(&NotePath::new(path)?, &text)?
            .to_string())
    })
    .await
}

/// Finds the note a link leads to, if there is one.
#[tauri::command]
pub async fn follow_link<R: Runtime>(
    app: AppHandle<R>,
    from: String,
    target: String,
    wiki: bool,
) -> CommandResult<Option<String>> {
    with_vault(app, move |workspace| {
        let style = if wiki {
            LinkStyle::Wiki
        } else {
            LinkStyle::Markdown
        };
        Ok(workspace
            .follow_link(&NotePath::new(from)?, &target, style)
            .map(ToString::to_string))
    })
    .await
}

/// How a `[[link]]` in one note names another.
#[tauri::command]
pub async fn name_for_link<R: Runtime>(
    app: AppHandle<R>,
    from: String,
    to: String,
) -> CommandResult<Option<String>> {
    with_vault(app, move |workspace| {
        Ok(workspace.name_for_link(&NotePath::new(from)?, &NotePath::new(to)?))
    })
    .await
}

#[tauri::command]
pub async fn search<R: Runtime>(app: AppHandle<R>, text: String) -> CommandResult<Vec<Hit>> {
    with_vault(app, move |workspace| {
        let found = workspace.index().search(&text, MOST_RESULTS)?;
        Ok(found.into_iter().map(Hit::from).collect())
    })
    .await
}

#[tauri::command]
pub async fn create_note<R: Runtime>(
    app: AppHandle<R>,
    folder: String,
    title: String,
    is_test: bool,
) -> CommandResult<String> {
    with_vault(app, move |workspace| {
        let path = if is_test {
            workspace.create_test(&folder, &title)
        } else {
            workspace.create(&folder, &title)
        };
        Ok(path?.to_string())
    })
    .await
}

#[tauri::command]
pub async fn retitle_note<R: Runtime>(
    app: AppHandle<R>,
    path: String,
    title: String,
) -> CommandResult<MoveResult> {
    with_vault(app, move |workspace| {
        let Moved { to, links } = workspace.retitle(&NotePath::new(path)?, &title)?;
        Ok(MoveResult::new(to.to_string(), links))
    })
    .await
}

#[tauri::command]
pub async fn move_note<R: Runtime>(
    app: AppHandle<R>,
    path: String,
    folder: String,
) -> CommandResult<MoveResult> {
    with_vault(app, move |workspace| {
        let Moved { to, links } = workspace.move_note(&NotePath::new(path)?, &folder)?;
        Ok(MoveResult::new(to.to_string(), links))
    })
    .await
}

/// Puts a note at an exact path. Undo uses this, so a note gets its old name back too.
#[tauri::command]
pub async fn rename_note<R: Runtime>(
    app: AppHandle<R>,
    from: String,
    to: String,
) -> CommandResult<MoveResult> {
    with_vault(app, move |workspace| {
        let links = workspace.rename(&NotePath::new(from)?, &NotePath::new(to.as_str())?)?;
        Ok(MoveResult::new(to, links))
    })
    .await
}

#[tauri::command]
pub async fn set_stage<R: Runtime>(
    app: AppHandle<R>,
    path: String,
    stage: Option<String>,
) -> CommandResult<()> {
    with_vault(app, move |workspace| {
        workspace.set_stage(&NotePath::new(path)?, stage.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn create_folder<R: Runtime>(
    app: AppHandle<R>,
    parent: String,
    name: String,
) -> CommandResult<String> {
    with_vault(app, move |workspace| {
        workspace.create_folder(&parent, &name)
    })
    .await
}

#[tauri::command]
pub async fn rename_folder<R: Runtime>(
    app: AppHandle<R>,
    from: String,
    to: String,
) -> CommandResult<MoveResult> {
    with_vault(app, move |workspace| {
        let Moved { to, links } = workspace.rename_folder(&from, &to)?;
        Ok(MoveResult::new(to, links))
    })
    .await
}

#[tauri::command]
pub async fn set_order<R: Runtime>(
    app: AppHandle<R>,
    folder: String,
    names: Vec<String>,
) -> CommandResult<()> {
    with_vault(app, move |workspace| workspace.set_order(&folder, names)).await
}

#[tauri::command]
pub async fn trash<R: Runtime>(app: AppHandle<R>, item: Item) -> CommandResult<TrashItem> {
    with_vault(app, move |workspace| {
        let what = if item.is_folder {
            Deleted::Folder(item.path)
        } else if let Ok(note) = NotePath::new(item.path.as_str()) {
            Deleted::Note(note)
        } else {
            Deleted::Picture(item.path)
        };
        Ok(workspace.trash(&what)?.into())
    })
    .await
}

#[tauri::command]
pub async fn trashed<R: Runtime>(app: AppHandle<R>) -> CommandResult<Vec<TrashItem>> {
    with_vault(app, |workspace| {
        let items = workspace.trashed()?;
        Ok(items
            .into_iter()
            .map(|(trashed, item)| TrashItem {
                library: item.map(|item| TrashedResource {
                    title: item.details.title,
                    kind: item.details.kind,
                }),
                ..TrashItem::from(trashed)
            })
            .collect())
    })
    .await
}

#[tauri::command]
pub async fn restore<R: Runtime>(app: AppHandle<R>, id: String) -> CommandResult<Item> {
    with_vault(app, move |workspace| {
        Ok(match workspace.restore(&id)? {
            Restored::Note(path) => Item {
                path: path.to_string(),
                is_folder: false,
            },
            Restored::File(path) => Item {
                path,
                is_folder: false,
            },
            Restored::Folder(path) => Item {
                path,
                is_folder: true,
            },
        })
    })
    .await
}

#[tauri::command]
pub async fn empty_trash<R: Runtime>(app: AppHandle<R>) -> CommandResult<()> {
    with_vault(app, |workspace| workspace.empty_trash()).await
}

/// Shows a note in the system's file manager.
#[tauri::command]
pub async fn reveal<R: Runtime>(app: AppHandle<R>, path: String) -> CommandResult<()> {
    let file = with_vault(app, move |workspace| {
        let path = NotePath::new(path)?;
        workspace.vault().entry(path.clone())?;
        let full = workspace.vault().root().join(path.as_str());
        full.canonicalize().map_err(|source| Error::Io {
            action: "open",
            path: full,
            source,
        })
    })
    .await?;
    tauri_plugin_opener::reveal_item_in_dir(file)
        .map_err(|error| CommandError::new("no_file_manager", error))
}
