//! Works out which note a link means, and how to write a link to a note.

use std::collections::HashMap;

use crate::markdown::{LinkStyle, percent_encode, without_extension};
use crate::vault::NotePath;

/// Every note in the vault, by name. Upper and lower case count as the same.
#[derive(Debug, Default)]
pub(crate) struct Names(HashMap<String, Vec<NotePath>>);

impl Names {
    pub(crate) fn new(paths: impl IntoIterator<Item = NotePath>) -> Self {
        let mut names: HashMap<String, Vec<NotePath>> = HashMap::new();
        for path in paths {
            names
                .entry(path.name().to_lowercase())
                .or_default()
                .push(path);
        }
        // Makes every choice below the same on each run.
        names.values_mut().for_each(|same| same.sort());
        Self(names)
    }

    /// Finds the note a link in `from` points to.
    ///
    /// Markdown links are paths relative to the note. Anything else, and any path that
    /// finds nothing, is matched by name like in Obsidian. If several notes share the name,
    /// the order is: exact path, same folder as the link, closest to the top, alphabetical.
    pub(crate) fn resolve(
        &self,
        target: &str,
        style: LinkStyle,
        from: &NotePath,
    ) -> Option<&NotePath> {
        if style == LinkStyle::Markdown {
            let exact = self.relative(target, from);
            if exact.is_some() || target.split('/').any(|part| part == "..") {
                return exact;
            }
        }
        let wanted = without_extension(target)
            .trim_start_matches("./")
            .trim_start_matches('/')
            .to_lowercase();
        let name = wanted.rsplit('/').next()?;
        self.0
            .get(name)?
            .iter()
            .filter_map(|note| {
                let stem = note.stem().to_lowercase();
                let exact = stem == wanted;
                let tail = stem
                    .strip_suffix(&wanted)
                    .is_some_and(|rest| rest.ends_with('/'));
                (exact || tail).then_some((note, exact))
            })
            .min_by_key(|(note, exact)| {
                let written_as_path = wanted.contains('/') && *exact;
                (
                    !written_as_path,
                    note.folder() != from.folder(),
                    note.as_str().matches('/').count(),
                )
            })
            .map(|(note, _)| note)
    }

    /// Follows a Markdown link as every other program would, without falling back to names.
    pub(crate) fn relative(&self, target: &str, from: &NotePath) -> Option<&NotePath> {
        join(from.folder(), target).and_then(|path| self.exact(&path))
    }

    fn exact(&self, path: &str) -> Option<&NotePath> {
        let stem = without_extension(path).to_lowercase();
        self.0
            .get(stem.rsplit('/').next()?)?
            .iter()
            .find(|note| note.stem().to_lowercase() == stem)
    }

    /// Writes a link from `from` to `to` in the same way as `old`, as short as it can be
    /// without meaning another note. Returns nothing if no spelling works.
    pub(crate) fn spell(
        &self,
        to: &NotePath,
        style: LinkStyle,
        from: &NotePath,
        old: &str,
    ) -> Option<String> {
        let extension = if without_extension(old).len() == old.len() {
            ""
        } else {
            ".md"
        };
        let options = match style {
            LinkStyle::Markdown => vec![relative(from.folder(), to.as_str())],
            // These characters end or split a wikilink.
            LinkStyle::Wiki if to.stem().contains(['#', '|', '[', ']']) => vec![],
            LinkStyle::Wiki if old.contains('/') => vec![format!("{}{extension}", to.stem())],
            LinkStyle::Wiki => vec![
                format!("{}{extension}", to.name()),
                format!("{}{extension}", to.stem()),
            ],
        };
        let found = options
            .into_iter()
            .find(|text| self.resolve(text, style, from) == Some(to))?;
        Some(if style == LinkStyle::Markdown {
            percent_encode(&found)
        } else {
            found
        })
    }
}

/// Follows a relative path from a folder. Returns nothing if it leaves the vault.
pub(crate) fn join(folder: &str, target: &str) -> Option<String> {
    let mut parts: Vec<&str> = if target.starts_with('/') {
        vec![]
    } else {
        folder.split('/').filter(|p| !p.is_empty()).collect()
    };
    for part in target.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            part => parts.push(part),
        }
    }
    Some(parts.join("/"))
}

/// The path from a folder to a file, with `..` where needed.
pub(crate) fn relative(folder: &str, to: &str) -> String {
    let from: Vec<&str> = folder.split('/').filter(|part| !part.is_empty()).collect();
    let to: Vec<&str> = to.split('/').collect();
    let shared = from
        .iter()
        .zip(&to[..to.len() - 1])
        .take_while(|(a, b)| a == b)
        .count();
    let up = std::iter::repeat_n("..", from.len() - shared);
    up.chain(to[shared..].iter().copied())
        .collect::<Vec<_>>()
        .join("/")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(path: &str) -> NotePath {
        NotePath::new(path).unwrap()
    }
    fn names(paths: &[&str]) -> Names {
        Names::new(paths.iter().map(|path| note(path)))
    }

    #[test]
    fn finds_notes_like_obsidian() {
        let names = names(&[
            "Limits.md",
            "Calculus/Limits.md",
            "Calculus/Sums.md",
            "Old/Deep/Sums.md",
            "v1.2.md",
        ]);
        for (target, from, found) in [
            ("Limits", "Other/x.md", Some("Limits.md")),
            ("Limits", "Calculus/x.md", Some("Calculus/Limits.md")),
            ("limits.MD", "x.md", Some("Limits.md")),
            ("Calculus/Limits", "x.md", Some("Calculus/Limits.md")),
            ("Deep/Sums", "x.md", Some("Old/Deep/Sums.md")),
            ("Sums", "x.md", Some("Calculus/Sums.md")),
            ("v1.2", "x.md", Some("v1.2.md")),
            ("ulus/Limits", "x.md", None),
            ("Missing", "x.md", None),
        ] {
            assert_eq!(
                names
                    .resolve(target, LinkStyle::Wiki, &note(from))
                    .map(NotePath::as_str),
                found,
                "{target} from {from}"
            );
        }
    }

    #[test]
    fn markdown_links_are_relative() {
        let names = names(&["a.md", "x/a.md", "x/y/b.md"]);
        for (target, from, found) in [
            ("a.md", "x/b.md", Some("x/a.md")),
            ("../a.md", "x/b.md", Some("a.md")),
            ("../../a.md", "x/b.md", None),
            ("y/b.md", "x/c.md", Some("x/y/b.md")),
            ("/a.md", "x/c.md", Some("a.md")),
            ("b.md", "a.md", Some("x/y/b.md")),
        ] {
            assert_eq!(
                names
                    .resolve(target, LinkStyle::Markdown, &note(from))
                    .map(NotePath::as_str),
                found,
                "{target} from {from}"
            );
        }
    }

    #[test]
    fn spells_links_that_lead_back() {
        let names = names(&[
            "Limits.md",
            "Calculus/Limits.md",
            "Calculus/Sums.md",
            "Odd#name.md",
        ]);
        let spell = |to: &str, style, from: &str, old: &str| {
            names.spell(&note(to), style, &note(from), old)
        };
        assert_eq!(
            spell("Calculus/Sums.md", LinkStyle::Wiki, "x.md", "Old").as_deref(),
            Some("Sums")
        );
        assert_eq!(
            spell("Calculus/Sums.md", LinkStyle::Wiki, "x.md", "Old.md").as_deref(),
            Some("Sums.md")
        );
        assert_eq!(
            spell("Calculus/Limits.md", LinkStyle::Wiki, "x.md", "Old").as_deref(),
            Some("Calculus/Limits")
        );
        assert_eq!(
            spell(
                "Calculus/Sums.md",
                LinkStyle::Markdown,
                "Other/x.md",
                "a.md"
            )
            .as_deref(),
            Some("../Calculus/Sums.md")
        );
        assert_eq!(spell("Odd#name.md", LinkStyle::Wiki, "x.md", "Old"), None);
        assert_eq!(
            spell("Odd#name.md", LinkStyle::Markdown, "x.md", "a.md").as_deref(),
            Some("Odd%23name.md")
        );
        // From the top, the plain name means the other note, and no longer path exists for this one.
        assert_eq!(
            spell("Limits.md", LinkStyle::Wiki, "Calculus/x.md", "Old"),
            None
        );
    }

    #[test]
    fn relative_paths() {
        assert_eq!(relative("", "a.md"), "a.md");
        assert_eq!(relative("x/y", "x/z/a.md"), "../z/a.md");
        assert_eq!(relative("x", "x/a.md"), "a.md");
        assert_eq!(join("x/y", "../../a.md").as_deref(), Some("a.md"));
        assert_eq!(join("x", "../../a.md"), None);
    }
}
