//! The Library's files, details and trash, on a real disk.

// Clippy's exception for tests doesn't reach helper functions in this folder.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::fs;
use std::path::PathBuf;

use quasar_core::library::{Details, Kind, LibraryItem, SoundFormat, Tint, stage, stage_bytes};
use quasar_core::markdown::LinkStyle;
use quasar_core::vault::NotePath;
use quasar_core::{Added, Deleted, Error, History, Opened, Workspace};
use tempfile::TempDir;

const PDF: &[u8] = b"%PDF-1.7 a small reader";

struct Setup {
    folder: TempDir,
}

impl Setup {
    fn new() -> Self {
        let folder = tempfile::tempdir().unwrap();
        fs::create_dir(folder.path().join("vault")).unwrap();
        Self { folder }
    }
    fn vault(&self, path: &str) -> PathBuf {
        self.folder.path().join("vault").join(path)
    }
    fn open(&self) -> Workspace {
        self.open_as("data", &History::Ask)
    }
    fn open_as(&self, data: &str, history: &History) -> Workspace {
        let at = self.folder.path();
        match Workspace::open(
            &at.join("vault"),
            &at.join(data),
            &at.join("cache"),
            history,
        ) {
            Ok(Opened::Ready(workspace)) => *workspace,
            other => panic!("not ready: {other:?}"),
        }
    }
    /// A file somewhere else on the computer.
    fn outside(&self, name: &str, bytes: &[u8]) -> PathBuf {
        let file = self.folder.path().join(name);
        fs::write(&file, bytes).unwrap();
        file
    }
    fn add(&self, workspace: &mut Workspace, name: &str, bytes: &[u8]) -> LibraryItem {
        let staged = stage(workspace.vault().root(), &self.outside(name, bytes)).unwrap();
        match workspace
            .add_file(staged, Some("Calculus".to_owned()))
            .unwrap()
        {
            Added::New(item) => item,
            Added::Known(_) => panic!("already there"),
        }
    }
}

fn details(kind: Kind, title: &str) -> Details {
    Details {
        kind,
        title: title.to_owned(),
        by: String::new(),
        topic: None,
        note: String::new(),
        url: None,
        seconds: None,
        peaks: None,
        tint: Tint::None,
        pinned: false,
    }
}

#[test]
fn files_are_copied_and_named_after_what_they_are() {
    let setup = Setup::new();
    let mut workspace = setup.open();
    let item = setup.add(&mut workspace, "course-reader_5.PNG", PDF);
    assert_eq!(item.file.as_deref(), Some("Library/course-reader_5.pdf"));
    assert_eq!(item.details.kind, Kind::Pdf);
    assert_eq!(item.details.title, "course reader 5");
    assert_eq!(item.details.by, "course-reader_5.PNG");
    assert_eq!(item.details.topic.as_deref(), Some("Calculus"));
    assert_eq!(
        fs::read(setup.vault("Library/course-reader_5.pdf")).unwrap(),
        PDF
    );
    assert_eq!(
        fs::read(workspace.library_file(&item.id).unwrap()).unwrap(),
        PDF
    );
    // The original stays.
    assert!(setup.folder.path().join("course-reader_5.PNG").exists());

    let other = setup.add(&mut workspace, "course-reader_5.pdf", b"%PDF-1.7 another");
    assert_eq!(other.file.as_deref(), Some("Library/course-reader_5 2.pdf"));
    let same = stage(workspace.vault().root(), &setup.outside("copy.pdf", PDF)).unwrap();
    assert!(matches!(workspace.add_file(same, None).unwrap(), Added::Known(i) if i.id == item.id));
    assert_eq!(workspace.library().unwrap().len(), 2);
    let left = fs::read_dir(setup.vault(".quasar/tmp")).unwrap().count();
    assert_eq!(left, 0, "unfinished copies stay behind");
}

#[test]
fn refuses_files_it_cannot_show() {
    let setup = Setup::new();
    let workspace = setup.open();
    let page = setup.outside("picture.png", b"<!doctype html><script>alert(1)</script>");
    let refused = stage(workspace.vault().root(), &page).unwrap_err();
    assert_eq!(refused.code(), "unsupported_file");
    let folder = stage(workspace.vault().root(), setup.folder.path());
    assert!(folder.is_err());
    assert!(!setup.vault("Library").exists());
}

#[test]
fn details_survive_a_restart_and_a_damaged_index() {
    let setup = Setup::new();
    let mut workspace = setup.open();
    let mut wanted = details(Kind::Video, "The essence of calculus");
    wanted.url = Some("https://www.youtube.com/watch?v=WUvTyaaNkzM".to_owned());
    wanted.peaks = Some(vec![0.5, f32::NAN, 7.0]);
    let id = workspace.add_to_library(wanted.clone()).unwrap().id;
    wanted.tint = Tint::Rose;
    wanted.pinned = true;
    wanted.topic = Some("  ".to_owned());
    workspace.update_library_item(&id, wanted).unwrap();
    drop(workspace);
    fs::remove_dir_all(setup.folder.path().join("cache")).unwrap();

    let items = setup.open().library().unwrap();
    let [item] = items.as_slice() else {
        panic!("{items:?}")
    };
    assert_eq!((item.details.tint, item.details.pinned), (Tint::Rose, true));
    assert_eq!(item.details.topic, None);
    assert_eq!(item.details.peaks, Some(vec![0.5, 0.0, 1.0]));
}

#[test]
fn a_file_keeps_its_kind_and_gets_no_link() {
    let setup = Setup::new();
    let mut workspace = setup.open();
    let item = setup.add(&mut workspace, "a.pdf", PDF);
    let mut changed = details(Kind::Image, "New title");
    changed.url = Some("https://example.com".to_owned());
    workspace.update_library_item(&item.id, changed).unwrap();
    let now = workspace.library().unwrap().remove(0);
    assert_eq!(now.details.title, "New title");
    assert_eq!((now.details.kind, now.details.url), (Kind::Pdf, None));
}

#[test]
fn the_trash_takes_an_item_with_its_file_and_gives_both_back() {
    let setup = Setup::new();
    let mut workspace = setup.open();
    let file = setup.add(&mut workspace, "a.pdf", PDF);
    let book = workspace
        .add_to_library(details(Kind::Book, "Calculus"))
        .unwrap();
    fs::write(setup.vault("note.md"), "x").unwrap();
    workspace.refresh().unwrap();
    workspace
        .trash(&Deleted::Note(NotePath::new("note.md").unwrap()))
        .unwrap();

    let gone = workspace.remove_from_library(&file.id).unwrap();
    let gone_book = workspace.remove_from_library(&book.id).unwrap();
    assert!(!setup.vault("Library/a.pdf").exists());
    assert!(workspace.library().unwrap().is_empty());
    let trashed = workspace.trashed().unwrap();
    assert_eq!(trashed.len(), 3);
    assert_eq!(trashed.iter().filter(|(_, item)| item.is_some()).count(), 2);

    // Its name was taken in the meantime.
    fs::write(setup.vault("Library/a.pdf"), b"%PDF-1.7 other").unwrap();
    workspace.restore(&gone).unwrap();
    workspace.restore(&gone_book).unwrap();
    let items = workspace.library().unwrap();
    let back = items.iter().find(|item| item.id == file.id).unwrap();
    assert_eq!(back.file.as_deref(), Some("Library/a 2.pdf"));
    assert!(!back.missing);
    assert!(items.iter().any(|item| item.id == book.id));

    workspace.remove_from_library(&file.id).unwrap();
    workspace.empty_trash().unwrap();
    assert!(workspace.trashed().unwrap().is_empty());
    assert!(matches!(workspace.restore(&gone), Err(Error::NotFound(_))));
}

#[test]
fn follows_files_that_change_outside_quasar() {
    let setup = Setup::new();
    let mut workspace = setup.open();
    let item = setup.add(&mut workspace, "a.pdf", PDF);
    fs::create_dir(setup.vault("Library/Old")).unwrap();
    fs::rename(
        setup.vault("Library/a.pdf"),
        setup.vault("Library/Old/b.pdf"),
    )
    .unwrap();
    fs::write(setup.vault("Library/talk.mp3"), b"ID3\x04 sound").unwrap();
    fs::write(setup.vault("Library/readme.txt"), b"hello").unwrap();

    let items = workspace.library().unwrap();
    assert_eq!(items.len(), 2);
    let moved = items.iter().find(|i| i.id == item.id).unwrap();
    assert_eq!(moved.file.as_deref(), Some("Library/Old/b.pdf"));
    assert!(items.iter().any(|i| i.details.title == "talk"));
    assert_eq!(workspace.library().unwrap().len(), 2, "added twice");

    fs::remove_file(setup.vault("Library/Old/b.pdf")).unwrap();
    let items = workspace.library().unwrap();
    assert!(items.iter().find(|i| i.id == item.id).unwrap().missing);
    assert!(workspace.library_file(&item.id).is_err());
    // Removing an item whose file is gone works too.
    let gone = workspace.remove_from_library(&item.id).unwrap();
    workspace.restore(&gone).unwrap();
}

#[test]
fn the_library_folder_hides_while_it_only_holds_files() {
    let setup = Setup::new();
    let mut workspace = setup.open();
    let shown = |w: &Workspace| w.note_folders(&w.vault().list().unwrap());
    workspace.create_folder("", "Library").unwrap();
    assert_eq!(shown(&workspace), ["Library"]);
    let item = setup.add(&mut workspace, "a.pdf", PDF);
    assert!(shown(&workspace).is_empty());
    workspace.create("Library", "Reading list").unwrap();
    assert_eq!(shown(&workspace), ["Library"]);

    workspace.rename_folder("Library", "Shelf").unwrap();
    let after = workspace.library().unwrap();
    assert_eq!(after[0].id, item.id);
    assert_eq!(after[0].file.as_deref(), Some("Shelf/a.pdf"));
}

#[test]
fn a_recording_survives_a_crash() {
    let setup = Setup::new();
    let webm: &[u8] = b"\x1a\x45\xdf\xa3\x9fB\x82\x84webm and some sound";
    let mut workspace = setup.open();
    assert!(workspace.continue_recording(webm).is_err());

    workspace
        .start_recording("Recording, 14:30", SoundFormat::Webm)
        .unwrap();
    workspace.continue_recording(webm).unwrap();
    assert!(workspace.library().unwrap().is_empty(), "shown too early");
    workspace.continue_recording(b" and more").unwrap();
    let mut wanted = details(Kind::Image, "Recording, 14:30");
    wanted.seconds = Some(3.5);
    let item = workspace.finish_recording(wanted).unwrap();
    assert_eq!(item.details.kind, Kind::Recording);
    assert_eq!(item.file.as_deref(), Some("Library/Recording, 14 30.webm"));

    workspace
        .start_recording("Thrown away", SoundFormat::Webm)
        .unwrap();
    workspace.continue_recording(webm).unwrap();
    workspace.discard_recording().unwrap();
    workspace
        .start_recording("Silent", SoundFormat::Webm)
        .unwrap();
    assert!(
        workspace
            .finish_recording(details(Kind::Recording, ""))
            .is_err()
    );

    workspace
        .start_recording("Lost", SoundFormat::Webm)
        .unwrap();
    workspace.continue_recording(webm).unwrap();
    drop(workspace);
    let titles: Vec<String> = setup
        .open()
        .library()
        .unwrap()
        .into_iter()
        .map(|item| item.details.title)
        .collect();
    assert_eq!(titles.len(), 2, "{titles:?}");
    assert!(titles.contains(&"Lost".to_owned()));
}

#[cfg(unix)]
#[test]
fn never_reads_outside_the_vault() {
    let setup = Setup::new();
    let secret = setup.outside("secret.pdf", PDF);
    let mut workspace = setup.open();
    fs::create_dir(setup.vault("Library")).unwrap();
    std::os::unix::fs::symlink(&secret, setup.vault("Library/link.pdf")).unwrap();
    assert!(workspace.library().unwrap().is_empty());

    // Somebody else could have written the database that came with a vault.
    let item = setup.add(&mut workspace, "a.pdf", b"%PDF-1.7 mine");
    drop(workspace);
    let home = fs::read_dir(setup.folder.path().join("data/vaults")).unwrap();
    let home = home.flatten().next().unwrap().path();
    let db = rusqlite::Connection::open(home.join("user.db")).unwrap();
    for path in ["../secret.pdf", "Library/link.pdf", "/etc/passwd"] {
        db.execute("UPDATE library_items SET file_path = ?1", [path])
            .unwrap();
        let mut workspace = setup.open();
        assert!(workspace.library_file(&item.id).is_err(), "{path}");
        let shown = workspace.library().unwrap();
        // Found again by its contents.
        assert_eq!(shown[0].file.as_deref(), Some("Library/a.pdf"));
    }
    assert_eq!(fs::read(&secret).unwrap(), PDF);
}

#[test]
fn details_travel_in_the_vaults_backup() {
    let setup = Setup::new();
    let mut workspace = setup.open();
    let item = setup.add(&mut workspace, "a.pdf", PDF);
    let snapshot = workspace
        .snapshot()
        .unwrap()
        .expect("the Library is worth one");
    drop(workspace);
    let mut other = setup.open_as("other-computer", &History::Restore(snapshot.name));
    assert_eq!(other.library().unwrap()[0].id, item.id);
}

#[test]
fn covers_are_jpegs_of_known_items() {
    let setup = Setup::new();
    let mut workspace = setup.open();
    let id = workspace
        .add_to_library(details(Kind::Book, "A"))
        .unwrap()
        .id;
    assert_eq!(workspace.cover(&id).unwrap(), None);
    assert!(workspace.save_cover(&id, b"<svg>").is_err());
    workspace.save_cover(&id, b"\xff\xd8\xff picture").unwrap();
    assert_eq!(
        workspace.cover(&id).unwrap().unwrap(),
        b"\xff\xd8\xff picture"
    );
    assert!(workspace.cover("../../user").is_err());
    assert!(workspace.save_cover("../x", b"\xff\xd8\xff").is_err());
}

#[test]
fn links_lead_to_a_passage() {
    let setup = Setup::new();
    let mut workspace = setup.open();
    let item = setup.add(&mut workspace, "my reader.pdf", PDF);
    let mut follow = |from: &str, target: &str| {
        workspace
            .follow_library_link(&NotePath::new(from).unwrap(), target, LinkStyle::Markdown)
            .unwrap()
    };
    let place = follow(
        "a.md",
        "Library/my%20reader.pdf#page=113&quote=the%20area%20under",
    )
    .unwrap();
    assert_eq!(place.id, item.id);
    assert_eq!(place.page, Some(113));
    assert_eq!(place.quote.as_deref(), Some("the area under"));
    let plain = follow("Deep/er/a.md", "../../Library/my reader.pdf").unwrap();
    assert_eq!((plain.page, plain.quote), (None, None));
    assert!(follow("Deep/a.md", "Library/my reader.pdf#page=x").is_some());
    for other in [
        "",
        "#page=1",
        "a.pdf",
        "../Library/my reader.pdf",
        "https://x.org/Library/my%20reader.pdf",
    ] {
        assert_eq!(follow("a.md", other), None, "{other}");
    }
}

#[test]
fn items_know_which_notes_link_to_them() {
    let setup = Setup::new();
    let mut workspace = setup.open();
    let reader = setup.add(&mut workspace, "my reader.pdf", PDF);
    let url = "https://www.youtube.com/watch?v=WUvTyaaNkzM&t=3";
    let video = workspace
        .add_to_library(Details {
            url: Some(url.to_owned()),
            ..details(Kind::Video, "Essence")
        })
        .unwrap();
    let book = workspace
        .add_to_library(details(Kind::Book, "Calculus"))
        .unwrap();
    for (path, text) in [
        (
            "Deep/Limits.md",
            "First.\n\nSee [the area](../Library/my%20reader.pdf#page=3&quote=a%20b) here. [Again](../Library/my%20reader.pdf)",
        ),
        (
            "Sums.md",
            "![](<Library/my reader.pdf>)\n\n- Watch [it](URL)",
        ),
        (
            "Other.md",
            "[x](my%20reader.pdf) [y](Library/reader.pdf) [z](https://youtu.be/x) `[c](URL)`",
        ),
    ] {
        let file = setup.vault(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text.replace("URL", url)).unwrap();
    }
    workspace.refresh().unwrap();
    let links = |workspace: &mut Workspace, id: &str| -> Vec<_> {
        let found = workspace.library_links(id).unwrap();
        found
            .into_iter()
            .map(|link| (link.title, link.excerpt, link.page))
            .collect()
    };
    let from = |title: &str, excerpt: &str, page| (title.to_owned(), excerpt.to_owned(), page);
    let expected = [
        from("Limits", "See the area here. Again", Some(3)),
        from("Limits", "See the area here. Again", None),
        from("Sums", "", None),
    ];
    assert_eq!(links(&mut workspace, &reader.id), expected);
    assert_eq!(
        links(&mut workspace, &video.id),
        [from("Sums", "Watch it", None)]
    );
    assert!(links(&mut workspace, &book.id).is_empty());

    // Moved by another program, it is still the same file to every link.
    fs::create_dir(setup.vault("Library/Old")).unwrap();
    fs::rename(
        setup.vault("Library/my reader.pdf"),
        setup.vault("Library/Old/my reader.pdf"),
    )
    .unwrap();
    workspace.library().unwrap();
    assert_eq!(links(&mut workspace, &reader.id), expected);
    let note = NotePath::new("Deep/Limits.md").unwrap();
    let place = workspace
        .follow_library_link(
            &note,
            "../Library/my%20reader.pdf#page=3",
            LinkStyle::Markdown,
        )
        .unwrap();
    assert_eq!(place.unwrap().id, reader.id);
}

#[test]
fn a_missing_file_can_be_replaced() {
    let setup = Setup::new();
    let mut workspace = setup.open();
    let item = setup.add(&mut workspace, "reader.pdf", PDF);
    let root = workspace.vault().root().to_owned();
    let newer = stage(&root, &setup.outside("again.pdf", b"%PDF-1.7 with notes")).unwrap();
    // Not while it has one.
    assert!(matches!(
        workspace.replace_missing_file(&item.id, newer),
        Err(Error::AlreadyExists(_))
    ));
    fs::remove_file(setup.vault("Library/reader.pdf")).unwrap();
    let picture = stage(
        &root,
        &setup.outside("a.png", b"\x89PNG\r\n\x1a\n rest of it"),
    )
    .unwrap();
    assert!(matches!(
        workspace.replace_missing_file(&item.id, picture),
        Err(Error::UnsupportedFile(_))
    ));
    let newer = stage(&root, &setup.outside("again.pdf", b"%PDF-1.7 with notes")).unwrap();
    let found = workspace.replace_missing_file(&item.id, newer).unwrap();
    assert_eq!(found.file.as_deref(), Some("Library/reader.pdf"));
    assert_eq!(found.details, item.details);
    let all = workspace.library().unwrap();
    assert_eq!((all.len(), all[0].missing), (1, false));
    assert_eq!(
        fs::read(setup.vault("Library/reader.pdf")).unwrap(),
        b"%PDF-1.7 with notes"
    );
}

#[test]
fn a_highlight_takes_its_color_from_the_links_to_it() {
    let setup = Setup::new();
    let mut workspace = setup.open();
    let reader = setup.add(&mut workspace, "reader.pdf", PDF);
    let path = reader.file.clone().unwrap();
    let write = |name: &str, text: &str| fs::write(setup.vault(name), text).unwrap();
    let read = |name: &str| fs::read_to_string(setup.vault(name)).unwrap();
    let a = format!(
        "---\r\ntitle: A\r\n---\r\n*  One [p. 3]({path}#page=3&quote=a%20%28b%29 \"Reader\") and [other]({path}#page=3&quote=c)\r\n\r\n| [t](<{path}#page=3&amp;quote=a (b)&amp;color=ffffff&amp;x=1>) |\r\n"
    );
    let b = format!(
        "`[p. 3]({path}#page=3&quote=a%20%28b%29)` [{path}]({path}#page=4&quote=a%20%28b%29)"
    );
    write("A.md", &a);
    write("B.md", &b);
    workspace.refresh().unwrap();
    let colors = |workspace: &mut Workspace| -> Vec<_> {
        let links = workspace.library_links(&reader.id).unwrap();
        links.into_iter().map(|link| link.color).collect()
    };
    assert_eq!(colors(&mut workspace)[..2], [None, None]);

    workspace
        .color_passage(&reader.id, 3, "a (b)", "#8FE08A")
        .unwrap();
    let after = a
        .replace("%29 \"", "%29&color=8fe08a \"")
        .replace("color=ffffff", "color=8fe08a");
    assert_eq!(read("A.md"), after);
    assert_eq!(read("B.md"), b);
    let green = Some("#8fe08a".to_owned());
    assert_eq!(colors(&mut workspace), [green.clone(), None, green, None]);

    for (page, quote, color) in [(3, "gone", "#8fe08a"), (3, "c", "red)")] {
        assert!(matches!(
            workspace.color_passage(&reader.id, page, quote, color),
            Err(Error::NotFound(_))
        ));
    }
    assert_eq!(read("A.md"), after);
}

const PNG: &[u8] = b"\x89PNG\r\n\x1a\n....";

fn note(path: &str) -> NotePath {
    NotePath::new(path).unwrap()
}

#[test]
fn a_picture_for_a_note_goes_to_the_attachments() {
    let setup = Setup::new();
    let mut workspace = setup.open();
    let from = workspace.create("Physics", "Light").unwrap();
    let mut attach = |name: &str, bytes: &[u8]| {
        let staged = stage_bytes(&setup.vault(""), name, bytes)?;
        workspace.attach(&from, staged)
    };
    let first = attach("Pasted image 20300102030406.png", PNG).unwrap();
    assert_eq!(first.target, "Pasted image 20300102030406.png");
    assert!(!first.in_library);
    // The same picture again needs no second file, and another one gets a number.
    assert_eq!(
        attach("Pasted image 20300102030406.png", PNG).unwrap(),
        first
    );
    let other = [PNG, b"!"].concat();
    let second = attach("../../Pasted image 20300102030406.png", &other).unwrap();
    assert_eq!(second.target, "Pasted image 20300102030406 2.png");
    for (name, bytes) in [
        ("page.png", b"<svg onload=alert(1)>".as_slice()),
        ("sound.png", b"OggS"),
        ("empty.png", b""),
    ] {
        let error = attach(name, bytes).unwrap_err();
        assert_eq!(error.code(), "unsupported_file", "{name}");
    }
    assert_eq!(
        workspace.pictures(),
        [
            "Attachments/Pasted image 20300102030406 2.png",
            "Attachments/Pasted image 20300102030406.png"
        ]
    );
    assert!(workspace.library().unwrap().is_empty());

    let find = |workspace: &mut Workspace, target: &str, style| {
        workspace.find_picture(&from, target, style).unwrap()
    };
    let shown = find(&mut workspace, &first.target, LinkStyle::Wiki).unwrap();
    assert_eq!(shown.path, "Attachments/Pasted image 20300102030406.png");
    let inline = "../Attachments/Pasted%20image%2020300102030406.png";
    let same = find(&mut workspace, inline, LinkStyle::Markdown).unwrap();
    assert_eq!(same, shown);
    fs::write(setup.vault(&shown.path), &other).unwrap();
    let changed = find(&mut workspace, inline, LinkStyle::Markdown).unwrap();
    assert_ne!(changed.version, shown.version);

    for folder in ["Attachments", "Atomic"] {
        let error = workspace.trash(&Deleted::Folder(folder.to_owned()));
        assert_eq!(error.unwrap_err().code(), "kept_folder");
        let error = workspace.rename_folder(folder, "Other").unwrap_err();
        assert_eq!(error.code(), "kept_folder");
    }
    let picture = Deleted::Picture(shown.path.clone());
    let gone = workspace.trash(&picture).unwrap();
    assert_eq!(find(&mut workspace, &first.target, LinkStyle::Wiki), None);
    workspace.restore(&gone.id).unwrap();
    assert!(find(&mut workspace, &first.target, LinkStyle::Wiki).is_some());
    for path in [
        "Physics/Light.md",
        "Attachments/../Physics/Light.png",
        "a.png",
    ] {
        assert!(workspace.trash(&Deleted::Picture(path.to_owned())).is_err());
    }
}

#[test]
fn a_picture_never_comes_from_outside_or_from_another_kind_of_file() {
    let setup = Setup::new();
    let mut workspace = setup.open();
    setup.outside("secret.png", PNG);
    fs::write(setup.vault("fake.png"), b"<html>").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(setup.outside("x.png", PNG), setup.vault("link.png")).unwrap();
    let mut find = |target: &str, style| workspace.find_picture(&note("a.md"), target, style);
    for style in [LinkStyle::Wiki, LinkStyle::Markdown] {
        for target in [
            "../secret.png",
            "/secret.png",
            "link.png",
            "https://x.org/a.png",
            "",
        ] {
            assert!(!matches!(find(target, style), Ok(Some(_))), "{target}");
        }
        assert_eq!(
            find("fake.png", style).unwrap_err().code(),
            "unsupported_file"
        );
    }
    assert!(workspace.picture_file("../secret.png").is_err());
}

#[test]
fn a_pdf_that_a_note_names_is_in_the_library() {
    let setup = Setup::new();
    let write = |path: &str, bytes: &[u8]| {
        fs::create_dir_all(setup.vault(path).parent().unwrap()).unwrap();
        fs::write(setup.vault(path), bytes).unwrap();
    };
    write("Attachments/BIO 101 COURSE GUIDE.pdf", PDF);
    write("Attachments/unused.pdf", b"%PDF-1.4 unused");
    write("Attachments/fake.pdf", b"<html>");
    write(
        "School/BIO 101/First week.md",
        b"Read ![[BIO 101 COURSE GUIDE.pdf]] and ![[fake.pdf]]",
    );
    let mut workspace = setup.open();
    let items = workspace.library().unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].details.title, "BIO 101 COURSE GUIDE");
    assert_eq!(items[0].details.topic.as_deref(), Some("BIO 101"));
    assert_eq!(workspace.library().unwrap(), items, "it is added once");

    let from = note("School/BIO 101/First week.md");
    let place = workspace
        .follow_library_link(&from, "BIO 101 COURSE GUIDE.pdf#page=3", LinkStyle::Wiki)
        .unwrap()
        .unwrap();
    assert_eq!(
        (place.id.as_str(), place.page),
        (items[0].id.as_str(), Some(3))
    );
    let links = workspace.library_links(&items[0].id).unwrap();
    assert_eq!(links.len(), 1);
    assert_eq!(links[0].title, "First week");

    // One that is dropped on a note goes to the Library's own folder.
    let staged = stage_bytes(&setup.vault(""), "Syllabus.pdf", b"%PDF-1.7 other").unwrap();
    let added = workspace.attach(&from, staged).unwrap();
    assert_eq!(
        (added.target.as_str(), added.in_library),
        ("Syllabus.pdf", true)
    );
    let items = workspace.library().unwrap();
    let new = items
        .iter()
        .find(|i| i.details.title == "Syllabus")
        .unwrap();
    assert_eq!(new.file.as_deref(), Some("Library/Syllabus.pdf"));
    assert_eq!(new.details.topic.as_deref(), Some("BIO 101"));
}

#[test]
fn moving_a_note_keeps_the_picture_it_showed() {
    let setup = Setup::new();
    for (path, bytes) in [
        ("A/a.png", PNG),
        ("B/a.png", PNG),
        ("A/Note.md", b"![[a.png|300]] ![](a.png) ![[A/a.png]]"),
    ] {
        fs::create_dir_all(setup.vault(path).parent().unwrap()).unwrap();
        fs::write(setup.vault(path), bytes).unwrap();
    }
    let mut workspace = setup.open();
    workspace.move_note(&note("A/Note.md"), "B").unwrap();
    let text = fs::read_to_string(setup.vault("B/Note.md")).unwrap();
    assert_eq!(text, "![[A/a.png|300]] ![](../A/a.png) ![[A/a.png]]");
    workspace.rename_folder("A", "C").unwrap();
    let text = fs::read_to_string(setup.vault("B/Note.md")).unwrap();
    assert_eq!(text, "![[C/a.png|300]] ![](../C/a.png) ![[C/a.png]]");
}
