//! Kills a process while it is writing, then checks what is left.

// Clippy's exception for tests doesn't reach helper functions in this folder.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::fs;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use quasar_core::store::{Rating, Schedule};
use quasar_core::vault::NotePath;
use quasar_core::{History, Opened, Workspace};

const FOLDER: &str = "QUASAR_CRASH_TEST_FOLDER";
/// Appears once a note and a review were written. Looking at the note itself would get in the
/// way on Windows, where a file that is open can't be replaced.
const WRITTEN: &str = "written";

fn open(root: &Path) -> Workspace {
    let opened = Workspace::open(
        &root.join("notes"),
        &root.join("data"),
        &root.join("cache"),
        &History::Ask,
    );
    match opened.unwrap() {
        Opened::Ready(workspace) => *workspace,
        _ => panic!("the history is gone"),
    }
}

fn version(n: u32) -> String {
    format!("{n}\n").repeat(40_000)
}

/// Not a test of its own: the process that gets killed.
#[test]
fn writes_until_killed() {
    let Some(root) = std::env::var_os(FOLDER) else {
        return;
    };
    let root = Path::new(&root);
    let mut workspace = open(root);
    let path = NotePath::new("Note.md").unwrap();
    let mut n = 0;
    loop {
        n += 1;
        let base = workspace.vault().read(&path).unwrap().hash;
        workspace.save(&path, &version(n % 10), &base).unwrap();
        let done = workspace.store().review_count().unwrap();
        let schedule = Schedule {
            stability: 1.0,
            difficulty: 5.0,
            due_at: 2,
            last_review_at: done,
            reps: u32::try_from(done).unwrap() + 1,
            lapses: 0,
        };
        workspace
            .store()
            .record_review("card", Rating::Good, &schedule, "2026-12-19")
            .unwrap();
        fs::write(root.join(WRITTEN), "").unwrap();
    }
}

#[test]
fn a_crash_leaves_whole_notes_and_reviews() {
    let folder = tempfile::tempdir().unwrap();
    let root = folder.path().canonicalize().unwrap();
    fs::create_dir(root.join("notes")).unwrap();
    fs::write(root.join("notes/Note.md"), version(0)).unwrap();
    for round in 0..25 {
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "writes_until_killed", "--nocapture"])
            .env(FOLDER, &root)
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        // Computers differ too much in speed for a fixed pause.
        let start = Instant::now();
        while !root.join(WRITTEN).exists() && start.elapsed() < Duration::from_secs(20) {
            std::thread::sleep(Duration::from_millis(1));
        }
        std::thread::sleep(Duration::from_millis(round * 7));
        assert!(child.try_wait().unwrap().is_none(), "it stopped by itself");
        child.kill().unwrap();
        child.wait().unwrap();
        fs::remove_file(root.join(WRITTEN)).unwrap();

        let text = fs::read_to_string(root.join("notes/Note.md")).unwrap();
        assert!(
            (0..10).any(|n| text == version(n)),
            "half a note after round {round}"
        );
        let mut workspace = open(&root);
        let reviews = workspace.store().review_count().unwrap();
        let reps = workspace
            .store()
            .schedule("card")
            .unwrap()
            .map_or(0, |schedule| i64::from(schedule.reps));
        assert_eq!(reviews, reps, "a review without its schedule");
    }
    assert!(
        open(&root).store().review_count().unwrap() >= 25,
        "too little was written to prove anything"
    );
}
