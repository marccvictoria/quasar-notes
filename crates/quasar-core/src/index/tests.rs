use super::*;

fn setup(notes: &[(&str, &str)]) -> (tempfile::TempDir, Vault, Index) {
    let folder = tempfile::tempdir().unwrap();
    let vault = Vault::open(&folder.path().join(".").canonicalize().unwrap()).unwrap();
    for (path, text) in notes {
        let file = folder.path().join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
    }
    let mut index = Index::open(&folder.path().join(".quasar/index.db")).unwrap();
    index.refresh(&vault, |_, _| {}).unwrap();
    (folder, vault, index)
}

fn note(path: &str) -> NotePath {
    NotePath::new(path).unwrap()
}

fn found(index: &Index, text: &str) -> Vec<String> {
    let matches = index.search(text, 20).unwrap();
    matches
        .into_iter()
        .map(|found| found.path.to_string())
        .collect()
}

#[test]
fn search_finds_unfinished_words_and_ranks_titles_first() {
    let (_folder, _vault, index) = setup(&[
        ("Body.md", "A long text about many things, and one limit."),
        ("Limit.md", "Nothing here."),
        ("Café.md", "Accents and [[Limit|links]]."),
    ]);
    assert_eq!(found(&index, "lim"), ["Limit.md", "Body.md"]);
    assert_eq!(found(&index, "many LIMIT"), ["Body.md"]);
    assert_eq!(found(&index, "cafe"), ["Café.md"]);
    assert!(found(&index, "absent").is_empty());
    let matches = index.search("things", 20).unwrap();
    assert!(matches[0].excerpt.contains("many things"));
}

#[test]
fn nothing_typed_can_break_search() {
    let (_folder, _vault, index) = setup(&[("A.md", "AND title NEAR x* c++")]);
    for text in [
        "",
        " ",
        "\"",
        "*",
        "AND",
        "a OR",
        "NEAR(",
        "title:",
        "-a",
        "c++",
        "(",
        "^a",
        "a\0b",
        "'; DROP TABLE notes; --",
    ] {
        index.search(text, 20).unwrap();
    }
    assert_eq!(found(&index, "\"AND\" title"), ["A.md"]);
}

#[test]
fn links_follow_notes_as_they_come_and_go() {
    let (folder, vault, mut index) = setup(&[
        ("A.md", "first [[B]] and again [[B]]"),
        ("C/D.md", "from [[B]] here"),
    ]);
    assert!(index.backlinks(&note("B.md")).unwrap().is_empty());

    fs::write(folder.path().join("B.md"), "[[B]] links to itself").unwrap();
    let done = index.refresh_some(&vault, &[note("B.md")]).unwrap();
    assert_eq!(done.changed, [note("B.md")]);
    let links = index.backlinks(&note("B.md")).unwrap();
    assert_eq!(
        links
            .iter()
            .map(|link| link.path.as_str())
            .collect::<Vec<_>>(),
        ["A.md", "C/D.md"]
    );
    assert!(links[1].excerpt.contains("from"));
    assert_eq!(index.connections().unwrap().len(), 2);

    // A closer note with the same name takes over.
    fs::write(folder.path().join("C/B.md"), "").unwrap();
    index.refresh(&vault, |_, _| {}).unwrap();
    assert_eq!(index.backlinks(&note("B.md")).unwrap().len(), 1);
    assert_eq!(index.backlinks(&note("C/B.md")).unwrap().len(), 1);

    fs::remove_file(folder.path().join("C/B.md")).unwrap();
    assert_eq!(
        index.refresh(&vault, |_, _| {}).unwrap().removed,
        [note("C/B.md")]
    );
    assert_eq!(index.backlinks(&note("B.md")).unwrap().len(), 2);
}

#[test]
fn refresh_reports_only_real_changes() {
    let (folder, vault, mut index) = setup(&[("A.md", "a"), ("B.md", "b")]);
    assert!(index.refresh(&vault, |_, _| {}).unwrap().is_empty());
    // New date, same text.
    fs::write(folder.path().join("A.md"), "a").unwrap();
    assert!(index.refresh(&vault, |_, _| {}).unwrap().is_empty());
    fs::write(folder.path().join("A.md"), "a changed").unwrap();
    assert_eq!(
        index.refresh(&vault, |_, _| {}).unwrap().changed,
        [note("A.md")]
    );
    assert_eq!(found(&index, "changed"), ["A.md"]);

    // A file that becomes unreadable leaves the index instead of showing old text.
    fs::write(folder.path().join("A.md"), [0xff]).unwrap();
    let done = index.refresh(&vault, |_, _| {}).unwrap();
    assert_eq!((done.removed.len(), done.skipped.len()), (1, 1));
    assert!(found(&index, "changed").is_empty());
}

#[test]
fn a_damaged_or_old_index_is_rebuilt() {
    let (folder, vault, index) = setup(&[("A.md", "some words")]);
    let file = folder.path().join(".quasar/index.db");
    drop(index);

    fs::write(
        &file,
        "this is not a database, only text that is long enough",
    )
    .unwrap();
    let mut index = Index::open(&file).unwrap();
    index.refresh(&vault, |_, _| {}).unwrap();
    assert_eq!(found(&index, "words"), ["A.md"]);

    index
        .db
        .pragma_update(None, "user_version", VERSION + 1)
        .unwrap();
    drop(index);
    assert!(Index::open(&file).unwrap().notes().unwrap().is_empty());
}

#[test]
fn copied_cards_lose_their_id() {
    let card = "```quasar-card\nid: abc\nq: Q\na: A\n```\n";
    let (folder, vault, mut index) = setup(&[("Z original.md", card)]);
    std::thread::sleep(std::time::Duration::from_millis(20));
    fs::write(folder.path().join("A copy.md"), card).unwrap();
    index.refresh(&vault, |_, _| {}).unwrap();
    let cards = index.cards().unwrap();
    let ids: Vec<_> = cards
        .iter()
        .map(|card| (card.note.as_str(), card.id.as_deref()))
        .collect();
    assert_eq!(ids, [("A copy.md", None), ("Z original.md", Some("abc"))]);
}

#[test]
fn identical_cards_have_different_keys() {
    let card = "```quasar-card\nq: Q\na: A\n```\n\n";
    let (_folder, _vault, index) = setup(&[("A.md", &card.repeat(2))]);
    let cards = index.cards().unwrap();
    assert_eq!(cards.len(), 2);
    assert_ne!(cards[0].key, cards[1].key);
}
