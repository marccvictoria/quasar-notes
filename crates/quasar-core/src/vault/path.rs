use std::fmt;
use std::path::{Component, Path};

use crate::{Error, Result};

/// Where a note is, relative to its vault: `Calculus/Riemann sums.md`.
///
/// Always uses `/`, ends in `.md`, and has no hidden, empty or `..` parts, so joining
/// it to the vault's folder can't leave the vault. Links on disk are checked separately
/// when the file is opened.
#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct NotePath(String);

impl NotePath {
    /// Checks a path from outside this crate.
    ///
    /// # Errors
    /// [`Error::InvalidPath`] if it breaks any of the rules above.
    pub fn new(path: impl Into<String>) -> Result<Self> {
        let path = path.into();
        if is_safe(&path)
            && strip_extension(&path).is_some_and(|rest| !rest.is_empty() && !rest.ends_with('/'))
        {
            Ok(Self(path))
        } else {
            Err(Error::InvalidPath(path))
        }
    }

    /// The path as text.
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// The file name without `.md`.
    #[must_use]
    pub fn name(&self) -> &str {
        let stem = self.stem();
        stem.rsplit_once('/').map_or(stem, |(_, name)| name)
    }

    /// The folder, or an empty string at the top of the vault.
    #[must_use]
    pub fn folder(&self) -> &str {
        self.0.rsplit_once('/').map_or("", |(folder, _)| folder)
    }

    /// The whole path without `.md`.
    #[must_use]
    pub fn stem(&self) -> &str {
        strip_extension(&self.0).unwrap_or(&self.0)
    }
}

impl fmt::Display for NotePath {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// Removes `.md` in any letter case.
pub(crate) fn strip_extension(path: &str) -> Option<&str> {
    let at = path.len().checked_sub(3)?;
    path.is_char_boundary(at)
        .then(|| path.split_at(at))
        .and_then(|(rest, end)| end.eq_ignore_ascii_case(".md").then_some(rest))
}

/// True for a relative path that stays inside its folder and isn't hidden.
pub(crate) fn is_safe(path: &str) -> bool {
    !path.contains(['\\', '\0'])
        && path.split('/').all(|part| !part.is_empty() && !part.starts_with('.'))
        // Catches what only some systems treat specially, such as `C:`.
        && Path::new(path).components().all(|c| matches!(c, Component::Normal(_)))
}

/// Turns a title into a file name that works on every system and inside a `[[link]]`.
///
/// The result can differ from the title, in which case the note has to record its
/// title itself.
#[must_use]
pub fn file_name_for(title: &str) -> String {
    const LONGEST: usize = 180; // Systems allow 255 bytes. This leaves room for ` 2` and `.md`.
    let mut name: String = title
        .chars()
        .map(|c| {
            if c.is_control() || r#"/\:*?"<>|#^[]"#.contains(c) {
                ' '
            } else {
                c
            }
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if name.len() > LONGEST {
        name.truncate(name.floor_char_boundary(LONGEST));
    }
    let name = name
        .trim_start_matches(['.', ' '])
        .trim_end_matches(['.', ' ']);
    if name.is_empty() {
        return "Untitled".to_owned();
    }
    // Windows keeps these for devices, with or without an extension.
    let base = name.split('.').next().unwrap_or(name).to_ascii_uppercase();
    let numbered = |prefix: &str| {
        base.strip_prefix(prefix)
            .is_some_and(|n| n.len() == 1 && n != "0" && n.chars().all(|c| c.is_ascii_digit()))
    };
    if matches!(base.as_str(), "CON" | "PRN" | "AUX" | "NUL") || numbered("COM") || numbered("LPT")
    {
        format!("{name} note")
    } else {
        name.to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_ordinary_notes() {
        for path in [
            "a.md",
            "Calculus/Riemann sums.md",
            "日本/ノート.MD",
            "a/b/c/d.md",
            "what: a name?.md",
            "v1.2.md",
        ] {
            assert!(NotePath::new(path).is_ok(), "{path}");
        }
        let note = NotePath::new("Calculus/Part 1/Sums.md").unwrap();
        assert_eq!(
            (note.folder(), note.name(), note.stem()),
            ("Calculus/Part 1", "Sums", "Calculus/Part 1/Sums")
        );
        assert_eq!(NotePath::new("a.md").unwrap().folder(), "");
    }

    #[test]
    fn refuses_anything_that_could_leave_the_vault() {
        for path in [
            "",
            ".md",
            "a/.md",
            "/etc/passwd.md",
            "../a.md",
            "a/../../b.md",
            "a/./b.md",
            "a//b.md",
            "a.md/",
            "a.txt",
            "note",
            r"..\a.md",
            r"a\b.md",
            "a\0.md",
            ".quasar/vault.md",
            ".obsidian/x.md",
            "a/.hidden/b.md",
            "é",
        ] {
            assert!(
                matches!(NotePath::new(path), Err(Error::InvalidPath(_))),
                "{path:?}"
            );
        }
    }

    #[test]
    fn file_names_work_everywhere() {
        for (title, name) in [
            ("Riemann sums", "Riemann sums"),
            ("Why f(x) = x² / 2?", "Why f(x) = x² 2"),
            ("a/../../b", "a .. .. b"),
            ("[[C#]] | notes^2", "C notes 2"),
            ("...", "Untitled"),
            ("   ", "Untitled"),
            (".hidden", "hidden"),
            ("ends with dots...", "ends with dots"),
            ("two\nlines", "two lines"),
            ("con", "con note"),
            ("COM1.backup", "COM1.backup note"),
            ("Common", "Common"),
        ] {
            assert_eq!(file_name_for(title), name, "{title:?}");
            assert!(NotePath::new(format!("{name}.md")).is_ok());
        }
        let long = file_name_for(&"é".repeat(400));
        assert!(long.len() <= 180 && long.chars().all(|c| c == 'é'));
    }
}
