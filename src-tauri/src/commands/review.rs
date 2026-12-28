//! Reviews and practice tests.

use quasar_core::review::{self, Clock};
use quasar_core::store::Rating;
use quasar_core::vault::NotePath;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Runtime};

use super::{CommandResult, with_vault};

/// The time on the user's clock. Only the interface knows the time zone.
#[derive(Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct LocalTime {
    #[cfg_attr(test, ts(type = "number"))]
    now: i64,
    /// The date, as `YYYY-MM-DD`.
    day: String,
    /// The next midnight.
    #[cfg_attr(test, ts(type = "number"))]
    day_ends: i64,
}

impl LocalTime {
    fn read(&self) -> quasar_core::Result<Clock> {
        Clock::new(self.now, &self.day, self.day_ends)
    }
}

/// What there is to review today.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct Reviews {
    due: Vec<DueCard>,
    /// New cards left for another day by the daily limit.
    waiting: usize,
    /// How many cards were reviewed today.
    #[cfg_attr(test, ts(type = "number"))]
    reviewed: i64,
    /// The same for each of the last 84 days. Today comes last.
    #[cfg_attr(test, ts(type = "Array<number>"))]
    history: Vec<i64>,
    /// Notes with a card that was reviewed before.
    known: Vec<String>,
    /// Days in a row with a review.
    #[cfg_attr(test, ts(type = "number"))]
    streak: i64,
}

/// A card to review.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct DueCard {
    key: String,
    /// Nothing if its note has none for it yet.
    id: Option<String>,
    note: String,
    question: String,
    answer: String,
    /// Days until it returns after each answer, from Again to Easy. 0 is later today.
    #[cfg_attr(test, ts(type = "[number, number, number, number]"))]
    days: [i64; 4],
}

/// A card to practice.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct Flashcard {
    key: String,
    note: String,
    question: String,
    answer: String,
}

impl From<review::Reviews> for Reviews {
    fn from(reviews: review::Reviews) -> Self {
        Self {
            due: reviews.due.into_iter().map(DueCard::from).collect(),
            waiting: reviews.waiting,
            reviewed: reviews.reviewed,
            history: reviews.history,
            known: reviews.known.iter().map(ToString::to_string).collect(),
            streak: reviews.streak,
        }
    }
}

impl From<review::DueCard> for DueCard {
    fn from(card: review::DueCard) -> Self {
        Self {
            key: card.key,
            id: card.id,
            note: card.note.to_string(),
            question: card.question,
            answer: card.answer,
            days: card.days,
        }
    }
}

/// How well the user knew a card.
#[derive(Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub enum Answer {
    Again,
    Hard,
    Good,
    Easy,
}

impl From<Answer> for Rating {
    fn from(answer: Answer) -> Self {
        match answer {
            Answer::Again => Self::Again,
            Answer::Hard => Self::Hard,
            Answer::Good => Self::Good,
            Answer::Easy => Self::Easy,
        }
    }
}

/// An answer in a practice test.
#[derive(Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct TestAnswer {
    question: String,
    id: Option<String>,
    /// The option, counted from 0.
    picked: u32,
    correct: bool,
}

/// The result of a practice test.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct Attempt {
    #[cfg_attr(test, ts(type = "number"))]
    at: i64,
    #[cfg_attr(test, ts(type = "number"))]
    correct: i64,
    #[cfg_attr(test, ts(type = "number"))]
    total: i64,
}

#[tauri::command]
pub async fn reviews<R: Runtime>(
    app: AppHandle<R>,
    time: LocalTime,
    new_cards: Option<u32>,
) -> CommandResult<Reviews> {
    with_vault(app, move |workspace| {
        Ok(workspace.reviews(&time.read()?, new_cards)?.into())
    })
    .await
}

/// Every flashcard, whether or not it is due.
#[tauri::command]
pub async fn flashcards<R: Runtime>(app: AppHandle<R>) -> CommandResult<Vec<Flashcard>> {
    with_vault(app, |workspace| {
        let cards = workspace.flashcards()?.into_iter();
        Ok(cards
            .map(|card| Flashcard {
                key: card.key,
                note: card.note.to_string(),
                question: card.question,
                answer: card.answer,
            })
            .collect())
    })
    .await
}

/// Saves an answer and returns what is left to review.
#[tauri::command]
pub async fn review_card<R: Runtime>(
    app: AppHandle<R>,
    note: String,
    key: String,
    answer: Answer,
    time: LocalTime,
    new_cards: Option<u32>,
) -> CommandResult<Reviews> {
    with_vault(app, move |workspace| {
        let clock = time.read()?;
        workspace.review(&NotePath::new(note)?, &key, answer.into(), &clock)?;
        Ok(workspace.reviews(&clock, new_cards)?.into())
    })
    .await
}

/// Saves the result of a practice test. Returns the one before it.
#[tauri::command]
pub async fn finish_test<R: Runtime>(
    app: AppHandle<R>,
    note: String,
    answers: Vec<TestAnswer>,
    time: LocalTime,
) -> CommandResult<Option<Attempt>> {
    with_vault(app, move |workspace| {
        let answers: Vec<_> = answers
            .into_iter()
            .map(|answer| review::TestAnswer {
                question: answer.question,
                id: answer.id,
                picked: answer.picked,
                correct: answer.correct,
            })
            .collect();
        let before = workspace.finish_test(&NotePath::new(note)?, &answers, &time.read()?)?;
        Ok(before.map(|attempt| Attempt {
            at: attempt.finished_at,
            correct: attempt.correct,
            total: attempt.total,
        }))
    })
    .await
}
