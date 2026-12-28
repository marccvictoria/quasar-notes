//! Snapshots of the review history, kept in the vault so they travel with the notes.

use std::collections::BTreeSet;
use std::ffi::OsString;
use std::fs::{self, File};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use rusqlite::Connection;
use rusqlite::backup::Backup;
use tempfile::NamedTempFile;

use crate::error::IoContext;
use crate::time::{DAY_MS, from_stamp, stamp};
use crate::vault::ContentHash;
use crate::{Error, Result, store};

/// Of the snapshots from one day only the last is kept, so taking them often costs little.
const BETWEEN_MS: i64 = 3_600_000;
const DAILY: usize = 7;
const WEEKLY: usize = 4;
const BEFORE_MIGRATION: usize = 3;
const MIGRATION_PREFIX: &str = "before-update-";

/// A saved copy of the review history.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Snapshot {
    /// The file name, which also identifies it.
    pub name: String,
    /// When it was taken, in Unix milliseconds.
    pub at: i64,
    /// True if it was taken because a new version changed the database's format.
    pub before_migration: bool,
}

/// Why a snapshot is taken.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Reason {
    Daily,
    Migration,
}

/// Lists snapshots, newest first. Other files in the folder are ignored.
pub(crate) fn list(folder: &Path) -> Result<Vec<Snapshot>> {
    let entries = match fs::read_dir(folder) {
        Ok(entries) => entries,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error).context("read", folder),
    };
    let mut found = Vec::new();
    for entry in entries {
        let name = entry.context("read", folder)?.file_name();
        found.extend(name.to_str().and_then(parse));
    }
    found.sort_by(|a, b| b.at.cmp(&a.at).then_with(|| a.name.cmp(&b.name)));
    Ok(found)
}

fn parse(name: &str) -> Option<Snapshot> {
    let stem = name.strip_suffix(".db")?;
    let rest = stem.strip_prefix(MIGRATION_PREFIX);
    Some(Snapshot {
        name: name.to_owned(),
        at: from_stamp(rest.unwrap_or(stem))?,
        before_migration: rest.is_some(),
    })
}

/// Takes a snapshot if the last one is an hour old and something changed since.
pub(crate) fn take_if_due(db: &Connection, folder: &Path, now: i64) -> Result<Option<Snapshot>> {
    let last = list(folder)?
        .into_iter()
        .find(|snapshot| !snapshot.before_migration);
    // A clock that was set back must not stop snapshots until it catches up, hence the distance.
    if last
        .as_ref()
        .is_some_and(|last| (now - last.at).abs() < BETWEEN_MS)
    {
        return Ok(None);
    }
    take(db, folder, Reason::Daily, now)
}

/// Copies the database into a folder while it stays in use.
pub(crate) fn copy_of(db: &Connection, folder: &Path) -> Result<NamedTempFile> {
    fs::create_dir_all(folder).context("create", folder)?;
    let file = tempfile::Builder::new()
        .prefix(".quasar-")
        .tempfile_in(folder)
        .context("create a file in", folder)?;
    {
        let mut copy = Connection::open(file.path())?;
        Backup::new(db, &mut copy)?.run_to_completion(1024, std::time::Duration::ZERO, None)?;
        // The copy would otherwise need two extra files next to it, which a sync tool could separate.
        copy.pragma_update(None, "journal_mode", "DELETE")?;
    }
    store::check(file.path())?;
    Ok(file)
}

/// Takes a snapshot. Returns nothing if the newest snapshot is identical.
pub(crate) fn take(
    db: &Connection,
    folder: &Path,
    reason: Reason,
    now: i64,
) -> Result<Option<Snapshot>> {
    let file = copy_of(db, folder)?;
    let newest = list(folder)?.into_iter().next();
    if reason == Reason::Daily
        && let Some(newest) = &newest
        && digest(&folder.join(&newest.name))? == digest(file.path())?
    {
        return Ok(None);
    }
    // Opened again for writing, because some systems only flush files opened that way.
    File::options()
        .write(true)
        .open(file.path())
        .and_then(|open| open.sync_all())
        .context("write", file.path())?;
    let prefix = if reason == Reason::Migration {
        MIGRATION_PREFIX
    } else {
        ""
    };
    // Names only go down to seconds. Two snapshots right after each other still need two
    // names, in the right order.
    let now = match &newest {
        Some(newest) if (0..60_000).contains(&(newest.at + 1000 - now)) => newest.at + 1000,
        _ => now,
    };
    let snapshot = Snapshot {
        name: format!("{prefix}{}.db", stamp(now)),
        at: now / 1000 * 1000,
        before_migration: reason == Reason::Migration,
    };
    let target = folder.join(&snapshot.name);
    file.persist(&target)
        .map_err(|error| error.error)
        .context("write", &target)?;
    // The new snapshot is safe. Old ones left behind only take up space.
    if let Err(error) = prune(folder) {
        tracing::warn!(%error, "could not remove old snapshots");
    }
    Ok(Some(snapshot))
}

fn prune(folder: &Path) -> Result<()> {
    let all = list(folder)?;
    let kept = keep(&all);
    for snapshot in all
        .iter()
        .filter(|snapshot| !kept.contains(snapshot.name.as_str()))
    {
        let file = folder.join(&snapshot.name);
        // The day's last can belong to another history, after starting over or with two
        // computers on one vault. Then it can't take the place of this one.
        let last = all.iter().find(|other| {
            kept.contains(other.name.as_str())
                && !other.before_migration
                && day(other) == day(snapshot)
        });
        if let Some(last) = last
            && !snapshot.before_migration
            && !store::continues(&file, &folder.join(&last.name))?
        {
            continue;
        }
        fs::remove_file(&file).context("remove", &file)?;
    }
    Ok(())
}

fn day(snapshot: &Snapshot) -> i64 {
    snapshot.at.div_euclid(DAY_MS)
}

/// Chooses which snapshots to keep: the last 7 days that have one, then one for each of
/// the 4 weeks before, and the last 3 from before an update. Expects the newest first.
fn keep(all: &[Snapshot]) -> BTreeSet<&str> {
    let mut kept: BTreeSet<&str> = all
        .iter()
        .filter(|s| s.before_migration)
        .take(BEFORE_MIGRATION)
        .map(|s| s.name.as_str())
        .collect();
    let (mut days, mut weeks) = (BTreeSet::new(), BTreeSet::new());
    for snapshot in all.iter().filter(|s| !s.before_migration) {
        let day = day(snapshot);
        // 1970 began on a Thursday. This makes weeks start on Monday.
        let week = (day + 3).div_euclid(7);
        let keep = if days.len() < DAILY {
            days.insert(day)
        } else {
            !days.contains(&day) && weeks.len() < WEEKLY && weeks.insert(week)
        };
        if keep {
            kept.insert(&snapshot.name);
        }
    }
    kept
}

/// Checks a snapshot and copies it into a folder.
fn checked_copy(folder: &Path, name: &str, home: &Path) -> Result<NamedTempFile> {
    // Only names of real snapshots are accepted, so this can't be pointed at another file.
    let snapshot = parse(name).ok_or_else(|| Error::NotFound(name.to_owned()))?;
    let source = folder.join(&snapshot.name);
    if !source.is_file() {
        return Err(Error::NotFound(name.to_owned()));
    }
    store::check(&source)?;
    fs::create_dir_all(home).context("create", home)?;
    let copy = tempfile::Builder::new()
        .prefix(".quasar-")
        .tempfile_in(home)
        .context("create a file in", home)?;
    fs::copy(&source, copy.path()).context("copy", &source)?;
    copy.as_file().sync_all().context("write", copy.path())?;
    Ok(copy)
}

/// A copy of a snapshot that can be opened and changed. It goes when it is dropped.
pub(crate) fn prepare(folder: &Path, name: &str) -> Result<TempCopy> {
    let home = tempfile::Builder::new()
        .prefix(".quasar-")
        .tempdir_in(folder)
        .context("create a folder in", folder)?;
    let file = checked_copy(folder, name, home.path())?;
    Ok(TempCopy { file, _home: home })
}

/// An open database has files next to it, so the copy gets a folder to itself.
pub(crate) struct TempCopy {
    file: NamedTempFile,
    _home: tempfile::TempDir,
}

impl TempCopy {
    pub(crate) fn path(&self) -> &Path {
        self.file.path()
    }
}

/// Puts a snapshot in place of the database, which must be closed. The old one is kept
/// next to it and returned.
pub(crate) fn restore(
    folder: &Path,
    name: &str,
    database: &Path,
    now: i64,
) -> Result<Option<PathBuf>> {
    // Copied first, so running out of space can't leave the user with neither.
    let copy = checked_copy(folder, name, database.parent().unwrap_or(folder))?;
    let old = set_aside(database, now)?;
    copy.persist(database)
        .map_err(|error| error.error)
        .context("write", database)?;
    Ok(old)
}

/// Moves a database out of the way without deleting it. Returns its new place.
pub(crate) fn set_aside(database: &Path, now: i64) -> Result<Option<PathBuf>> {
    if !database.exists() {
        return Ok(None);
    }
    // Recent reviews may still be in the side file. Fold them in if the database can be read.
    if let Ok(db) = Connection::open(database) {
        let _ = db.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()));
    }
    let old = database.with_file_name(format!("replaced-{}.db", stamp(now)));
    // The side files go first. Left behind, they would be applied to the next database.
    for suffix in ["-wal", "-shm", ""] {
        let (from, to) = (with_suffix(database, suffix), with_suffix(&old, suffix));
        match fs::rename(&from, &to) {
            Err(error) if error.kind() != ErrorKind::NotFound => {
                return Err(error).context("move", &from);
            }
            _ => {}
        }
    }
    Ok(Some(old))
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name: OsString = path.as_os_str().to_owned();
    name.push(suffix);
    name.into()
}

fn digest(file: &Path) -> Result<ContentHash> {
    fs::read(file)
        .map(|bytes| ContentHash::of(&bytes))
        .context("read", file)
}

#[cfg(test)]
mod tests;
