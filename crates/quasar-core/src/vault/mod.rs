//! The folder of markdown files. The files are the user's; everything here is careful with them.
//!
//! Quasar keeps its own files in `.quasar`, next to the notes:
//!
//! - `vault.json` identifies the vault
//! - `backups/` holds snapshots of the review history
//! - `trash/` holds deleted notes
//! - `tmp/` holds files being written

mod path;

use std::collections::BTreeSet;
use std::fs::{self, File};
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub use path::{NotePath, file_name_for};
pub(crate) use path::{is_safe, strip_extension};

use crate::error::IoContext;
use crate::order::{Order, moved_path};
use crate::time::{DAY_MS, from_stamp, now_ms, stamp, to_ms};
use crate::{Error, Result};

pub(crate) const OWN_FOLDER: &str = ".quasar";
/// Far above any written note. Stops a stray export from using all memory.
pub(crate) const LARGEST_NOTE: u64 = 16 * 1024 * 1024;

/// Identifies the exact bytes of a file.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct ContentHash(String);

impl ContentHash {
    /// Hashes a file's contents.
    #[must_use]
    pub fn of(bytes: &[u8]) -> Self {
        Self(hex(&Sha256::digest(bytes)))
    }

    /// The hash as text.
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// Takes back a hash that was handed out as text.
    #[must_use]
    pub fn from_stored(text: String) -> Self {
        Self(text)
    }
}

/// A note's text as it was on disk.
#[derive(Clone, Debug)]
pub struct Note {
    /// The whole file, including any frontmatter.
    pub text: String,
    /// Pass this back to [`Vault::save`] to prove the edit started from this version.
    pub hash: ContentHash,
    /// When the file was last changed, in Unix milliseconds.
    pub modified: i64,
}

/// A note found while listing the vault.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    /// Where it is.
    pub path: NotePath,
    /// Last change, in Unix nanoseconds so quick edits aren't missed.
    pub modified_ns: i64,
    /// When it was created, in Unix milliseconds. Falls back to the last change.
    pub created: i64,
    /// Size in bytes.
    pub size: u64,
}

/// What is in the vault.
#[derive(Clone, Debug, Default)]
pub struct Listing {
    /// Every note, in no particular order.
    pub notes: Vec<Entry>,
    /// Every folder that isn't hidden, including empty ones.
    pub folders: BTreeSet<String>,
    /// Notes and folders that couldn't be read, so the user can be told.
    pub skipped: Vec<PathBuf>,
}

/// A deleted note or folder that can be put back.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Trashed {
    /// Names it in the trash.
    pub id: String,
    /// Where it was, relative to the vault.
    pub path: String,
    /// True for a folder with everything in it.
    pub is_folder: bool,
    /// How many notes it holds.
    pub notes: usize,
    /// When it was deleted, in Unix milliseconds.
    pub at: i64,
}

impl Trashed {
    /// True for a file that isn't a note, which only the Library has.
    #[must_use]
    pub fn is_file(&self) -> bool {
        !self.is_folder && NotePath::new(self.path.as_str()).is_err()
    }
}

#[derive(Serialize, Deserialize)]
struct Identity {
    id: String,
}

/// Where something from the trash ended up.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Restored {
    /// A note.
    Note(NotePath),
    /// A folder with everything in it.
    Folder(String),
    /// A file of the Library.
    File(String),
}

const ITEM: &str = ".item.json";

/// Kept next to a deleted item, as `.item.json`. No vault path can have that name.
#[derive(Serialize, Deserialize)]
struct Item {
    path: String,
    is_folder: bool,
    notes: usize,
}

/// An open vault.
#[derive(Debug)]
pub struct Vault {
    /// Resolved, so it can be compared with other resolved paths.
    root: PathBuf,
    id: String,
}

impl Vault {
    /// Opens a folder as a vault. The first time, it gets an ID in `.quasar/vault.json`.
    /// Notes are never touched.
    ///
    /// # Errors
    /// If the folder is missing or can't be written to, or its ID file is damaged.
    pub fn open(folder: &Path) -> Result<Self> {
        let root = folder.canonicalize().context("open", folder)?;
        if !root.is_dir() {
            return Err(Error::NotFound(folder.display().to_string()));
        }
        let own = root.join(OWN_FOLDER);
        fs::create_dir_all(&own).context("create", &own)?;
        // A vault from someone else could contain links that send Quasar's own files elsewhere.
        for folder in ["", "backups", "tmp", "trash"].map(|name| own.join(name)) {
            if folder
                .canonicalize()
                .is_ok_and(|real| !real.starts_with(&root))
            {
                return Err(Error::OutsideVault(folder.display().to_string()));
            }
        }
        let mut vault = Self {
            root,
            id: String::new(),
        };
        let file = own.join("vault.json");
        match fs::read(&file) {
            Ok(bytes) => {
                vault.id = serde_json::from_slice::<Identity>(&bytes)
                    .ok()
                    .map(|identity| identity.id)
                    // The ID becomes a folder name in the app's data, so it can't be trusted as it is.
                    .filter(|id| id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()))
                    .ok_or(Error::Damaged(file))?;
            }
            Err(error) if error.kind() == ErrorKind::NotFound => vault.renew_id()?,
            Err(error) => return Err(error).context("read", &file),
        }
        vault.clear_leftovers();
        Ok(vault)
    }

    /// Removes unfinished files from a crash. Recent ones may belong to a save in progress.
    fn clear_leftovers(&self) {
        let Ok(entries) = fs::read_dir(self.root.join(OWN_FOLDER).join("tmp")) else {
            return;
        };
        for entry in entries.flatten() {
            let old = entry
                .metadata()
                .and_then(|data| data.modified())
                .is_ok_and(|at| now_ms() - to_ms(at) > DAY_MS);
            if !old {
                continue;
            }
            // An import works in a folder. Links in it are removed, not followed.
            let folder = entry.file_type().is_ok_and(|kind| kind.is_dir());
            let removed = if folder {
                fs::remove_dir_all(entry.path())
            } else {
                fs::remove_file(entry.path())
            };
            if let Err(error) = removed {
                tracing::warn!(%error, "could not remove an unfinished file");
            }
        }
    }

    /// The vault's folder.
    #[must_use]
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Stays the same when the folder is moved or renamed.
    #[must_use]
    pub fn id(&self) -> &str {
        &self.id
    }

    /// Where snapshots of the review history go.
    #[must_use]
    pub fn backups(&self) -> PathBuf {
        self.root.join(OWN_FOLDER).join("backups")
    }

    /// Gives a copied vault its own identity.
    pub(crate) fn renew_id(&mut self) -> Result<()> {
        let id = random_hex::<16>()?;
        let file = self.root.join(OWN_FOLDER).join("vault.json");
        self.write(
            &file,
            format!("{{\n  \"id\": \"{id}\"\n}}\n").as_bytes(),
            Existing::Replace,
        )?;
        self.id = id;
        Ok(())
    }

    /// Finds every note and folder. Hidden ones are left out, and folders that are links
    /// aren't followed, because they can lead outside or in circles.
    ///
    /// # Errors
    /// Only if the vault's own folder can't be read. Anything else is listed as skipped.
    pub fn list(&self) -> Result<Listing> {
        let mut listing = Listing::default();
        let mut waiting = vec![(self.root.clone(), String::new())];
        while let Some((folder, prefix)) = waiting.pop() {
            let entries = match fs::read_dir(&folder) {
                Ok(entries) => entries,
                Err(error) if prefix.is_empty() => return Err(error).context("read", &folder),
                Err(_) => {
                    listing.skipped.push(folder);
                    continue;
                }
            };
            for entry in entries {
                let Ok(entry) = entry else {
                    listing.skipped.push(folder.clone());
                    continue;
                };
                let name = entry.file_name();
                if name.as_encoded_bytes().starts_with(b".") {
                    continue;
                }
                let is_folder = entry.file_type().is_ok_and(|kind| kind.is_dir());
                let Some(name) = name.to_str() else {
                    if is_folder
                        || entry
                            .path()
                            .extension()
                            .is_some_and(|e| e.eq_ignore_ascii_case("md"))
                    {
                        listing.skipped.push(entry.path());
                    }
                    continue;
                };
                let relative = if prefix.is_empty() {
                    name.to_owned()
                } else {
                    format!("{prefix}/{name}")
                };
                if is_folder {
                    listing.folders.insert(relative.clone());
                    waiting.push((entry.path(), relative));
                } else if strip_extension(name).is_some() {
                    match NotePath::new(relative).and_then(|path| self.entry(path)) {
                        Ok(note) => listing.notes.push(note),
                        Err(_) => listing.skipped.push(entry.path()),
                    }
                }
            }
        }
        Ok(listing)
    }

    /// Looks up one note without reading it.
    ///
    /// # Errors
    /// If it doesn't exist or leads outside the vault.
    pub fn entry(&self, path: NotePath) -> Result<Entry> {
        let file = self.locate(&path)?;
        let data = fs::metadata(&file).map_err(|error| missing(error, &path, "read", &file))?;
        if !data.is_file() {
            return Err(Error::NotFound(path.to_string()));
        }
        let modified = data.modified().context("read", &file)?;
        Ok(Entry {
            path,
            modified_ns: modified
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |since| {
                    i64::try_from(since.as_nanos()).unwrap_or(i64::MAX)
                }),
            created: to_ms(data.created().unwrap_or(modified)),
            size: data.len(),
        })
    }

    /// Reads a note.
    ///
    /// # Errors
    /// If it is missing, leads outside the vault, is too large or isn't UTF-8.
    pub fn read(&self, path: &NotePath) -> Result<Note> {
        let file = self.locate(path)?;
        let entry = self.entry(path.clone())?;
        let mut bytes =
            Vec::with_capacity(usize::try_from(entry.size.min(LARGEST_NOTE)).unwrap_or(0));
        // Limited while reading too, since the file can grow after its size was checked.
        File::open(&file)
            .and_then(|open| open.take(LARGEST_NOTE + 1).read_to_end(&mut bytes))
            .map_err(|error| missing(error, path, "read", &file))?;
        if bytes.len() as u64 > LARGEST_NOTE {
            return Err(Error::TooLarge(path.to_string()));
        }
        let hash = ContentHash::of(&bytes);
        let text = String::from_utf8(bytes).map_err(|_| Error::NotText(path.to_string()))?;
        Ok(Note {
            text,
            hash,
            modified: entry.modified_ns / 1_000_000,
        })
    }

    /// Replaces a note's text, if the file is still the version with the hash `base`.
    ///
    /// The file is swapped in one step, so a crash leaves either the old or the new text.
    /// Another program could still write in the instant between the check and the swap.
    /// No ordinary file system can rule that out.
    ///
    /// # Errors
    /// [`Error::Conflict`] if the file was changed or deleted in the meantime.
    pub fn save(&self, path: &NotePath, text: &str, base: &ContentHash) -> Result<ContentHash> {
        let new = ContentHash::of(text.as_bytes());
        let current = match self.read(path) {
            Ok(note) => note.hash,
            Err(Error::NotFound(_) | Error::NotText(_) | Error::TooLarge(_)) => {
                return Err(Error::Conflict(path.to_string()));
            }
            Err(error) => return Err(error),
        };
        // Already there: the same edit arrived another way, or nothing changed.
        // Leaving the file alone keeps its date.
        if current == new {
            return Ok(new);
        }
        if current != *base {
            return Err(Error::Conflict(path.to_string()));
        }
        self.write(&self.locate(path)?, text.as_bytes(), Existing::Replace)?;
        Ok(new)
    }

    /// Creates a note in a folder, adding a number if the name is taken.
    ///
    /// # Errors
    /// If the folder isn't valid or the file can't be written.
    pub fn create(&self, folder: &str, name: &str, text: &str) -> Result<NotePath> {
        self.with_free_name(folder, name, |path| {
            let file = self.locate(path)?;
            make_parent(&file)?;
            self.write(&file, text.as_bytes(), Existing::Refuse)
        })
    }

    /// Moves or renames a note. Links to it aren't updated; [`crate::Workspace::rename`] does that.
    ///
    /// # Errors
    /// [`Error::AlreadyExists`] if another note is there. Nothing is overwritten.
    pub fn rename(&self, from: &NotePath, to: &NotePath) -> Result<()> {
        if from == to {
            return Ok(());
        }
        self.entry(from.clone())?;
        self.locate(to)?;
        // Moves a linked file's link, not what it points to.
        let (old, new) = (self.root.join(from.as_str()), self.root.join(to.as_str()));
        make_parent(&new)?;
        move_file(&old, &new, to.as_str())
    }

    /// Creates a folder, adding a number if the name is taken. Returns its path.
    ///
    /// # Errors
    /// If the name or the parent isn't valid, or the folder can't be created.
    pub fn create_folder(&self, parent: &str, name: &str) -> Result<String> {
        check_name(name)?;
        if !parent.is_empty() {
            self.locate_folder(parent)?;
        }
        self.numbered(parent, name, "", |path| {
            let full = self.root.join(path);
            match fs::create_dir(&full) {
                Ok(()) => Ok(()),
                Err(error) if error.kind() == ErrorKind::AlreadyExists => {
                    Err(Error::AlreadyExists(path.to_owned()))
                }
                Err(error) => Err(error).context("create", &full),
            }
        })
    }

    /// Moves or renames a folder. Links aren't updated; [`crate::Workspace::rename_folder`] does that.
    ///
    /// # Errors
    /// [`Error::AlreadyExists`] if something is there, and [`Error::InvalidPath`] if the
    /// folder would end up inside itself.
    pub(crate) fn rename_folder(&self, from: &str, to: &str) -> Result<()> {
        let old = self.locate_folder(from)?;
        let (parent, name) = to.rsplit_once('/').unwrap_or(("", to));
        check_name(name)?;
        if moved_path(to, from, from).is_some() {
            return Err(Error::InvalidPath(to.to_owned()));
        }
        if !parent.is_empty() {
            self.locate_folder(parent)?;
        }
        let new = self.root.join(to);
        // Renaming would silently replace an empty folder.
        if new.symlink_metadata().is_ok() && !only_case_differs(&old, &new) {
            return Err(Error::AlreadyExists(to.to_owned()));
        }
        fs::rename(&old, &new).context("move", &old)?;
        sync_folder(&new)
    }

    /// Moves a note to the vault's trash. Only the user empties it.
    ///
    /// # Errors
    /// If the note is missing or can't be moved.
    pub fn trash(&self, path: &NotePath) -> Result<Trashed> {
        self.entry(path.clone())?;
        self.discard(Item {
            path: path.to_string(),
            is_folder: false,
            notes: 1,
        })
    }

    /// Moves a file that isn't a note to the trash.
    pub(crate) fn trash_file(&self, path: &str) -> Result<Trashed> {
        self.locate_file(path)?;
        self.discard(Item {
            path: path.to_owned(),
            is_folder: false,
            notes: 0,
        })
    }

    /// Moves a folder and everything in it to the trash.
    ///
    /// # Errors
    /// If the folder is missing or can't be moved.
    pub fn trash_folder(&self, folder: &str) -> Result<Trashed> {
        self.locate_folder(folder)?;
        let notes = self.list()?.notes;
        let inside = |entry: &&Entry| moved_path(entry.path.as_str(), folder, folder).is_some();
        self.discard(Item {
            path: folder.to_owned(),
            is_folder: true,
            notes: notes.iter().filter(inside).count(),
        })
    }

    fn discard(&self, item: Item) -> Result<Trashed> {
        let at = now_ms();
        let id = format!("{}-{}", stamp(at), random_hex::<4>()?);
        let home = self.trash_folder_path().join(&id);
        let target = home.join(&item.path);
        make_parent(&target)?;
        // Written first, so an interrupted move leaves an entry without content, which is
        // ignored, and never content without an entry.
        let info = serde_json::to_vec(&item).map_err(std::io::Error::from);
        let file = home.join(ITEM);
        info.and_then(|info| fs::write(&file, info))
            .context("write", &file)?;
        let source = self.root.join(&item.path);
        if item.is_folder {
            fs::rename(&source, &target).context("move", &source)?;
            sync_folder(&target)?;
        } else {
            move_file(&source, &target, &item.path)?;
        }
        Ok(Trashed {
            id,
            path: item.path,
            is_folder: item.is_folder,
            notes: item.notes,
            at,
        })
    }

    /// Lists what was deleted, newest first.
    ///
    /// # Errors
    /// If the trash can't be read.
    pub fn trashed(&self) -> Result<Vec<Trashed>> {
        let folder = self.trash_folder_path();
        let entries = match fs::read_dir(&folder) {
            Ok(entries) => entries,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(error).context("read", &folder),
        };
        let mut found = Vec::new();
        for entry in entries {
            let name = entry.context("read", &folder)?.file_name();
            found.extend(name.to_str().and_then(|id| self.read_trashed(id)));
        }
        found.sort_by(|a, b| b.at.cmp(&a.at).then_with(|| b.id.cmp(&a.id)));
        Ok(found)
    }

    fn read_trashed(&self, id: &str) -> Option<Trashed> {
        let at = from_stamp(id.get(..20)?)?;
        let home = self.trash_folder_path().join(id);
        let item: Item = serde_json::from_slice(&fs::read(home.join(ITEM)).ok()?).ok()?;
        // The file is inside the vault, so anyone could have written it.
        let valid = is_safe(&item.path);
        let content = home.join(&item.path);
        // Nor may links along the way lead elsewhere.
        let real = content.parent()?.canonicalize().ok()?;
        let here = real.starts_with(&self.root) && content.symlink_metadata().is_ok();
        (valid && here).then_some(Trashed {
            id: id.to_owned(),
            path: item.path,
            is_folder: item.is_folder,
            notes: item.notes,
            at,
        })
    }

    /// Puts something back, with a new name if its old one has been taken since.
    /// Returns where it is now.
    ///
    /// # Errors
    /// [`Error::NotFound`] if the trash has no such item.
    pub fn restore(&self, id: &str) -> Result<Restored> {
        let gone = || Error::NotFound(id.to_owned());
        if !is_safe(id) || id.contains('/') {
            return Err(gone());
        }
        let trashed = self.read_trashed(id).ok_or_else(gone)?;
        let home = self.trash_folder_path().join(id);
        let source = home.join(&trashed.path);
        let (parent, name) = trashed.path.rsplit_once('/').unwrap_or(("", &trashed.path));
        let restored = if trashed.is_folder {
            let path = self.numbered(parent, name, "", |path| {
                let target = self.root.join(path);
                if !parent.is_empty() {
                    self.locate(&NotePath::new(format!("{path}.md"))?)?;
                }
                if target.symlink_metadata().is_ok() {
                    return Err(Error::AlreadyExists(path.to_owned()));
                }
                make_parent(&target)?;
                fs::rename(&source, &target).context("move", &source)
            })?;
            Restored::Folder(path)
        } else if trashed.is_file() {
            let (stem, extension) = split_extension(name);
            Restored::File(self.numbered(parent, stem, extension, |path| {
                let target = self.locate_new(path)?;
                move_file(&source, &target, path)
            })?)
        } else {
            let note = NotePath::new(trashed.path.as_str())?;
            Restored::Note(self.with_free_name(parent, note.name(), |path| {
                self.locate(path)?;
                let target = self.root.join(path.as_str());
                make_parent(&target)?;
                move_file(&source, &target, path.as_str())
            })?)
        };
        // Only empty folders and the description are left. Failing to tidy up loses nothing.
        if let Err(error) = fs::remove_dir_all(&home) {
            tracing::warn!(%error, "could not tidy the trash");
        }
        Ok(restored)
    }

    /// Deletes everything in the trash for good.
    ///
    /// # Errors
    /// If something can't be deleted. Whatever came before it is gone.
    pub fn empty_trash(&self) -> Result<()> {
        let folder = self.trash_folder_path();
        match folder.canonicalize() {
            Ok(real) if real.starts_with(&self.root) => {}
            Ok(_) => return Err(Error::OutsideVault(folder.display().to_string())),
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(error).context("open", &folder),
        }
        // Links inside are removed themselves, not followed.
        fs::remove_dir_all(&folder).context("empty", &folder)
    }

    /// The order the user dragged things into. A damaged file counts as none, since
    /// sorting by name loses nothing but the order.
    #[must_use]
    pub fn order(&self) -> Order {
        fs::read(self.root.join(OWN_FOLDER).join("order.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    pub(crate) fn save_order(&self, order: &Order) -> Result<()> {
        let file = self.root.join(OWN_FOLDER).join("order.json");
        let bytes = serde_json::to_vec_pretty(order)
            .map_err(std::io::Error::from)
            .context("write", &file)?;
        self.write(&file, &bytes, Existing::Replace)
    }

    /// A folder's full path, if it exists, isn't a link and is inside the vault.
    pub(crate) fn locate_folder(&self, folder: &str) -> Result<PathBuf> {
        if !is_safe(folder) {
            return Err(Error::InvalidPath(folder.to_owned()));
        }
        let full = self.root.join(folder);
        match full.canonicalize() {
            Ok(real) if real.starts_with(&self.root) && full.is_dir() && !full.is_symlink() => {
                Ok(full)
            }
            Ok(real) if real.starts_with(&self.root) => Err(Error::NotFound(folder.to_owned())),
            Ok(_) => Err(Error::OutsideVault(folder.to_owned())),
            Err(error) if error.kind() == ErrorKind::NotFound => {
                Err(Error::NotFound(folder.to_owned()))
            }
            Err(error) => Err(error).context("open", &full),
        }
    }

    /// True if a file that isn't necessarily a note exists at a path inside the vault.
    pub(crate) fn has_file(&self, path: &str) -> bool {
        is_safe(path) && self.root.join(path).is_file()
    }

    fn trash_folder_path(&self) -> PathBuf {
        self.root.join(OWN_FOLDER).join("trash")
    }

    /// The real file behind a path, if it is there and inside the vault. The path can come
    /// from a database somebody else wrote.
    pub(crate) fn locate_file(&self, path: &str) -> Result<PathBuf> {
        let file = self.locate_any(path)?;
        if file.is_file() {
            Ok(file)
        } else {
            Err(Error::NotFound(path.to_owned()))
        }
    }

    /// Where a new file can go. Creates its folder.
    fn locate_new(&self, path: &str) -> Result<PathBuf> {
        self.locate_any(path)?;
        let target = self.root.join(path);
        make_parent(&target)?;
        Ok(target)
    }

    /// Puts a finished file in a folder, adding a number if the name is taken. Returns its path.
    pub(crate) fn take_in(
        &self,
        folder: &str,
        name: &str,
        extension: &str,
        copy: &Path,
    ) -> Result<String> {
        let path = self.take_in_unsynced(folder, name, extension, copy)?;
        self.sync_parents([path.as_str()])?;
        Ok(path)
    }

    /// Like [`Vault::take_in`], for many files. Call [`Vault::sync_parents`] when all are there.
    pub(crate) fn take_in_unsynced(
        &self,
        folder: &str,
        name: &str,
        extension: &str,
        copy: &Path,
    ) -> Result<String> {
        self.numbered(folder, name, &format!(".{extension}"), |path| {
            let target = self.locate_new(path)?;
            match shift_file(copy, &target, path) {
                // The folder can be on another disk.
                Err(Error::Io { source, .. }) if source.kind() == ErrorKind::CrossesDevices => {
                    let mut new = File::create_new(&target).context("create", &target)?;
                    File::open(copy)
                        .and_then(|mut from| std::io::copy(&mut from, &mut new))
                        .and_then(|_| new.sync_all())
                        .context("write", &target)
                }
                result => result,
            }
        })
    }

    /// Makes the names of new files survive a power cut.
    pub(crate) fn sync_parents<'a>(&self, paths: impl IntoIterator<Item = &'a str>) -> Result<()> {
        let mut done = BTreeSet::new();
        for path in paths {
            let file = self.root.join(path);
            if done.insert(file.parent().map(Path::to_owned)) {
                sync_folder(&file)?;
            }
        }
        Ok(())
    }

    /// Creates an empty file to write to bit by bit.
    pub(crate) fn create_file(
        &self,
        folder: &str,
        name: &str,
        extension: &str,
    ) -> Result<(String, File)> {
        let path = self.numbered(folder, name, &format!(".{extension}"), |path| {
            let target = self.locate_new(path)?;
            match File::create_new(&target) {
                Ok(_) => Ok(()),
                Err(error) if error.kind() == ErrorKind::AlreadyExists => {
                    Err(Error::AlreadyExists(path.to_owned()))
                }
                Err(error) => Err(error).context("create", &target),
            }
        })?;
        let full = self.root.join(&path);
        let file = File::options()
            .append(true)
            .open(&full)
            .context("open", &full)?;
        Ok((path, file))
    }

    /// Every file under a folder, or in the vault (`""`), that isn't a note or hidden.
    pub(crate) fn files_in(&self, folder: &str) -> Vec<String> {
        let mut found = Vec::new();
        let mut waiting = vec![folder.to_owned()];
        while let Some(folder) = waiting.pop() {
            let full = if folder.is_empty() {
                self.root.clone()
            } else if let Ok(full) = self.locate_folder(&folder) {
                full
            } else {
                continue;
            };
            for entry in fs::read_dir(full).into_iter().flatten().flatten() {
                let (Ok(kind), Some(name)) = (
                    entry.file_type(),
                    entry.file_name().to_str().map(str::to_owned),
                ) else {
                    continue;
                };
                let path = inside(&folder, &name);
                if !is_safe(&path) {
                    continue;
                }
                if kind.is_dir() {
                    waiting.push(path);
                } else if kind.is_file() && strip_extension(&name).is_none() {
                    found.push(path);
                }
            }
        }
        found.sort();
        found
    }

    /// The real file behind a note's path, after following links. It must be inside the vault.
    fn locate(&self, path: &NotePath) -> Result<PathBuf> {
        self.locate_any(path.as_str())
    }

    fn locate_any(&self, path: &str) -> Result<PathBuf> {
        if !is_safe(path) {
            return Err(Error::InvalidPath(path.to_owned()));
        }
        let full = self.root.join(path);
        let outside = || Error::OutsideVault(path.to_string());
        match full.canonicalize() {
            Ok(real) if real.starts_with(&self.root) => Ok(real),
            Ok(_) => Err(outside()),
            Err(error) if error.kind() == ErrorKind::NotFound => {
                // A link to nothing would be followed when written to.
                if full.is_symlink() {
                    return Err(outside());
                }
                let existing = full
                    .ancestors()
                    .skip(1)
                    .find_map(|folder| folder.canonicalize().ok());
                if existing.is_some_and(|folder| folder.starts_with(&self.root)) {
                    Ok(full)
                } else {
                    Err(outside())
                }
            }
            // Part of the path is a file, so the note can't exist.
            Err(error) if error.kind() == ErrorKind::NotADirectory => {
                Err(Error::NotFound(path.to_string()))
            }
            Err(error) => Err(error).context("open", &full),
        }
    }

    /// Runs `act` with `name`, then `name 2` and so on until one is free.
    fn with_free_name(
        &self,
        folder: &str,
        name: &str,
        act: impl Fn(&NotePath) -> Result<()>,
    ) -> Result<NotePath> {
        NotePath::new(self.numbered(folder, name, ".md", |path| act(&NotePath::new(path)?))?)
    }

    fn numbered(
        &self,
        folder: &str,
        name: &str,
        extension: &str,
        act: impl Fn(&str) -> Result<()>,
    ) -> Result<String> {
        let mut number = 1;
        loop {
            let suffix = if number == 1 {
                String::new()
            } else {
                format!(" {number}")
            };
            let path = inside(folder, &format!("{name}{suffix}{extension}"));
            match act(&path) {
                Ok(()) => return Ok(path),
                Err(Error::AlreadyExists(_)) if number < 10_000 => number += 1,
                Err(error) => return Err(error),
            }
        }
    }

    /// Writes a file completely before it appears under its name.
    pub(crate) fn write(&self, target: &Path, bytes: &[u8], existing: Existing) -> Result<()> {
        let scratch = self.root.join(OWN_FOLDER).join("tmp");
        fs::create_dir_all(&scratch).context("create", &scratch)?;
        match write_through(&scratch, target, bytes, existing) {
            // A folder in the vault can be on another disk, where the file can't be moved to.
            Err(Error::Io { source, .. }) if source.kind() == ErrorKind::CrossesDevices => {
                write_through(
                    target.parent().unwrap_or(&self.root),
                    target,
                    bytes,
                    existing,
                )
            }
            result => result,
        }
    }
}

/// What to do when the file being written already exists.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Existing {
    Replace,
    Refuse,
}

fn write_through(scratch: &Path, target: &Path, bytes: &[u8], existing: Existing) -> Result<()> {
    let mut builder = tempfile::Builder::new();
    // Hidden, so it is never mistaken for a note.
    builder.prefix(".quasar-");
    // Without this, new notes could only be read by their owner. The system's usual limits still apply.
    #[cfg(unix)]
    builder.permissions(std::os::unix::fs::PermissionsExt::from_mode(0o666));
    let mut file = builder
        .tempfile_in(scratch)
        .context("create a file in", scratch)?;
    file.write_all(bytes).context("write", target)?;
    if existing == Existing::Replace
        && let Ok(old) = fs::metadata(target)
    {
        file.as_file()
            .set_permissions(old.permissions())
            .context("write", target)?;
    }
    // Without this, a power cut could leave an empty file under the note's name.
    file.as_file().sync_all().context("write", target)?;
    let moved = match existing {
        Existing::Replace => replace(file, target),
        Existing::Refuse => file.persist_noclobber(target),
    };
    match moved {
        Ok(_) => sync_folder(target),
        Err(failed)
            if existing == Existing::Refuse && failed.error.kind() == ErrorKind::AlreadyExists =>
        {
            Err(Error::AlreadyExists(target.display().to_string()))
        }
        Err(failed) => Err(failed.error).context("write", target),
    }
}

/// Puts a finished file in the place of `target`.
///
/// Windows refuses while another program has `target` open. Virus scanners and programs that sync
/// folders do that for a moment, often right after a save, so there it tries again for half a second.
pub(crate) fn replace(
    mut file: tempfile::NamedTempFile,
    target: &Path,
) -> std::result::Result<File, tempfile::PersistError> {
    /// Windows' own number for a file that another program is using.
    const IN_USE: i32 = 32;
    let mut tries = if cfg!(windows) { 25 } else { 0 };
    loop {
        match file.persist(target) {
            Err(failed)
                if tries > 0
                    && (failed.error.kind() == ErrorKind::PermissionDenied
                        || failed.error.raw_os_error() == Some(IN_USE)) =>
            {
                tries -= 1;
                file = failed.file;
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            done => return done,
        }
    }
}

/// Makes the file's new name survive a power cut. Only Unix needs this and allows it.
fn sync_folder(file: &Path) -> Result<()> {
    #[cfg(unix)]
    if let Some(folder) = file.parent() {
        File::open(folder)
            .and_then(|open| open.sync_all())
            .context("write", folder)?;
    }
    #[cfg(not(unix))]
    let _ = file;
    Ok(())
}

fn make_parent(file: &Path) -> Result<()> {
    file.parent().map_or(Ok(()), |folder| {
        fs::create_dir_all(folder).context("create", folder)
    })
}

fn move_file(from: &Path, to: &Path, name: &str) -> Result<()> {
    shift_file(from, to, name)?;
    sync_folder(to)
}

/// Moves a file without replacing another. Plain renaming would silently overwrite it.
fn shift_file(from: &Path, to: &Path, name: &str) -> Result<()> {
    let taken = || Err(Error::AlreadyExists(name.to_owned()));
    // Giving the file its second name fails if that name is taken. A crash halfway leaves
    // both names, never neither.
    match fs::hard_link(from, to) {
        Ok(()) => {
            return fs::remove_file(from).context("move", from);
        }
        Err(error) if error.kind() == ErrorKind::AlreadyExists && !only_case_differs(from, to) => {
            return taken();
        }
        // Some file systems have no second names. There, check and then move.
        Err(error) if error.kind() != ErrorKind::AlreadyExists && to.symlink_metadata().is_ok() => {
            return taken();
        }
        Err(_) => {}
    }
    fs::rename(from, to).context("move", from)
}

/// On systems that ignore case, `note.md` already exists when renaming it to `Note.md`.
fn only_case_differs(from: &Path, to: &Path) -> bool {
    let same_name = from.to_string_lossy().to_lowercase() == to.to_string_lossy().to_lowercase();
    same_name && matches!((from.canonicalize(), to.canonicalize()), (Ok(a), Ok(b)) if a == b)
}

/// The extension keeps its dot and is empty if there is none.
pub(crate) fn split_extension(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(at) if at > 0 => name.split_at(at),
        _ => (name, ""),
    }
}

/// A path inside a folder, or at the top if the folder is empty.
pub(crate) fn inside(folder: &str, name: &str) -> String {
    if folder.is_empty() {
        name.to_owned()
    } else {
        format!("{folder}/{name}")
    }
}

/// Refuses folder names that don't work on every system or inside a `[[link]]`.
fn check_name(name: &str) -> Result<()> {
    if file_name_for(name) == name {
        Ok(())
    } else {
        Err(Error::InvalidName(name.to_owned()))
    }
}

fn missing(error: std::io::Error, path: &NotePath, action: &'static str, file: &Path) -> Error {
    if error.kind() == ErrorKind::NotFound {
        Error::NotFound(path.to_string())
    } else {
        Error::Io {
            action,
            path: file.to_owned(),
            source: error,
        }
    }
}

fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    bytes
        .iter()
        .fold(String::with_capacity(bytes.len() * 2), |mut text, byte| {
            // Writing to a string can't fail.
            let _ = write!(text, "{byte:02x}");
            text
        })
}

pub(crate) fn random_hex<const N: usize>() -> Result<String> {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes)?;
    Ok(hex(&bytes))
}

#[cfg(test)]
mod tests;
