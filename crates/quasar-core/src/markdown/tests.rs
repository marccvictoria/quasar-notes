use super::*;

fn targets(text: &str) -> Vec<(String, String)> {
    read(text)
        .links
        .into_iter()
        .map(|link| (link.target, text[link.range].to_owned()))
        .collect()
}

#[test]
fn finds_wikilinks_and_where_they_are() {
    for (text, target, source) in [
        ("[[Riemann sums]]", "Riemann sums", "Riemann sums"),
        ("a [[ Spaced ]] b", "Spaced", "Spaced"),
        (
            "[[Calculus/Limits#Why|because]]",
            "Calculus/Limits",
            "Calculus/Limits",
        ),
        ("![[Embedded.md]]", "Embedded.md", "Embedded.md"),
        ("> - **[[Nested|*x*]]**", "Nested", "Nested"),
        ("# [[In a heading]]", "In a heading", "In a heading"),
        ("\u{feff}[[After a mark]]", "After a mark", "After a mark"),
        ("é [[日本]]", "日本", "日本"),
    ] {
        assert_eq!(
            targets(text),
            [(target.to_owned(), source.to_owned())],
            "{text}"
        );
    }
}

#[test]
fn finds_links_in_tables() {
    let text = "| a | b |\n|---|---|\n| [[One\\|label]] | [[Two]] |\n";
    assert_eq!(
        targets(text),
        [("One".into(), "One".into()), ("Two".into(), "Two".into())]
    );
}

#[test]
fn finds_markdown_links_to_files() {
    for (text, target, source) in [
        ("[a](Other%20note.md)", "Other note.md", "Other%20note.md"),
        (
            "[a](<Other note.md#x> \"title\")",
            "Other note.md",
            "Other note.md",
        ),
        ("[a](../up/b.md#part)", "../up/b.md", "../up/b.md"),
        ("[a [b] c](d(1).md 'x')", "d(1).md", "d(1).md"),
        ("[`](`](real.md)", "real.md", "real.md"),
        ("![alt](pic.png)", "pic.png", "pic.png"),
        ("[](empty%20label.md)", "empty label.md", "empty%20label.md"),
        (
            "[a][r]\n\n[r]: some/file.md \"t\"\n",
            "some/file.md",
            "some/file.md",
        ),
    ] {
        assert_eq!(
            targets(text),
            [(target.to_owned(), source.to_owned())],
            "{text}"
        );
    }
}

#[test]
fn ignores_what_is_not_a_link_to_a_file() {
    for text in [
        "[a](https://x.y/z.md)",
        "[a](mailto:a@b.c)",
        "[a](//host/x.md)",
        "[a](#here)",
        "[[#here]]",
        "`[[code]]`",
        "```\n[[code]]\n```",
        "$[[math]]$",
        "[[]]",
        "<https://x.y>",
        "\\[[no]]",
        "[[broken",
    ] {
        assert_eq!(targets(text), [], "{text}");
    }
}

#[test]
fn excerpts_are_the_surrounding_paragraph() {
    let links =
        read("Before.\n\nSee *this* [[A|one]] and\n[[B]].\n\n- item [[C]]\n- other\n").links;
    let excerpts: Vec<_> = links.iter().map(|link| link.excerpt.as_str()).collect();
    assert_eq!(
        excerpts,
        ["See this one and B.", "See this one and B.", "item C"]
    );
    let long = format!("[[A]] {}", "word ".repeat(200));
    let excerpt = &read(&long).links[0].excerpt;
    assert!(excerpt.len() <= LONGEST_EXCERPT + 3 && excerpt.ends_with("word…"));
}

#[test]
fn finds_tags() {
    let text = "---\ntags: [from/front, '#hash']\n---\n#one and (#two) #snake_case #a/b, #1 #2x x#no http://h/#no `#no` \\#no ##no #日本 #one\n\n# Heading #three\n";
    assert_eq!(
        read(text).tags,
        [
            "from/front",
            "hash",
            "one",
            "two",
            "snake_case",
            "a/b",
            "2x",
            "日本",
            "three"
        ]
    );
    assert_eq!(read("---\ntags: a, b c\n---\n").tags, ["a", "b", "c"]);
}

#[test]
fn reads_frontmatter() {
    let document = read(
        "---\r\ntitle: \"Why: part 2\"\r\ntype: practice-test\r\nstage: Permanent\r\n---\r\n\r\nText\r\n",
    );
    assert_eq!(document.title.as_deref(), Some("Why: part 2"));
    assert!(document.is_test);
    assert_eq!(document.stage.as_deref(), Some("Permanent"));
    assert_eq!(document.body, "Text\n");
    let broken = read("---\ntitle: [oops\n---\n\nStill here\n");
    assert_eq!((broken.title, broken.body.as_str()), (None, "Still here\n"));
}

#[test]
fn reads_cards_and_questions() {
    let text = "```quasar-card\nid: k7f3m2qa\nq: What is 1.0?\na: |\n  One.\n  Really.\n```\n\n```quasar-question\nid: t4\nq: Pick\noptions: [\"0\", \"1\"]\nanswer: 1\n```\n";
    let cards = read(text).cards;
    assert_eq!(
        (
            cards[0].id.as_deref(),
            cards[0].question.as_str(),
            cards[0].answer.as_str()
        ),
        (Some("k7f3m2qa"), "What is 1.0?", "One.\nReally.")
    );
    assert_eq!(
        (cards[1].kind, cards[1].answer.as_str(), cards[1].ready),
        (CardKind::Question, "1", true)
    );
}

#[test]
fn keeps_unfinished_cards_but_marks_them() {
    for block in [
        "q: only",
        "a: only",
        "q: 'broken",
        "",
        "q: x\na: ''",
        "q: [a, b]\na: c",
    ] {
        let cards = read(&format!("```quasar-card\n{block}\n```\n")).cards;
        assert_eq!((cards.len(), cards[0].ready), (1, false), "{block}");
    }
    for block in [
        "q: x\noptions: [a]\nanswer: 0",
        "q: x\noptions: [a, b]\nanswer: 2",
        "q: x\noptions: [a, b]\nanswer: -1",
        "q: x\noptions: a\nanswer: 0",
    ] {
        assert!(
            !read(&format!("```quasar-question\n{block}\n```\n")).cards[0].ready,
            "{block}"
        );
    }
    assert_eq!(read("```quasar-card\nq: never closed\na: x").cards.len(), 1);
}

#[test]
fn adding_an_id_changes_one_line() {
    for (text, expected) in [
        (
            "a\n\n```quasar-card\nq: x\na: y\n```\nb\n",
            "a\n\n```quasar-card\nid: new\nq: x\na: y\n```\nb\n",
        ),
        (
            "\u{feff}```quasar-card\r\nq: x\r\na: y\r\n```\r\n",
            "\u{feff}```quasar-card\r\nid: new\r\nq: x\r\na: y\r\n```\r\n",
        ),
        (
            "> ```quasar-card\n> q: x\n> a: y\n> ```\n",
            "> ```quasar-card\n> id: new\n> q: x\n> a: y\n> ```\n",
        ),
        (
            "- ```quasar-card\n  q: x\n  a: y\n  ```\n",
            "- ```quasar-card\n  id: new\n  q: x\n  a: y\n  ```\n",
        ),
        (
            "~~~quasar-card\nq: x\nid: old\na: y\n~~~",
            "~~~quasar-card\nq: x\nid: new\na: y\n~~~",
        ),
        (
            "```quasar-card\nid:\nq: x\na: y\n```",
            "```quasar-card\nid: new\nq: x\na: y\n```",
        ),
    ] {
        let card = &read(text).cards[0];
        assert_eq!(
            with_card_id(text, card, "new").as_deref(),
            Some(expected),
            "{text:?}"
        );
    }
}

#[test]
fn refuses_to_add_an_id_it_cannot_confirm() {
    for text in [
        "```quasar-card\n{q: x, a: y}\n```\n",
        "```quasar-card\nq: 'broken\n```\n",
        "```quasar-card\n- a\n- b\n```\n",
    ] {
        let card = &read(text).cards[0];
        assert_eq!(with_card_id(text, card, "new"), None, "{text}");
    }
}

#[test]
fn replacing_keeps_everything_else() {
    let text = "é[[A]] x [[B]]\r\n";
    let changes = read(text)
        .links
        .iter()
        .map(|link| (link.range.clone(), "Längere".to_owned()))
        .collect();
    assert_eq!(replace(text, changes), "é[[Längere]] x [[Längere]]\r\n");
    assert_eq!(
        replace("abc", vec![(0..2, "x".into()), (1..3, "y".into())]),
        "xc"
    );
}

#[test]
fn paths_survive_encoding() {
    for path in ["a b.md", "100% (done)?.md", "a#b.md", "日本.md"] {
        assert_eq!(
            targets(&format!("[x]({})", percent_encode(path)))[0].0,
            path
        );
    }
}

#[test]
fn never_panics_on_fragments() {
    // Every prefix of awkward text, since the user may be halfway through typing it.
    let text = "\u{feff}---\ntags: [a\n---\n[[A#b|c]] ![[é]] [x](<y z.md>) #tag/é\n> ```quasar-card\n> id: 1\n> q: é\n> ```\n| [[T\\|x]] |\n|--|\n[r]: <f g.md> 'é'\n$$x$$ [^1] &amp;#x [a](b(c).md)";
    for end in (0..=text.len()).filter(|&end| text.is_char_boundary(end)) {
        for piece in [&text[..end], &text[end..]] {
            let document = read(piece);
            for link in &document.links {
                assert!(piece.get(link.range.clone()).is_some());
            }
            for card in &document.cards {
                let _ = with_card_id(piece, card, "new");
            }
        }
    }
}

#[test]
fn links_are_always_in_the_order_they_appear() {
    let text = "[z][z] [[a]]\n\n[z]: z.md\n[y]: y.md\n[x]: x.md\n\n[b](b.md)\n";
    for _ in 0..20 {
        let found: Vec<_> = read(text)
            .links
            .into_iter()
            .map(|link| link.target)
            .collect();
        assert_eq!(found, ["a", "z.md", "y.md", "x.md", "b.md"]);
    }
}

#[test]
fn code_has_no_tags() {
    let text = "#real\n\n```\n#fenced\n```\n\n    #indented\n\n`#inline` #after\n";
    assert_eq!(read(text).tags, ["real", "after"]);
    assert!(
        read(text).body.contains("#fenced"),
        "code can still be searched"
    );
}

#[test]
fn setting_a_field_changes_one_line() {
    for (text, value, expected) in [
        ("# Hi\n", Some("daily"), "---\nstage: daily\n---\n# Hi\n"),
        ("", Some("daily"), "---\nstage: daily\n---\n"),
        (
            "\u{feff}a\r\nb",
            Some("daily"),
            "\u{feff}---\r\nstage: daily\r\n---\r\na\r\nb",
        ),
        (
            "---\ntags: [a]\n---\nx",
            Some("daily"),
            "---\nstage: daily\ntags: [a]\n---\nx",
        ),
        (
            "---\n# note\nstage: inbox # why\ntags: [a]\n---\nx",
            Some("daily"),
            "---\n# note\nstage: daily # why\ntags: [a]\n---\nx",
        ),
        (
            "---\nstage: \"a # b\"\n---\nx",
            Some("daily"),
            "---\nstage: daily\n---\nx",
        ),
        (
            "---\nstage: daily\ntags: [a]\n---\nx",
            None,
            "---\ntags: [a]\n---\nx",
        ),
        ("---\nstage: daily\n---\n# Hi\n", None, "# Hi\n"),
        ("---\ntags: [a]\n---\nx", None, "---\ntags: [a]\n---\nx"),
        (
            "x\n\n---\n\nstage: no\n",
            Some("daily"),
            "---\nstage: daily\n---\nx\n\n---\n\nstage: no\n",
        ),
    ] {
        assert_eq!(
            with_field(text, "stage", value).as_deref(),
            Some(expected),
            "{text:?}"
        );
    }
    // Broken or unusual frontmatter is left alone.
    for text in [
        "---\na: [b\n---\nx",
        "---\nstage:\n  - a\n  - b\n---\nx",
        "---\nstage: |\n  a\n---\nx",
    ] {
        assert_eq!(with_field(text, "stage", Some("daily")), None, "{text:?}");
    }
    for title in [
        "Plain title",
        "Is 1/2 \"half\"?",
        "yes",
        "12",
        "a: b",
        " #x",
        "日本",
    ] {
        let text = with_field("body", "title", Some(title)).unwrap();
        assert_eq!(read(&text).title.as_deref(), Some(title.trim()), "{text}");
    }
}

#[test]
fn splitting_a_note_loses_nothing() {
    for (text, head, body) in [
        ("", "", ""),
        ("text\n", "", "text\n"),
        ("\n\ntext", "", "\n\ntext"),
        ("---\na: 1\n---\n\ntext", "---\na: 1\n---\n\n", "text"),
        (
            "\u{feff}---\r\na: 1\r\n---\r\ntext",
            "\u{feff}---\r\na: 1\r\n---\r\n",
            "text",
        ),
        ("\u{feff}text", "\u{feff}", "text"),
        ("---\na: 1\n---", "---\na: 1\n---", ""),
        ("---\nnever closed", "", "---\nnever closed"),
    ] {
        assert_eq!(split(text), (head, body), "{text:?}");
    }
}

/// Sections with a `---` right above and below them are text, not more frontmatter.
#[test]
fn only_the_start_of_a_note_is_frontmatter() {
    let text = "---\nstage: permanent\ntitle: \"C.4\"\n---\n# One\n- a\n---\n# Two\n- [[Heaps]] #sorting\n---\nstage: daily\n---\nEnd\n";
    let document = read(text);
    assert_eq!(document.stage.as_deref(), Some("permanent"));
    assert_eq!(document.title.as_deref(), Some("C.4"));
    assert_eq!(document.tags, ["sorting"]);
    assert!(document.body.contains("Two") && document.body.contains("End"));
    let [link] = document.links.as_slice() else {
        panic!("one link")
    };
    assert!(text[link.range.clone()].contains("Heaps"));
    let daily = with_field(text, "stage", Some("daily")).unwrap();
    assert_eq!(read(&daily).stage.as_deref(), Some("daily"));
    assert_eq!(daily, text.replacen("permanent", "daily", 1));
    // The same without any frontmatter.
    let plain = "Start\n\n---\nstage: daily\n---\nEnd\n";
    assert_eq!(read(plain).stage, None);
}
