//! Timings on a large vault. Slow, so run it by hand:
//! `cargo test --release -p quasar-core --test scale -- --ignored --nocapture`

// Clippy's exception for tests doesn't reach helper functions in this folder.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::fmt::Write as _;
use std::fs;
use std::time::Instant;

use quasar_core::review::Clock;
use quasar_core::store::Rating;
use quasar_core::vault::NotePath;
use quasar_core::{History, Opened, Workspace};

#[test]
#[ignore = "only measures"]
fn ten_thousand_notes() {
    const NOTES: usize = 10_000;
    let folder = tempfile::tempdir().unwrap();
    let root = folder.path().canonicalize().unwrap();
    for n in 0..NOTES {
        let dir = root.join(format!("notes/Folder {}", n % 50));
        fs::create_dir_all(&dir).unwrap();
        let mut text = format!("---\ntags: [tag{}]\n---\n\n# Note {n}\n\n", n % 100);
        for m in 0..20 {
            let _ = write!(
                text,
                "Some words about topic {m} and [[Note {}]] that continue for a while. ",
                (n * 7 + m * 13) % NOTES
            );
        }
        let _ = write!(
            text,
            "\n\n```quasar-card\nid: card{n}\nq: What is {n}?\na: A number\n```\n"
        );
        fs::write(dir.join(format!("Note {n}.md")), text).unwrap();
    }
    let open = || match Workspace::open(
        &root.join("notes"),
        &root.join("data"),
        &root.join("cache"),
        &History::Ask,
    )
    .unwrap()
    {
        Opened::Ready(workspace) => *workspace,
        _ => panic!("asked about history"),
    };
    let timed = |what: &str, start: Instant| {
        println!(
            "{what:<32}{:>8.1} ms",
            start.elapsed().as_secs_f64() * 1000.0
        )
    };

    let start = Instant::now();
    drop(open());
    timed("first opening", start);
    let start = Instant::now();
    let mut workspace = open();
    timed("opening again", start);
    let path = NotePath::new("Folder 7/Note 7.md").unwrap();
    let note = workspace.vault().read(&path).unwrap();
    let start = Instant::now();
    workspace
        .save(&path, &format!("{}\nmore", note.text), &note.hash)
        .unwrap();
    timed("saving a note", start);
    let start = Instant::now();
    let created = workspace.create("", "Brand new").unwrap();
    timed("creating a note", start);
    let clock = Clock::new(0, "1970-01-01", 1).unwrap();
    let start = Instant::now();
    let card = workspace.reviews(&clock, None).unwrap().due.remove(0);
    timed("listing ten thousand due cards", start);
    let start = Instant::now();
    workspace
        .review(&card.note, &card.key, Rating::Good, &clock)
        .unwrap();
    timed("rating a card", start);
    for words in ["Note 77", "topic words", "w"] {
        let start = Instant::now();
        workspace.index().search(words, 20).unwrap();
        timed(&format!("searching for {words:?}"), start);
    }
    let start = Instant::now();
    workspace.index().backlinks(&path).unwrap();
    timed("backlinks", start);
    let start = Instant::now();
    let report = workspace
        .rename(&path, &NotePath::new("Folder 7/Renamed.md").unwrap())
        .unwrap();
    timed(
        &format!("renaming, {} notes updated", report.updated.len()),
        start,
    );
    assert!(report.failed.is_empty());
    workspace
        .trash(&quasar_core::Deleted::Note(created))
        .unwrap();
}
