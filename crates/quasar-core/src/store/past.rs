//! Everything that was reviewed, for an export.

use std::collections::HashMap;

use super::{Schedule, Store, schedule};
use crate::Result;
use crate::review::Attempt;

/// A single review.
pub(crate) struct PastReview {
    pub card: String,
    pub at: i64,
    pub day: String,
    pub rating: i64,
}

/// A finished practice test.
pub(crate) struct PastTest {
    pub note: String,
    pub attempt: Attempt,
    /// The question's ID, the option that was picked and whether it was right.
    pub answers: Vec<(String, i64, bool)>,
}

pub(crate) struct Past {
    pub cards: Vec<(String, Schedule)>,
    pub reviews: Vec<PastReview>,
    pub tests: Vec<PastTest>,
}

impl Store {
    pub(crate) fn size(&self) -> Result<u64> {
        let pages: i64 = self
            .db
            .pragma_query_value(None, "page_count", |row| row.get(0))?;
        let each: i64 = self
            .db
            .pragma_query_value(None, "page_size", |row| row.get(0))?;
        Ok(u64::try_from(pages * each).unwrap_or(0))
    }

    /// All of it, oldest first.
    pub(crate) fn past(&self) -> Result<Past> {
        let mut query = self.db.prepare(
            "SELECT id, stability, difficulty, due_at, last_review_at, reps, lapses FROM cards ORDER BY id",
        )?;
        let cards = query
            .query_map([], |row| Ok((row.get(0)?, schedule(row, 1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let mut query = self.db.prepare(
            "SELECT card_id, reviewed_at, local_day, rating FROM review_log ORDER BY id",
        )?;
        let reviews = query
            .query_map([], |row| {
                Ok(PastReview {
                    card: row.get(0)?,
                    at: row.get(1)?,
                    day: row.get(2)?,
                    rating: row.get(3)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        let mut answers: HashMap<i64, Vec<(String, i64, bool)>> = HashMap::new();
        let mut query = self.db.prepare(
            "SELECT attempt, question_id, picked, correct FROM test_answers ORDER BY attempt, question_id",
        )?;
        for row in query.query_map([], |row| {
            Ok((row.get(0)?, (row.get(1)?, row.get(2)?, row.get(3)?)))
        })? {
            let (attempt, answer) = row?;
            answers.entry(attempt).or_default().push(answer);
        }
        let mut query = self.db.prepare(
            "SELECT id, note_path, finished_at, correct, total FROM test_attempts ORDER BY finished_at, id",
        )?;
        let tests = query
            .query_map([], |row| {
                Ok(PastTest {
                    answers: answers.remove(&row.get(0)?).unwrap_or_default(),
                    note: row.get(1)?,
                    attempt: Attempt {
                        finished_at: row.get(2)?,
                        correct: row.get(3)?,
                        total: row.get(4)?,
                    },
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(Past {
            cards,
            reviews,
            tests,
        })
    }
}
