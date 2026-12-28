//! When to show a card again.
//!
//! The memory model is FSRS-6 with its published parameters, from the `fsrs` crate. FSRS-7 is
//! newer but needs another number per card and sends a first "Easy" 54 days away. The review
//! log has everything needed to move to it later.

use fsrs::{FSRS, FSRS6_DEFAULT_PARAMETERS, ItemState, MemoryState};

use crate::store::{Rating, Schedule};
use crate::time::{DAY_MS, day_number};
use crate::vault::NotePath;
use crate::{Error, Result};

/// Cards come back when the chance of remembering them has dropped to this.
const RETENTION: f32 = 0.9;
/// About a hundred years. Keeps dates within what every calendar can show.
const LONGEST_DAYS: i64 = 36_500;
/// The longest day, when the clocks go back, with room to spare.
const LONGEST_DAY_MS: i64 = 26 * 3_600_000;

/// Twelve weeks.
pub const HISTORY_DAYS: usize = 84;

/// The moment of a review on the user's own clock. Only the interface knows the time zone.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Clock {
    now: i64,
    day: String,
    day_number: i64,
    day_ends: i64,
}

impl Clock {
    /// `now` and `day_ends`, the next local midnight, are Unix milliseconds. `day` is the
    /// local date as `YYYY-MM-DD`.
    ///
    /// # Errors
    /// [`Error::InvalidDate`] if the date doesn't exist or the times don't fit together.
    pub fn new(now: i64, day: &str, day_ends: i64) -> Result<Self> {
        let day_number = day_number(day).ok_or_else(|| Error::InvalidDate(day.to_owned()))?;
        if !(0..=LONGEST_DAY_MS).contains(&day_ends.saturating_sub(now)) {
            return Err(Error::InvalidDate(day.to_owned()));
        }
        Ok(Self {
            now,
            day: day.to_owned(),
            day_number,
            day_ends,
        })
    }

    pub(crate) fn now(&self) -> i64 {
        self.now
    }

    pub(crate) fn day(&self) -> &str {
        &self.day
    }

    pub(crate) fn day_ends(&self) -> i64 {
        self.day_ends
    }

    /// Whole days on the calendar since a date. Crossing a date line can't make it negative.
    fn days_since(&self, day: &str) -> u32 {
        let passed = day_number(day).map_or(0, |then| self.day_number - then);
        u32::try_from(passed.max(0)).unwrap_or(u32::MAX)
    }

    /// Noon of a later day. Neither a clock change nor a short trip then moves a card to
    /// another day.
    fn noon_in(&self, days: i64) -> i64 {
        self.day_ends - DAY_MS / 2 + days * DAY_MS
    }
}

/// A reviewed card with the local date of its latest review.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Known {
    pub(crate) schedule: Schedule,
    pub(crate) last_day: String,
}

/// A card to review today.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DueCard {
    /// Names this card until its note changes. Use it with [`crate::Workspace::review`].
    pub key: String,
    /// The ID in the note. Nothing if it has none of its own yet.
    pub id: Option<String>,
    /// The note it is in.
    pub note: NotePath,
    /// The question.
    pub question: String,
    /// The answer.
    pub answer: String,
    /// Days until the card returns after Again, Hard, Good and Easy. 0 is later today.
    pub days: [i64; 4],
}

/// A card to practice. Nothing about practice is saved.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Flashcard {
    /// Names this card until its note changes.
    pub key: String,
    /// The note it is in.
    pub note: NotePath,
    /// The question.
    pub question: String,
    /// The answer.
    pub answer: String,
}

/// What there is to review, and what was done.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Reviews {
    /// Cards due today, in the order to show them.
    pub due: Vec<DueCard>,
    /// New cards left for another day by the daily limit.
    pub waiting: usize,
    /// How many different cards were reviewed today.
    pub reviewed: i64,
    /// The same for each of the last [`HISTORY_DAYS`] days. Today comes last.
    pub history: Vec<i64>,
    /// Notes with a card that was reviewed before, whether or not one is due.
    pub known: Vec<NotePath>,
    /// Days in a row with a review, up to today. A day that isn't over yet doesn't break it.
    pub streak: i64,
}

/// An answer to a question in a practice test.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TestAnswer {
    /// The question's text, which finds it in the note.
    pub question: String,
    /// Its ID, if the note has one.
    pub id: Option<String>,
    /// Which option was picked, counted from 0.
    pub picked: u32,
    /// Whether that was right.
    pub correct: bool,
}

/// The result of a practice test.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Attempt {
    /// When it was finished, in Unix milliseconds.
    pub finished_at: i64,
    /// How many answers were right.
    pub correct: i64,
    /// How many questions there were.
    pub total: i64,
}

/// Works out schedules.
#[derive(Debug)]
pub(crate) struct Scheduler(FSRS);

impl Scheduler {
    pub(crate) fn new() -> Result<Self> {
        Ok(Self(FSRS::new(&FSRS6_DEFAULT_PARAMETERS)?))
    }

    /// The days until a card returns and the memory state after it, for each rating in order.
    fn outcomes(&self, known: Option<&Known>, clock: &Clock) -> Result<[(i64, MemoryState); 4]> {
        let (state, passed) = match known {
            Some(Known { schedule, last_day }) => {
                (Some(memory(schedule)), clock.days_since(last_day))
            }
            None => (None, 0),
        };
        let next = self.0.next_states(state, RETENTION, passed)?;
        let days = |state: &ItemState, at_least: i64| {
            // The cast can't overflow: the model keeps intervals below its own limit.
            #[allow(clippy::cast_possible_truncation)]
            let days = state.interval.round() as i64;
            days.max(at_least).min(LONGEST_DAYS)
        };
        // A better answer always waits longer, or the buttons would make no sense.
        let hard = days(&next.hard, 1);
        let good = days(&next.good, hard + 1);
        let easy = days(&next.easy, good + 1);
        Ok([
            (0, next.again.memory),
            (hard, next.hard.memory),
            (good, next.good.memory),
            (easy, next.easy.memory),
        ])
    }

    pub(crate) fn days(&self, known: Option<&Known>, clock: &Clock) -> Result<[i64; 4]> {
        Ok(self.outcomes(known, clock)?.map(|(days, _)| days))
    }

    pub(crate) fn rate(
        &self,
        known: Option<&Known>,
        rating: Rating,
        clock: &Clock,
    ) -> Result<Schedule> {
        let [again, hard, good, easy] = self.outcomes(known, clock)?;
        let (days, state) = match rating {
            Rating::Again => again,
            Rating::Hard => hard,
            Rating::Good => good,
            Rating::Easy => easy,
        };
        let (reps, lapses) =
            known.map_or((0, 0), |known| (known.schedule.reps, known.schedule.lapses));
        // Missing a card for the first time, or again on the same day, isn't forgetting it.
        let forgot = rating == Rating::Again
            && known.is_some_and(|known| clock.days_since(&known.last_day) > 0);
        Ok(Schedule {
            stability: f64::from(state.stability),
            difficulty: f64::from(state.difficulty),
            due_at: if days == 0 {
                clock.now
            } else {
                clock.noon_in(days)
            },
            last_review_at: clock.now,
            reps: reps.saturating_add(1),
            lapses: lapses.saturating_add(u32::from(forgot)),
        })
    }
}

fn memory(schedule: &Schedule) -> MemoryState {
    // Both came from this model as 32-bit numbers, so nothing is lost.
    #[allow(clippy::cast_possible_truncation)]
    let (stability, difficulty) = (schedule.stability as f32, schedule.difficulty as f32);
    MemoryState {
        stability,
        difficulty,
        stability_fast: stability,
    }
}

/// Where a card belongs in today's queue: waiting the longest first, then new cards, then
/// those missed today.
pub(crate) fn place(known: Option<&Known>, clock: &Clock) -> (u8, i64) {
    match known {
        Some(known) if known.last_day == clock.day => (2, known.schedule.due_at),
        Some(known) => (0, known.schedule.due_at),
        None => (1, 0),
    }
}

/// Spreads counts over the last [`HISTORY_DAYS`] days, with 0 where there was no review.
pub(crate) fn history(days: Vec<(String, i64)>, clock: &Clock) -> Vec<i64> {
    let mut history = vec![0; HISTORY_DAYS];
    for (day, count) in days {
        let ago = usize::try_from(clock.days_since(&day)).unwrap_or(usize::MAX);
        if let Some(at) = (HISTORY_DAYS - 1).checked_sub(ago) {
            history[at] = count;
        }
    }
    history
}

/// Counts days in a row, given the days with reviews from the latest back.
pub(crate) fn streak(days: impl IntoIterator<Item = String>, clock: &Clock) -> i64 {
    let mut count = 0;
    let mut expected = clock.day_number;
    for day in days.into_iter().filter_map(|day| day_number(&day)) {
        // Reviewed yesterday but not yet today.
        if count == 0 && day == expected - 1 {
            expected = day;
        }
        if day != expected {
            break;
        }
        count += 1;
        expected -= 1;
    }
    count
}

#[cfg(test)]
mod tests;
