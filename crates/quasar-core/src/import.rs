//! Looks through notes from elsewhere and copies them next to the vault's own files.
//!
//! Nothing in a folder or zip is trusted: names can lead outside, sizes can lie, and files
//! can be something other than their name says. [`Workspace`](crate::Workspace) puts what
//! comes out of here into the vault.

use std::collections::BTreeSet;
use std::fs::{self, File};
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use serde::Serialize;
use tempfile::TempDir;
use zip::ZipArchive;
use zip::result::ZipError;

use crate::error::IoContext;
use crate::library::{Kind, LARGEST_FILE, hash_file, kind_by_name, recognize_file};
use crate::markdown::{self, CardKind, LinkStyle};
use crate::vault::{
    ContentHash, LARGEST_NOTE, NotePath, OWN_FOLDER, file_name_for, inside, is_safe,
    split_extension,
};
use crate::{Error, Result};

/// A zip can claim to be small and unpack to anything.
pub const LARGEST_ARCHIVE: u64 = 4 * 1024 * 1024 * 1024;
/// Far above any collection of notes. Stops someone who picks their whole disk.
const MOST_FILES: usize = 50_000;
const DEEPEST: usize = 32;
/// Left free on the disk, for the databases.
const SPARE: u64 = 16 * 1024 * 1024;

/// What the user picked.
#[derive(Clone, Debug)]
pub enum Source {
    /// A folder with everything in it.
    Folder(PathBuf),
    /// Single files. Zips are unpacked.
    Files(Vec<PathBuf>),
}

/// Why a file isn't imported.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "types", derive(ts_rs::TS))]
pub enum LeftReason {
    /// Quasar can't show this kind of file.
    Unsupported,
    /// It isn't what its name says.
    Disguised,
    /// It is larger than a note or a Library file can be.
    TooLarge,
    /// A note that isn't UTF-8.
    NotText,
    /// Its name can't be used, or leads out of the folder.
    BadName,
    /// It is a link to another place.
    Link,
    /// It couldn't be read.
    Unreadable,
}

/// A file that isn't imported.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "types", derive(ts_rs::TS))]
pub struct Left {
    /// Its path in what the user picked.
    pub name: String,
    /// Why.
    pub reason: LeftReason,
}

#[derive(Clone, Debug)]
pub(crate) struct Arrival {
    source: PathBuf,
    /// Where it goes, relative to the folder it is imported into.
    pub(crate) path: String,
    /// Nothing for a note.
    pub(crate) kind: Option<Kind>,
    pub(crate) size: u64,
    /// Only for notes, which were read anyway.
    pub(crate) hash: Option<ContentHash>,
}

/// What there is to import. Dropping it deletes what was unpacked.
#[derive(Debug)]
pub struct Found {
    name: String,
    from: PathBuf,
    loose: bool,
    pub(crate) arrivals: Vec<Arrival>,
    left: Vec<Left>,
    cards: usize,
    with_blocks: usize,
    unpacked: Option<TempDir>,
}

impl Found {
    /// A name for a folder to put it in, safe on every system.
    #[must_use]
    pub fn name(&self) -> &str {
        &self.name
    }
    /// What the user picked, or the folder it is in if they picked several files.
    #[must_use]
    pub fn from(&self) -> &Path {
        &self.from
    }
    /// True if it is single files and not a folder or zip.
    #[must_use]
    pub fn is_loose(&self) -> bool {
        self.loose
    }
    /// How many notes there are.
    #[must_use]
    pub fn notes(&self) -> usize {
        self.arrivals.iter().filter(|a| a.kind.is_none()).count()
    }
    /// How many files of a kind there are.
    #[must_use]
    pub fn files(&self, kind: Kind) -> usize {
        self.arrivals
            .iter()
            .filter(|a| a.kind == Some(kind))
            .count()
    }
    /// How many folders hold them.
    #[must_use]
    pub fn folders(&self) -> usize {
        let folders: BTreeSet<&str> = self
            .arrivals
            .iter()
            .flat_map(|a| a.path.match_indices('/').map(|(at, _)| &a.path[..at]))
            .collect();
        folders.len()
    }
    /// How many flashcards are in the notes.
    #[must_use]
    pub fn cards(&self) -> usize {
        self.cards
    }
    /// How many notes have interactive blocks.
    #[must_use]
    pub fn with_blocks(&self) -> usize {
        self.with_blocks
    }
    /// What isn't imported.
    #[must_use]
    pub fn left(&self) -> &[Left] {
        &self.left
    }

    /// Read when it is needed. Most files don't share their name with another.
    pub(crate) fn hash_of(&self, arrival: &Arrival) -> Result<ContentHash> {
        hash_file(&arrival.source)
    }

    fn leave(&mut self, name: impl Into<String>, reason: LeftReason) {
        self.left.push(Left {
            name: name.into(),
            reason,
        });
    }

    fn consider(&mut self, source: &Path, path: &str) {
        match self.classify(source, path) {
            Ok(Ok(arrival)) => self.arrivals.push(arrival),
            Ok(Err(reason)) => self.leave(path, reason),
            Err(error) => {
                tracing::warn!(%error, "left a file out of an import");
                self.leave(path, LeftReason::Unreadable);
            }
        }
    }

    fn classify(&mut self, source: &Path, path: &str) -> Result<Result<Arrival, LeftReason>> {
        if !is_safe(path) {
            return Ok(Err(LeftReason::BadName));
        }
        let size = fs::metadata(source).context("read", source)?.len();
        let arrival = |kind, hash| Arrival {
            source: source.to_owned(),
            path: path.to_owned(),
            kind,
            size,
            hash,
        };
        if NotePath::new(path).is_ok() {
            let text = match read_note(source)? {
                Ok(text) => text,
                Err(reason) => return Ok(Err(reason)),
            };
            let note = markdown::read(&text);
            self.cards += note
                .cards
                .iter()
                .filter(|card| card.kind == CardKind::Flashcard)
                .count();
            self.with_blocks += usize::from(note.has_blocks);
            return Ok(Ok(arrival(None, Some(ContentHash::of(text.as_bytes())))));
        }
        Ok(match file_kind(source, path, size)? {
            Ok(kind) => Ok(arrival(Some(kind), None)),
            Err(reason) => Err(reason),
        })
    }

    /// Copies everything into a folder of the vault's own. The vault itself doesn't change.
    ///
    /// Apart from [`Workspace`](crate::Workspace), so that it doesn't hold everything else
    /// up. `progress` gets the number of files copied and the number to copy.
    ///
    /// # Errors
    /// [`Error::Stopped`] if `stop` was set, [`Error::NoRoom`], or [`Error::Conflict`] if a
    /// file changed after it was looked at. No copy is left behind.
    pub fn stage(
        &self,
        root: &Path,
        stop: &AtomicBool,
        mut progress: impl FnMut(usize, usize),
    ) -> Result<StagedImport> {
        if self.unpacked.is_none() {
            check_room(root, self.arrivals.iter().map(|a| a.size).sum())?;
        }
        let folder = scratch(root)?;
        let mut files = Vec::with_capacity(self.arrivals.len());
        for (at, arrival) in self.arrivals.iter().enumerate() {
            check(stop)?;
            progress(at, self.arrivals.len());
            let copy = folder.path().join(at.to_string());
            // What was unpacked is Quasar's own already and only needs another name.
            if self.unpacked.is_none() || fs::hard_link(&arrival.source, &copy).is_err() {
                copy_file(&arrival.source, &copy, stop)?;
            }
            files.push(arrival.ready(copy)?);
        }
        progress(files.len(), files.len());
        Ok(StagedImport {
            name: self.name.clone(),
            files,
            _folder: folder,
        })
    }
}

impl Arrival {
    /// Checks the copy, since the original could have been swapped after it was looked at.
    fn ready(&self, copy: PathBuf) -> Result<Ready> {
        let changed = || Error::Conflict(self.path.clone());
        let mut links = Vec::new();
        let hash = if self.kind.is_none() {
            let text = read_note(&copy)?.map_err(|_| changed())?;
            links.extend(
                markdown::read(&text)
                    .links
                    .into_iter()
                    .map(|link| (link.target, link.style)),
            );
            ContentHash::of(text.as_bytes())
        } else {
            let size = fs::metadata(&copy).context("read", &copy)?.len();
            if file_kind(&copy, &self.path, size)? != self.kind.ok_or(LeftReason::Unsupported) {
                return Err(changed());
            }
            hash_file(&copy)?
        };
        Ok(Ready {
            copy,
            path: self.path.clone(),
            kind: self.kind,
            hash,
            links,
        })
    }
}

#[derive(Debug)]
pub(crate) struct Ready {
    pub(crate) copy: PathBuf,
    pub(crate) path: String,
    pub(crate) kind: Option<Kind>,
    pub(crate) hash: ContentHash,
    pub(crate) links: Vec<(String, LinkStyle)>,
}

/// Copies on their way into the vault. Dropping it deletes those that didn't get there.
#[derive(Debug)]
pub struct StagedImport {
    pub(crate) name: String,
    pub(crate) files: Vec<Ready>,
    _folder: TempDir,
}

/// Looks through what the user picked. Only zips are copied, because looking into them means
/// unpacking them.
///
/// # Errors
/// [`Error::NothingToImport`], [`Error::OwnVault`], [`Error::TooMany`], [`Error::NoRoom`] and
/// the errors about zips. [`Error::Stopped`] if `stop` was set.
pub fn look(root: &Path, source: &Source, stop: &AtomicBool) -> Result<Found> {
    let (from, name) = match source {
        Source::Folder(folder) => (folder.clone(), shown_name(folder)),
        Source::Files(files) => match files.as_slice() {
            [] => return Err(Error::NothingToImport(String::new())),
            [file] => (
                file.clone(),
                split_extension(&shown_name(file)).0.to_owned(),
            ),
            [file, ..] => (
                file.parent().unwrap_or(file).to_owned(),
                "Imported".to_owned(),
            ),
        },
    };
    let mut found = Found {
        name: file_name_for(&name),
        from,
        loose: false,
        arrivals: Vec::new(),
        left: Vec::new(),
        cards: 0,
        with_blocks: 0,
        unpacked: None,
    };
    match source {
        Source::Folder(folder) => {
            let real = folder.canonicalize().context("open", folder)?;
            if real.starts_with(root) || root.starts_with(&real) {
                return Err(Error::OwnVault(name));
            }
            walk(&mut found, &real, "", stop)?;
        }
        Source::Files(files) => {
            let archives = files.iter().filter(|file| is_archive(file)).count();
            found.loose = archives == 0;
            let alone = files.len() == 1;
            let mut unpacked = 0;
            for (at, file) in files.iter().enumerate() {
                check(stop)?;
                let name = shown_name(file);
                if !is_archive(file) {
                    found.consider(file, &name);
                    continue;
                }
                let home = match &found.unpacked {
                    Some(home) => home.path().to_owned(),
                    None => found.unpacked.insert(scratch(root)?).path().to_owned(),
                };
                let target = home.join(at.to_string());
                fs::create_dir(&target).context("create", &target)?;
                unpack(&mut found, file, &target, root, &mut unpacked, stop)?;
                let folder = if alone {
                    String::new()
                } else {
                    file_name_for(split_extension(&name).0)
                };
                walk(&mut found, &only_folder(target), &folder, stop)?;
            }
        }
    }
    if found.arrivals.is_empty() {
        return Err(Error::NothingToImport(shown_name(&found.from)));
    }
    found.arrivals.sort_by(|a, b| a.path.cmp(&b.path));
    found.left.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(found)
}

fn shown_name(path: &Path) -> String {
    path.file_name().map_or_else(
        || path.display().to_string(),
        |name| name.to_string_lossy().into_owned(),
    )
}

/// Finds everything below a folder. Hidden files stay behind without a word: they belong to
/// the program that wrote the notes.
fn walk(found: &mut Found, root: &Path, prefix: &str, stop: &AtomicBool) -> Result<()> {
    let mut waiting = vec![(root.to_owned(), prefix.to_owned(), 0)];
    while let Some((folder, prefix, depth)) = waiting.pop() {
        let entries = match fs::read_dir(&folder) {
            Ok(entries) => entries,
            Err(error) if depth == 0 => return Err(error).context("read", &folder),
            Err(_) => {
                found.leave(prefix, LeftReason::Unreadable);
                continue;
            }
        };
        for entry in entries {
            check(stop)?;
            let entry = entry.context("read", &folder)?;
            let name = entry.file_name();
            // macOS adds the last one to its zips.
            if name.as_encoded_bytes().starts_with(b".") || name == "__MACOSX" {
                continue;
            }
            let path = inside(&prefix, &name.to_string_lossy());
            if name.to_str().is_none() {
                found.leave(path, LeftReason::BadName);
                continue;
            }
            let kind = entry.file_type().context("read", &folder)?;
            if kind.is_dir() {
                if depth >= DEEPEST {
                    return Err(Error::TooMany(shown_name(&found.from)));
                }
                waiting.push((entry.path(), path, depth + 1));
            } else if kind.is_file() {
                if found.arrivals.len() + found.left.len() >= MOST_FILES {
                    return Err(Error::TooMany(shown_name(&found.from)));
                }
                found.consider(&entry.path(), &path);
            } else {
                found.leave(path, LeftReason::Link);
            }
        }
    }
    Ok(())
}

fn read_note(file: &Path) -> Result<Result<String, LeftReason>> {
    let mut bytes = Vec::new();
    File::open(file)
        .and_then(|open| open.take(LARGEST_NOTE + 1).read_to_end(&mut bytes))
        .context("read", file)?;
    if bytes.len() as u64 > LARGEST_NOTE {
        return Ok(Err(LeftReason::TooLarge));
    }
    Ok(String::from_utf8(bytes).map_err(|_| LeftReason::NotText))
}

/// What a file is, if its name and its contents agree on it.
fn file_kind(file: &Path, path: &str, size: u64) -> Result<Result<Kind, LeftReason>> {
    let Some(claimed) = kind_by_name(path) else {
        return Ok(Err(LeftReason::Unsupported));
    };
    if size > LARGEST_FILE {
        return Ok(Err(LeftReason::TooLarge));
    }
    Ok(match recognize_file(file)? {
        Some(real) if real.kind == claimed => Ok(claimed),
        _ => Err(LeftReason::Disguised),
    })
}

fn is_archive(file: &Path) -> bool {
    file.extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("zip"))
}

/// Many zips hold one folder with everything in it. Nobody wants that folder twice.
fn only_folder(root: PathBuf) -> PathBuf {
    let mut entries = fs::read_dir(&root).into_iter().flatten().flatten();
    match (entries.next(), entries.next()) {
        (Some(only), None) if only.file_type().is_ok_and(|kind| kind.is_dir()) => only.path(),
        _ => root,
    }
}

/// Unpacks what could be imported. `total` counts the bytes of every zip so far.
fn unpack(
    found: &mut Found,
    file: &Path,
    target: &Path,
    root: &Path,
    total: &mut u64,
    stop: &AtomicBool,
) -> Result<()> {
    let name = shown_name(file);
    let broken = |error: ZipError| match error {
        ZipError::Io(source) if source.kind() != ErrorKind::UnexpectedEof => Error::Io {
            action: "read",
            path: file.to_owned(),
            source,
        },
        _ => Error::BadArchive(name.clone()),
    };
    let too_large = || Error::ArchiveTooLarge(name.clone());
    let open = File::open(file).context("read", file)?;
    let mut archive = ZipArchive::new(std::io::BufReader::new(open)).map_err(broken)?;
    if archive.len() > MOST_FILES {
        return Err(Error::TooMany(name));
    }

    // First by what the zip says, so that nothing is unpacked in vain.
    let mut wanted = Vec::new();
    let mut claimed = *total;
    for at in 0..archive.len() {
        let entry = archive.by_index_raw(at).map_err(broken)?;
        // Some Windows programs write them the wrong way round.
        let path = match entry.name() {
            Ok(name) => name.replace('\\', "/"),
            Err(_) => {
                let shown = String::from_utf8_lossy(entry.name_raw()).into_owned();
                found.leave(shown, LeftReason::BadName);
                continue;
            }
        };
        let hidden = |part: &str| part == "__MACOSX" || (part.starts_with('.') && part != "..");
        if entry.is_dir() || path.ends_with('/') || path.split('/').any(hidden) {
            continue;
        }
        if entry.encrypted() {
            return Err(Error::LockedArchive(name));
        }
        if path.matches('/').count() > DEEPEST {
            return Err(Error::TooMany(name));
        }
        let limit = if NotePath::new(path.as_str()).is_ok() {
            Some(LARGEST_NOTE)
        } else {
            kind_by_name(&path).map(|_| LARGEST_FILE)
        };
        let reason = if entry.is_symlink() {
            LeftReason::Link
        } else if !is_safe(&path) {
            LeftReason::BadName
        } else if limit.is_none() {
            LeftReason::Unsupported
        } else if limit.is_some_and(|limit| entry.size() > limit) {
            LeftReason::TooLarge
        } else {
            claimed = claimed.saturating_add(entry.size());
            wanted.push((at, path));
            continue;
        };
        found.leave(path, reason);
    }
    if claimed > LARGEST_ARCHIVE {
        return Err(too_large());
    }
    check_room(root, claimed - *total)?;

    for (at, path) in wanted {
        let to = target.join(&path);
        let made = to.parent().map_or(Ok(()), fs::create_dir_all);
        let mut out = match made.and_then(|()| File::create_new(&to)) {
            Ok(out) => out,
            // Two entries share a name, or a name is too long for the disk.
            Err(error)
                if matches!(
                    error.kind(),
                    ErrorKind::AlreadyExists
                        | ErrorKind::NotADirectory
                        | ErrorKind::InvalidFilename
                ) =>
            {
                found.leave(path, LeftReason::BadName);
                continue;
            }
            Err(error) => return Err(error).context("create", &to),
        };
        let mut entry = archive.by_index(at).map_err(broken)?;
        // The size in the zip can be a lie, so what comes out is counted too.
        let mut size = 0;
        let mut buffer = vec![0; 128 * 1024];
        loop {
            check(stop)?;
            let read = entry
                .read(&mut buffer)
                .map_err(|_| Error::BadArchive(name.clone()))?;
            let part = buffer.get(..read).unwrap_or_default();
            if part.is_empty() {
                break;
            }
            size += part.len() as u64;
            *total += part.len() as u64;
            if *total > LARGEST_ARCHIVE || size > LARGEST_FILE {
                return Err(too_large());
            }
            out.write_all(part).context("write", &to)?;
        }
        out.sync_all().context("write", &to)?;
    }
    Ok(())
}

pub(crate) fn check(stop: &AtomicBool) -> Result<()> {
    if stop.load(Ordering::Relaxed) {
        Err(Error::Stopped)
    } else {
        Ok(())
    }
}

/// A folder for unfinished files, on the same disk as the vault.
fn scratch(root: &Path) -> Result<TempDir> {
    let home = root.join(OWN_FOLDER).join("tmp");
    fs::create_dir_all(&home).context("create", &home)?;
    tempfile::Builder::new()
        .prefix(".quasar-import-")
        .tempdir_in(&home)
        .context("create a folder in", &home)
}

fn copy_file(from: &Path, to: &Path, stop: &AtomicBool) -> Result<()> {
    let mut source = File::open(from).context("read", from)?;
    // Made anew and not cloned, so that odd permissions don't come along.
    let mut copy = File::create_new(to).context("create", to)?;
    let mut buffer = vec![0; 256 * 1024];
    let mut total = 0;
    loop {
        check(stop)?;
        let read = source.read(&mut buffer).context("read", from)?;
        let part = buffer.get(..read).unwrap_or_default();
        if part.is_empty() {
            break;
        }
        total += part.len() as u64;
        // It may have grown since it was looked at.
        if total > LARGEST_FILE {
            return Err(Error::TooLarge(shown_name(from)));
        }
        copy.write_all(part).context("write", to)?;
    }
    copy.sync_all().context("write", to)
}

/// Says no before the disk is full, which would stop more than the import.
pub(crate) fn check_room(folder: &Path, size: u64) -> Result<()> {
    let needed = size.saturating_add(SPARE);
    match free_space(folder) {
        Some(free) if free < needed => Err(Error::NoRoom { needed, free }),
        _ => Ok(()),
    }
}

#[cfg(unix)]
fn free_space(folder: &Path) -> Option<u64> {
    let disk = rustix::fs::statvfs(folder).ok()?;
    Some(disk.f_bavail.saturating_mul(disk.f_frsize))
}
#[cfg(windows)]
#[allow(unsafe_code)]
fn free_space(folder: &Path) -> Option<u64> {
    use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    use windows::core::HSTRING;

    let mut free = 0;
    // SAFETY: the name and `free` outlive the call.
    unsafe {
        GetDiskFreeSpaceExW(&HSTRING::from(folder), Some(&raw mut free), None, None).ok()?;
    }
    Some(free)
}
#[cfg(not(any(unix, windows)))]
fn free_space(_folder: &Path) -> Option<u64> {
    None
}
