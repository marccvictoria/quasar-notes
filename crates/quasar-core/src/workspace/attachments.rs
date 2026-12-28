//! Pictures in notes, and PDFs that notes name.
//!
//! Pictures belong to the notes that show them, so they are kept apart from the Library. PDFs
//! are something to read, so naming one in a note puts it in the Library.

use std::fs;
use std::time::UNIX_EPOCH;

use super::{Added, Workspace};
use crate::error::IoContext;
use crate::index::{Files, name_of};
use crate::library::{Kind, LARGEST_FILE, Staged, hash_file, kind_by_name, recognize_file};
use crate::markdown::{LinkStyle, link_target};
use crate::vault::{NotePath, Trashed, inside};
use crate::{Error, Result};

/// Where pictures for notes go. The interface knows it by the same name.
pub(super) const FOLDER: &str = "Attachments";

/// Folders that only say that they hold files, and so are no topic.
const NO_TOPIC: &[&str] = &["attachments", "attachment", "assets", "files", "resources"];

/// A picture that a note shows.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[cfg_attr(feature = "types", derive(ts_rs::TS))]
pub struct Picture {
    /// Its file, relative to the vault.
    pub path: String,
    /// Changes whenever the file does.
    pub version: String,
}

/// A file that was added to a note.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[cfg_attr(feature = "types", derive(ts_rs::TS))]
pub struct Attached {
    /// What goes between `![[` and `]]`.
    pub target: String,
    /// True for a PDF, which is in the Library.
    pub in_library: bool,
}

impl Workspace {
    pub(super) fn all_files(&self) -> Files {
        Files::new(self.vault.files_in(""))
    }

    /// The path of the file that a link in a note means.
    pub(super) fn file_for(
        &mut self,
        from: &NotePath,
        written: &str,
        style: LinkStyle,
    ) -> Option<String> {
        let target = link_target(written, style)?;
        if self.files.is_none() {
            self.files = Some(self.all_files());
        }
        let found = self.files.as_ref()?.resolve(&target, style, from.folder());
        found.map(str::to_owned)
    }

    /// Finds the picture a note shows. Nothing if the vault doesn't have it.
    ///
    /// # Errors
    /// [`Error::UnsupportedFile`] if the file isn't a picture, whatever its name says.
    pub fn find_picture(
        &mut self,
        from: &NotePath,
        target: &str,
        style: LinkStyle,
    ) -> Result<Option<Picture>> {
        let Some(path) = self.file_for(from, target, style) else {
            return Ok(None);
        };
        let Ok(file) = self.vault.locate_file(&path) else {
            // It went away since the files were listed.
            self.files = None;
            return Ok(None);
        };
        self.picture_file(&path)?;
        let data = fs::metadata(&file).context("read", &file)?;
        let changed = data
            .modified()
            .ok()
            .and_then(|at| at.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |since| since.as_nanos());
        Ok(Some(Picture {
            path,
            version: format!("{changed}-{}", data.len()),
        }))
    }

    /// Where a picture is on this computer.
    ///
    /// # Errors
    /// [`Error::NotFound`], [`Error::TooLarge`], or [`Error::UnsupportedFile`] if it isn't one.
    pub fn picture_file(&self, path: &str) -> Result<std::path::PathBuf> {
        let file = self.vault.locate_file(path)?;
        if recognize_file(&file)?.map(|found| found.kind) != Some(Kind::Image) {
            return Err(Error::UnsupportedFile(name_of(path).to_owned()));
        }
        if fs::metadata(&file).context("read", &file)?.len() > LARGEST_FILE {
            return Err(Error::TooLarge(name_of(path).to_owned()));
        }
        Ok(file)
    }

    /// The pictures in the Attachments folder, by path.
    #[must_use]
    pub fn pictures(&self) -> Vec<String> {
        let mut found = self.vault.files_in(FOLDER);
        found.retain(|path| kind_by_name(path) == Some(Kind::Image));
        found
    }

    /// Takes a picture or PDF into the vault for a note to name. A picture goes to the
    /// Attachments folder, a PDF to the Library with the note's folder as its topic. A file the
    /// vault has already is used again.
    ///
    /// # Errors
    /// [`Error::UnsupportedFile`] for anything else, and if the file can't be moved.
    pub fn attach(&mut self, note: &NotePath, staged: Staged) -> Result<Attached> {
        let in_library = match staged.found.kind {
            Kind::Pdf => true,
            Kind::Image => false,
            _ => return Err(Error::UnsupportedFile(staged.full_name)),
        };
        let path = if in_library {
            let (Added::New(item) | Added::Known(item)) =
                self.add_file(staged, topic_of(note.folder()))?;
            item.file
                .ok_or_else(|| Error::NotFound("a Library file".to_owned()))?
        } else {
            let same = inside(
                FOLDER,
                &format!("{}.{}", staged.name, staged.found.extension),
            );
            let known = self
                .vault
                .locate_file(&same)
                .is_ok_and(|file| hash_file(&file).is_ok_and(|hash| hash == staged.hash));
            if known {
                same
            } else {
                self.vault.take_in(
                    FOLDER,
                    &staged.name,
                    staged.found.extension,
                    staged.copy.path(),
                )?
            }
        };
        let files = self.all_files();
        let target = files.spell(&path, note.folder(), "");
        self.files = Some(files);
        Ok(Attached {
            target: target.ok_or(Error::InvalidPath(path))?,
            in_library,
        })
    }

    /// PDFs that notes name with `[[…]]` or `![[…]]`, with the topic each should have.
    pub(super) fn named_pdfs(&mut self) -> Result<Vec<(String, Option<String>)>> {
        let links = self
            .index
            .file_links(|_, target| kind_by_name(target) == Some(Kind::Pdf))?;
        let mut found: Vec<(String, Option<String>)> = Vec::new();
        for (link, target) in links {
            if let Some(path) = self.file_for(&link.path, &target, LinkStyle::Wiki)
                && !found.iter().any(|(known, _)| *known == path)
            {
                found.push((path, topic_of(link.path.folder())));
            }
        }
        Ok(found)
    }

    pub(super) fn trash_picture(&mut self, path: &str) -> Result<Trashed> {
        let inside = path
            .strip_prefix(FOLDER)
            .is_some_and(|rest| rest.starts_with('/'));
        if !inside || kind_by_name(path) != Some(Kind::Image) {
            return Err(Error::InvalidPath(path.to_owned()));
        }
        self.vault.trash_file(path)
    }
}

/// The topic for something from a folder: the folder's name, if it says anything.
pub(super) fn topic_of(folder: &str) -> Option<String> {
    let name = name_of(folder);
    let plain = name.trim_start_matches('_').to_lowercase();
    (!name.is_empty() && !NO_TOPIC.contains(&plain.as_str())).then(|| name.to_owned())
}
