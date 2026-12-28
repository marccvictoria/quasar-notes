use super::*;
use crate::store::{Rating, Schedule, Store};

const NOW: i64 = 1_797_690_600_000;

fn setup() -> (tempfile::TempDir, PathBuf, PathBuf, Store) {
    let folder = tempfile::tempdir().unwrap();
    let (file, backups) = (
        folder.path().join("data/user.db"),
        folder.path().join("backups"),
    );
    let store = open(&file);
    (folder, file, backups, store)
}

fn open(file: &Path) -> Store {
    Store::open(file, |_, _| Ok(())).unwrap()
}

fn review(store: &mut Store, card: &str) {
    let schedule = Schedule {
        stability: 1.0,
        difficulty: 5.0,
        due_at: 2,
        last_review_at: 1,
        reps: 1,
        lapses: 0,
    };
    store
        .record_review(card, Rating::Good, &schedule, "2026-12-19")
        .unwrap();
}

#[test]
fn a_snapshot_brings_history_back() {
    let (_folder, file, backups, mut store) = setup();
    review(&mut store, "a");
    let snapshot = take_if_due(store.connection(), &backups, NOW)
        .unwrap()
        .unwrap();
    review(&mut store, "b");
    drop(store);

    let old = restore(&backups, &snapshot.name, &file, NOW)
        .unwrap()
        .unwrap();
    let store = open(&file);
    assert_eq!(store.review_count().unwrap(), 1);
    assert!(store.schedule("b").unwrap().is_none());
    assert_eq!(
        open(&old).review_count().unwrap(),
        2,
        "the replaced history is still there"
    );
    // One file each, so sync tools can't separate a snapshot from its side files.
    assert_eq!(fs::read_dir(&backups).unwrap().count(), 1);
}

#[test]
fn snapshots_are_hourly_and_only_when_something_changed() {
    let (_folder, _file, backups, mut store) = setup();
    let take = |store: &Store, at| {
        take_if_due(store.connection(), &backups, at)
            .unwrap()
            .is_some()
    };
    review(&mut store, "a");
    assert!(take(&store, NOW));
    review(&mut store, "b");
    assert!(!take(&store, NOW + BETWEEN_MS - 2000));
    assert!(take(&store, NOW + BETWEEN_MS));
    assert_eq!(list(&backups).unwrap().len(), 1, "one for each day");
    assert!(!take(&store, NOW + 3 * DAY_MS), "nothing changed");
    review(&mut store, "c");
    assert!(take(&store, NOW - 30 * DAY_MS), "the clock was set back");
}

#[test]
fn starting_over_does_not_replace_the_older_history() {
    let (folder, _file, backups, mut store) = setup();
    let mut fresh = open(&folder.path().join("fresh.db"));
    let take = |store: &Store, hours: i64| {
        take_if_due(store.connection(), &backups, NOW + hours * BETWEEN_MS).unwrap();
        list(&backups).unwrap().len()
    };
    review(&mut store, "a");
    assert_eq!(take(&store, 0), 1);
    for (hours, card) in [(1, "b"), (2, "c"), (3, "d")] {
        review(&mut fresh, card);
        assert_eq!(take(&fresh, hours), 2, "the old one and the latest");
    }
}

#[test]
fn a_dashboard_without_reviews_is_not_lost_either() {
    let (folder, _file, backups, store) = setup();
    let fresh = open(&folder.path().join("fresh.db"));
    let take = |store: &Store, hours: i64| {
        take_if_due(store.connection(), &backups, NOW + hours * BETWEEN_MS).unwrap();
        list(&backups).unwrap().len()
    };
    store.save_dashboard(&[]).unwrap();
    assert_eq!(take(&store, 0), 1);
    assert_eq!(
        take(&fresh, 1),
        2,
        "one without a dashboard can't replace it"
    );
}

#[test]
fn restore_takes_only_real_healthy_snapshots() {
    let (folder, file, backups, mut store) = setup();
    review(&mut store, "a");
    drop(store);
    fs::create_dir_all(&backups).unwrap();
    fs::write(
        backups.join("2026-12-19T14-30-00Z.db"),
        "not a database at all, just some text",
    )
    .unwrap();
    fs::write(backups.join("2026-12-20T14-30-00Z.db"), "").unwrap();
    fs::write(folder.path().join("x.db"), "").unwrap();
    for name in [
        "2026-12-19T14-30-00Z.db",
        "2026-12-20T14-30-00Z.db",
        "2026-12-21T14-30-00Z.db",
        "../x.db",
        "",
        "../data/user.db",
    ] {
        assert!(restore(&backups, name, &file, NOW).is_err(), "{name}");
    }
    assert_eq!(open(&file).review_count().unwrap(), 1);
    assert!(fs::read_dir(file.parent().unwrap()).unwrap().all(|entry| {
        !entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with("replaced")
    }));
}

#[test]
fn keeps_a_week_of_days_and_a_month_of_weeks() {
    let daily = |days_ago: i64, hour: i64| {
        let at = NOW - days_ago * DAY_MS - hour * 3_600_000;
        Snapshot {
            name: format!("{}.db", stamp(at)),
            at,
            before_migration: false,
        }
    };
    let mut all: Vec<_> = (0..120).map(|day| daily(day, 0)).collect();
    all.push(daily(0, 1));
    all.extend((0..5).map(|n| Snapshot {
        name: format!("m{n}"),
        at: NOW - n,
        before_migration: true,
    }));
    all.sort_by_key(|snapshot| std::cmp::Reverse(snapshot.at));
    let kept = keep(&all);
    assert_eq!(kept.len(), 7 + 4 + 3);
    for day in 0..7 {
        assert!(kept.contains(daily(day, 0).name.as_str()));
    }
    assert!(!kept.contains(daily(0, 1).name.as_str()));
    let oldest = all
        .iter()
        .filter(|s| kept.contains(s.name.as_str()))
        .map(|s| s.at)
        .min()
        .unwrap();
    assert!((21..35).contains(&((NOW - oldest) / DAY_MS)));
}

#[test]
fn pruning_leaves_other_files_alone() {
    let (_folder, _file, backups, mut store) = setup();
    fs::create_dir_all(&backups).unwrap();
    fs::write(backups.join("my own copy.db"), "keep me").unwrap();
    for day in 0..20 {
        review(&mut store, &day.to_string());
        take_if_due(store.connection(), &backups, NOW + day * DAY_MS)
            .unwrap()
            .unwrap();
    }
    assert!(list(&backups).unwrap().len() <= DAILY + WEEKLY);
    assert!(backups.join("my own copy.db").exists());
}
