use super::*;

fn vault() -> (tempfile::TempDir, Vault) {
    let folder = tempfile::tempdir().unwrap();
    let vault = Vault::open(folder.path()).unwrap();
    (folder, vault)
}

fn note(path: &str) -> NotePath {
    NotePath::new(path).unwrap()
}

#[test]
fn keeps_its_id_and_refuses_a_bad_one() {
    let (folder, vault) = vault();
    assert_eq!(Vault::open(folder.path()).unwrap().id(), vault.id());
    for bad in ["{}", "junk", r#"{"id":"../../../../../../../../../etc/x"}"#] {
        fs::write(folder.path().join(".quasar/vault.json"), bad).unwrap();
        assert!(
            matches!(Vault::open(folder.path()), Err(Error::Damaged(_))),
            "{bad}"
        );
    }
}

#[test]
fn saves_exactly_what_it_is_given() {
    let (folder, vault) = vault();
    for text in [
        "",
        "no newline",
        "a\r\nb\n",
        "\u{feff}mark",
        "日本 ✨\n\n\n",
    ] {
        let path = vault.create("Deep/er", "Note", "start").unwrap();
        let hash = vault.read(&path).unwrap().hash;
        let saved = vault.save(&path, text, &hash).unwrap();
        assert_eq!(
            fs::read(folder.path().join(path.as_str())).unwrap(),
            text.as_bytes()
        );
        assert_eq!(vault.read(&path).unwrap().hash, saved);
    }
    let left = fs::read_dir(folder.path().join(".quasar/tmp"))
        .unwrap()
        .count();
    assert_eq!(left, 0, "temporary files were left behind");
}

#[test]
fn never_overwrites_a_change_made_elsewhere() {
    let (folder, vault) = vault();
    let path = vault.create("", "Note", "first").unwrap();
    let base = vault.read(&path).unwrap().hash;
    let file = folder.path().join("Note.md");

    fs::write(&file, "from another program").unwrap();
    assert!(matches!(
        vault.save(&path, "mine", &base),
        Err(Error::Conflict(_))
    ));
    assert_eq!(fs::read_to_string(&file).unwrap(), "from another program");

    // Both made the same edit, so there is nothing to argue about.
    assert!(vault.save(&path, "from another program", &base).is_ok());

    fs::write(&file, [0xff, 0xfe]).unwrap();
    assert!(matches!(
        vault.save(&path, "mine", &base),
        Err(Error::Conflict(_))
    ));
    fs::remove_file(&file).unwrap();
    assert!(matches!(
        vault.save(&path, "mine", &base),
        Err(Error::Conflict(_))
    ));
    assert!(!file.exists());
}

#[test]
fn saving_the_same_text_leaves_the_file_alone() {
    let (_folder, vault) = vault();
    let path = vault.create("", "Note", "same").unwrap();
    let before = vault.entry(path.clone()).unwrap();
    let hash = vault.read(&path).unwrap().hash;
    vault.save(&path, "same", &hash).unwrap();
    assert_eq!(vault.entry(path).unwrap().modified_ns, before.modified_ns);
}

#[test]
fn new_notes_get_a_free_name() {
    let (_folder, vault) = vault();
    let names: Vec<_> = (0..3)
        .map(|_| vault.create("Inbox", "Untitled", "").unwrap())
        .collect();
    assert_eq!(
        names,
        [
            "Inbox/Untitled.md",
            "Inbox/Untitled 2.md",
            "Inbox/Untitled 3.md"
        ]
        .map(note)
    );
    assert!(matches!(
        vault.create("../out", "x", ""),
        Err(Error::InvalidPath(_))
    ));
}

#[test]
fn moving_never_replaces_a_note() {
    let (_folder, vault) = vault();
    let (a, b) = (
        vault.create("", "A", "a").unwrap(),
        vault.create("", "B", "b").unwrap(),
    );
    assert!(matches!(vault.rename(&a, &b), Err(Error::AlreadyExists(_))));
    assert_eq!(vault.read(&b).unwrap().text, "b");
    vault.rename(&a, &note("New/Folder/A.md")).unwrap();
    assert_eq!(vault.read(&note("New/Folder/A.md")).unwrap().text, "a");
    assert!(matches!(vault.read(&a), Err(Error::NotFound(_))));
    // Only the case changes.
    vault.rename(&b, &note("b.md")).unwrap();
    assert_eq!(vault.read(&note("b.md")).unwrap().text, "b");
}

#[test]
fn trash_gives_everything_back() {
    let (folder, vault) = vault();
    let path = vault.create("Deep/er", "Note", "first").unwrap();
    let first = vault.trash(&path).unwrap();
    assert!(matches!(vault.read(&path), Err(Error::NotFound(_))));
    assert!(vault.list().unwrap().notes.is_empty());

    vault.create("Deep/er", "Note", "second").unwrap();
    let second = vault.trash(&path).unwrap();
    let listed = vault.trashed().unwrap();
    assert_eq!(listed.len(), 2);
    assert!(
        listed
            .iter()
            .all(|trashed| trashed.path == path.as_str() && !trashed.is_folder)
    );

    fs::remove_dir_all(folder.path().join("Deep")).unwrap();
    assert_eq!(
        vault.restore(&first.id).unwrap(),
        Restored::Note(path.clone())
    );
    assert_eq!(
        vault.restore(&second.id).unwrap(),
        Restored::Note(note("Deep/er/Note 2.md"))
    );
    assert_eq!(vault.read(&path).unwrap().text, "first");
    assert!(vault.trashed().unwrap().is_empty());
    for id in [first.id.as_str(), "../trash", "", ".."] {
        assert!(matches!(vault.restore(id), Err(Error::NotFound(_))), "{id}");
    }
}

#[test]
fn large_and_binary_files_are_refused() {
    let (folder, vault) = vault();
    let size = usize::try_from(LARGEST_NOTE).unwrap() + 1;
    fs::write(folder.path().join("Big.md"), vec![b'a'; size]).unwrap();
    fs::write(folder.path().join("Binary.md"), [0xff, 0x00]).unwrap();
    assert!(matches!(
        vault.read(&note("Big.md")),
        Err(Error::TooLarge(_))
    ));
    assert!(matches!(
        vault.read(&note("Binary.md")),
        Err(Error::NotText(_))
    ));
}

#[cfg(unix)]
mod unix {
    use std::os::unix::fs::{PermissionsExt, symlink};

    use super::*;

    #[test]
    fn links_cannot_lead_out_of_the_vault() {
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("secret.md"), "secret").unwrap();
        let (folder, vault) = vault();
        symlink(outside.path(), folder.path().join("out")).unwrap();
        symlink(
            outside.path().join("secret.md"),
            folder.path().join("link.md"),
        )
        .unwrap();
        symlink(
            outside.path().join("not yet.md"),
            folder.path().join("dangling.md"),
        )
        .unwrap();

        for path in ["out/secret.md", "link.md", "dangling.md", "out/new/x.md"] {
            let path = note(path);
            assert!(
                matches!(vault.read(&path), Err(Error::OutsideVault(_))),
                "{path}"
            );
            assert!(matches!(
                vault.save(&path, "x", &ContentHash::of(b"secret")),
                Err(Error::OutsideVault(_))
            ));
            assert!(matches!(vault.trash(&path), Err(Error::OutsideVault(_))));
        }
        assert!(matches!(
            vault.create("out", "x", ""),
            Err(Error::OutsideVault(_))
        ));
        let inside = vault.create("", "a", "a").unwrap();
        assert!(matches!(
            vault.rename(&inside, &note("out/a.md")),
            Err(Error::OutsideVault(_))
        ));
        assert!(
            vault
                .list()
                .unwrap()
                .notes
                .iter()
                .all(|entry| entry.path == inside)
        );
        assert_eq!(fs::read_dir(outside.path()).unwrap().count(), 1);
    }

    #[test]
    fn quasars_own_folder_cannot_be_a_way_out() {
        let outside = tempfile::tempdir().unwrap();
        let folder = tempfile::tempdir().unwrap();
        symlink(outside.path(), folder.path().join(".quasar")).unwrap();
        assert!(matches!(
            Vault::open(folder.path()),
            Err(Error::OutsideVault(_))
        ));
        fs::remove_file(folder.path().join(".quasar")).unwrap();
        fs::create_dir(folder.path().join(".quasar")).unwrap();
        symlink(outside.path(), folder.path().join(".quasar/backups")).unwrap();
        assert!(matches!(
            Vault::open(folder.path()),
            Err(Error::OutsideVault(_))
        ));
        assert_eq!(fs::read_dir(outside.path()).unwrap().count(), 0);
    }

    #[test]
    fn a_linked_note_inside_the_vault_stays_a_link() {
        let (folder, vault) = vault();
        let real = vault.create("", "Real", "a").unwrap();
        symlink("Real.md", folder.path().join("Link.md")).unwrap();
        let link = note("Link.md");
        let hash = vault.read(&link).unwrap().hash;
        vault.save(&link, "b", &hash).unwrap();
        assert!(folder.path().join("Link.md").is_symlink());
        assert_eq!(vault.read(&real).unwrap().text, "b");
    }

    #[test]
    fn a_loop_of_folders_ends() {
        let (folder, vault) = vault();
        vault.create("a", "note", "").unwrap();
        symlink(folder.path(), folder.path().join("a/loop")).unwrap();
        assert_eq!(vault.list().unwrap().notes.len(), 1);
    }

    #[test]
    fn saving_keeps_permissions() {
        let (folder, vault) = vault();
        let path = vault.create("", "Note", "a").unwrap();
        let file = folder.path().join("Note.md");
        fs::set_permissions(&file, fs::Permissions::from_mode(0o640)).unwrap();
        let hash = vault.read(&path).unwrap().hash;
        vault.save(&path, "b", &hash).unwrap();
        assert_eq!(
            fs::metadata(&file).unwrap().permissions().mode() & 0o777,
            0o640
        );
    }

    #[test]
    fn a_failed_save_keeps_the_old_text() {
        let (folder, vault) = vault();
        let path = vault.create("Locked", "Note", "old").unwrap();
        let hash = vault.read(&path).unwrap().hash;
        let locked = folder.path().join("Locked");
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o555)).unwrap();
        let result = vault.save(&path, "new", &hash);
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(matches!(result, Err(Error::Io { .. })));
        assert_eq!(vault.read(&path).unwrap().text, "old");
    }
}

#[test]
fn clears_unfinished_files_from_an_old_crash() {
    let (folder, vault) = vault();
    vault.create("", "Note", "").unwrap();
    let tmp = folder.path().join(".quasar/tmp");
    for name in [".quasar-old", ".quasar-new"] {
        fs::write(tmp.join(name), "").unwrap();
    }
    let long_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(2 * 86_400);
    File::options()
        .write(true)
        .open(tmp.join(".quasar-old"))
        .unwrap()
        .set_modified(long_ago)
        .unwrap();
    Vault::open(folder.path()).unwrap();
    assert!(!tmp.join(".quasar-old").exists() && tmp.join(".quasar-new").exists());
}

#[test]
fn folders_go_to_the_trash_and_back_whole() {
    let (folder, vault) = vault();
    assert_eq!(vault.create_folder("", "A").unwrap(), "A");
    assert_eq!(vault.create_folder("A", "B").unwrap(), "A/B");
    assert_eq!(vault.create_folder("A", "B").unwrap(), "A/B 2");
    vault.create("A/B", "Note", "text").unwrap();
    fs::write(folder.path().join("A/B/picture.png"), "png").unwrap();
    let trashed = vault.trash_folder("A").unwrap();
    assert_eq!((trashed.is_folder, trashed.notes), (true, 1));
    assert!(!folder.path().join("A").exists());
    vault.create_folder("", "A").unwrap();
    assert_eq!(
        vault.restore(&trashed.id).unwrap(),
        Restored::Folder("A 2".into())
    );
    assert!(folder.path().join("A 2/B/picture.png").exists());

    let emptied = vault.trash_folder("A 2").unwrap();
    vault.empty_trash().unwrap();
    assert!(vault.trashed().unwrap().is_empty());
    assert!(matches!(
        vault.restore(&emptied.id),
        Err(Error::NotFound(_))
    ));
    vault.empty_trash().unwrap();
}

#[test]
fn folders_are_never_merged_or_lost() {
    let (folder, vault) = vault();
    for name in ["A", "Empty"] {
        vault.create_folder("", name).unwrap();
    }
    vault.create_folder("A", "Inner").unwrap();
    assert!(matches!(
        vault.rename_folder("A", "Empty"),
        Err(Error::AlreadyExists(_))
    ));
    for (from, to) in [
        ("A", "A/Inner/A"),
        ("A", "../A"),
        ("", "B"),
        (".quasar", "B"),
        ("A", ".hidden"),
    ] {
        assert!(vault.rename_folder(from, to).is_err(), "{from} to {to}");
    }
    for name in ["", "a/b", "..", ".x", "what?", "a#b", "CON"] {
        assert!(
            matches!(vault.create_folder("", name), Err(Error::InvalidName(_))),
            "{name}"
        );
    }
    assert!(matches!(
        vault.rename_folder("Gone", "B"),
        Err(Error::NotFound(_))
    ));
    vault.rename_folder("A", "a").unwrap();
    assert!(folder.path().join("a/Inner").is_dir());
}

#[test]
fn a_forged_trash_entry_cannot_move_other_files() {
    let (folder, vault) = vault();
    let id = "2026-12-19T14-30-00Z-aaaa";
    let home = folder.path().join(".quasar/trash").join(id);
    fs::create_dir_all(&home).unwrap();
    for path in ["../../vault.json", "/etc/passwd", "../../../x"] {
        fs::write(
            home.join(".item.json"),
            format!(r#"{{"path":"{path}","is_folder":true,"notes":0}}"#),
        )
        .unwrap();
        assert!(vault.trashed().unwrap().is_empty(), "{path}");
        assert!(matches!(vault.restore(id), Err(Error::NotFound(_))));
    }
}

/// Virus scanners and programs that sync folders open a note for a moment, often right after a save.
#[cfg(windows)]
#[test]
fn saves_while_another_program_reads_the_note() {
    use std::os::windows::fs::OpenOptionsExt;

    const LETS_OTHERS_READ: u32 = 1;
    let (_folder, vault) = vault();
    let path = NotePath::new("Note.md").unwrap();
    fs::write(vault.root().join("Note.md"), "old").unwrap();
    fs::write(vault.root().join("Other.md"), "other").unwrap();
    let base = vault.read(&path).unwrap().hash;
    let reader = fs::OpenOptions::new()
        .read(true)
        .share_mode(LETS_OTHERS_READ)
        .open(vault.root().join("Note.md"))
        .unwrap();
    let blocked = fs::rename(vault.root().join("Other.md"), vault.root().join("Note.md"));
    assert!(blocked.is_err(), "nothing is in the way");

    let done = std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(100));
        drop(reader);
    });
    vault.save(&path, "new", &base).unwrap();
    done.join().unwrap();
    assert_eq!(vault.read(&path).unwrap().text, "new");
}
