//! The watcher, with a real file system.

// Clippy's exception for tests doesn't reach helper functions in this folder.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::collections::BTreeSet;
use std::fs;
use std::sync::mpsc::{Receiver, channel};
use std::time::{Duration, Instant};

use quasar_core::vault::Vault;
use quasar_core::watch::{Change, Watcher};

fn start() -> (tempfile::TempDir, Vault, Receiver<Change>, Watcher) {
    let folder = tempfile::tempdir().unwrap();
    let vault = Vault::open(folder.path()).unwrap();
    vault.create("", "Old", "old").unwrap();
    let (send, receive) = channel();
    let watcher = Watcher::start(&vault, move |change| drop(send.send(change))).unwrap();
    (folder, vault, receive, watcher)
}

/// Collects note names until `wanted` is complete, however the events are grouped.
fn expect(receive: &Receiver<Change>, wanted: &[&str]) {
    let wanted: BTreeSet<_> = wanted.iter().map(ToString::to_string).collect();
    let mut seen = BTreeSet::new();
    let end = Instant::now() + Duration::from_secs(10);
    while seen != wanted {
        match receive.recv_timeout(end.saturating_duration_since(Instant::now())) {
            Ok(Change::Notes(notes)) => seen.extend(notes.iter().map(ToString::to_string)),
            other => panic!("got {other:?} after {seen:?}"),
        }
    }
}

#[test]
fn sees_notes_change() {
    let (folder, vault, receive, _watcher) = start();
    fs::write(folder.path().join("New.md"), "a").unwrap();
    expect(&receive, &["New.md"]);
    fs::rename(folder.path().join("New.md"), folder.path().join("Newer.md")).unwrap();
    expect(&receive, &["New.md", "Newer.md"]);
    fs::remove_file(folder.path().join("Newer.md")).unwrap();
    expect(&receive, &["Newer.md"]);
    let path = quasar_core::vault::NotePath::new("Old.md").unwrap();
    let hash = vault.read(&path).unwrap().hash;
    vault.save(&path, "new", &hash).unwrap();
    expect(&receive, &["Old.md"]);
}

#[test]
fn joins_quick_changes() {
    let (folder, _vault, receive, _watcher) = start();
    for n in 0..20 {
        fs::write(folder.path().join("Busy.md"), n.to_string()).unwrap();
    }
    expect(&receive, &["Busy.md"]);
    assert!(receive.recv_timeout(Duration::from_millis(500)).is_err());
}

#[test]
fn new_folders_need_a_full_look_and_other_files_none() {
    let (folder, _vault, receive, _watcher) = start();
    fs::write(folder.path().join("thesis.docx"), "").unwrap();
    fs::create_dir(folder.path().join(".git")).unwrap();
    assert!(receive.recv_timeout(Duration::from_millis(600)).is_err());
    fs::create_dir(folder.path().join("Folder")).unwrap();
    assert_eq!(
        receive.recv_timeout(Duration::from_secs(10)),
        Ok(Change::Everything)
    );
}

#[test]
fn pictures_need_a_look_because_notes_show_them() {
    let (folder, _vault, receive, _watcher) = start();
    let picture = folder.path().join("picture.png");
    fs::write(&picture, "").unwrap();
    let next = || receive.recv_timeout(Duration::from_secs(10));
    assert_eq!(next(), Ok(Change::Everything));
    fs::remove_file(&picture).unwrap();
    assert_eq!(next(), Ok(Change::Everything));
}

#[test]
fn stops_when_dropped() {
    let (folder, _vault, receive, watcher) = start();
    drop(watcher);
    fs::write(folder.path().join("New.md"), "a").unwrap();
    let left = receive.iter().count();
    assert!(left <= 1);
}
