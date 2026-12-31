use super::*;
use crate::bookshelf::{Bookshelf, Reading};

fn schedule(due_at: i64, reps: u32) -> Schedule {
    Schedule {
        stability: 2.5,
        difficulty: 5.0,
        due_at,
        last_review_at: 1_000,
        reps,
        lapses: 0,
    }
}

fn no_migration(_: &Connection, _: i64) -> Result<()> {
    panic!("nothing to migrate")
}

#[test]
fn reviews_survive_closing() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("new/user.db");
    let mut store = Store::open(&file, no_migration).unwrap();
    assert_eq!(store.schedule("a").unwrap(), None);
    store
        .record_review("a", Rating::Good, &schedule(5, 1), "2026-12-19")
        .unwrap();
    store
        .record_review("a", Rating::Easy, &schedule(9, 2), "2026-12-20")
        .unwrap();
    drop(store);
    let store = Store::open(&file, no_migration).unwrap();
    assert_eq!(store.schedule("a").unwrap(), Some(schedule(9, 2)));
    assert_eq!(store.review_count().unwrap(), 2);
}

#[test]
fn a_review_is_saved_whole_or_not_at_all() {
    let folder = tempfile::tempdir().unwrap();
    let mut store = Store::open(&folder.path().join("user.db"), no_migration).unwrap();
    // The schedule is written first. The bad date then has to undo it.
    assert!(
        store
            .record_review("a", Rating::Good, &schedule(5, 1), "yesterday")
            .is_err()
    );
    assert_eq!(store.schedule("a").unwrap(), None);
    let broken = Schedule {
        stability: -1.0,
        ..schedule(5, 1)
    };
    assert!(
        store
            .record_review("a", Rating::Good, &broken, "2026-12-19")
            .is_err()
    );
    assert_eq!(store.review_count().unwrap(), 0);
}

#[test]
fn missing_cards_keep_their_history() {
    let folder = tempfile::tempdir().unwrap();
    let mut store = Store::open(&folder.path().join("user.db"), no_migration).unwrap();
    store
        .record_review("a", Rating::Good, &schedule(5, 1), "2026-12-19")
        .unwrap();
    let missing = |store: &Store| -> Option<i64> {
        store
            .db
            .query_row("SELECT missing_since FROM cards", [], |row| row.get(0))
            .unwrap()
    };
    store.mark_present(&HashSet::new(), 100).unwrap();
    store.mark_present(&HashSet::new(), 200).unwrap();
    assert_eq!(missing(&store), Some(100), "keeps the first date");
    assert_eq!(store.schedule("a").unwrap(), Some(schedule(5, 1)));
    store
        .mark_present(&HashSet::from(["a".to_owned()]), 300)
        .unwrap();
    assert_eq!(missing(&store), None);
}

#[test]
fn migrates_after_a_snapshot() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("user.db");
    let mut store = Store::open(&file, no_migration).unwrap();
    store
        .record_review("a", Rating::Good, &schedule(5, 1), "2026-12-19")
        .unwrap();
    drop(store);

    let next: Vec<&str> = MIGRATIONS
        .iter()
        .copied()
        .chain(["ALTER TABLE cards ADD COLUMN extra TEXT"])
        .collect();
    // No snapshot, no migration.
    let refused = Store::open_with(&file, &next, |_, _| Err(Error::NotFound("disk".into())));
    assert!(refused.is_err());
    Store::open(&file, no_migration).unwrap();

    let mut from = 0;
    let store = Store::open_with(&file, &next, |_, version| {
        from = version;
        Ok(())
    })
    .unwrap();
    assert_eq!(from, i64::try_from(MIGRATIONS.len()).unwrap());
    assert_eq!(store.schedule("a").unwrap(), Some(schedule(5, 1)));
    drop(store);

    // Going back to the older version must not touch it.
    let before = std::fs::read(&file).unwrap();
    let newest = i64::try_from(MIGRATIONS.len()).unwrap();
    assert!(matches!(
        Store::open(&file, no_migration),
        Err(Error::NewerDatabase { found, known, .. }) if (found, known) == (newest + 1, newest)
    ));
    assert_eq!(std::fs::read(&file).unwrap(), before);
}

#[test]
fn a_failed_migration_changes_nothing() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("user.db");
    drop(Store::open(&file, no_migration).unwrap());
    let next: Vec<&str> = MIGRATIONS
        .iter()
        .copied()
        .chain(["CREATE TABLE half (a); DROP TABLE cards; SELECT nonsense"])
        .collect();
    assert!(Store::open_with(&file, &next, |_, _| Ok(())).is_err());
    let store = Store::open(&file, no_migration).unwrap();
    assert_eq!(store.schedule("a").unwrap(), None);
    let half: i64 = store
        .db
        .query_row(
            "SELECT count(*) FROM sqlite_schema WHERE name = 'half'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(half, 0);
}

#[test]
fn refuses_files_that_are_not_its_own() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("user.db");
    std::fs::write(
        &file,
        "just some text, and enough of it to look like a file header",
    )
    .unwrap();
    assert!(matches!(
        Store::open(&file, no_migration),
        Err(Error::Damaged(_))
    ));
    assert!(
        std::fs::read_to_string(&file)
            .unwrap()
            .starts_with("just some text")
    );

    std::fs::remove_file(&file).unwrap();
    Connection::open(&file)
        .unwrap()
        .execute_batch("CREATE TABLE other (a)")
        .unwrap();
    assert!(matches!(
        Store::open(&file, no_migration),
        Err(Error::Damaged(_))
    ));
}

#[test]
fn notices_damage_in_the_middle() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("user.db");
    let mut store = Store::open(&file, no_migration).unwrap();
    for n in 0..300 {
        store
            .record_review(
                &format!("card {n}"),
                Rating::Good,
                &schedule(n, 1),
                "2026-12-19",
            )
            .unwrap();
    }
    store
        .db
        .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))
        .unwrap();
    drop(store);
    let mut bytes = std::fs::read(&file).unwrap();
    for byte in &mut bytes[4096..12288] {
        *byte = 0x5a;
    }
    std::fs::write(&file, bytes).unwrap();
    assert!(matches!(
        Store::open(&file, no_migration),
        Err(Error::Damaged(_))
    ));
}

#[test]
fn the_dashboard_arrives_without_touching_reviews() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("user.db");
    let mut store = Store::open_with(&file, &MIGRATIONS[..1], no_migration).unwrap();
    store
        .record_review("a", Rating::Good, &schedule(5, 1), "2026-12-19")
        .unwrap();
    drop(store);

    let mut from = 0;
    let store = Store::open(&file, |_, version| {
        from = version;
        Ok(())
    })
    .unwrap();
    assert_eq!(from, 1, "a snapshot is taken first");
    assert_eq!(store.schedule("a").unwrap(), Some(schedule(5, 1)));
    assert_eq!(store.dashboard().unwrap(), None);
}

#[test]
fn an_emptied_dashboard_stays_empty() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("user.db");
    let store = Store::open(&file, no_migration).unwrap();
    assert!(store.is_empty().unwrap());
    let blocks: Vec<Block> = serde_json::from_str(
        r#"[{"id":"a","size":"large","width":9,"height":480,"type":"constellation"},
            {"id":"b","size":"small","type":"todo","title":"Week","tasks":[{"id":"t","text":"Read","done":true}]},
            {"id":"c","size":"medium","type":"countdown","title":"Exam","date":"2027-01-20"}]"#,
    )
    .unwrap();
    store.save_dashboard(&blocks).unwrap();
    assert!(!store.is_empty().unwrap(), "worth a snapshot");
    drop(store);
    let store = Store::open(&file, no_migration).unwrap();
    assert_eq!(store.dashboard().unwrap(), Some(blocks));
    store.save_dashboard(&[]).unwrap();
    assert_eq!(store.dashboard().unwrap(), Some(Vec::new()));
}

#[test]
fn a_block_gets_back_what_it_saved() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("user.db");
    let store = Store::open(&file, no_migration).unwrap();
    assert!(store.is_empty().unwrap());
    assert_eq!(store.block_state("a").unwrap(), None);
    store.save_block_state("a", r#"{"n":1}"#).unwrap();
    store.save_block_state("a", r#"{"n":2}"#).unwrap();
    // Too long, not JSON, no name.
    let long = format!("\"{}\"", "x".repeat(70_000));
    assert!(store.save_block_state("a", &long).is_err());
    assert!(store.save_block_state("a", "{broken").is_err());
    assert!(store.save_block_state("", "1").is_err());
    drop(store);

    let store = Store::open(&file, no_migration).unwrap();
    assert_eq!(
        store.block_state("a").unwrap().as_deref(),
        Some(r#"{"n":2}"#)
    );
    assert_eq!(store.block_state("b").unwrap(), None);
    // It is the user's own data, so it is worth a backup by itself.
    assert!(!store.is_empty().unwrap());
}

#[test]
fn the_bookshelf_arrives_without_touching_the_library() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("user.db");
    let store = Store::open_with(&file, &MIGRATIONS[..4], no_migration).unwrap();
    let insert =
        "INSERT INTO library_items (id, kind, title, by_line, note, tint, pinned, added_at)
                  VALUES ('a', 'pdf', 'Walden', 'Thoreau', '', 'none', 0, 1)";
    store.db.execute(insert, []).unwrap();
    drop(store);

    let store = Store::open(&file, |_, _| Ok(())).unwrap();
    assert_eq!(store.library().unwrap()[0].item.details.title, "Walden");
    assert_eq!(store.bookshelf().unwrap(), None);
    assert_eq!(store.reading().unwrap(), Vec::new());
}

#[test]
fn a_bookshelf_comes_back_as_it_was_left() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("user.db");
    let store = Store::open(&file, no_migration).unwrap();
    let shelf: Bookshelf = serde_json::from_str(
        r#"{"order":"byHand","shelves":[[{"id":"t","gap":22}],[{"id":"a","gap":0,"label":"Ideas"}]],"byHand":null,
            "things":[{"id":"t","kind":"hourglass"}],"pets":[{"id":"p","kind":"corgi","coat":1,"name":"Biscuit","at":{"shelf":1,"x":40,"left":true}}],"roam":false}"#,
    )
    .unwrap();
    store.save_bookshelf(&shelf).unwrap();
    assert!(!store.is_empty().unwrap(), "worth a snapshot");
    drop(store);
    let store = Store::open(&file, no_migration).unwrap();
    assert_eq!(store.bookshelf().unwrap(), Some(shelf));
}

#[test]
fn a_place_in_a_book_lasts_until_the_trash_is_emptied() {
    let folder = tempfile::tempdir().unwrap();
    let store = Store::open(&folder.path().join("user.db"), no_migration).unwrap();
    let at = |id: &str, page, pages| Reading {
        id: id.to_owned(),
        page,
        pages,
    };
    let insert = |id: &str, deleted: Option<i64>| {
        let insert = "INSERT INTO library_items (id, kind, title, by_line, note, tint, pinned, added_at, deleted_at)
                      VALUES (?1, 'pdf', '', '', '', 'none', 0, 1, ?2)";
        store.db.execute(insert, params![id, deleted]).unwrap();
    };
    insert("kept", None);
    insert("gone", Some(2));
    store.save_reading(&at("kept", 0, 300)).unwrap();
    store.save_reading(&at("kept", 40, 300)).unwrap();
    store.save_reading(&at("gone", 3, 9)).unwrap();
    assert!(store.save_reading(&at("kept", 301, 300)).is_err());

    let kept = store.library_item("kept").unwrap().unwrap();
    store.save_library_item(&kept).unwrap();
    assert_eq!(
        store.reading().unwrap().len(),
        2,
        "changing an item keeps the place"
    );
    store.empty_library_trash().unwrap();
    assert_eq!(store.reading().unwrap(), vec![at("kept", 40, 300)]);
}
