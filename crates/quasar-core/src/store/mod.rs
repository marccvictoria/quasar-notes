//! The user's own data that isn't in the notes: review history, test results, the dashboard,
//! what interactive blocks saved and what is in the Library.
//!
//! Unlike the index, this can't be rebuilt. It is never deleted, only migrated, and a
//! snapshot is taken before every migration.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;

use rusqlite::{Connection, ErrorCode, OptionalExtension, params};

use crate::dashboard::Block;
use crate::error::IoContext;
use crate::review::{Attempt, Clock, Known};
use crate::vault::NotePath;
use crate::{Error, Result};

/// Marks the file as Quasar's ("QSAR"), so another program's database is never migrated.
const APPLICATION_ID: i64 = 0x5153_4152;

/// Each entry brings the database from the version before it. Released entries must never change.
const MIGRATIONS: &[&str] = &[
    include_str!("../../migrations/0001_reviews.sql"),
    include_str!("../../migrations/0002_dashboard.sql"),
    include_str!("../../migrations/0003_block_state.sql"),
    include_str!("../../migrations/0004_library.sql"),
    include_str!("../../migrations/0005_bookshelf.sql"),
];

/// How well the user knew a card.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Rating {
    /// Forgotten.
    Again = 1,
    /// Remembered with effort.
    Hard = 2,
    /// Remembered.
    Good = 3,
    /// Remembered at once.
    Easy = 4,
}

/// When a card is due, and the memory state that decides it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Schedule {
    /// Days until the chance of remembering drops to 90%.
    pub stability: f64,
    /// From 1, easy, to 10, hard.
    pub difficulty: f64,
    /// When to show it next, in Unix milliseconds.
    pub due_at: i64,
    /// The last review, in Unix milliseconds.
    pub last_review_at: i64,
    /// How often it was reviewed.
    pub reps: u32,
    /// How often it was forgotten.
    pub lapses: u32,
}

/// The open database.
#[derive(Debug)]
pub struct Store {
    db: Connection,
}

impl Store {
    /// Opens the database, creating or migrating it as needed.
    ///
    /// `before_migration` runs on an existing database before its format changes and gets
    /// the old version number. If it fails, nothing is migrated.
    ///
    /// # Errors
    /// [`Error::Damaged`] if the file is damaged or isn't Quasar's, and
    /// [`Error::NewerDatabase`] if a later version wrote it. The file is left as it is.
    pub fn open(
        file: &Path,
        before_migration: impl FnOnce(&Connection, i64) -> Result<()>,
    ) -> Result<Self> {
        Self::open_with(file, MIGRATIONS, before_migration)
    }

    fn open_with(
        file: &Path,
        migrations: &[&str],
        before_migration: impl FnOnce(&Connection, i64) -> Result<()>,
    ) -> Result<Self> {
        if let Some(folder) = file.parent() {
            fs::create_dir_all(folder).context("create", folder)?;
        }
        let mut db = Connection::open(file)?;
        db.busy_timeout(std::time::Duration::from_secs(5))?;
        let found = verify(&db, file, migrations.len())?;
        db.pragma_update(None, "journal_mode", "WAL")?;
        // Slower, but a finished review survives a power cut.
        db.pragma_update(None, "synchronous", "FULL")?;
        db.pragma_update(None, "foreign_keys", true)?;

        let done = usize::try_from(found).unwrap_or(0);
        if done < migrations.len() {
            if found > 0 {
                before_migration(&db, found)?;
            }
            // All or nothing: a failure leaves the old format intact.
            let tx = db.transaction()?;
            for migration in &migrations[done..] {
                tx.execute_batch(migration)?;
            }
            tx.pragma_update(None, "application_id", APPLICATION_ID)?;
            tx.pragma_update(
                None,
                "user_version",
                i64::try_from(migrations.len()).unwrap_or(i64::MAX),
            )?;
            tx.commit()?;
        }
        Ok(Self { db })
    }

    pub(crate) fn connection(&self) -> &Connection {
        &self.db
    }

    /// Replaces everything in here with what is in another database of the same format. A
    /// failure or a crash leaves it as it was.
    pub(crate) fn become_copy_of(&mut self, other: &Self) -> Result<()> {
        rusqlite::backup::Backup::new(&other.db, &mut self.db)?.run_to_completion(
            1024,
            std::time::Duration::ZERO,
            None,
        )?;
        Ok(())
    }

    /// Saves a review and the schedule that follows from it, together or not at all.
    ///
    /// `local_day` is the user's current date as `YYYY-MM-DD`.
    ///
    /// # Errors
    /// If the values are out of range or the database can't be written.
    pub fn record_review(
        &mut self,
        card: &str,
        rating: Rating,
        schedule: &Schedule,
        local_day: &str,
    ) -> Result<()> {
        let tx = self.db.transaction()?;
        tx.execute(
            "INSERT INTO cards (id, stability, difficulty, due_at, last_review_at, reps, lapses)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT (id) DO UPDATE SET
                 stability = excluded.stability, difficulty = excluded.difficulty, due_at = excluded.due_at,
                 last_review_at = excluded.last_review_at, reps = excluded.reps, lapses = excluded.lapses, missing_since = NULL",
            params![card, schedule.stability, schedule.difficulty, schedule.due_at, schedule.last_review_at, schedule.reps, schedule.lapses],
        )?;
        tx.execute(
            "INSERT INTO review_log (card_id, reviewed_at, local_day, rating) VALUES (?1, ?2, ?3, ?4)",
            params![card, schedule.last_review_at, local_day, rating as i64],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// The schedule of a card. Nothing if it was never reviewed.
    ///
    /// # Errors
    /// If the database can't be read.
    pub fn schedule(&self, card: &str) -> Result<Option<Schedule>> {
        let row = self.db.query_row(
            "SELECT stability, difficulty, due_at, last_review_at, reps, lapses FROM cards WHERE id = ?1",
            [card],
            |row| schedule(row, 0),
        );
        Ok(row.optional()?)
    }

    /// Every card that was ever reviewed. Only those due before the end of the day come
    /// with the rest of what is needed to review them.
    pub(crate) fn due(&self, clock: &Clock) -> Result<HashMap<String, Option<Known>>> {
        let mut query = self.db.prepare_cached(
            "SELECT id, stability, difficulty, due_at, last_review_at, reps, lapses,
                    CASE WHEN due_at < ?1 THEN (
                        SELECT local_day FROM review_log WHERE card_id = cards.id
                        ORDER BY reviewed_at DESC, id DESC LIMIT 1
                    ) END
             FROM cards",
        )?;
        let rows = query.query_map([clock.day_ends()], |row| {
            let last_day: Option<String> = row.get(7)?;
            let schedule = schedule(row, 1)?;
            Ok((
                row.get(0)?,
                last_day.map(|last_day| Known { schedule, last_day }),
            ))
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// The user's date at the latest review of a card.
    pub(crate) fn last_day(&self, card: &str) -> Result<Option<String>> {
        let row = self.db.query_row(
            "SELECT local_day FROM review_log WHERE card_id = ?1 ORDER BY reviewed_at DESC, id DESC LIMIT 1",
            [card],
            |row| row.get(0),
        );
        Ok(row.optional()?)
    }

    /// How many different cards were reviewed on a day.
    pub(crate) fn reviewed_on(&self, day: &str) -> Result<i64> {
        Ok(self.db.query_row(
            "SELECT count(DISTINCT card_id) FROM review_log WHERE local_day = ?1",
            [day],
            |row| row.get(0),
        )?)
    }

    /// How many different cards were reviewed on each of the latest days with a review, up to
    /// this one.
    pub(crate) fn reviewed_until(&self, day: &str, most: usize) -> Result<Vec<(String, i64)>> {
        let mut query = self.db.prepare_cached(
            "SELECT local_day, count(DISTINCT card_id) FROM review_log WHERE local_day <= ?1
             GROUP BY local_day ORDER BY local_day DESC LIMIT ?2",
        )?;
        let most = i64::try_from(most).unwrap_or(i64::MAX);
        let rows = query.query_map(params![day, most], |row| Ok((row.get(0)?, row.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// The blocks on the dashboard. Nothing if the user never changed them.
    ///
    /// # Errors
    /// If the database can't be read.
    pub fn dashboard(&self) -> Result<Option<Vec<Block>>> {
        let row = self
            .db
            .query_row("SELECT blocks FROM dashboard", [], |row| {
                let json: String = row.get(0)?;
                serde_json::from_str(&json).map_err(|error| {
                    rusqlite::Error::FromSqlConversionFailure(
                        0,
                        rusqlite::types::Type::Text,
                        Box::new(error),
                    )
                })
            });
        Ok(row.optional()?)
    }

    /// Replaces the blocks on the dashboard.
    ///
    /// # Errors
    /// If the database can't be written. The old blocks stay then.
    pub fn save_dashboard(&self, blocks: &[Block]) -> Result<()> {
        let json = serde_json::to_string(blocks)
            .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
        self.db.execute(
            "INSERT INTO dashboard (id, blocks) VALUES (1, ?1)
             ON CONFLICT (id) DO UPDATE SET blocks = excluded.blocks",
            [json],
        )?;
        Ok(())
    }

    /// What an interactive block saved, as JSON. Nothing if it never saved anything.
    ///
    /// # Errors
    /// If the database can't be read.
    pub fn block_state(&self, block: &str) -> Result<Option<String>> {
        let row = self.db.query_row(
            "SELECT data FROM block_state WHERE block_id = ?1",
            [block],
            |row| row.get(0),
        );
        Ok(row.optional()?)
    }

    /// Replaces what an interactive block saved.
    ///
    /// # Errors
    /// If `data` isn't JSON or is longer than 65,536 characters, or the database can't be
    /// written. What was saved before stays then.
    pub fn save_block_state(&self, block: &str, data: &str) -> Result<()> {
        self.db.execute(
            "INSERT INTO block_state (block_id, data, saved_at) VALUES (?1, ?2, ?3)
             ON CONFLICT (block_id) DO UPDATE SET data = excluded.data, saved_at = excluded.saved_at",
            params![block, data, crate::time::now_ms()],
        )?;
        Ok(())
    }

    /// How many cards had their first review on a day.
    pub(crate) fn started_on(&self, day: &str) -> Result<usize> {
        let count: i64 = self.db.query_row(
            "SELECT count(DISTINCT card_id) FROM review_log AS today
             WHERE local_day = ?1 AND NOT EXISTS (
                 SELECT 1 FROM review_log
                 WHERE card_id = today.card_id AND reviewed_at < today.reviewed_at AND local_day <> ?1
             )",
            [day],
            |row| row.get(0),
        )?;
        Ok(usize::try_from(count).unwrap_or(0))
    }

    /// The days with a review, from this one back.
    pub(crate) fn days_until(&self, day: &str) -> Result<Vec<String>> {
        let mut query = self.db.prepare_cached(
            "SELECT DISTINCT local_day FROM review_log WHERE local_day <= ?1 ORDER BY local_day DESC",
        )?;
        let rows = query.query_map([day], |row| row.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Saves the result of a practice test. Each answer is the question's ID, the option
    /// that was picked and whether it was right.
    pub(crate) fn record_test(
        &mut self,
        note: &NotePath,
        attempt: &Attempt,
        answers: &[(String, u32, bool)],
    ) -> Result<()> {
        let tx = self.db.transaction()?;
        tx.execute(
            "INSERT INTO test_attempts (note_path, finished_at, correct, total) VALUES (?1, ?2, ?3, ?4)",
            params![note.as_str(), attempt.finished_at, attempt.correct, attempt.total],
        )?;
        let id = tx.last_insert_rowid();
        for (question, picked, correct) in answers {
            tx.execute(
                "INSERT INTO test_answers (attempt, question_id, picked, correct) VALUES (?1, ?2, ?3, ?4)",
                params![id, question, picked, correct],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    /// The latest result of a practice test.
    ///
    /// # Errors
    /// If the database can't be read.
    pub fn last_attempt(&self, note: &NotePath) -> Result<Option<Attempt>> {
        let row = self.db.query_row(
            "SELECT finished_at, correct, total FROM test_attempts WHERE note_path = ?1
             ORDER BY finished_at DESC, id DESC LIMIT 1",
            [note.as_str()],
            |row| {
                Ok(Attempt {
                    finished_at: row.get(0)?,
                    correct: row.get(1)?,
                    total: row.get(2)?,
                })
            },
        );
        Ok(row.optional()?)
    }

    /// True if there is nothing here worth a snapshot.
    pub(crate) fn is_empty(&self) -> Result<bool> {
        Ok(self.db.query_row(
            "SELECT NOT EXISTS (SELECT 1 FROM review_log) AND NOT EXISTS (SELECT 1 FROM test_attempts)
                 AND NOT EXISTS (SELECT 1 FROM dashboard) AND NOT EXISTS (SELECT 1 FROM block_state)
                 AND NOT EXISTS (SELECT 1 FROM library_items)
                 AND NOT EXISTS (SELECT 1 FROM bookshelf) AND NOT EXISTS (SELECT 1 FROM reading)",
            [],
            |row| row.get(0),
        )?)
    }

    /// How many reviews were ever done.
    ///
    /// # Errors
    /// If the database can't be read.
    pub fn review_count(&self) -> Result<i64> {
        Ok(self
            .db
            .query_row("SELECT count(*) FROM review_log", [], |row| row.get(0))?)
    }

    /// Notes which cards are still written somewhere. Others keep their history but stop being due.
    ///
    /// # Errors
    /// If the database can't be written.
    pub fn mark_present(&mut self, cards: &HashSet<String>, now: i64) -> Result<()> {
        let tx = self.db.transaction()?;
        {
            let mut query = tx.prepare("SELECT id, missing_since IS NOT NULL FROM cards")?;
            let known = query
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
                .collect::<rusqlite::Result<Vec<(String, bool)>>>()?;
            let mut update = tx.prepare("UPDATE cards SET missing_since = ?2 WHERE id = ?1")?;
            for (id, missing) in known {
                if cards.contains(&id) == missing {
                    update.execute(params![id, (!missing).then_some(now)])?;
                }
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Keeps test results with a note that was moved.
    ///
    /// # Errors
    /// If the database can't be written.
    pub fn note_moved(&self, from: &NotePath, to: &NotePath) -> Result<()> {
        self.db.execute(
            "UPDATE test_attempts SET note_path = ?2 WHERE note_path = ?1",
            [from.as_str(), to.as_str()],
        )?;
        Ok(())
    }
}

fn schedule(row: &rusqlite::Row<'_>, first: usize) -> rusqlite::Result<Schedule> {
    Ok(Schedule {
        stability: row.get(first)?,
        difficulty: row.get(first + 1)?,
        due_at: row.get(first + 2)?,
        last_review_at: row.get(first + 3)?,
        reps: row.get(first + 4)?,
        lapses: row.get(first + 5)?,
    })
}

/// Counts the reviews in a snapshot without changing it.
pub(crate) fn count_reviews(file: &Path) -> Result<i64> {
    let db = Connection::open_with_flags(file, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    Ok(db.query_row("SELECT count(*) FROM review_log", [], |row| row.get(0))?)
}

/// True if everything reviewed in an older snapshot is also in a newer one.
pub(crate) fn continues(older: &Path, newer: &Path) -> Result<bool> {
    let open = |file| Connection::open_with_flags(file, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY);
    let latest: Option<(i64, String, i64)> = open(older)?
        .query_row(
            "SELECT id, card_id, reviewed_at FROM review_log ORDER BY id DESC LIMIT 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    // The log only grows, so one shared review means that all before it are shared too.
    let Some((id, card, at)) = latest else {
        let (older, newer) = (open(older)?, open(newer)?);
        for table in ["dashboard", "library_items", "bookshelf", "reading"] {
            if has_rows(&older, table)? && !has_rows(&newer, table)? {
                return Ok(false);
            }
        }
        return Ok(true);
    };
    Ok(open(newer)?.query_row(
        "SELECT EXISTS (SELECT 1 FROM review_log WHERE id = ?1 AND card_id = ?2 AND reviewed_at = ?3)",
        params![id, card, at],
        |row| row.get(0),
    )?)
}

/// Works on snapshots from before there was such a table, too.
fn has_rows(db: &Connection, table: &'static str) -> Result<bool> {
    if !db.table_exists(None, table)? {
        return Ok(false);
    }
    let query = format!("SELECT EXISTS (SELECT 1 FROM {table})");
    Ok(db.query_row(&query, [], |row| row.get(0))?)
}

/// Checks that a file is a healthy database this version can use, without changing it.
pub(crate) fn check(file: &Path) -> Result<()> {
    let db = Connection::open_with_flags(file, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    if verify(&db, file, MIGRATIONS.len())? == 0 {
        return Err(Error::Damaged(file.to_owned()));
    }
    Ok(())
}

/// Returns the format version, or 0 for a new, empty file.
fn verify(db: &Connection, file: &Path, newest: usize) -> Result<i64> {
    let damaged = || Error::Damaged(file.to_owned());
    let read = || -> rusqlite::Result<(i64, i64, i64, String)> {
        Ok((
            db.pragma_query_value(None, "application_id", |row| row.get(0))?,
            db.pragma_query_value(None, "user_version", |row| row.get(0))?,
            db.query_row("SELECT count(*) FROM sqlite_schema", [], |row| row.get(0))?,
            db.pragma_query_value(None, "quick_check", |row| row.get(0))?,
        ))
    };
    let (application, version, tables, health) =
        read().map_err(|error| match error.sqlite_error_code() {
            Some(ErrorCode::NotADatabase | ErrorCode::DatabaseCorrupt) => damaged(),
            _ => Error::from(error),
        })?;
    if health != "ok" {
        return Err(damaged());
    }
    if (application, version, tables) == (0, 0, 0) {
        return Ok(0);
    }
    if application != APPLICATION_ID || version < 1 {
        return Err(damaged());
    }
    let known = i64::try_from(newest).unwrap_or(i64::MAX);
    if version > known {
        return Err(Error::NewerDatabase {
            path: file.to_owned(),
            found: version,
            known,
        });
    }
    Ok(version)
}

mod bookshelf;
mod library;
mod past;
pub(crate) use past::Past;
#[cfg(test)]
mod tests;
