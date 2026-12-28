//! Importing, exporting and going back to a backup, on a real disk.

// Clippy's exception for tests doesn't reach helper functions in this folder.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use quasar_core::import::{Found, LARGEST_ARCHIVE, LeftReason, Source, look};
use quasar_core::library::Kind;
use quasar_core::markdown::LinkStyle;
use quasar_core::review::Clock;
use quasar_core::store::Rating;
use quasar_core::vault::NotePath;
use quasar_core::{Clash, Error, History, Imported, Opened, Result, Workspace};
use tempfile::TempDir;
use zip::ZipWriter;
use zip::write::SimpleFileOptions;

const PDF: &[u8] = b"%PDF-1.7 a small reader";
const PNG: &[u8] = b"\x89PNG\r\n\x1a\n....";
static GO: AtomicBool = AtomicBool::new(false);
const DAY_MS: i64 = 86_400_000;

struct Setup {
    folder: TempDir,
}

impl Setup {
    fn new(notes: &[(&str, &str)]) -> Self {
        let folder = tempfile::tempdir().unwrap();
        let setup = Self { folder };
        fs::create_dir(setup.at("vault")).unwrap();
        for (path, text) in notes {
            setup.write(&format!("vault/{path}"), text.as_bytes());
        }
        setup
    }
    fn at(&self, path: &str) -> PathBuf {
        self.folder.path().join(path)
    }
    fn write(&self, path: &str, bytes: &[u8]) -> PathBuf {
        let file = self.at(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, bytes).unwrap();
        file
    }
    fn read(&self, path: &str) -> String {
        fs::read_to_string(self.at("vault").join(path)).unwrap()
    }
    fn zip(&self, name: &str, files: &[(&str, &[u8])]) -> PathBuf {
        let file = self.at(name);
        let mut zip = ZipWriter::new(File::create(&file).unwrap());
        for (path, bytes) in files {
            zip.start_file(*path, SimpleFileOptions::default()).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap();
        file
    }
    fn open(&self) -> Workspace {
        ready(open(&self.at("vault"), &self.at("data"), &History::Ask))
    }
    fn look(&self, source: &Source) -> Result<Found> {
        look(&self.at("vault").canonicalize().unwrap(), source, &GO)
    }
    fn look_at_folder(&self, name: &str) -> Found {
        self.look(&Source::Folder(self.at(name))).unwrap()
    }
    /// Everything in the vault that isn't Quasar's own.
    fn files(&self) -> BTreeMap<String, Vec<u8>> {
        files_in(&self.at("vault"))
    }
    fn unfinished(&self) -> usize {
        fs::read_dir(self.at("vault/.quasar/tmp")).map_or(0, Iterator::count)
    }
}

fn files_in(root: &Path) -> BTreeMap<String, Vec<u8>> {
    let mut found = BTreeMap::new();
    let mut waiting = vec![root.to_owned()];
    while let Some(folder) = waiting.pop() {
        for entry in fs::read_dir(folder).unwrap() {
            let path = entry.unwrap().path();
            if path.file_name().unwrap().to_str().unwrap().starts_with('.') {
                continue;
            }
            if path.is_dir() {
                waiting.push(path);
            } else {
                let name = path.strip_prefix(root).unwrap().to_str().unwrap();
                found.insert(
                    name.replace(std::path::MAIN_SEPARATOR, "/"),
                    fs::read(&path).unwrap(),
                );
            }
        }
    }
    found
}

fn open(vault: &Path, data: &Path, history: &History) -> Opened {
    Workspace::open(vault, data, &data.join("cache"), history).unwrap()
}

fn ready(opened: Opened) -> Workspace {
    match opened {
        Opened::Ready(workspace) => *workspace,
        other => panic!("not ready: {other:?}"),
    }
}

fn note(path: &str) -> NotePath {
    NotePath::new(path).unwrap()
}

fn bring_in(
    workspace: &mut Workspace,
    found: &Found,
    folder: Option<&str>,
    clash: Clash,
) -> Imported {
    let root = workspace.vault().root().to_owned();
    let staged = found.stage(&root, &GO, |_, _| {}).unwrap();
    workspace.import(staged, folder, clash, true).unwrap()
}

fn leads(workspace: &Workspace, from: &str, target: &str) -> Option<String> {
    workspace
        .follow_link(&note(from), target, LinkStyle::Wiki)
        .map(ToString::to_string)
}

#[test]
fn imports_a_folder_and_says_what_stays_behind() {
    let setup = Setup::new(&[("Inbox/Old.md", "old")]);
    setup.write("Semester 1/Sums.md", b"```quasar-card\nq: a\na: b\n```\n");
    setup.write(
        "Semester 1/Week 2/Plot.md",
        b"```quasar-html\n<p>hi\n```\n![[a.png]]",
    );
    setup.write("Semester 1/Week 2/a.png", PNG);
    setup.write("Semester 1/reader.pdf", PDF);
    setup.write("Semester 1/essay.docx", b"PK");
    setup.write("Semester 1/fake.pdf", b"<script>");
    setup.write("Semester 1/latin.md", b"caf\xe9");
    setup.write("Semester 1/.obsidian/app.json", b"{}");
    #[cfg(unix)]
    std::os::unix::fs::symlink("/etc/passwd", setup.at("Semester 1/passwd.md")).unwrap();
    let mut workspace = setup.open();

    let found = setup.look_at_folder("Semester 1");
    assert_eq!(
        (found.name(), found.notes(), found.folders()),
        ("Semester 1", 2, 1)
    );
    assert_eq!((found.cards(), found.with_blocks()), (1, 1));
    assert_eq!((found.files(Kind::Pdf), found.files(Kind::Image)), (1, 1));
    let left: Vec<_> = found
        .left()
        .iter()
        .map(|l| (l.name.as_str(), l.reason))
        .collect();
    assert_eq!(
        left,
        [
            ("essay.docx", LeftReason::Unsupported),
            ("fake.pdf", LeftReason::Disguised),
            ("latin.md", LeftReason::NotText),
            #[cfg(unix)]
            ("passwd.md", LeftReason::Link),
        ]
    );

    let before = files_in(&setup.at("Semester 1"));
    let done = bring_in(&mut workspace, &found, None, Clash::Both);
    assert_eq!(
        (done.folder.as_str(), done.notes, done.files),
        ("Semester 1", 2, 2)
    );
    assert_eq!(
        files_in(&setup.at("Semester 1")),
        before,
        "the originals stay"
    );
    assert_eq!(workspace.index().notes().unwrap().len(), 3);
    let library = workspace.library().unwrap();
    assert_eq!(library.len(), 1, "pictures stay out of the Library");
    assert_eq!(library[0].file.as_deref(), Some("Semester 1/reader.pdf"));
    drop(found);
    assert_eq!(setup.unfinished(), 0);

    workspace.undo_import().unwrap();
    assert_eq!(setup.files().len(), 1);
    assert!(workspace.library().unwrap().is_empty());
    assert!(matches!(workspace.undo_import(), Err(Error::NotFound(_))));
    // Everything waits in the trash.
    assert_eq!(workspace.trashed().unwrap().len(), 3);
}

#[test]
fn pictures_and_pdfs_of_an_obsidian_vault_come_along() {
    let other = [PNG, b"theirs"].concat();
    let setup = Setup::new(&[
        ("Mine.md", "![[shot.png]] and ![[only.png]]"),
        ("Zoo/Old.md", "![[deep.png]]"),
    ]);
    setup.write("vault/Attachments/shot.png", PNG);
    setup.write("vault/Zoo/pics/deep.png", PNG);
    setup.write("Obs/Attachments/shot.png", &other);
    setup.write("Obs/Attachments/same.png", PNG);
    setup.write("Obs/Attachments/deep.png", &other);
    setup.write("Obs/Attachments/CMSC 22 COURSE GUIDE.pdf", PDF);
    setup.write("Obs/CMSC 22/reader.pdf", b"%PDF-1.5 reader");
    let week = "![[shot.png|359]] ![[Attachments/same.png]] ![[deep.png]]\n\n![[CMSC 22 COURSE GUIDE.pdf]] ![](../Attachments/same.png)";
    setup.write("Obs/CMSC 22/Week.md", week.as_bytes());
    let mut workspace = setup.open();
    let before = setup.files();
    let found = setup.look_at_folder("Obs");
    assert!(
        workspace
            .import_clashes(&found, Some(""))
            .unwrap()
            .is_empty()
    );
    bring_in(&mut workspace, &found, None, Clash::Both);

    assert_eq!(
        setup.read("Obs/CMSC 22/Week.md"),
        "![[shot 2.png|359]] ![[Attachments/same.png]] ![[deep.png]]\n\n![[CMSC 22 COURSE GUIDE.pdf]] ![](../../Attachments/same.png)"
    );
    // The new picture is closer to the top, so the old link has to say which one it means.
    assert_eq!(setup.read("Zoo/Old.md"), "![[Zoo/pics/deep.png]]");
    assert_eq!(setup.read("Mine.md"), "![[shot.png]] and ![[only.png]]");
    let mut find = |target: &str| {
        workspace
            .find_picture(&note("Obs/CMSC 22/Week.md"), target, LinkStyle::Wiki)
            .unwrap()
            .map(|picture| picture.path)
    };
    assert_eq!(find("deep.png").as_deref(), Some("Attachments/deep.png"));
    assert_eq!(
        find("shot 2.png").as_deref(),
        Some("Attachments/shot 2.png")
    );

    let topics: BTreeMap<_, _> = workspace
        .library()
        .unwrap()
        .into_iter()
        .map(|item| (item.details.title, item.details.topic))
        .collect();
    let topic = Some("CMSC 22".to_owned());
    assert_eq!(topics["CMSC 22 COURSE GUIDE"], topic);
    assert_eq!(topics["reader"], topic);

    workspace.undo_import().unwrap();
    let mut after = setup.files();
    after.insert("Zoo/Old.md".to_owned(), b"![[deep.png]]".to_vec());
    assert_eq!(after, before);
    assert!(workspace.library().unwrap().is_empty());
}

#[test]
fn links_keep_their_meaning_on_both_sides() {
    let setup = Setup::new(&[
        ("Deep/Math/Limits.md", "mine"),
        ("Deep/Start.md", "see [[Limits]]"),
    ]);
    setup.write("New/Limits.md", b"theirs");
    setup.write(
        "New/x/Use.md",
        b"[[Limits]], [up](../Limits.md) and ![a](a.png)",
    );
    setup.write("New/x/a.png", PNG);
    setup.write("New/y/Limits.md", b"other");
    setup.write("New/y/Near.md", b"[[Limits]]");
    let mut workspace = setup.open();
    assert_eq!(
        leads(&workspace, "Deep/Start.md", "Limits").unwrap(),
        "Deep/Math/Limits.md"
    );

    let found = setup.look_at_folder("New");
    bring_in(&mut workspace, &found, Some("Deep/Math"), Clash::Both);

    // The vault's own note keeps its name, and the link to it still means it.
    assert_eq!(setup.read("Deep/Math/Limits.md"), "mine");
    let target = setup.read("Deep/Start.md");
    let target = target.trim_start_matches("see [[").trim_end_matches("]]");
    assert_eq!(
        leads(&workspace, "Deep/Start.md", target).unwrap(),
        "Deep/Math/Limits.md"
    );
    // The imported link follows the note that had to take a number.
    assert_eq!(setup.read("Deep/Math/Limits 2.md"), "theirs");
    assert_eq!(
        setup.read("Deep/Math/x/Use.md"),
        "[[Limits 2]], [up](../Limits%202.md) and ![a](../../../Attachments/a.png)"
    );
    assert_eq!(setup.read("Deep/Math/y/Near.md"), "[[Limits]]");
    assert_eq!(
        leads(&workspace, "Deep/Math/y/Near.md", "Limits").unwrap(),
        "Deep/Math/y/Limits.md"
    );
}

#[test]
fn taken_names_are_kept_skipped_or_replaced() {
    for (clash, expected) in [
        (
            Clash::Both,
            vec![("A 2.md", "new"), ("A.md", "old"), ("Same.md", "same")],
        ),
        (Clash::Skip, vec![("A.md", "old"), ("Same.md", "same")]),
        (Clash::Replace, vec![("A.md", "new"), ("Same.md", "same")]),
    ] {
        let setup = Setup::new(&[("C/A.md", "old"), ("C/Same.md", "same")]);
        setup.write("new/A.md", b"new");
        setup.write("new/Same.md", b"same");
        setup.write("new/sub/B.md", b"b");
        let mut workspace = setup.open();
        let before = setup.files();
        let found = setup.look_at_folder("new");
        assert_eq!(
            workspace.import_clashes(&found, Some("C")).unwrap(),
            ["A.md"]
        );
        assert!(workspace.import_clashes(&found, None).unwrap().is_empty());

        let done = bring_in(&mut workspace, &found, Some("C"), clash);
        assert_eq!(done.notes, if clash == Clash::Skip { 1 } else { 2 });
        let mut all: BTreeMap<_, _> = expected
            .into_iter()
            .map(|(name, text)| (format!("C/{name}"), text.as_bytes().to_vec()))
            .collect();
        all.insert("C/sub/B.md".to_owned(), b"b".to_vec());
        assert_eq!(setup.files(), all, "{clash:?}");

        workspace.undo_import().unwrap();
        assert_eq!(setup.files(), before, "{clash:?}");
        assert!(!setup.at("vault/C/sub").exists());
    }
}

#[test]
fn a_zip_cannot_write_outside_or_hide_what_it_holds() {
    let setup = Setup::new(&[]);
    let mut workspace = setup.open();
    let file = setup.at("notes.zip");
    let mut zip = ZipWriter::new(File::create(&file).unwrap());
    let plain = SimpleFileOptions::default();
    for path in [
        "Notes/Good.md",
        "Notes/win\\dows.md",
        "Notes/../../evil.md",
        "/abs.md",
        "Notes/.hidden/secret.md",
        "__MACOSX/Notes/Good.md",
        "Notes/run.sh",
    ] {
        zip.start_file(path, plain).unwrap();
        zip.write_all(b"x").unwrap();
    }
    zip.start_file("Notes/fake.png", plain).unwrap();
    zip.write_all(b"<svg onload=alert(1)>").unwrap();
    zip.add_symlink("Notes/link.md", "/etc/passwd", plain)
        .unwrap();
    zip.finish().unwrap();

    let found = setup.look(&Source::Files(vec![file])).unwrap();
    assert!(!found.is_loose());
    let left: BTreeMap<_, _> = found
        .left()
        .iter()
        .map(|l| (l.name.clone(), l.reason))
        .collect();
    assert_eq!(left["Notes/../../evil.md"], LeftReason::BadName);
    assert_eq!(left["/abs.md"], LeftReason::BadName);
    assert_eq!(left["Notes/run.sh"], LeftReason::Unsupported);
    assert_eq!(left["Notes/link.md"], LeftReason::Link);
    assert_eq!(left["fake.png"], LeftReason::Disguised);
    assert_eq!(left.len(), 5);

    bring_in(&mut workspace, &found, None, Clash::Both);
    // The folder that held everything isn't there twice.
    assert_eq!(
        setup.files().keys().collect::<Vec<_>>(),
        ["notes/Good.md", "notes/win/dows.md"]
    );
    drop(found);
    assert_eq!(setup.unfinished(), 0);
    assert!(!setup.at("evil.md").exists() && !setup.at("vault/evil.md").exists());
}

#[test]
fn bad_zips_are_refused_without_a_trace() {
    let setup = Setup::new(&[]);
    setup.open();
    let refuse = |file: PathBuf| setup.look(&Source::Files(vec![file])).unwrap_err();

    let code = |error: &Error| error.code();
    assert_eq!(
        code(&refuse(setup.write("text.zip", b"not a zip"))),
        "bad_archive"
    );
    let empty = setup.zip("empty.zip", &[("readme.txt", b"hi")]);
    assert_eq!(code(&refuse(empty)), "nothing_to_import");
    let deep = format!("{}a.md", "d/".repeat(40));
    assert_eq!(
        code(&refuse(setup.zip("deep.zip", &[(&deep, b"x")]))),
        "too_many"
    );

    // Damaged in the middle: the checksum no longer fits.
    let good = setup.zip("cut.zip", &[("a.md", &[b'a'; 4000])]);
    let mut bytes = fs::read(&good).unwrap();
    bytes[40] ^= 0xff;
    assert_eq!(code(&refuse(setup.write("cut.zip", &bytes))), "bad_archive");

    // A zip that needs a password says so in a bit of every entry.
    let mut bytes = fs::read(setup.zip("locked.zip", &[("a.md", b"x")])).unwrap();
    let central = bytes.windows(4).position(|w| w == b"PK\x01\x02").unwrap();
    bytes[6] |= 1;
    bytes[central + 8] |= 1;
    assert_eq!(
        code(&refuse(setup.write("locked.zip", &bytes))),
        "locked_archive"
    );
    assert_eq!(setup.unfinished(), 0);
}

#[test]
fn a_zip_that_lies_about_its_size_is_stopped() {
    let setup = Setup::new(&[]);
    setup.open();
    let size = 20 * 1024 * 1024_usize;
    let file = setup.zip("bomb.zip", &[("a.md", &vec![b'a'; size])]);
    let mut bytes = fs::read(&file).unwrap();
    assert!(bytes.len() < 100_000);
    // Claims to be ten bytes long.
    let central = bytes.windows(4).position(|w| w == b"PK\x01\x02").unwrap();
    bytes[22..26].copy_from_slice(&10_u32.to_le_bytes());
    bytes[central + 24..central + 28].copy_from_slice(&10_u32.to_le_bytes());
    fs::write(&file, bytes).unwrap();
    let result = setup.look(&Source::Files(vec![file]));
    assert!(result.is_err(), "{result:?}");
    assert_eq!(setup.unfinished(), 0);

    // And one that is honest about being too large isn't unpacked at all.
    let many: Vec<_> = (0..9).map(|n| format!("{n}.pdf")).collect();
    let files: Vec<(&str, &[u8])> = many.iter().map(|n| (n.as_str(), PDF)).collect();
    let file = setup.zip("large.zip", &files);
    let mut bytes = fs::read(&file).unwrap();
    let claimed = u32::try_from(512 * 1024 * 1024).unwrap();
    assert!(9 * u64::from(claimed) > LARGEST_ARCHIVE);
    let entries: Vec<_> = bytes
        .windows(4)
        .enumerate()
        .filter_map(|(at, w)| (w == b"PK\x01\x02").then_some(at))
        .collect();
    for at in entries {
        bytes[at + 24..at + 28].copy_from_slice(&claimed.to_le_bytes());
    }
    fs::write(&file, bytes).unwrap();
    let error = setup.look(&Source::Files(vec![file])).unwrap_err();
    assert_eq!(error.code(), "archive_too_large");
}

#[test]
fn the_vault_is_not_imported_into_itself() {
    let setup = Setup::new(&[("C/a.md", "a")]);
    setup.open();
    for folder in ["vault", "vault/C", ""] {
        let error = setup.look(&Source::Folder(setup.at(folder))).unwrap_err();
        assert_eq!(error.code(), "own_vault", "{folder}");
    }
}

#[test]
fn stopping_leaves_the_vault_alone() {
    let setup = Setup::new(&[("a.md", "a")]);
    for n in 0..20 {
        setup.write(&format!("new/{n}.md"), b"x");
    }
    let workspace = setup.open();
    let before = setup.files();
    let found = setup.look_at_folder("new");
    let stop = AtomicBool::new(false);
    let error = found
        .stage(workspace.vault().root(), &stop, |done, _| {
            stop.store(done == 5, std::sync::atomic::Ordering::Relaxed);
        })
        .unwrap_err();
    assert!(matches!(error, Error::Stopped));
    assert_eq!((setup.files(), setup.unfinished()), (before, 0));
    // It can be tried again.
    let staged = found.stage(workspace.vault().root(), &GO, |_, _| {});
    assert!(staged.is_ok());

    setup.write("new/7.md", b"caf\xe9");
    let error = found
        .stage(workspace.vault().root(), &GO, |_, _| {})
        .unwrap_err();
    assert!(matches!(error, Error::Conflict(_)), "{error}");
}

#[test]
fn single_files_and_several_zips() {
    let setup = Setup::new(&[("Inbox/a.md", "a")]);
    let mut workspace = setup.open();
    let one = setup.write("picked/b.md", b"b");
    let found = setup.look(&Source::Files(vec![one.clone()])).unwrap();
    assert!(found.is_loose());
    bring_in(&mut workspace, &found, Some("Inbox"), Clash::Both);
    assert_eq!(setup.read("Inbox/b.md"), "b");

    let x = setup.zip("x.zip", &[("n.md", b"x")]);
    let y = setup.zip("y.zip", &[("n.md", b"y")]);
    let found = setup.look(&Source::Files(vec![one, x, y])).unwrap();
    assert!(!found.is_loose());
    bring_in(&mut workspace, &found, Some(""), Clash::Both);
    assert_eq!(
        (setup.read("x/n.md"), setup.read("y/n.md")),
        ("x".into(), "y".into())
    );
    assert_eq!(setup.read("b.md"), "b");
}

// ---- Export and restore

fn review(workspace: &mut Workspace, from: &str, day: i64) {
    let date = format!("2026-12-{:02}", 10 + day);
    // 10 December 2026, noon.
    let now = 1_796_904_000_000 + day * DAY_MS;
    let clock = Clock::new(now, &date, now + DAY_MS / 2).unwrap();
    let key = workspace
        .index()
        .cards()
        .unwrap()
        .into_iter()
        .find(|card| card.note == note(from))
        .unwrap()
        .key;
    workspace
        .review(&note(from), &key, Rating::Good, &clock)
        .unwrap();
}

fn export(setup: &Setup, workspace: &Workspace, files: bool, history: bool) -> PathBuf {
    let target = setup.at("copy.zip");
    let plan = workspace.plan_export(files, history).unwrap();
    let done = plan.write(&target, &GO, |_, _| {}).unwrap();
    assert_eq!(done.size, fs::metadata(&target).unwrap().len());
    assert!(done.skipped.is_empty(), "{:?}", done.skipped);
    target
}

fn unzip(file: &Path, to: &Path) {
    let mut archive = zip::ZipArchive::new(File::open(file).unwrap()).unwrap();
    for at in 0..archive.len() {
        let mut entry = archive.by_index(at).unwrap();
        let path = to.join(entry.enclosed_name().unwrap());
        if entry.is_dir() {
            fs::create_dir_all(path).unwrap();
            continue;
        }
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let mut bytes = Vec::new();
        entry.read_to_end(&mut bytes).unwrap();
        fs::write(path, bytes).unwrap();
    }
}

const CARD: &str = "```quasar-card\nid: c1\nq: What is a limit?\na: \"A value\"\n```\n";

#[test]
fn an_export_opens_as_a_vault_with_its_history() {
    let setup = Setup::new(&[("Calculus/Limits.md", CARD), ("Ünï.md", "\u{feff}\r\nodd")]);
    setup.write("vault/Library/reader.pdf", PDF);
    fs::create_dir(setup.at("vault/Empty")).unwrap();
    let mut workspace = setup.open();
    review(&mut workspace, "Calculus/Limits.md", 0);
    review(&mut workspace, "Calculus/Limits.md", 3);
    workspace.set_order("", vec!["Ünï.md".to_owned()]).unwrap();

    let size = workspace.export_size().unwrap();
    assert_eq!((size.notes, size.files, size.reviews), (2, 1, 2));
    let zip = export(&setup, &workspace, true, true);
    let copy = setup.at("copy");
    unzip(&zip, &copy);

    let mut files = files_in(&copy);
    let json = files.remove("review-history.json").unwrap();
    assert_eq!(files, setup.files());
    assert!(copy.join("Empty").is_dir());
    let json: serde_json::Value = serde_json::from_slice(&json).unwrap();
    assert_eq!(json["cards"][0]["question"], "What is a limit?");
    assert_eq!(json["cards"][0]["note"], "Calculus/Limits.md");
    assert_eq!(json["cards"][0]["reviews"][1]["day"], "2026-12-13");
    assert_eq!(json["cards"][0]["reviews"][1]["answer"], "good");
    assert_eq!(json["cards"][0]["reviews"][0]["at"], "2026-12-10T12:00:00Z");

    // On this computer and on another one, opening it offers the history.
    for data in ["data", "other"] {
        let Opened::HistoryFound(found) = open(&copy, &setup.at(data), &History::Ask) else {
            panic!("the history wasn't found");
        };
        assert_eq!(found[0].reviews, 2);
        let name = found[0].snapshot.name.clone();
        let opened = ready(open(&copy, &setup.at(data), &History::Restore(name)));
        assert_eq!(opened.reviews_done().unwrap(), 2);
        assert_eq!(opened.order().folders()[""], ["Ünï.md"]);
        drop(opened);
        fs::remove_file(copy.join(".quasar/vault.json")).unwrap();
    }
}

#[test]
fn an_export_holds_only_what_was_asked_for() {
    let setup = Setup::new(&[("a.md", CARD)]);
    setup.write("vault/Library/reader.pdf", PDF);
    let mut workspace = setup.open();
    review(&mut workspace, "a.md", 0);
    let secret = workspace.create("", "Secret").unwrap();
    workspace
        .trash(&quasar_core::Deleted::Note(secret))
        .unwrap();
    let zip = export(&setup, &workspace, false, false);
    let archive = zip::ZipArchive::new(File::open(zip).unwrap()).unwrap();
    let names: Vec<_> = archive
        .file_names()
        .map(|name| name.unwrap().into_owned())
        .collect();
    assert_eq!(
        names
            .iter()
            .filter(|name| !name.ends_with('/'))
            .collect::<Vec<_>>(),
        ["a.md"]
    );
}

#[test]
fn a_stopped_export_leaves_the_old_file() {
    let setup = Setup::new(&[("a.md", "a")]);
    let workspace = setup.open();
    let target = setup.write("out/copy.zip", b"older");
    let plan = workspace.plan_export(true, true).unwrap();
    let error = plan
        .write(&target, &AtomicBool::new(true), |_, _| {})
        .unwrap_err();
    assert!(matches!(error, Error::Stopped));
    assert_eq!(fs::read(&target).unwrap(), b"older");
    assert_eq!(fs::read_dir(setup.at("out")).unwrap().count(), 1);
}

#[test]
fn history_goes_back_and_forth_while_the_vault_is_open() {
    let setup = Setup::new(&[("a.md", CARD)]);
    let mut workspace = setup.open();
    review(&mut workspace, "a.md", 0);
    let first = workspace.snapshot().unwrap().unwrap().name;
    review(&mut workspace, "a.md", 3);
    review(&mut workspace, "a.md", 6);

    let today = workspace.restore_history(&first).unwrap();
    assert_ne!(today, first);
    assert_eq!(workspace.reviews_done().unwrap(), 1);
    // Reviewing goes on from there, and it is still there after a restart.
    drop(workspace);
    let mut workspace = setup.open();
    assert_eq!(workspace.reviews_done().unwrap(), 1);

    let back = workspace.restore_history(&today).unwrap();
    assert_eq!(workspace.reviews_done().unwrap(), 3);
    assert_ne!(back, today);
    let found = workspace.recoverable().unwrap();
    assert!(found.iter().any(|f| f.reviews == 3) && found.iter().any(|f| f.reviews == 1));

    for bad in ["../../vault.json", "2020-01-01T00-00-00Z.db"] {
        assert!(workspace.restore_history(bad).is_err());
    }
    let broken = setup.write("vault/.quasar/backups/2026-01-01T00-00-00Z.db", b"broken");
    assert!(
        workspace
            .restore_history("2026-01-01T00-00-00Z.db")
            .is_err()
    );
    fs::remove_file(broken).unwrap();
    assert_eq!(workspace.reviews_done().unwrap(), 3);
}
