//! The Library's files and what the user said about them.

use std::fs::{self, File};
use std::io::{ErrorKind, Write as _};
use std::path::PathBuf;

use super::Workspace;
use crate::error::IoContext;
use crate::index::{join, name_of};
use crate::library::{
    Details, FOLDER, Kind, LARGEST_COVER, LARGEST_FILE, LibraryItem, SoundFormat, Staged, Stored,
    details_of, hash_file, recognize_file,
};
use crate::markdown::{self, LinkStyle, percent_decode};
use crate::order::moved_path;
use crate::preferences::is_color;
use crate::time::now_ms;
use crate::vault::{Listing, NotePath, Trashed, random_hex, split_extension};
use crate::{Error, Result};

/// Names items in the trash that belong to the Library. No other entry starts like this.
const IN_TRASH: &str = "library-";

/// What came of adding a file.
#[derive(Clone, Debug, PartialEq)]
pub enum Added {
    /// It is new.
    New(LibraryItem),
    /// The Library has this very file already.
    Known(LibraryItem),
}

/// A place in a Library item, such as a passage of a PDF.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[cfg_attr(feature = "types", derive(ts_rs::TS))]
pub struct Place {
    /// The item.
    pub id: String,
    /// Counted from 1.
    pub page: Option<u32>,
    /// Words to look for on the page.
    pub quote: Option<String>,
}

/// A link to a Library item in a note.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[cfg_attr(feature = "types", derive(ts_rs::TS))]
pub struct ItemLink {
    /// The note.
    pub path: String,
    /// Its title.
    pub title: String,
    /// The text around the link.
    pub excerpt: String,
    /// The page the link names.
    pub page: Option<u32>,
    /// The words it leads to, which makes them a highlight.
    pub quote: Option<String>,
    /// The highlight's color, as `#rrggbb`.
    pub color: Option<String>,
    /// The moment in a video, in seconds.
    pub time: Option<u32>,
}

/// A recording that isn't finished. Its file grows in the Library, so that a crash leaves
/// everything said so far.
#[derive(Debug)]
pub(super) struct Recording {
    path: String,
    file: File,
    size: u64,
}

impl Workspace {
    /// Everything in the Library, newest first.
    ///
    /// Files that were put into its folder outside Quasar are added, and so are PDFs that a
    /// note names, wherever they are. If a file was moved or
    /// renamed there, its item follows.
    ///
    /// # Errors
    /// If the database can't be read or written.
    pub fn library(&mut self) -> Result<Vec<LibraryItem>> {
        let mut all = self.store.library()?;
        all.retain(|stored| stored.deleted_at.is_none());
        for stored in &mut all {
            stored.item.missing = self.is_missing(&stored.item);
        }
        let mut arrived = Vec::new();
        let mut paths: Vec<(String, Option<String>)> = self
            .vault
            .files_in(FOLDER)
            .into_iter()
            .map(|path| (path, None))
            .collect();
        for (path, topic) in self.named_pdfs()? {
            match paths.iter_mut().find(|(known, _)| *known == path) {
                Some((_, known)) => *known = topic,
                None => paths.push((path, topic)),
            }
        }
        for (path, topic) in paths {
            let known = |s: &Stored| s.item.file.as_ref() == Some(&path);
            let recording = self.recording.as_ref().is_some_and(|r| r.path == path);
            if recording || all.iter().any(known) {
                continue;
            }
            match self.adopt(&path, topic, &mut all) {
                Ok(stored) => arrived.extend(stored),
                // One unreadable file must not hide the rest.
                Err(error) => tracing::warn!(%error, "could not add a file to the Library"),
            }
        }
        all.extend(arrived);
        all.sort_by(|a, b| (b.item.added, &a.item.id).cmp(&(a.item.added, &b.item.id)));
        Ok(all.into_iter().map(|stored| stored.item).collect())
    }

    fn is_missing(&self, item: &LibraryItem) -> bool {
        item.file
            .as_ref()
            .is_some_and(|path| self.vault.locate_file(path).is_err())
    }

    fn adopt(
        &self,
        path: &str,
        topic: Option<String>,
        all: &mut [Stored],
    ) -> Result<Option<Stored>> {
        let file = self.vault.locate_file(path)?;
        let Some(found) = recognize_file(&file)? else {
            return Ok(None);
        };
        let size = fs::metadata(&file).context("read", &file)?.len();
        if size > LARGEST_FILE {
            return Ok(None);
        }
        let hash = Some(hash_file(&file)?.as_str().to_owned());
        if let Some(lost) = all.iter_mut().find(|s| s.item.missing && s.hash == hash) {
            lost.item.file = Some(path.to_owned());
            lost.item.missing = false;
            self.store.save_library_item(lost)?;
            return Ok(None);
        }
        let name = path.rsplit('/').next().unwrap_or(path);
        let stored = Stored {
            item: LibraryItem {
                id: new_id()?,
                details: Details {
                    topic,
                    ..details_of(found, split_extension(name).0, name)
                },
                file: Some(path.to_owned()),
                missing: false,
                added: now_ms(),
            },
            hash,
            deleted_at: None,
            trash_id: None,
        };
        self.store.save_library_item(&stored)?;
        Ok(Some(stored))
    }

    /// Every folder to show next to the notes. The Library's own folder is left out while it
    /// only holds files, because those are in the Library.
    #[must_use]
    pub fn note_folders(&self, listing: &Listing) -> Vec<String> {
        let within = |path: &str| moved_path(path, FOLDER, FOLDER).is_some();
        let has_notes = listing.notes.iter().any(|note| within(note.path.as_str()));
        let hide = !has_notes && !self.vault.files_in(FOLDER).is_empty();
        listing
            .folders
            .iter()
            .filter(|folder| !(hide && within(folder)))
            .cloned()
            .collect()
    }

    fn library_row(&self, id: &str) -> Result<Stored> {
        self.store
            .library_item(id)?
            .ok_or_else(|| Error::NotFound("a Library item".to_owned()))
    }

    /// Adds something that has no file.
    ///
    /// # Errors
    /// If the database can't be written.
    pub fn add_to_library(&mut self, details: Details) -> Result<LibraryItem> {
        self.insert(details, None, None)
    }

    pub(super) fn insert(
        &self,
        mut details: Details,
        file: Option<String>,
        hash: Option<String>,
    ) -> Result<LibraryItem> {
        details.repair();
        let stored = Stored {
            item: LibraryItem {
                id: new_id()?,
                details,
                file,
                missing: false,
                added: now_ms(),
            },
            hash,
            deleted_at: None,
            trash_id: None,
        };
        self.store.save_library_item(&stored)?;
        Ok(stored.item)
    }

    /// Adds a file that [`stage`](crate::library::stage) copied.
    ///
    /// # Errors
    /// If the file can't be moved into the Library or the database can't be written.
    pub fn add_file(&mut self, staged: Staged, topic: Option<String>) -> Result<Added> {
        let known = self.library()?;
        let hash = staged.hash.as_str().to_owned();
        for item in known {
            if !item.missing && self.library_row(&item.id)?.hash.as_ref() == Some(&hash) {
                return Ok(Added::Known(item));
            }
        }
        let path = self.vault.take_in(
            FOLDER,
            &staged.name,
            staged.found.extension,
            staged.copy.path(),
        )?;
        let (stem, _) = split_extension(&staged.full_name);
        let details = Details {
            topic,
            ..details_of(staged.found, stem, &staged.full_name)
        };
        Ok(Added::New(self.insert(details, Some(path), Some(hash))?))
    }

    /// Changes what the user said about an item. A file can't become another kind of thing.
    ///
    /// # Errors
    /// [`Error::NotFound`] if it isn't in the Library any more.
    pub fn update_library_item(&mut self, id: &str, mut details: Details) -> Result<()> {
        let mut stored = self.library_row(id)?;
        details.repair();
        if stored.item.file.is_some() {
            details.kind = stored.item.details.kind;
            details.url = None;
        }
        stored.item.details = details;
        self.store.save_library_item(&stored)
    }

    /// Moves an item and its file to the trash. Returns its name there.
    ///
    /// # Errors
    /// If it isn't in the Library or its file can't be moved.
    pub fn remove_from_library(&mut self, id: &str) -> Result<String> {
        let mut stored = self.library_row(id)?;
        if stored.deleted_at.is_none() {
            stored.trash_id = match &stored.item.file {
                Some(path) if !self.is_missing(&stored.item) => {
                    Some(self.vault.trash_file(path)?.id)
                }
                _ => None,
            };
            stored.deleted_at = Some(now_ms());
            self.store.save_library_item(&stored)?;
        }
        Ok(format!("{IN_TRASH}{id}"))
    }

    /// Puts an item back, or does nothing if the name isn't one the Library uses.
    pub(super) fn restore_to_library(&mut self, id: &str) -> Result<Option<LibraryItem>> {
        let Some(id) = id.strip_prefix(IN_TRASH) else {
            return Ok(None);
        };
        let mut stored = self.library_row(id)?;
        if let Some(trash_id) = stored.trash_id.take()
            && let crate::vault::Restored::File(path) = self.vault.restore(&trash_id)?
        {
            stored.item.file = Some(path);
        }
        stored.deleted_at = None;
        self.store.save_library_item(&stored)?;
        Ok(Some(stored.item))
    }

    /// Deletes everything in the trash for good.
    ///
    /// # Errors
    /// If something can't be deleted. Whatever came before it is gone.
    pub fn empty_trash(&mut self) -> Result<()> {
        self.vault.empty_trash()?;
        for stored in self.store.library()? {
            if stored.deleted_at.is_some() {
                let _ = fs::remove_file(self.cover_file(&stored.item.id));
            }
        }
        self.store.empty_library_trash()
    }

    /// Everything in the trash, newest first. Items of the Library come with their title.
    ///
    /// # Errors
    /// If the trash or the database can't be read.
    pub fn trashed(&self) -> Result<Vec<(Trashed, Option<LibraryItem>)>> {
        let mut files = self.vault.trashed()?;
        let mut items = Vec::new();
        for stored in self.store.library()? {
            let Some(at) = stored.deleted_at else {
                continue;
            };
            files.retain(|file| stored.trash_id.as_ref() != Some(&file.id));
            let entry = Trashed {
                id: format!("{IN_TRASH}{}", stored.item.id),
                path: stored.item.file.clone().unwrap_or_default(),
                is_folder: false,
                notes: 0,
                at,
            };
            items.push((entry, Some(stored.item)));
        }
        items.extend(files.into_iter().map(|file| (file, None)));
        items.sort_by(|(a, _), (b, _)| b.at.cmp(&a.at).then_with(|| b.id.cmp(&a.id)));
        Ok(items)
    }

    /// Keeps items with their files when a folder moves.
    pub(super) fn library_follows(&self, from: &str, to: &str) -> Result<()> {
        for mut stored in self.store.library()? {
            let moved = stored.item.file.as_deref();
            if let Some(new) = moved.and_then(|path| moved_path(path, from, to)) {
                stored.item.file = Some(new);
                self.store.save_library_item(&stored)?;
            }
        }
        Ok(())
    }

    /// Finds what a link in a note leads to, if it is in the Library. The path of a Markdown
    /// link counts from the note, as in other programs, or else from the top of the vault.
    ///
    /// # Errors
    /// If the database can't be read.
    pub fn follow_library_link(
        &mut self,
        from: &NotePath,
        target: &str,
        style: LinkStyle,
    ) -> Result<Option<Place>> {
        let mut items = self.in_library()?;
        let path = match style {
            LinkStyle::Wiki => self.file_for(from, target, style),
            LinkStyle::Markdown => file_meant(&items, from, target),
        };
        let Some(path) = path else {
            return Ok(None);
        };
        let holds = |stored: &Stored| stored.item.file.as_ref() == Some(&path);
        if style == LinkStyle::Wiki && !items.iter().any(holds) {
            // The note may have named it only a moment ago.
            self.library()?;
            items = self.in_library()?;
        }
        let found = items.into_iter().find(holds);
        Ok(found.map(|stored| Place {
            id: stored.item.id,
            page: page_of(target),
            quote: quote_of(target),
        }))
    }

    pub(super) fn in_library(&self) -> Result<Vec<Stored>> {
        let mut all = self.store.library()?;
        all.retain(|stored| stored.deleted_at.is_none());
        Ok(all)
    }

    /// Every link to an item, note by note.
    ///
    /// # Errors
    /// If the item doesn't exist or the index can't be read.
    pub fn library_links(&mut self, id: &str) -> Result<Vec<ItemLink>> {
        let item = self.library_row(id)?.item;
        let links = match &item.file {
            Some(file) => {
                let items = self.in_library()?;
                let mut links = self.index.outside_links(|note, target| {
                    names_file(target, file)
                        && file_meant(&items, note, target).as_ref() == Some(file)
                })?;
                let name = name_of(file).to_lowercase();
                for (link, target) in self
                    .index
                    .file_links(|_, target| name_of(target).to_lowercase() == name)?
                {
                    if self.file_for(&link.path, &target, LinkStyle::Wiki).as_ref() == Some(file) {
                        links.push((link, target));
                    }
                }
                links.sort_by(|(a, _), (b, _)| a.path.cmp(&b.path));
                links
            }
            None => {
                let Some(url) = item.details.url.as_deref() else {
                    return Ok(Vec::new());
                };
                let video = video_id(url);
                self.index.outside_links(|_, target| {
                    target == url || (video.is_some() && video_id(target) == video)
                })?
            }
        };
        let is_video = item.details.kind == Kind::Video;
        Ok(links
            .into_iter()
            .map(|(link, target)| ItemLink {
                path: link.path.to_string(),
                title: link.title,
                excerpt: link.excerpt,
                page: page_of(&target),
                quote: quote_of(&target),
                color: color_of(&target),
                time: is_video.then(|| moment_of(&target)).flatten(),
            })
            .collect())
    }

    /// Gives a highlight in a PDF another color. The color is part of the links to it, so that
    /// is what changes, in every note that has one.
    ///
    /// # Errors
    /// [`Error::NotFound`] if no note links to the passage any more, and if a note can't be
    /// changed. The notes before that one then have the new color already.
    pub fn color_passage(&mut self, id: &str, page: u32, quote: &str, color: &str) -> Result<()> {
        let color = color.trim_start_matches('#').to_ascii_lowercase();
        let file = self.library_row(id)?.item.file;
        let Some(file) = file.filter(|_| is_color(&color)) else {
            return Err(no_passage());
        };
        let items = self.in_library()?;
        let mut notes: Vec<_> = self
            .index
            .outside_links(|_, target| names_file(target, &file))?
            .into_iter()
            .map(|(link, _)| link.path)
            .collect();
        notes.dedup();
        let mut found = false;
        for note in notes {
            let read = self.vault.read(&note)?;
            let changes: Vec<_> = markdown::read(&read.text)
                .links
                .into_iter()
                .filter(|link| link.style == LinkStyle::Markdown)
                .filter_map(|link| {
                    let part = markdown::fragment(&read.text, &link.range)?;
                    let written = read.text.get(part.clone())?;
                    let target = read.text.get(link.range.start..part.end)?;
                    // A link may be written the way HTML wants it.
                    let target = target.replace("&amp;", "&");
                    let same = page_of(&target).unwrap_or(1) == page
                        && quote_of(&target).as_deref() == Some(quote)
                        && file_meant(&items, &note, &target).as_ref() == Some(&file);
                    same.then(|| (part, with_color(written, &color)))
                })
                .collect();
            if changes.is_empty() {
                continue;
            }
            found = true;
            let text = markdown::replace(&read.text, changes);
            if text != read.text {
                self.save(&note, &text, &read.hash)?;
            }
        }
        if found { Ok(()) } else { Err(no_passage()) }
    }

    /// Gives an item whose file is gone a new copy of it. It goes where the old one was if
    /// possible, so that links in notes work again.
    ///
    /// # Errors
    /// [`Error::UnsupportedFile`] if it is another kind of file, and [`Error::AlreadyExists`]
    /// if the item has its file after all.
    pub fn replace_missing_file(&mut self, id: &str, staged: Staged) -> Result<LibraryItem> {
        // The file may have come back in the meantime.
        self.library()?;
        let mut stored = self.library_row(id)?;
        let old = stored
            .item
            .file
            .clone()
            .ok_or_else(|| Error::NotFound("a Library file".to_owned()))?;
        if !self.is_missing(&stored.item) {
            return Err(Error::AlreadyExists(old));
        }
        if staged.found.kind != stored.item.details.kind {
            return Err(Error::UnsupportedFile(staged.full_name));
        }
        let (folder, name) = old.rsplit_once('/').unwrap_or(("", &old));
        let path = self.vault.take_in(
            folder,
            split_extension(name).0,
            staged.found.extension,
            staged.copy.path(),
        )?;
        stored.item.file = Some(path);
        stored.hash = Some(staged.hash.as_str().to_owned());
        self.store.save_library_item(&stored)?;
        let _ = fs::remove_file(self.cover_file(id));
        Ok(stored.item)
    }

    /// Where an item's file is on this computer.
    ///
    /// # Errors
    /// [`Error::NotFound`] if the item has none or it is gone.
    pub fn library_file(&self, id: &str) -> Result<PathBuf> {
        let stored = self.library_row(id)?;
        let path = stored
            .item
            .file
            .ok_or_else(|| Error::NotFound("a Library file".to_owned()))?;
        let file = self.vault.locate_file(&path)?;
        // It can have been replaced by anything since it was added.
        if recognize_file(&file)?.map(|found| found.kind) != Some(stored.item.details.kind) {
            return Err(Error::UnsupportedFile(path));
        }
        if fs::metadata(&file).context("read", &file)?.len() > LARGEST_FILE {
            return Err(Error::TooLarge(path));
        }
        Ok(file)
    }

    // ---- Pictures for cards. They can be made again, so they are in the cache.

    fn cover_file(&self, id: &str) -> PathBuf {
        self.covers.join(format!("{id}.jpg"))
    }

    /// The picture on an item's card, as a JPEG. Nothing if there is none yet.
    ///
    /// # Errors
    /// If the item doesn't exist or the picture can't be read.
    pub fn cover(&self, id: &str) -> Result<Option<Vec<u8>>> {
        // Looked up first, so that only real IDs become file names.
        let file = self.cover_file(&self.library_row(id)?.item.id);
        match fs::read(&file) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error).context("read", &file),
        }
    }

    /// Keeps the picture for an item's card.
    ///
    /// # Errors
    /// [`Error::UnsupportedFile`] if it isn't a JPEG of a sensible size.
    pub fn save_cover(&self, id: &str, jpeg: &[u8]) -> Result<()> {
        let file = self.cover_file(&self.library_row(id)?.item.id);
        if jpeg.len() > LARGEST_COVER || !jpeg.starts_with(b"\xff\xd8\xff") {
            return Err(Error::UnsupportedFile("the picture for a card".to_owned()));
        }
        fs::create_dir_all(&self.covers).context("create", &self.covers)?;
        let mut new = tempfile::NamedTempFile::new_in(&self.covers)
            .context("create a file in", &self.covers)?;
        new.write_all(jpeg).context("write", &file)?;
        new.persist(&file)
            .map_err(|error| error.error)
            .context("write", &file)?;
        Ok(())
    }

    // ---- Recording

    /// Starts a file for a new recording. `name` is its name without the extension.
    ///
    /// # Errors
    /// If it can't be created.
    pub fn start_recording(&mut self, name: &str, format: SoundFormat) -> Result<()> {
        // One that was never finished stays in the folder and becomes an item by itself.
        self.recording = None;
        let name = crate::vault::file_name_for(name);
        let (path, file) = self.vault.create_file(FOLDER, &name, format.extension())?;
        self.recording = Some(Recording {
            path,
            file,
            size: 0,
        });
        Ok(())
    }

    /// Adds the next piece of sound.
    ///
    /// # Errors
    /// If nothing is being recorded or the disk is full.
    pub fn continue_recording(&mut self, sound: &[u8]) -> Result<()> {
        let recording = self.recording.as_mut().ok_or_else(no_recording)?;
        recording.size += sound.len() as u64;
        if recording.size > LARGEST_FILE {
            return Err(Error::TooLarge(recording.path.clone()));
        }
        recording
            .file
            .write_all(sound)
            .and_then(|()| recording.file.sync_data())
            .context("write", &self.vault.root().join(&recording.path))
    }

    /// Makes the recording an item.
    ///
    /// # Errors
    /// If nothing was recorded.
    pub fn finish_recording(&mut self, details: Details) -> Result<LibraryItem> {
        let recording = self.recording.take().ok_or_else(no_recording)?;
        let file = self.vault.locate_file(&recording.path)?;
        if recording.size == 0 {
            fs::remove_file(&file).context("remove", &file)?;
            return Err(no_recording());
        }
        let hash = hash_file(&file)?.as_str().to_owned();
        let details = Details {
            kind: Kind::Recording,
            url: None,
            ..details
        };
        self.insert(details, Some(recording.path), Some(hash))
    }

    /// Deletes the recording that isn't finished. The user chose to.
    ///
    /// # Errors
    /// If the file can't be deleted.
    pub fn discard_recording(&mut self) -> Result<()> {
        let Some(recording) = self.recording.take() else {
            return Ok(());
        };
        let file = self.vault.locate_file(&recording.path)?;
        fs::remove_file(&file).context("remove", &file)
    }
}

/// The path of the item's file that a Markdown link in a note leads to.
fn file_meant(items: &[Stored], from: &NotePath, target: &str) -> Option<String> {
    let path = percent_decode(target.split('#').next()?);
    if path.is_empty() || path.contains(':') {
        return None;
    }
    let files = || items.iter().filter_map(|stored| stored.item.file.as_ref());
    let places = [join(from.folder(), &path), join("", &path)];
    let exact = places
        .iter()
        .flatten()
        .find(|&path| files().any(|file| file == path));
    if let Some(path) = exact {
        return Some(path.clone());
    }
    // Other programs can move a file within the Library. Its name still says which one it was.
    let name = places.iter().flatten().find_map(|path| {
        path.strip_prefix(FOLDER)?
            .strip_prefix('/')?
            .rsplit('/')
            .next()
    })?;
    let mut same = files().filter(|file| file.rsplit('/').next() == Some(name));
    let found = same.next()?;
    same.next().is_none().then(|| found.clone())
}

/// The value after `name=` in the part of an address after `#`.
fn part_of(target: &str, name: &str) -> Option<String> {
    target.split_once('#')?.1.split('&').find_map(|part| {
        let (key, value) = part.split_once('=')?;
        (key == name).then(|| percent_decode(value))
    })
}

fn page_of(target: &str) -> Option<u32> {
    part_of(target, "page")?.parse().ok()
}

fn quote_of(target: &str) -> Option<String> {
    part_of(target, "quote").filter(|quote| !quote.trim().is_empty())
}

fn color_of(target: &str) -> Option<String> {
    let digits = part_of(target, "color")?.to_ascii_lowercase();
    is_color(&digits).then(|| format!("#{digits}"))
}

/// Puts a color into the part of a link after its path, as it is written in a note.
fn with_color(written: &str, color: &str) -> String {
    let old = written
        .match_indices("color=")
        .map(|(at, _)| at)
        .find(|&at| written[..at].ends_with(['#', '&', ';']));
    match old {
        Some(at) => {
            let end = written[at..].find('&').map_or(written.len(), |n| at + n);
            format!("{}color={color}{}", &written[..at], &written[end..])
        }
        None => format!("{written}&color={color}"),
    }
}

/// True if a link ends in the file's name. It spares most links the rest of the work.
fn names_file(target: &str, file: &str) -> bool {
    let name = file.rsplit('/').next().unwrap_or(file);
    percent_decode(target.split('#').next().unwrap_or_default()).ends_with(name)
}

/// The ID in a link to a YouTube video, however it is written.
fn video_id(url: &str) -> Option<&str> {
    let (_, rest) = url.split_once("://")?;
    let (host, path) = rest.split_once('/')?;
    let host = ["www.", "m.", "music."]
        .iter()
        .find_map(|start| host.strip_prefix(start))
        .unwrap_or(host);
    let (path, query) = path
        .split('#')
        .next()?
        .split_once('?')
        .unwrap_or((path, ""));
    let id = match host {
        "youtu.be" => path,
        "youtube.com" => value_in(query, "v").or_else(|| {
            let (kind, id) = path.split_once('/')?;
            ["shorts", "live", "embed"].contains(&kind).then_some(id)
        })?,
        _ => return None,
    };
    let id = id.split(['/', '#']).next()?;
    let fits = |b: u8| b.is_ascii_alphanumeric() || b == b'-' || b == b'_';
    (id.len() == 11 && id.bytes().all(fits)).then_some(id)
}

/// The moment in a link to a video, in seconds: `t=134`, `t=134s` or `t=2m14s`.
fn moment_of(url: &str) -> Option<u32> {
    let query = url.split_once('?')?.1.split('#').next()?;
    let text = value_in(query, "t").or_else(|| value_in(query, "start"))?;
    let (mut seconds, mut digits) = (0_u32, String::new());
    for c in text.chars() {
        let unit = match c {
            '0'..='9' => {
                digits.push(c);
                continue;
            }
            'h' => 3600,
            'm' => 60,
            's' => 1,
            _ => return None,
        };
        let part = digits.parse::<u32>().ok()?.checked_mul(unit)?;
        seconds = seconds.checked_add(part)?;
        digits.clear();
    }
    if digits.is_empty() {
        (!text.is_empty()).then_some(seconds)
    } else {
        seconds.checked_add(digits.parse().ok()?)
    }
}

fn value_in<'a>(query: &'a str, name: &str) -> Option<&'a str> {
    query.split('&').find_map(|part| {
        let (key, value) = part.split_once('=')?;
        (key == name).then_some(value)
    })
}

fn no_passage() -> Error {
    Error::NotFound("a highlighted passage".to_owned())
}

fn no_recording() -> Error {
    Error::NotFound("a recording".to_owned())
}

fn new_id() -> Result<String> {
    Ok(format!("l{}", random_hex::<8>()?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_every_way_to_link_to_a_moment() {
        let id = Some("WUvTyaaNkzM");
        for (url, time) in [
            ("https://www.youtube.com/watch?v=WUvTyaaNkzM", None),
            (
                "https://www.youtube.com/watch?v=WUvTyaaNkzM&t=134",
                Some(134),
            ),
            (
                "https://m.youtube.com/watch?t=1h2m3s&v=WUvTyaaNkzM#x",
                Some(3723),
            ),
            ("https://youtu.be/WUvTyaaNkzM?t=134s", Some(134)),
            ("https://youtube.com/embed/WUvTyaaNkzM?start=5&t=x", None),
            ("https://youtube.com/shorts/WUvTyaaNkzM?t=99999999999", None),
        ] {
            assert_eq!(video_id(url), id, "{url}");
            assert_eq!(moment_of(url), time, "{url}");
        }
        for url in [
            "https://example.com/watch?v=WUvTyaaNkzM",
            "https://youtu.be/short",
            "youtu.be",
        ] {
            assert_eq!(video_id(url), None, "{url}");
        }
    }
}
