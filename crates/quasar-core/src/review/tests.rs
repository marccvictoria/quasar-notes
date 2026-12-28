use super::*;

const NOON: i64 = 1_766_145_600_000; // 2025-12-19, 12:00 UTC

/// Noon, some days later, in UTC.
fn clock(days: i64) -> Clock {
    let now = NOON + days * DAY_MS;
    let day = crate::time::stamp(now)[..10].to_owned();
    Clock::new(now, &day, now + DAY_MS / 2).unwrap()
}

fn known(schedule: Schedule, clock: &Clock) -> Known {
    Known {
        schedule,
        last_day: clock.day.clone(),
    }
}

#[test]
fn a_clock_has_to_make_sense() {
    assert!(Clock::new(0, "1970-01-01", DAY_MS).is_ok());
    for (now, day, ends) in [
        (0, "1970-02-31", 10),
        (0, "tomorrow", 10),
        (0, "", 10),
        (10, "1970-01-01", 0),
        (0, "1970-01-01", 2 * DAY_MS),
        (i64::MIN, "1970-01-01", i64::MAX),
    ] {
        assert!(Clock::new(now, day, ends).is_err(), "{now} {day} {ends}");
    }
}

#[test]
fn a_new_card_gets_the_published_first_intervals() {
    let scheduler = Scheduler::new().unwrap();
    assert_eq!(scheduler.days(None, &clock(0)).unwrap(), [0, 1, 2, 8]);
}

#[test]
fn the_buttons_tell_the_truth() {
    let scheduler = Scheduler::new().unwrap();
    let ratings = [Rating::Again, Rating::Hard, Rating::Good, Rating::Easy];
    let mut card = None;
    let mut day = 0;
    for round in 0..40 {
        let now = clock(day);
        let days = scheduler.days(card.as_ref(), &now).unwrap();
        assert!(days.is_sorted_by(|a, b| a < b), "{days:?}");
        for (rating, days) in ratings.into_iter().zip(days) {
            let next = scheduler.rate(card.as_ref(), rating, &now).unwrap();
            let then = clock(day + days);
            assert!(next.due_at < then.day_ends, "due by the promised day");
            assert!(days == 0 || next.due_at >= then.day_ends - DAY_MS);
        }
        let rating = ratings[[2, 2, 0, 1, 3][round % 5]];
        let next = scheduler.rate(card.as_ref(), rating, &now).unwrap();
        day += days[rating as usize - 1];
        card = Some(known(next, &now));
    }
}

#[test]
fn remembering_for_longer_lengthens_the_wait() {
    let scheduler = Scheduler::new().unwrap();
    let mut card = None;
    let (mut day, mut last) = (0, 0);
    for _ in 0..6 {
        let now = clock(day);
        let wait = scheduler.days(card.as_ref(), &now).unwrap()[2];
        assert!(wait > last);
        card = Some(known(
            scheduler.rate(card.as_ref(), Rating::Good, &now).unwrap(),
            &now,
        ));
        (day, last) = (day + wait, wait);
    }
    let late = clock(day);
    let forgotten = scheduler.rate(card.as_ref(), Rating::Again, &late).unwrap();
    assert_eq!((forgotten.lapses, forgotten.reps), (1, 7));
    let forgotten = known(forgotten, &late);
    let again = scheduler
        .rate(Some(&forgotten), Rating::Again, &late)
        .unwrap();
    assert_eq!(again.lapses, 1, "still the same lapse");
    assert!(scheduler.days(Some(&known(again, &late)), &late).unwrap()[2] < last);
}

#[test]
fn days_count_on_the_calendar() {
    // Reviewed at 23:50. Ten minutes later it is the next day.
    let late = Clock::new(NOON, "2025-12-19", NOON + 600_000).unwrap();
    let early = Clock::new(NOON + 600_000, "2025-12-20", NOON + 600_000 + DAY_MS).unwrap();
    let scheduler = Scheduler::new().unwrap();
    let next = scheduler.rate(None, Rating::Hard, &late).unwrap();
    assert!(next.due_at >= late.day_ends, "not due again tonight");
    assert!(next.due_at < early.day_ends, "due all of tomorrow");
    assert_eq!(early.days_since("2025-12-19"), 1);
    assert_eq!(
        early.days_since("2025-12-21"),
        0,
        "flew west over the date line"
    );
}

#[test]
fn streaks() {
    let today = clock(0);
    let count = |days: &[&str]| streak(days.iter().map(|day| (*day).to_owned()), &today);
    assert_eq!(count(&[]), 0);
    assert_eq!(count(&["2025-12-19"]), 1);
    assert_eq!(count(&["2025-12-19", "2025-12-18", "2025-12-16"]), 2);
    assert_eq!(count(&["2025-12-18", "2025-12-17"]), 2, "today isn't over");
    assert_eq!(count(&["2025-12-17", "2025-12-16"]), 0);
}
