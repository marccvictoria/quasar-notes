//! The search index: titles, text, links, tags and cards.
//!
//! This is a cache. It can be deleted at any time and is rebuilt from the notes, so it
//! must never hold anything that exists only here.

mod files;
mod names;

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use rusqlite::{Connection, Transaction, params};

use crate::Result;
use crate::error::IoContext;
use crate::markdown::{self, CardKind, LinkStyle};
use crate::vault::{ContentHash, Entry, NotePath, Vault};

pub(crate) use files::{Files, name_of};
pub(crate) use names::{Names, join, relative};

/// Raise this whenever the tables or what goes into them change. Old indexes are then rebuilt.
const VERSION: i64 = 4;

const SCHEMA: &str = "
    CREATE TABLE notes (
        id INTEGER PRIMARY KEY,
        path TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        is_test INTEGER NOT NULL,
        stage TEXT,
        modified_ns INTEGER NOT NULL,
        created INTEGER NOT NULL,
        size INTEGER NOT NULL,
        hash TEXT NOT NULL
    ) STRICT;
    CREATE TABLE links (
        note INTEGER NOT NULL REFERENCES notes ON DELETE CASCADE,
        position INTEGER NOT NULL,
        target TEXT NOT NULL,
        style INTEGER NOT NULL,
        to_path TEXT,
        excerpt TEXT NOT NULL,
        PRIMARY KEY (note, position)
    ) STRICT, WITHOUT ROWID;
    CREATE INDEX links_to ON links (to_path);
    CREATE TABLE outside (
        note INTEGER NOT NULL REFERENCES notes ON DELETE CASCADE,
        position INTEGER NOT NULL,
        target TEXT NOT NULL,
        excerpt TEXT NOT NULL,
        PRIMARY KEY (note, position)
    ) STRICT, WITHOUT ROWID;
    CREATE TABLE tags (
        tag TEXT NOT NULL,
        note INTEGER NOT NULL REFERENCES notes ON DELETE CASCADE,
        PRIMARY KEY (tag, note)
    ) STRICT, WITHOUT ROWID;
    CREATE INDEX tags_note ON tags (note);
    CREATE TABLE cards (
        note INTEGER NOT NULL REFERENCES notes ON DELETE CASCADE,
        position INTEGER NOT NULL,
        kind INTEGER NOT NULL,
        id TEXT,
        question TEXT NOT NULL,
        answer TEXT NOT NULL,
        ready INTEGER NOT NULL,
        PRIMARY KEY (note, position)
    ) STRICT, WITHOUT ROWID;
    CREATE INDEX cards_id ON cards (id);
    CREATE VIRTUAL TABLE search USING fts5 (title, body, tokenize = \"unicode61 remove_diacritics 2\", prefix = '2 3');
";

const NOTE_INFO: &str =
    "SELECT path, title, is_test, stage, modified_ns / 1000000, created FROM notes";

/// A note as shown in lists.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NoteInfo {
    /// Where it is.
    pub path: NotePath,
    /// Its own title, or else its file name.
    pub title: String,
    /// True for practice tests.
    pub is_test: bool,
    /// Its stage, if it has one.
    pub stage: Option<String>,
    /// Last change, in Unix milliseconds.
    pub modified: i64,
    /// Creation, in Unix milliseconds.
    pub created: i64,
}

/// A note with some of its text.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Match {
    /// Where the note is.
    pub path: NotePath,
    /// Its title.
    pub title: String,
    /// The text that matched, or the text around a link.
    pub excerpt: String,
}

/// A flashcard or question as found in the notes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IndexedCard {
    /// Names this card until the note changes. Use it with [`crate::Workspace::identify_card`].
    pub key: String,
    /// The ID in the note. Nothing if it has none, or if an older note already uses it,
    /// as happens when a note is copied.
    pub id: Option<String>,
    /// What it is for.
    pub kind: CardKind,
    /// The note it is in.
    pub note: NotePath,
    /// The question.
    pub question: String,
    /// The answer.
    pub answer: String,
    /// False if it is unfinished and can't be reviewed.
    pub ready: bool,
}

/// What a refresh changed.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Refreshed {
    /// Notes that are new or have new text.
    pub changed: Vec<NotePath>,
    /// Notes that are gone.
    pub removed: Vec<NotePath>,
    /// Files that couldn't be read.
    pub skipped: Vec<PathBuf>,
}

impl Refreshed {
    /// True if nothing in the notes changed.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.changed.is_empty() && self.removed.is_empty()
    }
}

/// One link as the index last saw it.
#[derive(Debug)]
pub(crate) struct KnownLink {
    pub(crate) from: NotePath,
    pub(crate) target: String,
    pub(crate) style: LinkStyle,
    pub(crate) to: Option<NotePath>,
}

/// The open index.
#[derive(Debug)]
pub struct Index {
    db: Connection,
    names: Names,
}

impl Index {
    /// Opens the index, starting over if it is missing, damaged or from another version.
    ///
    /// # Errors
    /// If a new index can't be created.
    pub fn open(file: &Path) -> Result<Self> {
        if let Some(folder) = file.parent() {
            fs::create_dir_all(folder).context("create", folder)?;
        }
        if file.exists() {
            match Self::open_existing(file) {
                Ok(Some(index)) => return Ok(index),
                Ok(None) => tracing::info!("rebuilding the index for this version"),
                Err(error) => tracing::warn!(%error, "rebuilding a damaged index"),
            }
            for suffix in ["", "-wal", "-shm"] {
                let mut name = file.as_os_str().to_owned();
                name.push(suffix);
                match fs::remove_file(&name) {
                    Err(error) if error.kind() != ErrorKind::NotFound => {
                        return Err(error).context("remove", file);
                    }
                    _ => {}
                }
            }
        }
        let mut db = connect(file)?;
        let tx = db.transaction()?;
        tx.execute_batch(SCHEMA)?;
        tx.pragma_update(None, "user_version", VERSION)?;
        tx.commit()?;
        Ok(Self {
            db,
            names: Names::default(),
        })
    }

    fn open_existing(file: &Path) -> Result<Option<Self>> {
        let db = connect(file)?;
        let version: i64 = db.pragma_query_value(None, "user_version", |row| row.get(0))?;
        if version != VERSION {
            return Ok(None);
        }
        let check: String = db.pragma_query_value(None, "quick_check", |row| row.get(0))?;
        if check != "ok" {
            return Ok(None);
        }
        let names = read_names(&db)?;
        Ok(Some(Self { db, names }))
    }

    /// Brings the whole index in line with the vault. Only reads notes whose size or date
    /// changed, and calls `progress` with how many were read and how many there are to read.
    ///
    /// # Errors
    /// If the vault can't be listed or the index can't be written.
    pub fn refresh(
        &mut self,
        vault: &Vault,
        progress: impl FnMut(usize, usize),
    ) -> Result<Refreshed> {
        let listing = vault.list()?;
        let mut done = Refreshed {
            skipped: listing.skipped,
            ..Refreshed::default()
        };
        let known = self.known()?;
        let present: HashSet<_> = listing
            .notes
            .iter()
            .map(|entry| entry.path.clone())
            .collect();
        let stale = listing.notes.into_iter().filter(|entry| {
            known.get(&entry.path).is_none_or(|(modified, size, _)| {
                (*modified, *size) != (entry.modified_ns, entry.size)
            })
        });
        let stale: Vec<_> = stale.collect();
        done.removed = known
            .keys()
            .filter(|path| !present.contains(*path))
            .cloned()
            .collect();
        done.removed.sort();
        self.apply(vault, stale, &known, &mut done, progress)?;
        Ok(done)
    }

    /// Brings some notes up to date, whether they were added, changed or removed.
    ///
    /// # Errors
    /// If the index can't be written.
    pub fn refresh_some(&mut self, vault: &Vault, paths: &[NotePath]) -> Result<Refreshed> {
        let mut done = Refreshed::default();
        let known = self.known()?;
        let mut stale = Vec::new();
        for path in paths.iter().collect::<HashSet<_>>() {
            match vault.entry(path.clone()) {
                Ok(entry) => stale.push(entry),
                Err(_) if known.contains_key(path) => done.removed.push(path.clone()),
                Err(_) => {}
            }
        }
        self.apply(vault, stale, &known, &mut done, |_, _| {})?;
        Ok(done)
    }

    fn apply(
        &mut self,
        vault: &Vault,
        stale: Vec<Entry>,
        known: &HashMap<NotePath, (i64, u64, ContentHash)>,
        done: &mut Refreshed,
        mut progress: impl FnMut(usize, usize),
    ) -> Result<()> {
        let tx = self.db.transaction()?;
        let mut names_changed = !done.removed.is_empty();
        for path in &done.removed {
            remove(&tx, path)?;
        }
        let total = stale.len();
        for (read, entry) in stale.into_iter().enumerate() {
            progress(read, total);
            let note = match vault.read(&entry.path) {
                Ok(note) => note,
                Err(error) => {
                    tracing::warn!(%error, "left a note out of the index");
                    if known.contains_key(&entry.path) {
                        remove(&tx, &entry.path)?;
                        names_changed = true;
                        done.removed.push(entry.path.clone());
                    }
                    done.skipped.push(vault.root().join(entry.path.as_str()));
                    continue;
                }
            };
            let old = known.get(&entry.path);
            if old.is_some_and(|(.., hash)| *hash == note.hash) {
                tx.execute(
                    "UPDATE notes SET modified_ns = ?2, size = ?3 WHERE path = ?1",
                    params![entry.path.as_str(), entry.modified_ns, size(&entry)],
                )?;
                continue;
            }
            names_changed |= old.is_none();
            insert(&tx, &entry, &note.hash, &markdown::read(&note.text))?;
            done.changed.push(entry.path);
        }
        done.changed.sort();
        let names = if names_changed {
            read_names(&tx)?
        } else {
            std::mem::take(&mut self.names)
        };
        let linked = if names_changed {
            link_all(&tx, &names)
        } else {
            link_some(&tx, &names, &done.changed)
        };
        // Put the names back before failing, so a full disk doesn't also break link lookup.
        self.names = names;
        linked?;
        tx.commit()?;
        Ok(())
    }

    fn known(&self) -> Result<HashMap<NotePath, (i64, u64, ContentHash)>> {
        let mut query = self
            .db
            .prepare_cached("SELECT path, modified_ns, size, hash FROM notes")?;
        let rows = query.query_map([], |row| {
            let size = u64::try_from(row.get::<_, i64>(2)?).unwrap_or(0);
            Ok((
                path(row, 0)?,
                (row.get(1)?, size, ContentHash::from_stored(row.get(3)?)),
            ))
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Every note, sorted by path.
    ///
    /// # Errors
    /// If the index can't be read.
    pub fn notes(&self) -> Result<Vec<NoteInfo>> {
        let mut query = self
            .db
            .prepare_cached(&format!("{NOTE_INFO} ORDER BY path"))?;
        let rows = query.query_map([], note_info)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Finds notes containing every word, best match first. The last word can be unfinished.
    ///
    /// # Errors
    /// If the index can't be read.
    pub fn search(&self, text: &str, limit: usize) -> Result<Vec<Match>> {
        // Quoting keeps `AND`, `*` or `title:` from being read as search commands.
        let words: Vec<_> = text
            .split(|c: char| c.is_whitespace() || c == '"' || c == '\0')
            .filter(|word| word.chars().any(char::is_alphanumeric))
            .map(|word| format!("\"{word}\""))
            .collect();
        if words.is_empty() {
            return Ok(Vec::new());
        }
        let mut query = self.db.prepare_cached(
            "SELECT notes.path, notes.title, snippet(search, 1, '', '', '…', 24)
             FROM search JOIN notes ON notes.id = search.rowid
             WHERE search MATCH ?1
             ORDER BY bm25(search, 10.0, 1.0), notes.path
             LIMIT ?2",
        )?;
        let rows = query.query_map(
            params![
                format!("{}*", words.join(" ")),
                i64::try_from(limit).unwrap_or(i64::MAX)
            ],
            |row| {
                let excerpt: String = row.get(2)?;
                Ok(Match {
                    path: path(row, 0)?,
                    title: row.get(1)?,
                    excerpt: excerpt.split_whitespace().collect::<Vec<_>>().join(" "),
                })
            },
        )?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Notes that link to a note, each listed once.
    ///
    /// # Errors
    /// If the index can't be read.
    pub fn backlinks(&self, to: &NotePath) -> Result<Vec<Match>> {
        let mut query = self.db.prepare_cached(
            "SELECT notes.path, notes.title, links.excerpt, min(links.position)
             FROM links JOIN notes ON notes.id = links.note
             WHERE links.to_path = ?1 AND notes.path <> ?1
             GROUP BY notes.id ORDER BY notes.path",
        )?;
        let rows = query.query_map([to.as_str()], |row| {
            Ok(Match {
                path: path(row, 0)?,
                title: row.get(1)?,
                excerpt: row.get(2)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Links to web pages and files for which `wanted` is true, in order. Each comes with the
    /// note it is in. `wanted` gets the note's path and the address as written.
    ///
    /// # Errors
    /// If the index can't be read.
    /// Wikilinks that lead to no note, with the text around them. They can mean a file.
    pub(crate) fn file_links(
        &self,
        wanted: impl Fn(&NotePath, &str) -> bool,
    ) -> Result<Vec<(Match, String)>> {
        let mut query = self.db.prepare_cached(
            "SELECT notes.path, notes.title, links.excerpt, links.target
             FROM links JOIN notes ON notes.id = links.note
             WHERE links.to_path IS NULL AND links.style = 0
             ORDER BY notes.path, links.position",
        )?;
        matching(query.query([])?, wanted)
    }

    pub(crate) fn outside_links(
        &self,
        wanted: impl Fn(&NotePath, &str) -> bool,
    ) -> Result<Vec<(Match, String)>> {
        let mut query = self.db.prepare_cached(
            "SELECT notes.path, notes.title, outside.excerpt, outside.target
             FROM outside JOIN notes ON notes.id = outside.note
             ORDER BY notes.path, outside.position",
        )?;
        matching(query.query([])?, wanted)
    }

    /// Pairs of linked notes, each pair once, for the constellation.
    ///
    /// # Errors
    /// If the index can't be read.
    pub fn connections(&self) -> Result<Vec<(NotePath, NotePath)>> {
        let mut query = self.db.prepare_cached(
            "SELECT DISTINCT min(notes.path, links.to_path), max(notes.path, links.to_path)
             FROM links JOIN notes ON notes.id = links.note
             WHERE links.to_path IS NOT NULL AND links.to_path <> notes.path
             ORDER BY 1, 2",
        )?;
        let rows = query.query_map([], |row| Ok((path(row, 0)?, path(row, 1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// One note, if it is in the index.
    ///
    /// # Errors
    /// If the index can't be read.
    pub fn note(&self, path: &NotePath) -> Result<Option<NoteInfo>> {
        let mut query = self
            .db
            .prepare_cached(&format!("{NOTE_INFO} WHERE path = ?1"))?;
        let mut rows = query.query_map([path.as_str()], note_info)?;
        Ok(rows.next().transpose()?)
    }

    /// Every tag with the number of notes using it, sorted by name.
    ///
    /// # Errors
    /// If the index can't be read.
    pub fn tags(&self) -> Result<Vec<(String, i64)>> {
        let mut query = self
            .db
            .prepare_cached("SELECT tag, count(*) FROM tags GROUP BY tag ORDER BY tag")?;
        let rows = query.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Every flashcard and question, in the order they appear.
    ///
    /// # Errors
    /// If the index can't be read.
    pub fn cards(&self) -> Result<Vec<IndexedCard>> {
        // Of several cards with one ID, the one in the oldest note keeps it.
        let mut query = self.db.prepare_cached(
            "SELECT notes.path, cards.kind, cards.id, cards.question, cards.answer, cards.ready,
                    row_number() OVER (PARTITION BY cards.id ORDER BY notes.created, notes.path, cards.position)
             FROM cards JOIN notes ON notes.id = cards.note
             ORDER BY notes.path, cards.position",
        )?;
        let mut keys = CardKeys::default();
        let rows = query.query_map([], |row| {
            let note = path(row, 0)?;
            let (question, answer): (String, String) = (row.get(3)?, row.get(4)?);
            let first: bool = row.get::<_, i64>(6)? == 1;
            let written: Option<String> = row.get(2)?;
            Ok(IndexedCard {
                key: keys.next(&note, written.as_deref(), &question, &answer),
                id: written.filter(|_| first),
                kind: if row.get(1)? {
                    CardKind::Question
                } else {
                    CardKind::Flashcard
                },
                note,
                question,
                answer,
                ready: row.get(5)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub(crate) fn names(&self) -> &Names {
        &self.names
    }

    pub(crate) fn hash_of(&self, note: &NotePath) -> Result<Option<ContentHash>> {
        let mut query = self
            .db
            .prepare_cached("SELECT hash FROM notes WHERE path = ?1")?;
        let mut rows = query.query_map([note.as_str()], |row| {
            row.get(0).map(ContentHash::from_stored)
        })?;
        Ok(rows.next().transpose()?)
    }

    /// Every link, in order within each note.
    pub(crate) fn links(&self) -> Result<Vec<KnownLink>> {
        let mut query = self.db.prepare_cached(
            "SELECT notes.path, links.target, links.style, links.to_path
             FROM links JOIN notes ON notes.id = links.note ORDER BY links.note, links.position",
        )?;
        let rows = query.query_map([], |row| {
            let to: Option<String> = row.get(3)?;
            Ok(KnownLink {
                from: path(row, 0)?,
                target: row.get(1)?,
                style: style(row.get(2)?),
                to: to.and_then(|to| NotePath::new(to).ok()),
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}

/// Identifies cards by note and text, because not every card has an ID of its own.
/// Identical cards in one note are told apart by their order.
#[derive(Default)]
pub(crate) struct CardKeys(HashMap<ContentHash, usize>);

impl CardKeys {
    /// Must be given a note's cards in order.
    pub(crate) fn next(
        &mut self,
        note: &NotePath,
        id: Option<&str>,
        question: &str,
        answer: &str,
    ) -> String {
        let text = [note.as_str(), id.unwrap_or_default(), question, answer].join("\0");
        let hash = ContentHash::of(text.as_bytes());
        let seen = self.0.entry(hash.clone()).or_default();
        *seen += 1;
        format!("{}-{seen}", hash.as_str())
    }
}

fn connect(file: &Path) -> Result<Connection> {
    let db = Connection::open(file)?;
    db.busy_timeout(std::time::Duration::from_secs(5))?;
    db.pragma_update(None, "journal_mode", "WAL")?;
    // A power cut may lose the latest changes but can't damage the file, and the index can be rebuilt.
    db.pragma_update(None, "synchronous", "NORMAL")?;
    db.pragma_update(None, "foreign_keys", true)?;
    Ok(db)
}

fn note_info(row: &rusqlite::Row<'_>) -> rusqlite::Result<NoteInfo> {
    Ok(NoteInfo {
        path: path(row, 0)?,
        title: row.get(1)?,
        is_test: row.get(2)?,
        stage: row.get(3)?,
        modified: row.get(4)?,
        created: row.get(5)?,
    })
}

fn path(row: &rusqlite::Row<'_>, column: usize) -> rusqlite::Result<NotePath> {
    let text: String = row.get(column)?;
    NotePath::new(text).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(
            column,
            rusqlite::types::Type::Text,
            Box::new(error),
        )
    })
}

fn style(stored: i64) -> LinkStyle {
    if stored == 0 {
        LinkStyle::Wiki
    } else {
        LinkStyle::Markdown
    }
}

fn size(entry: &Entry) -> i64 {
    i64::try_from(entry.size).unwrap_or(i64::MAX)
}

fn read_names(db: &Connection) -> Result<Names> {
    let mut query = db.prepare("SELECT path FROM notes")?;
    let paths = query.query_map([], |row| path(row, 0))?;
    Ok(Names::new(paths.collect::<rusqlite::Result<Vec<_>>>()?))
}

fn remove(tx: &Transaction<'_>, note: &NotePath) -> Result<()> {
    tx.prepare_cached("DELETE FROM search WHERE rowid = (SELECT id FROM notes WHERE path = ?1)")?
        .execute([note.as_str()])?;
    tx.prepare_cached("DELETE FROM notes WHERE path = ?1")?
        .execute([note.as_str()])?;
    Ok(())
}

fn matching(
    mut rows: rusqlite::Rows<'_>,
    wanted: impl Fn(&NotePath, &str) -> bool,
) -> Result<Vec<(Match, String)>> {
    let mut found = Vec::new();
    while let Some(row) = rows.next()? {
        let (note, target): (NotePath, String) = (path(row, 0)?, row.get(3)?);
        if wanted(&note, &target) {
            let link = Match {
                path: note,
                title: row.get(1)?,
                excerpt: row.get(2)?,
            };
            found.push((link, target));
        }
    }
    Ok(found)
}

fn insert(
    tx: &Transaction<'_>,
    entry: &Entry,
    hash: &ContentHash,
    document: &markdown::Document,
) -> Result<()> {
    remove(tx, &entry.path)?;
    let title = document.title.as_deref().unwrap_or(entry.path.name());
    tx.prepare_cached("INSERT INTO notes (path, title, is_test, stage, modified_ns, created, size, hash) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)")?
        .execute(params![entry.path.as_str(), title, document.is_test, document.stage, entry.modified_ns, entry.created, size(entry), hash.as_str()])?;
    let note = tx.last_insert_rowid();
    tx.prepare_cached("INSERT INTO search (rowid, title, body) VALUES (?1, ?2, ?3)")?
        .execute(params![note, title, document.body])?;
    for (position, link) in (0_i64..).zip(&document.links) {
        tx.prepare_cached("INSERT INTO links (note, position, target, style, excerpt) VALUES (?1, ?2, ?3, ?4, ?5)")?
            .execute(params![note, position, link.target, i64::from(link.style == LinkStyle::Markdown), link.excerpt])?;
    }
    for (position, link) in (0_i64..).zip(&document.outside) {
        tx.prepare_cached(
            "INSERT INTO outside (note, position, target, excerpt) VALUES (?1, ?2, ?3, ?4)",
        )?
        .execute(params![note, position, link.target, link.excerpt])?;
    }
    for tag in &document.tags {
        tx.prepare_cached("INSERT OR IGNORE INTO tags (note, tag) VALUES (?1, ?2)")?
            .execute(params![note, tag])?;
    }
    for (position, card) in (0_i64..).zip(&document.cards) {
        tx.prepare_cached("INSERT INTO cards (note, position, kind, id, question, answer, ready) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")?
            .execute(params![note, position, card.kind == CardKind::Question, card.id, card.question, card.answer, card.ready])?;
    }
    Ok(())
}

/// Adding, removing or renaming any note can change what other notes' links mean.
fn link_all(tx: &Transaction<'_>, names: &Names) -> Result<()> {
    link(tx, names, "", [])
}

fn link_some(tx: &Transaction<'_>, names: &Names, notes: &[NotePath]) -> Result<()> {
    notes
        .iter()
        .try_for_each(|note| link(tx, names, "WHERE notes.path = ?1", [note.as_str()]))
}

fn link<const N: usize>(
    tx: &Transaction<'_>,
    names: &Names,
    which: &str,
    with: [&str; N],
) -> Result<()> {
    let mut query = tx.prepare_cached(&format!(
        "SELECT links.note, links.position, notes.path, links.target, links.style, links.to_path FROM links JOIN notes ON notes.id = links.note {which}"
    ))?;
    let mut rows = query.query(rusqlite::params_from_iter(with))?;
    let mut changes: Vec<(i64, i64, Option<String>)> = Vec::new();
    while let Some(row) = rows.next()? {
        let (target, old): (String, Option<String>) = (row.get(3)?, row.get(5)?);
        let to = names
            .resolve(&target, style(row.get(4)?), &path(row, 2)?)
            .map(NotePath::as_str);
        if to != old.as_deref() {
            changes.push((row.get(0)?, row.get(1)?, to.map(str::to_owned)));
        }
    }
    let mut update =
        tx.prepare_cached("UPDATE links SET to_path = ?3 WHERE note = ?1 AND position = ?2")?;
    for (note, position, to) in changes {
        update.execute(params![note, position, to])?;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
