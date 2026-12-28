//! Reads notes for the index: links, tags, cards and searchable text.
//!
//! This never produces a whole note. The only writing is [`replace`], which swaps
//! exact byte ranges, so the rest of the file stays as the user left it.

mod yaml;

use std::ops::Range;

use pulldown_cmark::{CodeBlockKind, Event, LinkType, Options, Parser, Tag, TagEnd};

use crate::vault::strip_extension;
use yaml::{Fields, Value};

const BYTE_ORDER_MARK: &str = "\u{feff}";
const LONGEST_EXCERPT: usize = 240;

/// What a note says about itself and others.
#[derive(Clone, Debug, Default)]
pub struct Document {
    /// From the frontmatter. Notes without one are called by their file name.
    pub title: Option<String>,
    /// True if the frontmatter says `type: practice-test`.
    pub is_test: bool,
    /// The `stage` in the frontmatter, as written. Compare it ignoring case.
    pub stage: Option<String>,
    /// Tags without `#`, in order, each listed once.
    pub tags: Vec<String>,
    /// Links to other files in the vault. Web links are left out.
    pub links: Vec<Link>,
    /// Everything else that links lead to: web pages and files that aren't notes.
    pub outside: Vec<OutsideLink>,
    /// Flashcards and practice questions.
    pub cards: Vec<Card>,
    /// True if there are interactive blocks.
    pub has_blocks: bool,
    /// The readable text, for searching.
    pub body: String,
}

/// How a link is written.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LinkStyle {
    /// `[[Name]]`
    Wiki,
    /// `[label](path.md)`
    Markdown,
}

/// A link to a file in the vault.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Link {
    /// The file it names, without any `#heading` and with escapes undone.
    pub target: String,
    /// How it is written.
    pub style: LinkStyle,
    /// Where the target is in the file, so it can be replaced.
    pub range: Range<usize>,
    /// The text around it.
    pub excerpt: String,
}

/// A link to something that isn't a note.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OutsideLink {
    /// The whole address, with any `#page=2`, as written.
    pub target: String,
    /// The text around it.
    pub excerpt: String,
}

/// What a card block is for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CardKind {
    /// `quasar-card`: a question and an answer.
    Flashcard,
    /// `quasar-question`: multiple choice.
    Question,
}

/// A flashcard or practice question written in a note.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Card {
    /// What it is for.
    pub kind: CardKind,
    /// Links the card to its review history. Cards typed by hand may not have one yet.
    pub id: Option<String>,
    /// The question. Empty if it is missing or the block can't be read.
    pub question: String,
    /// The answer. Empty if it is missing or the block can't be read.
    pub answer: String,
    /// False if something is missing or the YAML is broken, so it can't be reviewed.
    pub ready: bool,
    /// The block, from its opening fence to its end.
    pub range: Range<usize>,
}

/// Reads a note.
#[must_use]
pub fn read(text: &str) -> Document {
    // The parser would count the mark as part of the first block and miss the frontmatter.
    let (shift, text) = text
        .strip_prefix(BYTE_ORDER_MARK)
        .map_or((0, text), |rest| (BYTE_ORDER_MARK.len(), rest));
    let head = frontmatter_range(text);
    let start = head.as_ref().map_or(0, |range| range.end);
    let mut reader = Reader {
        source: &text[start..],
        ..Reader::default()
    };
    if let Some(fields) = head.and_then(|range| yaml::read(inside_frontmatter(&text[range]))) {
        reader.frontmatter(&fields);
    }
    reader.run();
    let shift = shift + start;
    let mut document = reader.document;
    for link in &mut document.links {
        link.range = link.range.start + shift..link.range.end + shift;
    }
    for card in &mut document.cards {
        card.range = card.range.start + shift..card.range.end + shift;
    }
    document
}

fn options() -> Options {
    Options::ENABLE_TABLES
        | Options::ENABLE_FOOTNOTES
        | Options::ENABLE_STRIKETHROUGH
        | Options::ENABLE_TASKLISTS
        | Options::ENABLE_MATH
        | Options::ENABLE_GFM
        | Options::ENABLE_WIKILINKS
}

#[derive(Default)]
struct Reader<'a> {
    source: &'a str,
    document: Document,
    /// Where the current paragraph, heading or list item starts in the body.
    block: usize,
    /// The first link in the current block.
    first_link: usize,
    /// The same for links that lead outside the notes.
    first_outside: usize,
    /// Inside a code block, where nothing is a tag.
    code: bool,
    /// Plain text that the parser delivers in pieces, as a range of the source.
    run: Option<Range<usize>>,
    /// Links that are open, with where their label ends.
    open: Vec<(Option<(String, LinkStyle)>, usize)>,
}

impl Reader<'_> {
    fn run(&mut self) {
        let mut events = Parser::new_ext(self.source, options()).into_offset_iter();
        let mut special: Option<Special> = None;
        for (event, range) in events.by_ref() {
            if !matches!(event, Event::Text(_)) {
                self.end_run();
            }
            match (&mut special, event) {
                (Some(Special { text, .. }), Event::Text(piece)) => text.push_str(&piece),
                (Some(_), Event::End(TagEnd::CodeBlock)) => {
                    if let Some(done) = special.take() {
                        self.finish(done);
                    }
                }
                (Some(_), _) => {}
                (None, Event::Start(Tag::CodeBlock(CodeBlockKind::Fenced(info)))) => {
                    self.end_block();
                    match info.split_whitespace().next() {
                        Some("quasar-card") => {
                            special = Some(Special {
                                kind: CardKind::Flashcard,
                                text: String::new(),
                                range,
                            })
                        }
                        Some("quasar-question") => {
                            special = Some(Special {
                                kind: CardKind::Question,
                                text: String::new(),
                                range,
                            })
                        }
                        name => {
                            self.document.has_blocks |=
                                matches!(name, Some("quasar-html" | "quasar-js"));
                            self.code = true;
                        }
                    }
                }
                (None, event) => self.event(event, range),
            }
        }
        self.end_run();
        self.end_block();
        for (_, definition) in events.reference_definitions().iter() {
            if let Some(target) = local_target(&definition.dest)
                && let Some(at) = self.source[definition.span.clone()].find("]:")
                && let Some(range) = destination(
                    self.source,
                    definition.span.start + at + 2,
                    definition.span.end,
                )
            {
                self.document.links.push(Link {
                    target,
                    style: LinkStyle::Markdown,
                    range,
                    excerpt: String::new(),
                });
            }
        }
        // Definitions come in no fixed order, but callers count links to find them again.
        self.document.links.sort_by_key(|link| link.range.start);
    }

    fn event(&mut self, event: Event<'_>, range: Range<usize>) {
        // A label is everything between a link's start and its end.
        if let Some((_, label_end)) = self.open.last_mut()
            && !matches!(event, Event::End(TagEnd::Link | TagEnd::Image))
        {
            *label_end = range.end;
        }
        match event {
            Event::Text(text) => {
                self.document.body.push_str(&text);
                if self.code {
                    return;
                }
                match &mut self.run {
                    Some(run) if run.end == range.start => run.end = range.end,
                    _ => {
                        self.end_run();
                        self.run = Some(range);
                    }
                }
            }
            Event::Code(text) | Event::InlineMath(text) | Event::DisplayMath(text) => {
                self.document.body.push_str(&text)
            }
            Event::SoftBreak | Event::HardBreak => self.document.body.push(' '),
            Event::Start(
                Tag::Link {
                    link_type,
                    dest_url,
                    ..
                }
                | Tag::Image {
                    link_type,
                    dest_url,
                    ..
                },
            ) => {
                if matches!(link_type, LinkType::Inline | LinkType::Autolink) && !is_note(&dest_url)
                {
                    self.document.outside.push(OutsideLink {
                        target: dest_url.to_string(),
                        excerpt: String::new(),
                    });
                }
                let link = match link_type {
                    LinkType::WikiLink { .. } => {
                        wiki_target(&dest_url).map(|target| (target, LinkStyle::Wiki))
                    }
                    LinkType::Inline => {
                        local_target(&dest_url).map(|target| (target, LinkStyle::Markdown))
                    }
                    _ => None,
                };
                let label = self.source[range.clone()]
                    .find('[')
                    .map_or(range.end, |at| range.start + at + 1);
                self.open.push((link, label));
            }
            Event::End(TagEnd::Link | TagEnd::Image) => {
                if let Some((Some((target, style)), label_end)) = self.open.pop() {
                    let found = match style {
                        LinkStyle::Wiki => wiki_range(self.source, &range),
                        LinkStyle::Markdown => self.source[label_end..range.end]
                            .find("](")
                            .and_then(|at| destination(self.source, label_end + at + 2, range.end)),
                    };
                    if let Some(range) = found {
                        self.document.links.push(Link {
                            target,
                            style,
                            range,
                            excerpt: String::new(),
                        });
                    }
                }
            }
            Event::Start(Tag::Emphasis | Tag::Strong | Tag::Strikethrough)
            | Event::End(TagEnd::Emphasis | TagEnd::Strong | TagEnd::Strikethrough) => {}
            Event::Start(Tag::CodeBlock(_)) => {
                self.end_block();
                self.code = true;
            }
            Event::End(TagEnd::CodeBlock) => {
                self.end_block();
                self.code = false;
            }
            Event::Start(_) | Event::End(_) | Event::Rule => self.end_block(),
            _ => {}
        }
    }

    /// Looks for tags in the source rather than the parsed text, so `\#no` isn't one.
    fn end_run(&mut self) {
        let Some(run) = self.run.take() else { return };
        let mut before = self.source[..run.start].chars().next_back();
        let mut rest = &self.source[run];
        while let Some(at) = rest.find('#') {
            before = rest[..at].chars().next_back().or(before);
            let after = &rest[at + 1..];
            let end = after
                .find(|c: char| !(c.is_alphanumeric() || matches!(c, '_' | '-' | '/')))
                .unwrap_or(after.len());
            let free = before
                .is_none_or(|c| c.is_whitespace() || matches!(c, '(' | '*' | '_' | '"' | '\''));
            if free {
                self.add_tag(&after[..end]);
            }
            before = Some('#');
            if end > 0 {
                before = after[..end].chars().next_back();
            }
            rest = &after[end..];
        }
    }

    fn add_tag(&mut self, tag: &str) {
        let tag = tag.trim().trim_start_matches('#').trim_matches('/');
        // `#1` is a number, not a tag.
        if tag.chars().any(|c| !c.is_ascii_digit())
            && !self.document.tags.iter().any(|known| known == tag)
        {
            self.document.tags.push(tag.to_owned());
        }
    }

    fn end_block(&mut self) {
        let body = &mut self.document.body;
        let text = body[self.block..]
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        for link in &mut self.document.links[self.first_link..] {
            link.excerpt = shorten(&text);
        }
        self.first_link = self.document.links.len();
        for link in &mut self.document.outside[self.first_outside..] {
            link.excerpt = shorten(&text);
        }
        self.first_outside = self.document.outside.len();
        if !body.is_empty() && !body.ends_with('\n') {
            body.push('\n');
        }
        self.block = body.len();
    }

    fn finish(&mut self, block: Special) {
        let card = card(&block);
        for text in [&card.question, &card.answer] {
            if !text.is_empty() {
                self.document.body.push_str(text);
                self.document.body.push('\n');
            }
        }
        self.block = self.document.body.len();
        self.document.cards.push(card);
    }

    fn frontmatter(&mut self, fields: &Fields) {
        self.document.title = fields.text("title").map(str::to_owned);
        self.document.is_test = fields.text("type") == Some("practice-test");
        self.document.stage = fields.text("stage").map(str::to_owned);
        for name in ["tags", "tag"] {
            match fields.get(name) {
                Some(Value::List(tags)) => tags.iter().for_each(|tag| self.add_tag(tag)),
                Some(Value::Text(tags)) => tags.split([',', ' ']).for_each(|tag| self.add_tag(tag)),
                _ => {}
            }
        }
    }
}

/// A block whose text is YAML rather than prose.
struct Special {
    kind: CardKind,
    text: String,
    range: Range<usize>,
}

fn card(block: &Special) -> Card {
    let kind = block.kind;
    let fields = yaml::read(&block.text).unwrap_or_default();
    let question = fields.text("q").unwrap_or_default().to_owned();
    let answer = match kind {
        CardKind::Flashcard => fields.text("a").map(str::to_owned),
        CardKind::Question => match (
            fields.get("options"),
            fields.text("answer").and_then(|n| n.parse::<usize>().ok()),
        ) {
            (Some(Value::List(options)), Some(n)) if options.len() >= 2 => options.get(n).cloned(),
            _ => None,
        },
    }
    .unwrap_or_default();
    Card {
        kind,
        id: fields.text("id").map(str::to_owned),
        ready: !question.is_empty() && !answer.is_empty(),
        question,
        answer,
        range: block.range.clone(),
    }
}

/// The file that a link as written in a note leads to. Nothing for web links and links
/// within the same note.
pub(crate) fn link_target(written: &str, style: LinkStyle) -> Option<String> {
    match style {
        LinkStyle::Wiki => wiki_target(written),
        LinkStyle::Markdown => local_target(written),
    }
}

/// The file a wikilink names. Links within the same note name none.
fn wiki_target(dest: &str) -> Option<String> {
    let target = dest.split('#').next().unwrap_or_default().trim();
    // In a table, `|` has to be written `\|`.
    let target = target.strip_suffix('\\').unwrap_or(target).trim();
    (!target.is_empty()).then(|| target.to_owned())
}

/// Finds the name inside `[[name#heading|label]]`.
fn wiki_range(source: &str, range: &Range<usize>) -> Option<Range<usize>> {
    let inner = range.start + source[range.clone()].find("[[")? + 2;
    let rest = &source[inner..range.end];
    let end = rest.find(['#', '|', ']']).unwrap_or(rest.len());
    let name = &rest[..end];
    let name = name.strip_suffix('\\').unwrap_or(name);
    let start = inner + (name.len() - name.trim_start().len());
    Some(start..start + name.trim().len())
}

/// The file a markdown link names, or nothing for web links and links within the note.
fn local_target(dest: &str) -> Option<String> {
    let path = dest.split('#').next().unwrap_or_default();
    (!has_scheme(dest) && !dest.starts_with("//") && !path.is_empty()).then(|| percent_decode(path))
}

/// True for links that can only lead to a note, or to a place in the same one.
fn is_note(dest: &str) -> bool {
    !has_scheme(dest)
        && local_target(dest).is_none_or(|path| {
            let name = path.rsplit('/').next().unwrap_or_default();
            without_extension(name).len() != name.len() || !name.contains('.')
        })
}

/// True for `https:` and the like.
fn has_scheme(dest: &str) -> bool {
    dest.split_once(':').is_some_and(|(scheme, _)| {
        scheme.starts_with(|c: char| c.is_ascii_alphabetic())
            && scheme
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-'))
    })
}

/// Finds the path in `(path#heading "title")`, starting just after the bracket.
fn destination(source: &str, from: usize, to: usize) -> Option<Range<usize>> {
    let rest = source.get(from..to)?;
    let start = rest.len() - rest.trim_start().len();
    let rest = &rest[start..];
    let (start, rest, ends) = match rest.strip_prefix('<') {
        Some(inner) => (start + 1, inner, &['>', '#'][..]),
        None => (start, rest, &['#', ' ', '\t', '\n', '\r'][..]),
    };
    let end = length_until(rest, ends);
    (end > 0).then(|| from + start..from + start + end)
}

/// Finds the part after the path of a link, from its `#`. `path` is the link's range.
pub(crate) fn fragment(source: &str, path: &Range<usize>) -> Option<Range<usize>> {
    let rest = source
        .get(path.end..)
        .filter(|rest| rest.starts_with('#'))?;
    let ends = if source[..path.start].ends_with('<') {
        &['>', '\n'][..]
    } else {
        &[' ', '\t', '\n', '\r'][..]
    };
    Some(path.end..path.end + length_until(rest, ends))
}

/// How long the address is that `rest` starts with.
fn length_until(rest: &str, ends: &[char]) -> usize {
    // Brackets may appear in an unquoted path as long as they are paired.
    let mut depth = 0;
    let mut escaped = false;
    rest.char_indices()
        .find(|&(_, c)| {
            if std::mem::take(&mut escaped) {
                return false;
            }
            match c {
                '\\' => escaped = true,
                '(' => depth += 1,
                ')' if depth == 0 => return true,
                ')' => depth -= 1,
                _ => {}
            }
            ends.contains(&c)
        })
        .map_or(rest.len(), |(at, _)| at)
}

/// Undoes `%20` and the like. What isn't a valid escape stays.
#[must_use]
pub fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        let code = (bytes[at] == b'%')
            .then(|| text.get(at + 1..at + 3))
            .flatten()
            .and_then(|digits| u8::from_str_radix(digits, 16).ok());
        out.push(code.unwrap_or(bytes[at]));
        at += if code.is_some() { 3 } else { 1 };
    }
    String::from_utf8(out).unwrap_or_else(|_| text.to_owned())
}

/// Writes a path so it can go inside `[label](…)`.
pub(crate) fn percent_encode(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    for c in path.chars() {
        if c.is_ascii_control() || " %()<>#?\\".contains(c) {
            out.push_str(&format!("%{:02X}", u32::from(c)));
        } else {
            out.push(c);
        }
    }
    out
}

fn shorten(text: &str) -> String {
    if text.len() <= LONGEST_EXCERPT {
        return text.to_owned();
    }
    let cut = &text[..text.floor_char_boundary(LONGEST_EXCERPT)];
    let cut = cut.rsplit_once(' ').map_or(cut, |(words, _)| words);
    format!("{cut}…")
}

/// Swaps byte ranges for new text. Everything outside them stays exactly as it was.
///
/// Ranges that overlap an earlier one are ignored.
#[must_use]
pub fn replace(text: &str, mut changes: Vec<(Range<usize>, String)>) -> String {
    changes.sort_by_key(|(range, _)| range.start);
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    for (range, new) in changes {
        if range.start >= at
            && let (Some(kept), true) =
                (text.get(at..range.start), text.is_char_boundary(range.end))
        {
            out.push_str(kept);
            out.push_str(&new);
            at = range.end;
        }
    }
    out.push_str(&text[at..]);
    out
}

/// Gives a card an ID, replacing any it has. Returns nothing if that can't be done
/// without changing something else.
#[must_use]
pub fn with_card_id(text: &str, card: &Card, id: &str) -> Option<String> {
    let block = text.get(card.range.clone())?;
    let fence_end = block.find('\n')? + 1;
    let line_end = if block[..fence_end].ends_with("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    // The block can be inside a quote or list, so its lines may start with `> ` or spaces.
    let line_start = text[..card.range.start].rfind('\n').map_or(0, |at| at + 1);
    let first_line = block[fence_end..].lines().next()?;
    let quoted = text[line_start..card.range.start].trim_start_matches('\u{feff}');
    let content = first_line.trim_start_matches([' ', '\t', '>']);
    let prefix = &first_line[..first_line.len() - content.len()];
    let prefix = if prefix.is_empty() && !quoted.trim().is_empty() {
        return None;
    } else {
        prefix
    };

    let mut at = fence_end;
    let mut change = None;
    for line in block[fence_end..].split_inclusive('\n') {
        if let Some(value) = line
            .strip_prefix(prefix)
            .and_then(|line| line.strip_prefix("id:"))
        {
            let start = at + line.len() - value.len();
            change = Some((start..start + value.trim_end().len(), format!(" {id}")));
            break;
        }
        at += line.len();
    }
    let (range, new) =
        change.unwrap_or_else(|| (fence_end..fence_end, format!("{prefix}id: {id}{line_end}")));
    let edited = replace(
        text,
        vec![(
            card.range.start + range.start..card.range.start + range.end,
            new,
        )],
    );

    // Read the result back. A surprise here must never reach the user's file.
    let (before, after) = (read(text), read(&edited));
    let same = before.cards.len() == after.cards.len()
        && before.links.len() == after.links.len()
        && before.body == after.body
        && before.cards.iter().zip(&after.cards).all(|(old, new)| {
            let expected = if old.range.start == card.range.start {
                Some(id)
            } else {
                old.id.as_deref()
            };
            new.id.as_deref() == expected
                && (new.kind, &new.question, &new.answer) == (old.kind, &old.question, &old.answer)
        });
    same.then_some(edited)
}

/// Splits a note into its frontmatter, with any blank lines below it, and the text to edit.
/// Joined together they are the note again.
#[must_use]
pub fn split(text: &str) -> (&str, &str) {
    let rest = text.trim_start_matches(BYTE_ORDER_MARK);
    let rest = frontmatter_range(rest).map_or(rest, |range| {
        rest[range.end..].trim_start_matches(['\r', '\n'])
    });
    text.split_at(text.len() - rest.len())
}

/// Sets a one-line entry in a note's frontmatter, adding the frontmatter if there is none.
/// `None` removes the entry, and the frontmatter with it if nothing else is left.
///
/// Returns nothing if that can't be done without changing something else.
#[must_use]
pub fn with_field(text: &str, name: &str, value: Option<&str>) -> Option<String> {
    let start = text.len() - text.trim_start_matches(BYTE_ORDER_MARK).len();
    let line_end = match text.find('\n') {
        Some(at) if text[..at].ends_with('\r') => "\r\n",
        _ => "\n",
    };
    let line = value.map(|value| format!("{name}: {}", yaml_text(value)));
    let block =
        frontmatter_range(&text[start..]).map(|range| range.start + start..range.end + start);
    let Some(block) = block else {
        let Some(line) = line else {
            return Some(text.to_owned());
        };
        let new = format!("---{line_end}{line}{line_end}---{line_end}");
        return unchanged_otherwise(text, replace(text, vec![(start..start, new)]), name, value);
    };
    let first = block.start + text[block.clone()].find('\n')? + 1;
    let mut at = first;
    let mut found = None;
    for old in text[first..block.end].split_inclusive('\n') {
        if old
            .strip_prefix(name)
            .is_some_and(|rest| rest.starts_with(':'))
        {
            found = Some((at, old));
            break;
        }
        at += old.len();
    }
    let edited = match (found, line) {
        (None, None) => return Some(text.to_owned()),
        (None, Some(line)) => replace(text, vec![(first..first, format!("{line}{line_end}"))]),
        (Some((at, old)), Some(line)) => {
            let content = old.trim_end();
            let quoted = content[name.len() + 1..]
                .trim_start()
                .starts_with(['"', '\'']);
            let comment = content
                .find(" #")
                .filter(|_| !quoted)
                .unwrap_or(content.len());
            replace(text, vec![(at..at + comment, line)])
        }
        (Some((at, old)), None) => {
            let rest = text[first..at].trim().is_empty()
                && text[at + old.len()..block.end]
                    .trim()
                    .trim_matches(['-', '.'])
                    .is_empty();
            if rest {
                let after = &text[block.end..];
                let newline = after.len() - after.strip_prefix(line_end).unwrap_or(after).len();
                replace(
                    text,
                    vec![(block.start..block.end + newline, String::new())],
                )
            } else {
                replace(text, vec![(at..at + old.len(), String::new())])
            }
        }
    };
    unchanged_otherwise(text, edited, name, value)
}

/// Reads an edit back. A surprise here must never reach the user's file.
fn unchanged_otherwise(old: &str, new: String, name: &str, value: Option<&str>) -> Option<String> {
    let fields = |text: &str| {
        let text = text.trim_start_matches(BYTE_ORDER_MARK);
        frontmatter_range(text).map_or(Some(Fields::default()), |range| {
            yaml::read(inside_frontmatter(&text[range]))
        })
    };
    let (before, after) = (fields(old)?, fields(&new)?);
    let right = after.text(name) == value.map(str::trim).filter(|value| !value.is_empty());
    let (a, b) = (read(old), read(&new));
    let same = before.without(name) == after.without(name)
        && a.body.trim() == b.body.trim()
        && a.links.len() == b.links.len()
        && a.cards.len() == b.cards.len();
    (right && same).then_some(new)
}

/// Only for the start of a note. With this option the parser also takes any later text between
/// two `---` for frontmatter, so the rest of a note is read without it.
fn frontmatter_range(text: &str) -> Option<Range<usize>> {
    let options = options() | Options::ENABLE_YAML_STYLE_METADATA_BLOCKS;
    match Parser::new_ext(text, options).into_offset_iter().next()? {
        (Event::Start(Tag::MetadataBlock(_)), range) => Some(range),
        _ => None,
    }
}

/// The lines between the two `---`.
fn inside_frontmatter(block: &str) -> &str {
    let inner = block.find('\n').map_or("", |at| &block[at + 1..]);
    let end = inner.trim_end().rfind('\n').map_or(0, |at| at + 1);
    &inner[..end]
}

/// Writes a value so every YAML reader takes it for text.
pub(crate) fn yaml_text(value: &str) -> String {
    let plain = value
        .chars()
        .all(|c| c.is_alphanumeric() || matches!(c, ' ' | '-' | '_'))
        && value.chars().next().is_some_and(char::is_alphabetic)
        && !value.ends_with(' ')
        && !["true", "false", "yes", "no", "on", "off", "null", "y", "n"]
            .contains(&value.to_lowercase().as_str());
    if plain {
        value.to_owned()
    } else {
        // JSON strings are also valid YAML.
        serde_json::Value::from(value).to_string()
    }
}

/// Removes `.md` from a link's target, which may or may not have it.
pub(crate) fn without_extension(target: &str) -> &str {
    strip_extension(target).unwrap_or(target)
}

#[cfg(test)]
mod tests;
