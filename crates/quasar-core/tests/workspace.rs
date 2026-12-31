//! Whole-vault behaviour, using real files and databases.

// Clippy's exception for tests doesn't reach helper functions in this folder.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use quasar_core::markdown::LinkStyle;
use quasar_core::review::{Clock, TestAnswer};
use quasar_core::store::{Rating, Schedule};
use quasar_core::vault::{NotePath, Restored};
use quasar_core::{
    Deleted, Error, GroupColor, History, Opened, Session, Side, Split, TabGroup, Workspace,
};

struct Computer {
    _folder: tempfile::TempDir,
    root: PathBuf,
}

impl Computer {
    fn new() -> Self {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().canonicalize().unwrap();
        fs::create_dir(root.join("notes")).unwrap();
        Self {
            _folder: folder,
            root,
        }
    }
    fn notes(&self) -> PathBuf {
        self.root.join("notes")
    }
    fn write(&self, path: &str, text: &str) {
        let file = self.notes().join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
    }
    fn text(&self, path: &str) -> String {
        fs::read_to_string(self.notes().join(path)).unwrap()
    }
    fn try_open(&self, folder: &Path, history: &History) -> quasar_core::Result<Opened> {
        Workspace::open(
            folder,
            &self.root.join("data"),
            &self.root.join("cache"),
            history,
        )
    }
    fn open_at(&self, folder: &Path) -> Workspace {
        ready(self.try_open(folder, &History::Ask).unwrap())
    }
    fn open(&self) -> Workspace {
        self.open_at(&self.notes())
    }
}

fn ready(opened: Opened) -> Workspace {
    match opened {
        Opened::Ready(workspace) => *workspace,
        _ => panic!("asked about history"),
    }
}

fn note(path: &str) -> NotePath {
    NotePath::new(path).unwrap()
}

fn review(workspace: &mut Workspace, card: &str) {
    let schedule = Schedule {
        stability: 1.0,
        difficulty: 5.0,
        due_at: 2,
        last_review_at: 1,
        reps: 1,
        lapses: 0,
    };
    workspace
        .store()
        .record_review(card, Rating::Good, &schedule, "2026-12-19")
        .unwrap();
}

/// Every file outside `.quasar`, byte for byte.
fn contents(folder: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
    let mut found = BTreeMap::new();
    let mut waiting = vec![folder.to_owned()];
    while let Some(next) = waiting.pop() {
        for entry in fs::read_dir(next).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                if !path.ends_with(".quasar") {
                    waiting.push(path);
                }
            } else {
                found.insert(
                    path.strip_prefix(folder).unwrap().to_owned(),
                    fs::read(&path).unwrap(),
                );
            }
        }
    }
    found
}

fn copy(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for entry in fs::read_dir(from).unwrap() {
        let path = entry.unwrap().path();
        let target = to.join(path.file_name().unwrap());
        if path.is_dir() {
            copy(&path, &target);
        } else {
            fs::copy(&path, &target).unwrap();
        }
    }
}

fn awkward() -> Computer {
    let computer = Computer::new();
    let fixtures =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/vaults/awkward");
    copy(&fixtures, &computer.notes());
    computer
}

#[test]
fn opening_changes_no_file() {
    let computer = awkward();
    let before = contents(&computer.notes());
    assert!(before.len() > 15);
    let mut workspace = computer.open();
    workspace.refresh().unwrap();
    assert_eq!(workspace.index().notes().unwrap().len(), before.len());
    assert_eq!(contents(&computer.notes()), before);
}

#[test]
fn awkward_notes_are_understood() {
    let computer = awkward();
    let workspace = computer.open();
    let index = workspace.index();
    let links: Vec<_> = index
        .backlinks(&note("Plain.md"))
        .unwrap()
        .into_iter()
        .map(|link| link.path.to_string())
        .collect();
    for expected in [
        "Windows lines.md",
        "Byte order mark.md",
        "Mixed lines.md",
        "Broken frontmatter.md",
        "Obsidian.md",
        "Table and HTML.md",
        "Links.md",
        "Folder/Same name.md",
        "日本語 ✨.md",
    ] {
        assert!(
            links.iter().any(|path| path == expected),
            "{expected} is missing from {links:?}"
        );
    }
    assert!(!links.iter().any(|path| path == "Code.md"));
    let tags: Vec<_> = index
        .tags()
        .unwrap()
        .into_iter()
        .map(|(tag, _)| tag)
        .collect();
    assert!(
        !tags
            .iter()
            .any(|tag| tag == "not-a-tag" || tag == "indented"),
        "{tags:?}"
    );
    for expected in ["a", "study/maths", "inline", "タグ"] {
        assert!(
            tags.iter().any(|tag| tag == expected),
            "{expected} is missing from {tags:?}"
        );
    }
    let cards = index.cards().unwrap();
    let ready: Vec<_> = cards
        .iter()
        .map(|card| (card.note.as_str(), card.ready))
        .collect();
    assert_eq!(
        ready,
        [
            ("Cards.md", true),
            ("Cards.md", true),
            ("Cards.md", false),
            ("Test.md", true)
        ]
    );
    let tests: Vec<_> = index
        .notes()
        .unwrap()
        .into_iter()
        .filter(|note| note.is_test)
        .collect();
    assert_eq!(tests.len(), 1);
}

#[test]
fn renaming_keeps_every_link_working() {
    let computer = Computer::new();
    computer.write("Limits.md", "[[Limits]] self");
    computer.write(
        "A.md",
        "\u{feff}one [[Limits]]\r\ntwo [[limits#Part|label]] `[[Limits]]` [m](Limits.md#x)\r\n",
    );
    computer.write(
        "Deep/B.md",
        "[m](../Limits.md 'title') ![[Limits.md]]  \n\n\n* odd   spacing",
    );
    computer.write("Other.md", "[[Missing]] [[A]]");
    let mut workspace = computer.open();
    let before = computer.text("Other.md");

    let report = workspace
        .rename(&note("Limits.md"), &note("Calculus/What is a limit.md"))
        .unwrap();
    assert!(report.failed.is_empty(), "{:?}", report.failed);
    assert_eq!(
        report.updated,
        ["A.md", "Calculus/What is a limit.md", "Deep/B.md"].map(note)
    );
    assert_eq!(
        computer.text("A.md"),
        "\u{feff}one [[What is a limit]]\r\ntwo [[What is a limit#Part|label]] `[[Limits]]` [m](Calculus/What%20is%20a%20limit.md#x)\r\n"
    );
    assert_eq!(
        computer.text("Deep/B.md"),
        "[m](../Calculus/What%20is%20a%20limit.md 'title') ![[What is a limit.md]]  \n\n\n* odd   spacing"
    );
    assert_eq!(computer.text("Other.md"), before);
    assert_eq!(
        workspace
            .index()
            .backlinks(&note("Calculus/What is a limit.md"))
            .unwrap()
            .len(),
        2
    );
    assert!(workspace.refresh().unwrap().is_empty(), "the index kept up");
}

#[test]
fn a_moved_note_keeps_its_own_relative_links() {
    let computer = Computer::new();
    computer.write(
        "A/Note.md",
        "[b](B.md) ![p](pics/p%201.png) [web](https://x.org/a.png) [gone](gone.pdf)",
    );
    computer.write("A/B.md", "");
    computer.write("A/pics/p 1.png", "");
    let mut workspace = computer.open();
    let report = workspace
        .rename(&note("A/Note.md"), &note("C/Note.md"))
        .unwrap();
    assert!(report.failed.is_empty());
    assert_eq!(
        computer.text("C/Note.md"),
        "[b](../A/B.md) ![p](../A/pics/p%201.png) [web](https://x.org/a.png) [gone](gone.pdf)"
    );
}

#[test]
fn renaming_does_not_hijack_other_links() {
    let computer = Computer::new();
    computer.write("Sub/Sums.md", "");
    computer.write("Notes.md", "");
    computer.write("A.md", "[[Sums]]");
    let mut workspace = computer.open();
    // From the top, `[[Sums]]` would now mean the renamed note.
    let report = workspace
        .rename(&note("Notes.md"), &note("Sums.md"))
        .unwrap();
    assert_eq!(report.updated, [note("A.md")]);
    assert_eq!(computer.text("A.md"), "[[Sub/Sums]]");
}

#[test]
fn renaming_never_replaces_a_note() {
    let computer = Computer::new();
    computer.write("A.md", "a");
    computer.write("B.md", "[[A]]");
    let mut workspace = computer.open();
    assert!(matches!(
        workspace.rename(&note("A.md"), &note("B.md")),
        Err(Error::AlreadyExists(_))
    ));
    assert_eq!(
        (
            computer.text("A.md").as_str(),
            computer.text("B.md").as_str()
        ),
        ("a", "[[A]]")
    );
}

#[test]
fn conflicts_keep_both_versions() {
    let computer = Computer::new();
    computer.write("A.md", "first");
    let mut workspace = computer.open();
    let base = workspace.vault().read(&note("A.md")).unwrap().hash;
    computer.write("A.md", "theirs");
    assert!(matches!(
        workspace.save(&note("A.md"), "mine", &base),
        Err(Error::Conflict(_))
    ));
    let copy = workspace.save_copy(&note("A.md"), "mine").unwrap();
    assert_eq!(computer.text("A.md"), "theirs");
    assert_eq!(computer.text(copy.as_str()), "mine");
}

#[test]
fn titles_that_cannot_be_file_names_are_kept() {
    let computer = Computer::new();
    let mut workspace = computer.open();
    let title = "Is 1/2 \"half\"?";
    let path = workspace.create("Inbox", title).unwrap();
    assert_eq!(workspace.index().notes().unwrap()[0].title, title);
    assert_eq!(path.folder(), "Inbox");
    let plain = workspace.create("", "Plain").unwrap();
    assert_eq!(computer.text(plain.as_str()), "");
}

#[test]
fn cards_get_an_id_only_when_needed() {
    let computer = Computer::new();
    computer.write(
        "A.md",
        "intro\r\n\r\n```quasar-card\r\nq: Q\r\na: A\r\n```\r\nend",
    );
    let mut workspace = computer.open();
    let key = workspace.index().cards().unwrap()[0].key.clone();
    let id = workspace.identify_card(&note("A.md"), &key).unwrap();
    assert_eq!(
        computer.text("A.md"),
        format!("intro\r\n\r\n```quasar-card\r\nid: {id}\r\nq: Q\r\na: A\r\n```\r\nend")
    );
    let card = workspace.index().cards().unwrap().remove(0);
    assert_eq!(card.id.as_deref(), Some(id.as_str()));
    let saved = computer.text("A.md");
    assert_eq!(
        workspace.identify_card(&note("A.md"), &card.key).unwrap(),
        id
    );
    assert_eq!(computer.text("A.md"), saved);
    assert!(matches!(
        workspace.identify_card(&note("A.md"), &key),
        Err(Error::NotFound(_))
    ));
}

#[test]
fn history_survives_everything_that_happens_to_notes() {
    let computer = Computer::new();
    computer.write("A.md", "```quasar-card\nid: abc\nq: Q\na: A\n```\n");
    let mut workspace = computer.open();
    review(&mut workspace, "abc");
    let trashed = workspace.trash(&Deleted::Note(note("A.md"))).unwrap();
    assert!(workspace.store().schedule("abc").unwrap().is_some());
    workspace.restore(&trashed.id).unwrap();
    drop(workspace);

    // Clearing the cache rebuilds the index and leaves the history alone.
    fs::remove_dir_all(computer.root.join("cache")).unwrap();
    let mut workspace = computer.open();
    assert_eq!(
        workspace.index().cards().unwrap()[0].id.as_deref(),
        Some("abc")
    );
    assert_eq!(workspace.store().review_count().unwrap(), 1);
}

#[test]
fn rebuilding_the_index_does_not_write_to_the_history() {
    let computer = Computer::new();
    computer.write("A.md", "```quasar-card\nid: abc\nq: Q\na: A\n```\n");
    let mut workspace = computer.open();
    review(&mut workspace, "abc");
    let id = workspace.vault().id().to_owned();
    drop(workspace);
    let database = computer.root.join("data/vaults").join(id).join("user.db");
    let before = fs::read(&database).unwrap();
    fs::remove_dir_all(computer.root.join("cache")).unwrap();
    drop(computer.open());
    assert_eq!(fs::read(&database).unwrap(), before);
}

#[test]
fn another_computer_can_restore_the_history() {
    let first = Computer::new();
    first.write("A.md", "```quasar-card\nid: abc\nq: Q\na: A\n```\n");
    let mut workspace = first.open();
    review(&mut workspace, "abc");
    let snapshot = workspace.snapshot_if_due().unwrap().unwrap();
    assert!(workspace.snapshot_if_due().unwrap().is_none());
    drop(workspace);

    let second = Computer::new();
    copy(&first.notes(), &second.notes());
    let Opened::HistoryFound(found) = second.try_open(&second.notes(), &History::Ask).unwrap()
    else {
        panic!("did not ask");
    };
    assert_eq!(
        (found[0].snapshot.clone(), found[0].reviews, found.len()),
        (snapshot.clone(), 1, 1)
    );
    let mut workspace = ready(
        second
            .try_open(&second.notes(), &History::Restore(snapshot.name))
            .unwrap(),
    );
    assert_eq!(workspace.store().review_count().unwrap(), 1);
    drop(workspace);
    // It doesn't ask twice.
    assert_eq!(second.open().store().review_count().unwrap(), 1);
}

#[test]
fn a_damaged_history_can_be_replaced() {
    let computer = Computer::new();
    let mut workspace = computer.open();
    review(&mut workspace, "abc");
    let snapshot = workspace.snapshot_if_due().unwrap().unwrap();
    let home = computer
        .root
        .join("data/vaults")
        .join(workspace.vault().id());
    drop(workspace);
    let damage = || {
        fs::write(
            home.join("user.db"),
            "ruined, and long enough to be read as a header",
        )
        .unwrap()
    };

    damage();
    let opened = computer.try_open(&computer.notes(), &History::Ask).unwrap();
    assert!(matches!(opened, Opened::HistoryDamaged(found) if found.len() == 1));
    let mut workspace = ready(
        computer
            .try_open(&computer.notes(), &History::Restore(snapshot.name))
            .unwrap(),
    );
    assert_eq!(workspace.store().review_count().unwrap(), 1);
    drop(workspace);

    damage();
    let mut workspace = ready(
        computer
            .try_open(&computer.notes(), &History::StartFresh)
            .unwrap(),
    );
    assert_eq!(workspace.store().review_count().unwrap(), 0);
    let kept = fs::read_dir(&home).unwrap().filter(|entry| {
        entry
            .as_ref()
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with("replaced-")
    });
    assert!(kept.count() > 0);
}

#[test]
fn moved_vaults_keep_history_and_copies_do_not_share_it() {
    let computer = Computer::new();
    let mut workspace = computer.open();
    review(&mut workspace, "abc");
    let id = workspace.vault().id().to_owned();
    drop(workspace);

    let moved = computer.root.join("moved");
    fs::rename(computer.notes(), &moved).unwrap();
    let mut workspace = computer.open_at(&moved);
    assert_eq!(workspace.vault().id(), id);
    assert_eq!(workspace.store().review_count().unwrap(), 1);
    drop(workspace);

    let copied = computer.root.join("copied");
    copy(&moved, &copied);
    let mut workspace = computer.open_at(&copied);
    assert_ne!(workspace.vault().id(), id);
    assert_eq!(workspace.store().review_count().unwrap(), 0);
    drop(workspace);
    assert_eq!(computer.open_at(&moved).vault().id(), id);
}

#[test]
fn moving_a_folder_keeps_links_and_files_together() {
    let computer = Computer::new();
    computer.write(
        "Calculus/Limits.md",
        "![p](pics/p.png) [out](../Other.md) [top](../top.pdf) [[Sums]]",
    );
    computer.write("Calculus/Deep/Sums.md", "[[Calculus/Limits]]");
    computer.write("Calculus/pics/p.png", "");
    computer.write("top.pdf", "");
    computer.write(
        "Other.md",
        "[a](Calculus/Limits.md) ![b](Calculus/pics/p.png) ![[Calculus/pics/p.png|200]] [[Limits]]",
    );
    let mut workspace = computer.open();
    workspace.set_order("", vec!["Calculus/".into()]).unwrap();
    workspace
        .set_order("Calculus", vec!["pics/".into(), "Limits.md".into()])
        .unwrap();

    workspace.create_folder("", "Maths").unwrap();
    let moved = workspace
        .rename_folder("Calculus", "Maths/Analysis")
        .unwrap();
    assert!(moved.links.failed.is_empty(), "{:?}", moved.links.failed);
    assert_eq!(
        computer.text("Maths/Analysis/Limits.md"),
        "![p](pics/p.png) [out](../../Other.md) [top](../../top.pdf) [[Sums]]"
    );
    assert_eq!(
        computer.text("Maths/Analysis/Deep/Sums.md"),
        "[[Maths/Analysis/Limits]]"
    );
    assert_eq!(
        computer.text("Other.md"),
        "[a](Maths/Analysis/Limits.md) ![b](Maths/Analysis/pics/p.png) ![[Maths/Analysis/pics/p.png|200]] [[Limits]]"
    );
    assert_eq!(
        workspace.order().folders()["Maths/Analysis"],
        ["pics/", "Limits.md"]
    );
    assert!(workspace.refresh().unwrap().is_empty());

    // And back again, as undo does.
    let before = computer.text("Other.md");
    workspace
        .rename_folder("Maths/Analysis", "Calculus")
        .unwrap();
    assert_ne!(computer.text("Other.md"), before);
    assert_eq!(
        computer.text("Calculus/Limits.md"),
        "![p](pics/p.png) [out](../Other.md) [top](../top.pdf) [[Sums]]"
    );

    let trashed = workspace
        .trash(&Deleted::Folder("Calculus".into()))
        .unwrap();
    assert_eq!(
        (trashed.notes, workspace.index().notes().unwrap().len()),
        (2, 1)
    );
    workspace.restore(&trashed.id).unwrap();
    assert_eq!(workspace.index().notes().unwrap().len(), 3);
}

#[test]
fn the_atomic_folder_stays() {
    let computer = Computer::new();
    computer.write("Atomic/Claim.md", "text");
    computer.write("Work/Atomic/Other.md", "text");
    let mut workspace = computer.open();
    let error = workspace
        .trash(&Deleted::Folder("Atomic".into()))
        .unwrap_err();
    assert_eq!(error.code(), "kept_folder");
    let error = workspace.rename_folder("Atomic", "Ideas").unwrap_err();
    assert_eq!(error.code(), "kept_folder");
    assert_eq!(computer.text("Atomic/Claim.md"), "text");
    // Its notes can go, and so can a folder of that name elsewhere.
    workspace
        .trash(&Deleted::Note(note("Atomic/Claim.md")))
        .unwrap();
    workspace
        .trash(&Deleted::Folder("Work/Atomic".into()))
        .unwrap();
}

#[test]
fn titles_and_files_stay_in_step() {
    let computer = Computer::new();
    computer.write("A.md", "text");
    computer.write("B.md", "[[A]]");
    computer.write("Own.md", "---\ntitle: Old title\n---\nx");
    let mut workspace = computer.open();
    let plain = workspace.retitle(&note("A.md"), "Limits").unwrap();
    assert_eq!(
        (plain.to.as_str(), computer.text("Limits.md").as_str()),
        ("Limits.md", "text")
    );
    assert_eq!(computer.text("B.md"), "[[Limits]]");

    let odd = workspace.retitle(&plain.to, "Why 1/2?").unwrap();
    assert_eq!(odd.to.as_str(), "Why 1 2.md");
    assert_eq!(
        workspace.index().note(&odd.to).unwrap().unwrap().title,
        "Why 1/2?"
    );

    workspace.retitle(&note("Own.md"), "New").unwrap();
    assert_eq!(computer.text("New.md"), "---\ntitle: New\n---\nx");
    assert!(matches!(
        workspace.retitle(&note("New.md"), "B"),
        Err(Error::AlreadyExists(_))
    ));
    assert_eq!(computer.text("New.md"), "---\ntitle: New\n---\nx");
    workspace.retitle(&note("New.md"), "new").unwrap();
    assert_eq!(computer.text("new.md"), "---\ntitle: new\n---\nx");
}

#[test]
fn stages_moves_and_sessions() {
    let computer = Computer::new();
    computer.write("A.md", "text");
    computer.write("Folder/A.md", "");
    let mut workspace = computer.open();
    workspace.set_stage(&note("A.md"), Some("daily")).unwrap();
    assert_eq!(
        workspace
            .index()
            .note(&note("A.md"))
            .unwrap()
            .unwrap()
            .stage
            .as_deref(),
        Some("daily")
    );
    workspace.set_stage(&note("A.md"), None).unwrap();
    assert_eq!(computer.text("A.md"), "text");
    assert_eq!(
        workspace.move_note(&note("A.md"), "Folder").unwrap().to,
        note("Folder/A 2.md")
    );

    let session = Session {
        tabs: vec![None, Some("Folder/A.md".into())],
        active: 1,
        closed: vec!["Folder".into()],
        split: Some(Split {
            left: 1,
            beside: 0,
            share: 60,
        }),
        pinned: vec![0],
        groups: vec![TabGroup {
            name: "Calculus".into(),
            color: GroupColor::Teal,
            folded: true,
            tabs: vec![1],
        }],
    };
    workspace.save_session(&session).unwrap();
    drop(workspace);
    assert_eq!(computer.open().session(), session);
}

#[test]
fn a_settled_conflict_leaves_the_other_version_in_the_trash() {
    let computer = Computer::new();
    computer.write("A/Note.md", "theirs");
    computer.write("B.md", "[[Note]]");
    let mut workspace = computer.open();
    workspace
        .settle_conflict(&note("A/Note.md"), "mine", Side::Theirs)
        .unwrap();
    assert_eq!(computer.text("A/Note.md"), "theirs");
    workspace
        .settle_conflict(&note("A/Note.md"), "mine", Side::Mine)
        .unwrap();
    assert_eq!(computer.text("A/Note.md"), "mine");
    assert_eq!(workspace.index().notes().unwrap().len(), 2);

    let trashed = workspace.vault().trashed().unwrap();
    let mut texts: Vec<String> = trashed
        .iter()
        .map(|item| match workspace.restore(&item.id).unwrap() {
            Restored::Note(path) => computer.text(path.as_str()),
            Restored::Folder(_) | Restored::File(_) => panic!("a note was trashed"),
        })
        .collect();
    texts.sort();
    assert_eq!(texts, ["mine", "theirs"]);
    let found = workspace.follow_link(&note("B.md"), "Note", LinkStyle::Wiki);
    assert_eq!(found, Some(&note("A/Note.md")));
}

#[test]
fn a_note_whose_file_is_gone_can_be_written_again() {
    let computer = Computer::new();
    computer.write("A/Note.md", "old");
    let mut workspace = computer.open();
    fs::remove_dir_all(computer.notes().join("A")).unwrap();
    let path = workspace.put_back(&note("A/Note.md"), "mine").unwrap();
    assert_eq!(path, note("A/Note.md"));
    assert_eq!(computer.text("A/Note.md"), "mine");
    let path = workspace.put_back(&note("A/Note.md"), "again").unwrap();
    assert_eq!(computer.text("A/Note.md"), "mine");
    assert_eq!(computer.text(path.as_str()), "again");
}

#[test]
fn links_are_followed_and_named() {
    let computer = Computer::new();
    for path in ["Sums.md", "A/Sums.md", "A/Area.md", "B/C# notes.md"] {
        computer.write(path, "");
    }
    let workspace = computer.open();
    let from = note("A/Area.md");
    let follow = |target, style| {
        workspace
            .follow_link(&from, target, style)
            .map(NotePath::as_str)
    };
    assert_eq!(follow("Sums#Part", LinkStyle::Wiki), Some("A/Sums.md"));
    assert_eq!(
        follow("../Sums.md#Part", LinkStyle::Markdown),
        Some("Sums.md")
    );
    assert_eq!(
        follow("https://example.com/Sums.md", LinkStyle::Markdown),
        None
    );
    assert_eq!(follow("#Part", LinkStyle::Wiki), None);
    let name = |to| workspace.name_for_link(&from, &note(to));
    assert_eq!(name("A/Sums.md").as_deref(), Some("Sums"));
    assert_eq!(name("Sums.md"), None);
    assert_eq!(name("B/C# notes.md"), None);
}

const DAY: i64 = 86_400_000;

/// Noon, some days after 19 December 2026, where the clock shows UTC.
fn clock(days: i64) -> Clock {
    let start = 1_797_681_600_000;
    let date = format!("2026-12-{:02}", 19 + days);
    Clock::new(start + days * DAY, &date, start + days * DAY + DAY / 2).unwrap()
}

fn due(workspace: &Workspace, days: i64) -> Vec<String> {
    let reviews = workspace.reviews(&clock(days), None).unwrap();
    reviews.due.into_iter().map(|card| card.question).collect()
}

fn rate(workspace: &mut Workspace, question: &str, rating: Rating, days: i64) {
    let reviews = workspace.reviews(&clock(days), None).unwrap();
    let card = reviews.due.iter().find(|card| card.question == question);
    let card = card.unwrap_or_else(|| panic!("{question} isn't due"));
    workspace
        .review(&card.note, &card.key, rating, &clock(days))
        .unwrap();
}

fn card(question: &str) -> String {
    format!("```quasar-card\nq: {question}\na: Yes\n```\n\n")
}

#[test]
fn a_day_of_reviews() {
    let computer = Computer::new();
    computer.write(
        "A.md",
        &(card("One?") + &card("Two?") + "```quasar-card\nq: Unfinished\n```\n"),
    );
    computer.write(
        "B.md",
        "```quasar-question\nq: Not a card\noptions: [a, b]\nanswer: 1\n```\n",
    );
    computer.write("C.md", &card("Three?"));
    let before = contents(&computer.notes());
    let mut workspace = computer.open();
    assert_eq!(due(&workspace, 0), ["One?", "Two?", "Three?"]);
    assert_eq!(
        contents(&computer.notes()),
        before,
        "looking writes nothing"
    );

    rate(&mut workspace, "One?", Rating::Again, 0);
    assert_eq!(
        due(&workspace, 0),
        ["Two?", "Three?", "One?"],
        "back in line"
    );
    assert_ne!(
        computer.text("A.md"),
        String::from_utf8(before[Path::new("A.md")].clone()).unwrap()
    );
    assert_eq!(computer.text("C.md").as_bytes(), before[Path::new("C.md")]);
    rate(&mut workspace, "Two?", Rating::Hard, 0);
    rate(&mut workspace, "Three?", Rating::Easy, 0);
    rate(&mut workspace, "One?", Rating::Good, 0);
    let today = workspace.reviews(&clock(0), None).unwrap();
    // Practice has every card, whether or not one is due.
    assert!(workspace.flashcards().unwrap().len() >= today.due.len());
    assert_eq!((today.due.len(), today.reviewed, today.streak), (0, 3, 1));

    assert!(due(&workspace, 1).contains(&"Two?".to_owned()));
    assert!(!due(&workspace, 1).contains(&"Three?".to_owned()));
    assert_eq!(workspace.reviews(&clock(1), None).unwrap().streak, 1);
    rate(&mut workspace, "Two?", Rating::Good, 1);
    let next = workspace.reviews(&clock(1), None).unwrap();
    assert_eq!((next.reviewed, next.streak), (1, 2));
    assert_eq!(workspace.reviews(&clock(3), None).unwrap().streak, 0);

    let later = workspace.reviews(&clock(3), None).unwrap();
    assert_eq!(later.history.len(), 84);
    assert_eq!(later.history[79..], [0, 3, 1, 0, 0]);
    let noon = 1_797_681_600_000 + 84 * DAY;
    let spring = Clock::new(noon, "2027-03-13", noon + DAY / 2).unwrap();
    let first_out = workspace.reviews(&spring, None).unwrap().history;
    assert_eq!((first_out[0], first_out[1]), (1, 0), "older days drop out");
    let known: Vec<_> = later.known.iter().map(NotePath::as_str).collect();
    assert_eq!(known, ["A.md", "C.md"], "each note once, and no tests");
}

#[test]
fn schedules_survive_restart_rebuild_and_restore() {
    let computer = Computer::new();
    computer.write("A.md", &(card("One?") + &card("Two?") + &card("Three?")));
    let mut workspace = computer.open();
    rate(&mut workspace, "One?", Rating::Good, 0);
    rate(&mut workspace, "Two?", Rating::Easy, 0);
    let seen = |workspace: &Workspace| {
        [0, 2, 8].map(|days| workspace.reviews(&clock(days), None).unwrap())
    };
    let expected = seen(&workspace);
    assert_eq!(expected[0].due.len(), 1);
    assert_eq!(expected[2].due.len(), 3);
    workspace.snapshot_if_due().unwrap().unwrap();
    drop(workspace);

    let workspace = computer.open();
    assert_eq!(seen(&workspace), expected, "after a restart");
    drop(workspace);

    fs::remove_dir_all(computer.root.join("cache")).unwrap();
    let workspace = computer.open();
    assert_eq!(seen(&workspace), expected, "after a rebuild");
    drop(workspace);

    // Another computer, or a reinstalled one.
    fs::remove_dir_all(computer.root.join("data")).unwrap();
    let Opened::HistoryFound(found) = computer.try_open(&computer.notes(), &History::Ask).unwrap()
    else {
        panic!("didn't offer the snapshot");
    };
    let restore = History::Restore(found[0].snapshot.name.clone());
    let workspace = ready(computer.try_open(&computer.notes(), &restore).unwrap());
    assert_eq!(seen(&workspace), expected, "after a restore");
}

#[test]
fn a_copied_card_starts_over_and_a_deleted_one_rests() {
    let computer = Computer::new();
    computer.write("A.md", &card("One?"));
    let mut workspace = computer.open();
    rate(&mut workspace, "One?", Rating::Easy, 0);
    assert!(due(&workspace, 0).is_empty());

    computer.write("B.md", &computer.text("A.md"));
    workspace.refresh().unwrap();
    let copies = workspace.reviews(&clock(0), None).unwrap().due;
    assert_eq!(copies.len(), 1);
    assert_eq!((copies[0].note.as_str(), &copies[0].id), ("B.md", &None));
    rate(&mut workspace, "One?", Rating::Easy, 0);
    assert_ne!(computer.text("A.md"), computer.text("B.md"));

    let gone = workspace.trash(&Deleted::Note(note("A.md"))).unwrap();
    assert_eq!(due(&workspace, 8), ["One?"]);
    workspace.restore(&gone.id).unwrap();
    assert_eq!(due(&workspace, 8), ["One?", "One?"]);
}

#[test]
fn a_card_that_changed_is_not_rated() {
    let computer = Computer::new();
    computer.write("A.md", &card("One?"));
    let mut workspace = computer.open();
    let old = workspace.reviews(&clock(0), None).unwrap().due.remove(0);
    computer.write("A.md", &card("Something else?"));
    workspace.refresh().unwrap();
    let result = workspace.review(&old.note, &old.key, Rating::Good, &clock(0));
    assert!(matches!(result, Err(Error::NotFound(_))));
    assert_eq!(workspace.store().review_count().unwrap(), 0);
    assert_eq!(computer.text("A.md"), card("Something else?"));
}

#[test]
fn test_results_are_kept() {
    let question =
        |text: &str| format!("```quasar-question\nq: {text}\noptions: [a, b]\nanswer: 0\n```\n\n");
    let computer = Computer::new();
    let head = "---\ntype: practice-test\n---\n\n";
    computer.write(
        "Test.md",
        &format!(
            "{head}{}{}{}",
            question("Same?"),
            question("Same?"),
            question("Other?")
        ),
    );
    let mut workspace = computer.open();
    let answer = |text: &str, picked: u32| TestAnswer {
        question: text.to_owned(),
        id: None,
        picked,
        correct: picked == 0,
    };
    let answers = [answer("Same?", 0), answer("Same?", 1), answer("Other?", 0)];
    let path = note("Test.md");
    assert_eq!(
        workspace.finish_test(&path, &answers, &clock(0)).unwrap(),
        None
    );
    let ids: Vec<_> = workspace
        .index()
        .cards()
        .unwrap()
        .into_iter()
        .filter_map(|card| card.id)
        .collect();
    assert_eq!(ids.len(), 3, "every question can be told apart now");
    let text = computer.text("Test.md");

    let again = [
        answer("Same?", 0),
        answer("Same?", 0),
        answer("Deleted?", 0),
    ];
    let last = workspace
        .finish_test(&path, &again, &clock(1))
        .unwrap()
        .unwrap();
    assert_eq!((last.correct, last.total), (2, 3));
    assert_eq!(computer.text("Test.md"), text, "IDs are written once");

    workspace.rename(&path, &note("Exam.md")).unwrap();
    let moved = workspace
        .store()
        .last_attempt(&note("Exam.md"))
        .unwrap()
        .unwrap();
    assert_eq!((moved.correct, moved.total), (3, 3));
    assert!(
        workspace.finish_test(&path, &again, &clock(1)).is_err(),
        "no such note"
    );
}

#[test]
fn new_cards_come_in_a_few_at_a_time() {
    let computer = Computer::new();
    computer.write(
        "A.md",
        &(1..=5).map(|n| card(&format!("{n}?"))).collect::<String>(),
    );
    let mut workspace = computer.open();
    let seen = |workspace: &Workspace, days, limit| {
        let reviews = workspace.reviews(&clock(days), Some(limit)).unwrap();
        let due: Vec<_> = reviews.due.into_iter().map(|card| card.question).collect();
        (due.join(" "), reviews.waiting)
    };
    assert_eq!(seen(&workspace, 0, 2), ("1? 2?".to_owned(), 3));
    rate(&mut workspace, "1?", Rating::Again, 0);
    assert_eq!(
        seen(&workspace, 0, 2),
        ("2? 1?".to_owned(), 3),
        "a missed card takes one place, not two"
    );
    rate(&mut workspace, "1?", Rating::Hard, 0);
    rate(&mut workspace, "2?", Rating::Hard, 0);
    assert_eq!(seen(&workspace, 0, 2), (String::new(), 3));
    assert_eq!(
        seen(&workspace, 0, 3),
        ("3?".to_owned(), 2),
        "raised the limit"
    );
    assert_eq!(seen(&workspace, 0, 1), (String::new(), 3), "lowered it");
    assert_eq!(
        seen(&workspace, 1, 2),
        ("1? 2? 3? 4?".to_owned(), 1),
        "old cards don't count"
    );
    rate(&mut workspace, "1?", Rating::Good, 1);
    assert_eq!(seen(&workspace, 1, 2), ("2? 3? 4?".to_owned(), 1));
}

#[test]
fn a_new_practice_test_is_ready_to_fill_in() {
    let computer = Computer::new();
    let mut workspace = computer.open();
    let path = workspace.create_test("Exams", "Week 1: limits?").unwrap();
    let info = workspace.index().note(&path).unwrap().unwrap();
    assert!(info.is_test);
    assert_eq!(info.title, "Week 1: limits?");
    let cards = workspace.index().cards().unwrap();
    assert_eq!(cards.len(), 1);
    assert!(cards[0].id.is_some() && !cards[0].ready);
    let plain = workspace.create_test("", "Untitled").unwrap();
    assert!(
        computer
            .text(plain.as_str())
            .starts_with("---\ntype: practice-test\n---\n\n```quasar-question\nid: c")
    );
}
