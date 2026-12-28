//! Puts imported notes and files into the vault, and takes them out again.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs;

use super::attachments::{FOLDER as ATTACHMENTS, topic_of};
use super::{Moves, Workspace};
use crate::error::IoContext;
use crate::import::{Found, Ready, StagedImport};
use crate::index::{Files, KnownLink, Names, name_of};
use crate::library::{Details, Kind, Stored, details_of, hash_file, recognize_file};
use crate::markdown::LinkStyle;
use crate::vault::{NotePath, inside, split_extension};
use crate::{Error, Result};

/// What to do with a note or file whose name is taken by a different one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Clash {
    /// The imported one gets a number.
    Both,
    /// The imported one is left out.
    Skip,
    /// The imported one takes the place of the old one, which goes to the trash.
    Replace,
}

/// What an import did.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Imported {
    /// The folder it went to, or `""` for the top of the vault.
    pub folder: String,
    /// How many notes arrived.
    pub notes: usize,
    /// How many other files arrived.
    pub files: usize,
}

/// Everything needed to take an import back.
#[derive(Debug, Default)]
pub(super) struct Placed {
    /// The folder, if it was made for the import.
    folder: Option<String>,
    /// Other folders that weren't there before.
    made: BTreeSet<String>,
    paths: Vec<String>,
    /// Names in the trash of what was replaced.
    replaced: Vec<String>,
}

impl Workspace {
    /// Paths whose place in a folder is taken by something different. Identical files don't
    /// count, because there is nothing to decide. Without a folder a new one is made, where
    /// nothing is taken.
    ///
    /// # Errors
    /// If the folder isn't in the vault or a file can't be read.
    pub fn import_clashes(&self, found: &Found, folder: Option<&str>) -> Result<Vec<String>> {
        let Some(folder) = folder else {
            return Ok(Vec::new());
        };
        self.check_folder(folder)?;
        let mut taken = Vec::new();
        for arrival in &found.arrivals {
            // Pictures go to a folder of their own, where a taken name only means a number.
            if arrival.kind == Some(Kind::Image) {
                continue;
            }
            let path = inside(folder, &arrival.path);
            if !self.is_taken(&path) {
                continue;
            }
            let same = match (&arrival.hash, self.vault.locate_file(&path)) {
                (_, Err(_)) => false,
                (Some(hash), Ok(file)) => hash_file(&file)? == *hash,
                (None, Ok(file)) => {
                    let size = fs::metadata(&file).context("read", &file)?.len();
                    size == arrival.size && found.hash_of(arrival)? == hash_file(&file)?
                }
            };
            if !same {
                taken.push(arrival.path.clone());
            }
        }
        Ok(taken)
    }

    fn check_folder(&self, folder: &str) -> Result<()> {
        if folder.is_empty() {
            return Ok(());
        }
        self.vault.locate_folder(folder).map(|_| ())
    }

    fn is_taken(&self, path: &str) -> bool {
        self.vault.root().join(path).symlink_metadata().is_ok()
    }

    /// Moves staged files into a folder of the vault, or a new one, and keeps every link
    /// pointing where it did. With `library`, PDFs and recordings also show in the Library.
    ///
    /// # Errors
    /// If something can't be moved. What had arrived by then goes to the trash, and what was
    /// replaced comes back.
    pub fn import(
        &mut self,
        staged: StagedImport,
        folder: Option<&str>,
        clash: Clash,
        library: bool,
    ) -> Result<Imported> {
        self.refresh()?;
        let before = self.index.links()?;
        let mut placed = Placed::default();
        let folder = match folder {
            Some(folder) => {
                self.check_folder(folder)?;
                folder.to_owned()
            }
            None => {
                let made = self.vault.create_folder("", &staged.name)?;
                placed.folder = Some(made.clone());
                made
            }
        };
        let files = self.all_files();
        let mut moves = Moves {
            arriving: true,
            before: staged.files_before(),
            ..Moves::default()
        };
        let arrived = self.place_all(&staged, &folder, clash, &mut placed, &mut moves);
        let arrived = arrived.and_then(|arrived| {
            self.vault
                .sync_parents(placed.paths.iter().map(String::as_str))?;
            Ok(arrived)
        });
        let arrived = match arrived {
            Ok(arrived) => arrived,
            Err(error) => {
                if let Err(error) = self.take_back(placed) {
                    tracing::error!(%error, "part of a failed import is still in the vault");
                }
                return Err(error);
            }
        };
        if library {
            let topics = topics_in(&staged, &moves.before);
            for (ready, path) in &arrived {
                if let Err(error) = self.show_in_library(ready, path, topics.get(&ready.path)) {
                    tracing::warn!(%error, "an imported file isn't in the Library");
                }
            }
        }
        let count = |notes: bool| {
            let is = |(ready, _): &&(&Ready, String)| ready.kind.is_none() == notes;
            arrived.iter().filter(is).count()
        };
        let done = Imported {
            folder,
            notes: count(true),
            files: count(false),
        };
        // The files are safe from here on. Problems with links must not look like a failure.
        if let Err(error) = self.mend_after_import(&staged, &arrived, &moves, (before, files)) {
            tracing::error!(%error, "links may be wrong after an import");
        }
        self.last_import = Some(placed);
        Ok(done)
    }

    /// Returns what arrived and where it is. Files that were there already only go into `moves`.
    fn place_all<'a>(
        &self,
        staged: &'a StagedImport,
        folder: &str,
        clash: Clash,
        placed: &mut Placed,
        moves: &mut Moves,
    ) -> Result<Vec<(&'a Ready, String)>> {
        let mut arrived = Vec::new();
        for ready in &staged.files {
            let is_picture = ready.kind == Some(Kind::Image);
            let wanted = if is_picture {
                inside(ATTACHMENTS, name_of(&ready.path))
            } else {
                inside(folder, &ready.path)
            };
            let mut path = None;
            if self.is_taken(&wanted) {
                let old = self.vault.locate_file(&wanted).ok();
                let same = old
                    .as_ref()
                    .is_some_and(|old| hash_file(old).is_ok_and(|hash| hash == ready.hash));
                if same || (clash == Clash::Skip && !is_picture) {
                    path = Some(wanted.clone());
                } else if clash == Clash::Replace && old.is_some() && !is_picture {
                    let gone = match NotePath::new(wanted.as_str()) {
                        Ok(note) => self.vault.trash(&note)?,
                        Err(_) => self.vault.trash_file(&wanted)?,
                    };
                    placed.replaced.push(gone.id);
                }
            }
            let path = match path {
                Some(there) => there,
                None => {
                    let (parent, name) = wanted.rsplit_once('/').unwrap_or(("", &wanted));
                    for (at, _) in wanted.match_indices('/') {
                        let folder = &wanted[..at];
                        if !self.is_taken(folder) {
                            placed.made.insert(folder.to_owned());
                        }
                    }
                    let (stem, extension) = split_extension(name);
                    let extension = extension.trim_start_matches('.');
                    let path = self
                        .vault
                        .take_in_unsynced(parent, stem, extension, &ready.copy)?;
                    placed.paths.push(path.clone());
                    arrived.push((ready, path.clone()));
                    path
                }
            };
            if ready.kind.is_none() {
                let old = NotePath::new(ready.path.as_str())?;
                moves.notes.insert(old, NotePath::new(path)?);
            } else {
                moves.files.insert(ready.path.clone(), path);
            }
        }
        Ok(arrived)
    }

    /// Links among the imported notes meant each other. Links that were in the vault meant
    /// notes of the vault. With more notes around, a short name can now mean another one.
    fn mend_after_import(
        &mut self,
        staged: &StagedImport,
        arrived: &[(&Ready, String)],
        moves: &Moves,
        (before, files): (Vec<KnownLink>, Files),
    ) -> Result<()> {
        self.refresh()?;
        let old = Moves {
            before: files,
            ..Moves::default()
        };
        let old = self.mend_links(&old, before)?;
        let notes = |ready: &Ready| NotePath::new(ready.path.as_str()).ok();
        let names = Names::new(staged.files.iter().filter_map(notes));
        let mut links = Vec::new();
        for (ready, _) in arrived {
            let Some(from) = notes(ready) else {
                continue;
            };
            links.extend(ready.links.iter().map(|(target, style)| KnownLink {
                to: names.resolve(target, *style, &from).cloned(),
                from: from.clone(),
                target: target.clone(),
                style: *style,
            }));
        }
        let new = self.mend_links(moves, links)?;
        self.catch_up(&[old.updated, new.updated].concat());
        Ok(())
    }

    /// Adds a PDF or recording where it is. Pictures stay out: notes are full of them.
    fn show_in_library(&self, ready: &Ready, path: &str, topic: Option<&String>) -> Result<()> {
        if !matches!(ready.kind, Some(Kind::Pdf | Kind::Recording)) {
            return Ok(());
        }
        let hash = Some(ready.hash.as_str().to_owned());
        let known = |s: &Stored| s.deleted_at.is_none() && s.hash == hash;
        if self.store.library()?.iter().any(known) {
            return Ok(());
        }
        let Some(found) = recognize_file(&self.vault.locate_file(path)?)? else {
            return Ok(());
        };
        let (folder, name) = path.rsplit_once('/').unwrap_or(("", path));
        self.insert(
            Details {
                topic: topic.cloned().or_else(|| topic_of(folder)),
                ..details_of(found, split_extension(name).0, name)
            },
            Some(path.to_owned()),
            hash,
        )?;
        Ok(())
    }

    /// Takes the last import back: what arrived goes to the trash, and what it replaced
    /// returns. Links that were made clearer stay that way.
    ///
    /// # Errors
    /// [`Error::NotFound`] if there is nothing to take back, or if a file can't be moved.
    pub fn undo_import(&mut self) -> Result<()> {
        let placed = self
            .last_import
            .take()
            .ok_or_else(|| Error::NotFound("an import".to_owned()))?;
        self.take_back(placed)
    }

    fn take_back(&mut self, placed: Placed) -> Result<()> {
        let paths: HashSet<&str> = placed.paths.iter().map(String::as_str).collect();
        for stored in self.in_library()? {
            let file = stored.item.file.as_deref();
            if file.is_some_and(|path| paths.contains(path)) {
                // Goes with its file, so that both come back together.
                self.remove_from_library(&stored.item.id)?;
            }
        }
        if let Some(folder) = &placed.folder {
            self.vault.trash_folder(folder)?;
        }
        // Pictures aren't in that folder.
        for path in placed.paths.iter().filter(|path| self.is_taken(path)) {
            match NotePath::new(path.as_str()) {
                Ok(note) => self.vault.trash(&note)?,
                Err(_) => self.vault.trash_file(path)?,
            };
        }
        // Deepest first. Only empty ones can be removed this way.
        for folder in placed.made.iter().rev() {
            let _ = fs::remove_dir(self.vault.root().join(folder));
        }
        for id in &placed.replaced {
            self.vault.restore(id)?;
        }
        self.catch_up_fully();
        Ok(())
    }
}

impl StagedImport {
    /// Every file that isn't a note, where it was.
    fn files_before(&self) -> Files {
        let files = self.files.iter().filter(|ready| ready.kind.is_some());
        Files::new(files.map(|ready| ready.path.clone()))
    }
}

/// Topics for files that an imported note names: the folder that note is in.
fn topics_in(staged: &StagedImport, files: &Files) -> HashMap<String, String> {
    let mut topics = HashMap::new();
    for ready in &staged.files {
        let folder = ready.path.rsplit_once('/').map_or("", |(folder, _)| folder);
        let Some(topic) = topic_of(folder) else {
            continue;
        };
        for (target, style) in &ready.links {
            if *style == LinkStyle::Wiki
                && let Some(path) = files.resolve(target, *style, folder)
            {
                topics
                    .entry(path.to_owned())
                    .or_insert_with(|| topic.clone());
            }
        }
    }
    topics
}
