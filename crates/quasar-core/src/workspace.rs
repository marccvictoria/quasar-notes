use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use crate::backup::{self, Reason, Snapshot};
use crate::error::IoContext;
use crate::index::{CardKeys, Files, Index, KnownLink, Names, Refreshed, join, relative};
use crate::markdown::{self, CardKind, LinkStyle, percent_encode};
use crate::order::{Order, moved_path};
use crate::preferences::write_json;
use crate::review::{
    self, Attempt, Clock, DueCard, Flashcard, HISTORY_DAYS, Known, Reviews, Scheduler, TestAnswer,
};
use crate::store::{Rating, Store};
use crate::time::now_ms;
use crate::vault::{
    ContentHash, NotePath, Restored, Trashed, Vault, file_name_for, inside, random_hex,
};
use serde::{Deserialize, Serialize};

use crate::{Error, Result};

mod attachments;
mod import;
mod library;
pub use attachments::{Attached, Picture};
pub use import::{Clash, Imported};
pub use library::{Added, ItemLink, Place};

/// What to do about review history when opening a vault.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum History {
    /// Use the history on this computer. If there is none but the vault has snapshots,
    /// stop and ask: the folder probably came from another computer.
    #[default]
    Ask,
    /// Start without history. Snapshots stay where they are, and history already on this
    /// computer is set aside, not deleted.
    StartFresh,
    /// Use this snapshot. History already on this computer is set aside, not deleted.
    Restore(String),
}

/// The result of opening a vault.
#[derive(Debug)]
pub enum Opened {
    /// Ready to use.
    Ready(Box<Workspace>),
    /// The vault has saved review history that this computer doesn't. Open it again with
    /// [`History::Restore`] or [`History::StartFresh`].
    HistoryFound(Vec<Recoverable>),
    /// The history on this computer is damaged. These snapshots can replace it.
    HistoryDamaged(Vec<Recoverable>),
}

/// A snapshot that can be restored.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Recoverable {
    /// The snapshot.
    pub snapshot: Snapshot,
    /// How many reviews it holds.
    pub reviews: i64,
}

/// The open tabs and folders, so the next launch looks the same. Losing it is harmless.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
#[cfg_attr(feature = "types", derive(ts_rs::TS))]
pub struct Session {
    /// The note in each tab. Nothing stands for the dashboard.
    pub tabs: Vec<Option<String>>,
    /// Which tab is in front.
    pub active: usize,
    /// Folders that are closed in the sidebar.
    pub closed: Vec<String>,
    /// How the window is split, if it is.
    pub split: Option<Split>,
    /// Which tabs are pinned.
    pub pinned: Vec<usize>,
    /// Tabs that belong together.
    pub groups: Vec<TabGroup>,
}

/// Tabs that belong together, under a name.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "types", derive(ts_rs::TS))]
pub struct TabGroup {
    /// Empty until the user gives it one.
    pub name: String,
    /// What color it has in the strip.
    pub color: GroupColor,
    /// Only its name shows.
    pub folded: bool,
    /// Which tabs are in it.
    pub tabs: Vec<usize>,
}

/// The colors a group of tabs can have. The interface has a tone of each for light and dark.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
#[cfg_attr(feature = "types", derive(ts_rs::TS))]
#[allow(missing_docs)]
pub enum GroupColor {
    Blue,
    Green,
    Orange,
    Purple,
    Red,
    Teal,
    Yellow,
    Gray,
}

/// Two panes side by side, each with tabs of its own.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "types", derive(ts_rs::TS))]
pub struct Split {
    /// How many of the tabs are in the left pane. The rest are in the right one.
    pub left: usize,
    /// Which tab is in front in the pane that isn't in use.
    pub beside: usize,
    /// How much of the width the left pane has, in percent.
    pub share: u32,
}

/// Something that was renamed or moved.
#[derive(Debug)]
pub struct Moved<T> {
    /// Where it is now.
    pub to: T,
    /// What happened to links.
    pub links: RenameReport,
}

/// What to move to the trash.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Deleted {
    /// One note.
    Note(NotePath),
    /// A folder with everything in it.
    Folder(String),
    /// A picture in the Attachments folder.
    Picture(String),
}

/// Where notes made from a link or a shortcut go. The interface knows it by the same name.
const ATOMIC: &str = "Atomic";

fn stays(folder: &str) -> Result<()> {
    if folder == ATOMIC || folder == attachments::FOLDER {
        return Err(Error::KeptFolder(folder.to_owned()));
    }
    Ok(())
}

/// Which version of a note wins a conflict.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    /// The one from this window.
    Mine,
    /// The one on disk.
    Theirs,
}

/// What happened to links when a note was moved.
#[derive(Debug, Default)]
pub struct RenameReport {
    /// Notes whose links were rewritten.
    pub updated: Vec<NotePath>,
    /// Notes that still have an old link, and why.
    pub failed: Vec<(NotePath, Error)>,
}

/// An open vault with its index and review history.
#[derive(Debug)]
pub struct Workspace {
    /// This vault's files in the app's data folder.
    home: PathBuf,
    vault: Vault,
    index: Index,
    store: Store,
    scheduler: Scheduler,
    /// Pictures for the Library's cards.
    covers: PathBuf,
    recording: Option<library::Recording>,
    last_import: Option<import::Placed>,
    /// Where every file is that isn't a note. Nothing until it is needed.
    files: Option<Files>,
}

impl Workspace {
    /// Opens a vault. `data` is for files that must be kept, `cache` for ones that can be rebuilt.
    ///
    /// # Errors
    /// If the folder can't be used or its review history is damaged or too new. A damaged
    /// history can be replaced by opening with another [`History`].
    pub fn open(folder: &Path, data: &Path, cache: &Path, history: &History) -> Result<Opened> {
        Self::open_with(folder, data, cache, history, |_, _| {})
    }

    /// Like [`Workspace::open`], and calls `progress` with the number of notes read and
    /// the number to read.
    ///
    /// # Errors
    /// See [`Workspace::open`].
    pub fn open_with(
        folder: &Path,
        data: &Path,
        cache: &Path,
        history: &History,
        progress: impl FnMut(usize, usize),
    ) -> Result<Opened> {
        let mut vault = Vault::open(folder)?;
        settle_identity(&mut vault, data)?;
        let home = data.join("vaults").join(vault.id());
        let database = home.join("user.db");
        match history {
            History::Restore(name) => {
                backup::restore(&vault.backups(), name, &database, now_ms())?;
            }
            History::Ask if !database.exists() => {
                let found = recoverable(&vault)?;
                if !found.is_empty() {
                    return Ok(Opened::HistoryFound(found));
                }
            }
            History::StartFresh => {
                backup::set_aside(&database, now_ms())?;
            }
            History::Ask => {}
        }
        let opened = Store::open(&database, |db, version| {
            tracing::info!(version, "saving a snapshot before updating the database");
            backup::take(db, &vault.backups(), Reason::Migration, now_ms()).map(|_| ())
        });
        let store = match opened {
            Err(Error::Damaged(_)) if *history == History::Ask => {
                return Ok(Opened::HistoryDamaged(recoverable(&vault)?));
            }
            opened => opened?,
        };
        remember_location(&vault, &home)?;
        let cache = cache.join("vaults").join(vault.id());
        let index = Index::open(&cache.join("index.db"))?;
        let mut workspace = Self {
            home,
            vault,
            index,
            store,
            scheduler: Scheduler::new()?,
            covers: cache.join("covers"),
            recording: None,
            last_import: None,
            files: None,
        };
        workspace.index.refresh(&workspace.vault, progress)?;
        workspace.mark_cards()?;
        Ok(Opened::Ready(Box::new(workspace)))
    }

    /// The files.
    #[must_use]
    pub fn vault(&self) -> &Vault {
        &self.vault
    }

    /// Search, links, tags and cards. Read-only here, because only the workspace keeps it in step.
    #[must_use]
    pub fn index(&self) -> &Index {
        &self.index
    }

    /// Review history and test results.
    pub fn store(&mut self) -> &mut Store {
        &mut self.store
    }

    /// Catches up with everything that changed in the folder.
    ///
    /// # Errors
    /// If the folder can't be read or the databases can't be written.
    pub fn refresh(&mut self) -> Result<Refreshed> {
        self.files = None;
        let done = self.index.refresh(&self.vault, |_, _| {})?;
        self.mark_cards()?;
        Ok(done)
    }

    /// Catches up with changes to these notes.
    ///
    /// # Errors
    /// If the databases can't be written.
    pub fn refresh_some(&mut self, notes: &[NotePath]) -> Result<Refreshed> {
        let done = self.index.refresh_some(&self.vault, notes)?;
        self.mark_cards()?;
        Ok(done)
    }

    fn mark_cards(&mut self) -> Result<()> {
        let cards = self
            .index
            .cards()?
            .into_iter()
            .filter_map(|card| card.id)
            .collect();
        self.store.mark_present(&cards, now_ms())
    }

    /// The file is already safe when this runs, so a problem with the index must not look
    /// like a failed save. The next refresh repairs it.
    fn catch_up(&mut self, notes: &[NotePath]) {
        if let Err(error) = self.refresh_some(notes) {
            tracing::error!(%error, "the index is behind the notes");
        }
    }

    /// Creates a note with a title, in a folder or at the top (`""`).
    ///
    /// # Errors
    /// If the folder isn't valid or the file can't be written.
    pub fn create(&mut self, folder: &str, title: &str) -> Result<NotePath> {
        let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
        let name = file_name_for(&title);
        let text = if title.is_empty() || name == title {
            String::new()
        } else {
            format!("---\ntitle: {}\n---\n", markdown::yaml_text(&title))
        };
        self.add(folder, &name, &text)
    }

    /// Creates a practice test with one empty question to fill in.
    ///
    /// # Errors
    /// If the folder isn't valid or the file can't be written.
    pub fn create_test(&mut self, folder: &str, title: &str) -> Result<NotePath> {
        let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
        let name = file_name_for(&title);
        let own_title = if title.is_empty() || name == title {
            String::new()
        } else {
            format!("title: {}\n", markdown::yaml_text(&title))
        };
        let id = new_card_id()?;
        let text = format!(
            "---\ntype: practice-test\n{own_title}---\n\n```quasar-question\nid: {id}\nq: \"\"\noptions:\n  - \"\"\n  - \"\"\nanswer: 0\n```\n"
        );
        self.add(folder, &name, &text)
    }

    fn add(&mut self, folder: &str, name: &str, text: &str) -> Result<NotePath> {
        let path = self.vault.create(folder, name, text)?;
        self.catch_up(std::slice::from_ref(&path));
        Ok(path)
    }

    /// Saves a note. See [`Vault::save`].
    ///
    /// # Errors
    /// [`Error::Conflict`] if the file changed since it was read with the hash `base`.
    pub fn save(&mut self, path: &NotePath, text: &str, base: &ContentHash) -> Result<ContentHash> {
        let hash = self.vault.save(path, text, base)?;
        self.catch_up(std::slice::from_ref(path));
        Ok(hash)
    }

    /// Saves text as a new note next to the original, for when both sides of a conflict matter.
    ///
    /// # Errors
    /// If the file can't be written.
    pub fn save_copy(&mut self, path: &NotePath, text: &str) -> Result<NotePath> {
        let copy = self.vault.create(
            path.folder(),
            &format!("{} (my version)", path.name()),
            text,
        )?;
        self.catch_up(std::slice::from_ref(&copy));
        Ok(copy)
    }

    /// Ends a conflict in favor of one side. The other side goes to the trash, so a wrong
    /// choice can be taken back.
    ///
    /// # Errors
    /// If a file can't be written or moved. Both versions still exist then.
    pub fn settle_conflict(&mut self, path: &NotePath, mine: &str, keep: Side) -> Result<()> {
        // Written first, so that no step below can lose it.
        let copy = self.save_copy(path, mine)?;
        match keep {
            Side::Theirs => {
                self.vault.trash(&copy)?;
            }
            Side::Mine => {
                self.vault.trash(path)?;
                self.vault.rename(&copy, path)?;
            }
        }
        self.catch_up(&[path.clone(), copy]);
        Ok(())
    }

    /// Writes a note again whose file is gone. Returns where it went: if something else has
    /// taken the name, it gets a number.
    ///
    /// # Errors
    /// If the file can't be written.
    pub fn put_back(&mut self, path: &NotePath, text: &str) -> Result<NotePath> {
        let path = self.vault.create(path.folder(), path.name(), text)?;
        self.catch_up(std::slice::from_ref(&path));
        Ok(path)
    }

    /// Finds the note a link leads to.
    #[must_use]
    pub fn follow_link(
        &self,
        from: &NotePath,
        target: &str,
        style: LinkStyle,
    ) -> Option<&NotePath> {
        let target = markdown::link_target(target, style)?;
        self.index.names().resolve(&target, style, from)
    }

    /// The shortest name a `[[link]]` in one note can use for another. Nothing if the other
    /// note's name has characters that links can't hold.
    #[must_use]
    pub fn name_for_link(&self, from: &NotePath, to: &NotePath) -> Option<String> {
        self.index.names().spell(to, LinkStyle::Wiki, from, "")
    }

    /// Moves a note or folder to the trash.
    ///
    /// # Errors
    /// [`Error::KeptFolder`] for the Atomic folder, or if it can't be moved.
    pub fn trash(&mut self, what: &Deleted) -> Result<Trashed> {
        match what {
            Deleted::Note(path) => {
                let trashed = self.vault.trash(path)?;
                self.catch_up(std::slice::from_ref(path));
                Ok(trashed)
            }
            Deleted::Folder(folder) => {
                stays(folder)?;
                let trashed = self.vault.trash_folder(folder)?;
                self.catch_up_fully();
                Ok(trashed)
            }
            Deleted::Picture(path) => {
                self.files = None;
                self.trash_picture(path)
            }
        }
    }

    /// Puts something back from the trash.
    ///
    /// # Errors
    /// If it isn't there or can't be moved.
    pub fn restore(&mut self, id: &str) -> Result<Restored> {
        if let Some(item) = self.restore_to_library(id)? {
            return Ok(Restored::File(item.file.unwrap_or_default()));
        }
        let restored = self.vault.restore(id)?;
        match &restored {
            Restored::File(_) => self.files = None,
            Restored::Note(path) => self.catch_up(std::slice::from_ref(path)),
            Restored::Folder(_) => self.catch_up_fully(),
        }
        Ok(restored)
    }

    /// Like `catch_up`, when too much changed to name.
    fn catch_up_fully(&mut self) {
        if let Err(error) = self.refresh() {
            tracing::error!(%error, "the index is behind the notes");
        }
    }

    /// Moves or renames a note and keeps every link pointing where it did.
    ///
    /// Once the file has moved this succeeds, and the report lists links that couldn't be
    /// updated. Undoing the move because of one locked file would be worse.
    ///
    /// # Errors
    /// If the note can't be moved. Nothing has changed then.
    pub fn rename(&mut self, from: &NotePath, to: &NotePath) -> Result<RenameReport> {
        if from == to {
            return Ok(RenameReport::default());
        }
        self.refresh()?;
        let before = self.index.links()?;
        let files = self.all_files();
        self.vault.rename(from, to)?;
        self.follow_order(from.as_str(), to.as_str());
        let moves = Moves {
            notes: BTreeMap::from([(from.clone(), to.clone())]),
            before: files,
            ..Moves::default()
        };
        self.settle(&moves, before)
    }

    /// Moves a note into a folder, or to the top (`""`). If the name is taken there, it
    /// gets a number.
    ///
    /// # Errors
    /// If the note can't be moved. Nothing has changed then.
    pub fn move_note(&mut self, from: &NotePath, folder: &str) -> Result<Moved<NotePath>> {
        if from.folder() == folder {
            return Ok(Moved {
                to: from.clone(),
                links: RenameReport::default(),
            });
        }
        let mut number = 1;
        loop {
            let name = if number == 1 {
                from.name().to_owned()
            } else {
                format!("{} {number}", from.name())
            };
            let to = NotePath::new(inside(folder, &format!("{name}.md")))?;
            match self.rename(from, &to) {
                Ok(links) => return Ok(Moved { to, links }),
                Err(Error::AlreadyExists(_)) if number < 10_000 => number += 1,
                Err(error) => return Err(error),
            }
        }
    }

    /// Gives a note a new title. The file is named after it, and the note records the
    /// title itself if a file can't have that name.
    ///
    /// # Errors
    /// [`Error::AlreadyExists`] if the folder has a note with that name, and
    /// [`Error::UnsafeEdit`] if the title can't be recorded. Nothing has changed then.
    pub fn retitle(&mut self, from: &NotePath, title: &str) -> Result<Moved<NotePath>> {
        let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
        let name = file_name_for(&title);
        let to = NotePath::new(inside(from.folder(), &format!("{name}.md")))?;
        let renamed = to != *from;
        let only_case = to.as_str().to_lowercase() == from.as_str().to_lowercase();
        if renamed && !only_case && self.vault.entry(to.clone()).is_ok() {
            return Err(Error::AlreadyExists(to.to_string()));
        }
        let note = self.vault.read(from)?;
        let known = markdown::read(&note.text).title;
        if known.as_deref() != Some(&title) && (known.is_some() || name != title) {
            self.set_field(from, "title", Some(&title))?;
        }
        let links = self.rename(from, &to)?;
        Ok(Moved { to, links })
    }

    /// Sets a note's stage, or removes it.
    ///
    /// # Errors
    /// [`Error::UnsafeEdit`] if the frontmatter can't be changed safely.
    pub fn set_stage(&mut self, path: &NotePath, stage: Option<&str>) -> Result<()> {
        self.set_field(path, "stage", stage)
    }

    fn set_field(&mut self, path: &NotePath, name: &str, value: Option<&str>) -> Result<()> {
        let note = self.vault.read(path)?;
        let text =
            markdown::with_field(&note.text, name, value).ok_or_else(|| Error::UnsafeEdit {
                path: path.to_string(),
                reason: "its frontmatter can't be changed safely",
            })?;
        self.save(path, &text, &note.hash).map(|_| ())
    }

    /// Creates a folder, adding a number if the name is taken. Returns its path.
    ///
    /// # Errors
    /// See [`Vault::create_folder`].
    pub fn create_folder(&mut self, parent: &str, name: &str) -> Result<String> {
        self.vault.create_folder(parent, name)
    }

    /// Moves or renames a folder and keeps every link pointing where it did.
    ///
    /// # Errors
    /// [`Error::KeptFolder`] for the Atomic folder, or if it can't be moved. Nothing has changed then.
    pub fn rename_folder(&mut self, from: &str, to: &str) -> Result<Moved<String>> {
        if from == to {
            return Ok(Moved {
                to: to.to_owned(),
                links: RenameReport::default(),
            });
        }
        stays(from)?;
        self.refresh()?;
        let before = self.index.links()?;
        let mut moves = Moves {
            folder: Some((from.to_owned(), to.to_owned())),
            before: self.all_files(),
            ..Moves::default()
        };
        for note in self.index.notes()? {
            if let Some(new) = moved_path(note.path.as_str(), from, to) {
                moves.notes.insert(note.path, NotePath::new(new)?);
            }
        }
        self.vault.rename_folder(from, to)?;
        self.follow_order(&format!("{from}/"), &format!("{to}/"));
        if let Err(error) = self.library_follows(from, to) {
            tracing::error!(%error, "Library items still name the old folder");
        }
        Ok(Moved {
            to: to.to_owned(),
            links: self.settle(&moves, before)?,
        })
    }

    /// Sets the order of a folder's notes and subfolders, whose names end in `/`.
    /// An empty list sorts by name again.
    ///
    /// # Errors
    /// If it can't be saved.
    pub fn set_order(&mut self, folder: &str, names: Vec<String>) -> Result<()> {
        let mut order = self.vault.order();
        order.set(folder, names);
        self.vault.save_order(&order)
    }

    /// The order the user dragged things into.
    #[must_use]
    pub fn order(&self) -> Order {
        self.vault.order()
    }

    fn follow_order(&self, from: &str, to: &str) {
        let mut order = self.vault.order();
        if order.follow(from, to)
            && let Err(error) = self.vault.save_order(&order)
        {
            tracing::warn!(%error, "the custom order still has the old name");
        }
    }

    /// What was open last time.
    #[must_use]
    pub fn session(&self) -> Session {
        fs::read(self.home.join("session.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    /// Remembers what is open.
    ///
    /// # Errors
    /// If it can't be written.
    pub fn save_session(&self, session: &Session) -> Result<()> {
        write_json(&self.home.join("session.json"), session)
    }

    /// Brings everything else in line after files moved.
    fn settle(&mut self, moves: &Moves, before: Vec<KnownLink>) -> Result<RenameReport> {
        for (from, to) in &moves.notes {
            if let Err(error) = self.store.note_moved(from, to) {
                tracing::error!(%error, "test results still name the old path");
            }
        }
        self.refresh()?;
        let report = self.mend_links(moves, before)?;
        self.catch_up(&report.updated);
        Ok(report)
    }

    /// Rewrites each link that now leads somewhere else. That covers links to what moved,
    /// relative links inside it, and links whose short name became ambiguous.
    fn mend_links(&self, moves: &Moves, before: Vec<KnownLink>) -> Result<RenameReport> {
        let arrived: HashSet<&NotePath> = moves.notes.values().collect();
        let files = self.all_files();
        let names = self.index.names();
        let mut broken: BTreeMap<NotePath, HashMap<usize, NotePath>> = BTreeMap::new();
        let mut origin: HashMap<NotePath, String> = HashMap::new();
        let mut position = 0;
        let mut current = None;
        for link in before {
            let old_folder = link.from.folder().to_owned();
            let note = moves.note(link.from);
            if current.as_ref() != Some(&note) {
                (position, current) = (0, Some(note.clone()));
            }
            if let Some(goal) = link.to.map(|to| moves.note(to)) {
                // Quasar also finds Markdown links by name, but other programs don't. When one
                // end of such a link moves, its path has to be right.
                let touched =
                    !moves.arriving && (arrived.contains(&note) || arrived.contains(&goal));
                let now = if link.style == LinkStyle::Markdown && touched {
                    names.relative(&link.target, &note)
                } else {
                    names.resolve(&link.target, link.style, &note)
                };
                if now != Some(&goal) {
                    broken
                        .entry(note.clone())
                        .or_default()
                        .insert(position, goal);
                }
            } else if self
                .moved_file(moves, &files, &link.target, link.style, &old_folder, &note)
                .is_some()
            {
                // A picture or PDF, which the index doesn't follow.
                broken.entry(note.clone()).or_default();
            }
            origin.entry(note).or_insert(old_folder);
            position += 1;
        }
        let mut report = RenameReport::default();
        for (note, goals) in broken {
            let old_folder = origin.get(&note).map_or("", String::as_str);
            match self.rewrite(&note, &goals, names, moves, &files, old_folder) {
                Ok(true) => report.updated.push(note),
                Ok(false) => {}
                Err(error) => {
                    tracing::warn!(%error, "left old links in a note");
                    report.failed.push((note, error));
                }
            }
        }
        Ok(report)
    }

    /// How to write a link to a file that isn't a note, if the old way no longer works.
    fn moved_file(
        &self,
        moves: &Moves,
        files: &Files,
        target: &str,
        style: LinkStyle,
        old_folder: &str,
        note: &NotePath,
    ) -> Option<String> {
        if style == LinkStyle::Wiki {
            let old = moves.before.resolve(target, style, old_folder)?;
            let new = match moves.path(old) {
                None if moves.arriving => return None,
                new => new.unwrap_or_else(|| old.to_owned()),
            };
            if files.resolve(target, style, note.folder()) == Some(&new) {
                return None;
            }
            return files.spell(&new, note.folder(), target);
        }
        if target.starts_with('/') {
            return None;
        }
        let (old, now) = (join(old_folder, target)?, join(note.folder(), target));
        let new = match moves.path(&old) {
            // It didn't come along. A file of the vault with the same path is another one.
            None if moves.arriving => return None,
            new => new.unwrap_or(old),
        };
        let gone = now.as_ref() != Some(&new) && self.vault.has_file(&new);
        if !gone || NotePath::new(new.as_str()).is_ok() {
            return None;
        }
        Some(percent_encode(&relative(note.folder(), &new)))
    }

    fn rewrite(
        &self,
        note: &NotePath,
        goals: &HashMap<usize, NotePath>,
        names: &Names,
        moves: &Moves,
        files: &Files,
        old_folder: &str,
    ) -> Result<bool> {
        let file = self.vault.read(note)?;
        // The goals are counted from the version in the index.
        if self.index.hash_of(note)?.as_ref() != Some(&file.hash) {
            return Err(Error::Conflict(note.to_string()));
        }
        let mut changes = Vec::new();
        let mut unspeakable = false;
        for (position, link) in markdown::read(&file.text).links.into_iter().enumerate() {
            if let Some(goal) = goals.get(&position) {
                match names.spell(goal, link.style, note, &link.target) {
                    Some(text) => changes.push((link.range, text)),
                    None => unspeakable = true,
                }
            } else if let Some(text) =
                self.moved_file(moves, files, &link.target, link.style, old_folder, note)
            {
                changes.push((link.range, text));
            }
        }
        let changed = !changes.is_empty();
        if changed {
            let text = markdown::replace(&file.text, changes);
            self.vault.save(note, &text, &file.hash)?;
        }
        if unspeakable {
            return Err(Error::UnsafeEdit {
                path: note.to_string(),
                reason: "no link can name the note's new path",
            });
        }
        Ok(changed)
    }

    /// Returns a card's ID, writing a new one into the note if it has none of its own.
    ///
    /// # Errors
    /// [`Error::NotFound`] if the card changed since it was listed, and [`Error::UnsafeEdit`]
    /// if its block can't take an ID.
    pub fn identify_card(&mut self, note: &NotePath, key: &str) -> Result<String> {
        let found = self
            .index
            .cards()?
            .into_iter()
            .find(|card| card.note == *note && card.key == key);
        if let Some(id) = found.and_then(|card| card.id) {
            return Ok(id);
        }
        let file = self.vault.read(note)?;
        let mut keys = CardKeys::default();
        let card = markdown::read(&file.text)
            .cards
            .into_iter()
            .find(|card| keys.next(note, card.id.as_deref(), &card.question, &card.answer) == key)
            .ok_or_else(|| Error::NotFound(format!("a card in {note}")))?;
        let id = new_card_id()?;
        let text =
            markdown::with_card_id(&file.text, &card, &id).ok_or_else(|| Error::UnsafeEdit {
                path: note.to_string(),
                reason: "the card's block can't take an ID",
            })?;
        self.save(note, &text, &file.hash)?;
        Ok(id)
    }

    /// What there is to review today. Flashcards only: questions belong to tests.
    ///
    /// `new_cards` is how many cards may be reviewed for the first time in one day. Cards
    /// that were reviewed before are never held back.
    ///
    /// # Errors
    /// If the databases can't be read.
    pub fn reviews(&self, clock: &Clock, new_cards: Option<u32>) -> Result<Reviews> {
        let known = self.store.due(clock)?;
        let (mut due, mut waiting, mut seen) = (Vec::new(), 0, Vec::new());
        let mut room = match new_cards {
            Some(most) => usize::try_from(most)
                .unwrap_or(usize::MAX)
                .saturating_sub(self.store.started_on(clock.day())?),
            None => usize::MAX,
        };
        for card in self.index.cards()? {
            if card.kind != CardKind::Flashcard || !card.ready {
                continue;
            }
            let found = card.id.as_ref().and_then(|id| known.get(id));
            // Cards come note by note.
            if found.is_some() && seen.last() != Some(&card.note) {
                seen.push(card.note.clone());
            }
            let history = match found {
                Some(None) => continue,
                Some(Some(history)) => Some(history),
                None if room == 0 => {
                    waiting += 1;
                    continue;
                }
                None => {
                    room -= 1;
                    None
                }
            };
            due.push((
                review::place(history, clock),
                DueCard {
                    days: self.scheduler.days(history, clock)?,
                    key: card.key,
                    id: card.id,
                    note: card.note,
                    question: card.question,
                    answer: card.answer,
                },
            ));
        }
        // Keeps the order of the notes where nothing else decides.
        due.sort_by_key(|(place, _)| *place);
        Ok(Reviews {
            due: due.into_iter().map(|(_, card)| card).collect(),
            waiting,
            reviewed: self.store.reviewed_on(clock.day())?,
            history: review::history(self.store.reviewed_until(clock.day(), HISTORY_DAYS)?, clock),
            known: seen,
            streak: review::streak(self.store.days_until(clock.day())?, clock),
        })
    }

    /// Every flashcard, note by note, to practice without a schedule.
    ///
    /// # Errors
    /// If the index can't be read.
    pub fn flashcards(&self) -> Result<Vec<Flashcard>> {
        let cards = self.index.cards()?.into_iter();
        Ok(cards
            .filter(|card| card.kind == CardKind::Flashcard && card.ready)
            .map(|card| Flashcard {
                key: card.key,
                note: card.note,
                question: card.question,
                answer: card.answer,
            })
            .collect())
    }

    /// Saves how well the user knew a card. The card's note gets an ID for it if it has none.
    ///
    /// # Errors
    /// See [`Workspace::identify_card`]. Nothing is saved then.
    pub fn review(
        &mut self,
        note: &NotePath,
        key: &str,
        rating: Rating,
        clock: &Clock,
    ) -> Result<()> {
        let id = self.identify_card(note, key)?;
        let known = match (self.store.schedule(&id)?, self.store.last_day(&id)?) {
            (Some(schedule), Some(last_day)) => Some(Known { schedule, last_day }),
            _ => None,
        };
        let next = self.scheduler.rate(known.as_ref(), rating, clock)?;
        self.store.record_review(&id, rating, &next, clock.day())
    }

    /// Saves the result of a practice test and returns the one before it. Questions without
    /// an ID get one, so that their answers can be told apart later.
    ///
    /// # Errors
    /// [`Error::NotFound`] if the note is gone, or if the result can't be written.
    pub fn finish_test(
        &mut self,
        note: &NotePath,
        answers: &[TestAnswer],
        clock: &Clock,
    ) -> Result<Option<Attempt>> {
        self.vault.entry(note.clone())?;
        let before = self.store.last_attempt(note)?;
        let count = |n: usize| i64::try_from(n).unwrap_or(i64::MAX);
        let attempt = Attempt {
            finished_at: clock.now(),
            correct: count(answers.iter().filter(|answer| answer.correct).count()),
            total: count(answers.len()),
        };
        let mut named: Vec<(String, u32, bool)> = Vec::new();
        for answer in answers {
            match self.identify_question(note, answer, &named) {
                Ok(id) => named.push((id, answer.picked, answer.correct)),
                // The score still counts. Only what was picked here is lost.
                Err(error) => tracing::warn!(%error, "left an answer out of a test result"),
            }
        }
        self.store.record_test(note, &attempt, &named)?;
        Ok(before)
    }

    fn identify_question(
        &mut self,
        note: &NotePath,
        answer: &TestAnswer,
        named: &[(String, u32, bool)],
    ) -> Result<String> {
        // Writing an ID changes the note and the keys in it, so this looks again each time.
        let mut same: Vec<_> = self
            .index
            .cards()?
            .into_iter()
            .filter(|card| {
                card.note == *note
                    && card.kind == CardKind::Question
                    && card.question == answer.question
                    && !named.iter().any(|(id, ..)| card.id.as_ref() == Some(id))
            })
            .collect();
        same.sort_by_key(|card| card.id != answer.id);
        let card = same
            .first()
            .ok_or_else(|| Error::NotFound(format!("a question in {note}")))?;
        let key = card.key.clone();
        self.identify_card(note, &key)
    }

    /// Takes a snapshot if the last one is an hour old. Call this on opening and every hour.
    ///
    /// # Errors
    /// If the snapshot can't be written.
    pub fn snapshot_if_due(&self) -> Result<Option<Snapshot>> {
        if self.store.is_empty()? {
            return Ok(None);
        }
        backup::take_if_due(self.store.connection(), &self.vault.backups(), now_ms())
    }

    /// Takes a snapshot if anything changed since the last one. Call this before closing, or
    /// the latest reviews would only exist on this computer until the next time.
    ///
    /// # Errors
    /// If the snapshot can't be written.
    pub fn snapshot(&self) -> Result<Option<Snapshot>> {
        if self.store.is_empty()? {
            return Ok(None);
        }
        backup::take(
            self.store.connection(),
            &self.vault.backups(),
            Reason::Daily,
            now_ms(),
        )
    }

    /// How many reviews were ever done.
    ///
    /// # Errors
    /// If the database can't be read.
    pub fn reviews_done(&self) -> Result<i64> {
        self.store.review_count()
    }

    pub(crate) fn has_no_history(&self) -> Result<bool> {
        self.store.is_empty()
    }

    pub(crate) fn history_size(&self) -> Result<u64> {
        self.store.size()
    }

    pub(crate) fn history(&self) -> Result<crate::store::Past> {
        self.store.past()
    }

    /// A copy of the database, outside the vault.
    pub(crate) fn copy_history(&self) -> Result<tempfile::NamedTempFile> {
        backup::copy_of(self.store.connection(), &self.home)
    }

    /// Goes back to a snapshot while the vault stays open. What there is now becomes a
    /// snapshot first, and its name is returned, so this can be undone.
    ///
    /// # Errors
    /// [`Error::NotFound`] or [`Error::Damaged`] if the snapshot can't be used. Nothing has
    /// changed then.
    pub fn restore_history(&mut self, name: &str) -> Result<String> {
        let folder = self.vault.backups();
        let now = now_ms();
        // Copied before the one below is made, which can push an old snapshot out.
        let older = backup::prepare(&folder, name)?;
        let saved = match backup::take(self.store.connection(), &folder, Reason::Daily, now)? {
            Some(snapshot) => snapshot,
            None => backup::list(&folder)?
                .into_iter()
                .next()
                .ok_or_else(|| Error::NotFound(name.to_owned()))?,
        };
        // Opening it brings an old format up to date, away from the real database.
        let older = Store::open(older.path(), |_, _| Ok(()))?;
        self.store.become_copy_of(&older)?;
        self.mark_cards()?;
        Ok(saved.name)
    }

    /// Snapshots that can be restored, newest first.
    ///
    /// # Errors
    /// If the folder can't be read.
    pub fn recoverable(&self) -> Result<Vec<Recoverable>> {
        recoverable(&self.vault)
    }

    /// Saved copies of the review history, newest first.
    ///
    /// # Errors
    /// If the folder can't be read.
    pub fn snapshots(&self) -> Result<Vec<Snapshot>> {
        backup::list(&self.vault.backups())
    }
}

/// Old and new places of everything a rename or an import moved.
#[derive(Default)]
struct Moves {
    notes: BTreeMap<NotePath, NotePath>,
    folder: Option<(String, String)>,
    /// Single files that aren't notes.
    files: HashMap<String, String>,
    /// Every file as it was, to know what a link meant.
    before: Files,
    /// True for an import, where old paths are from another folder than the vault.
    arriving: bool,
}

impl Moves {
    fn note(&self, path: NotePath) -> NotePath {
        self.notes.get(&path).cloned().unwrap_or(path)
    }

    /// The new path of any file. Nothing if it stayed.
    fn path(&self, old: &str) -> Option<String> {
        if let Some(new) = self.files.get(old) {
            return Some(new.clone());
        }
        let (from, to) = self.folder.as_ref()?;
        moved_path(old, from, to)
    }
}

/// Snapshots that can be read, newest first.
fn recoverable(vault: &Vault) -> Result<Vec<Recoverable>> {
    let folder = vault.backups();
    let found = backup::list(&folder)?;
    Ok(found
        .into_iter()
        .filter_map(|snapshot| {
            let reviews = crate::store::count_reviews(&folder.join(&snapshot.name)).ok()?;
            Some(Recoverable { snapshot, reviews })
        })
        .collect())
}

/// Starts with a letter, so YAML never takes it for a number.
fn new_card_id() -> Result<String> {
    Ok(format!("c{}", random_hex::<6>()?))
}

/// Tells a moved vault from a copied one. Both carry the same ID, but after a copy the
/// original is still where it was, and two vaults must not share one review history.
fn settle_identity(vault: &mut Vault, data: &Path) -> Result<()> {
    let file = data.join("vaults").join(vault.id()).join("location");
    let known = match fs::read_to_string(&file) {
        Ok(path) => PathBuf::from(path),
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error).context("read", &file),
    };
    if known != vault.root()
        && known.is_dir()
        && Vault::open(&known)
            .is_ok_and(|other| other.id() == vault.id() && other.root() != vault.root())
    {
        vault.renew_id()?;
    }
    Ok(())
}

fn remember_location(vault: &Vault, home: &Path) -> Result<()> {
    let file = home.join("location");
    // A path that isn't text can't be stored. Such a vault works, but copies aren't recognized.
    let Some(root) = vault.root().to_str() else {
        return Ok(());
    };
    if fs::read_to_string(&file).is_ok_and(|known| known == root) {
        return Ok(());
    }
    fs::write(&file, root).context("write", &file)
}
