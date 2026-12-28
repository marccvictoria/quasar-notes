//! Works out which picture, PDF or other file a link means, and how to name one in a link.

use std::collections::HashMap;

use super::names::join;
use crate::markdown::LinkStyle;

/// Every file in the vault that isn't a note, by name. Upper and lower case count as the same.
#[derive(Clone, Debug, Default)]
pub(crate) struct Files(HashMap<String, Vec<String>>);

impl Files {
    pub(crate) fn new(paths: impl IntoIterator<Item = String>) -> Self {
        let mut names: HashMap<String, Vec<String>> = HashMap::new();
        for path in paths {
            names
                .entry(name_of(&path).to_lowercase())
                .or_default()
                .push(path);
        }
        names.values_mut().for_each(|same| same.sort());
        Self(names)
    }

    /// Finds the file that a link in a note of `folder` means, as Obsidian does. A path counts
    /// from the top of the vault in a wikilink and from the note in a Markdown link, and each
    /// also works the other way. A name alone is looked for everywhere: first in the note's own
    /// folder, then closest to the top, then alphabetically.
    pub(crate) fn resolve(&self, target: &str, style: LinkStyle, folder: &str) -> Option<&str> {
        let from_top = join("", target).map(|path| path.to_lowercase());
        let from_note = join(folder, target).map(|path| path.to_lowercase());
        let (first, second) = match style {
            LinkStyle::Wiki => (&from_top, &from_note),
            LinkStyle::Markdown => (&from_note, &from_top),
        };
        let climbs = target.split('/').any(|part| part == "..");
        let tail = format!("/{}", from_top.as_deref().unwrap_or_default());
        let is_path = style == LinkStyle::Markdown || target.contains('/');
        self.0
            .get(&name_of(target).to_lowercase())?
            .iter()
            .filter_map(|path| {
                let lower = path.to_lowercase();
                let place = if is_path && first.as_ref() == Some(&lower) {
                    0
                } else if is_path && second.as_ref() == Some(&lower) {
                    1
                } else if !climbs && (lower == tail[1..] || lower.ends_with(&tail)) {
                    2
                } else {
                    return None;
                };
                let apart = path.rsplit_once('/').map_or("", |(folder, _)| folder) != folder;
                Some((path, (place, apart, path.matches('/').count())))
            })
            .min_by_key(|(_, order)| *order)
            .map(|(path, _)| path.as_str())
    }

    /// The shortest `[[target]]` for a file, or its path if `old` was one too. Nothing if a
    /// wikilink can't hold its name.
    pub(crate) fn spell(&self, path: &str, folder: &str, old: &str) -> Option<String> {
        if path.contains(['#', '|', '[', ']']) {
            return None;
        }
        let short = (!old.contains('/')).then_some(name_of(path));
        short
            .into_iter()
            .chain([path])
            .find(|text| self.resolve(text, LinkStyle::Wiki, folder) == Some(path))
            .map(str::to_owned)
    }
}

pub(crate) fn name_of(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_files_like_obsidian() {
        let files = Files::new(
            [
                "Attachments/Pasted image 1.png",
                "a.png",
                "Physics/a.png",
                "Physics/deep/b.png",
                "Zoo/b.png",
                "Zoo/img/c.PNG",
            ]
            .map(str::to_owned),
        );
        let wiki = |target, folder| files.resolve(target, LinkStyle::Wiki, folder);
        let inline = |target, folder| files.resolve(target, LinkStyle::Markdown, folder);
        assert_eq!(
            wiki("pasted IMAGE 1.png", "Physics"),
            Some("Attachments/Pasted image 1.png")
        );
        assert_eq!(wiki("a.png", "Physics"), Some("Physics/a.png"));
        assert_eq!(wiki("a.png", "Zoo"), Some("a.png"));
        assert_eq!(wiki("b.png", ""), Some("Zoo/b.png"));
        assert_eq!(wiki("deep/b.png", "Zoo"), Some("Physics/deep/b.png"));
        assert_eq!(wiki("img/c.png", "Zoo"), Some("Zoo/img/c.PNG"));
        assert_eq!(wiki("../a.png", "Physics"), Some("a.png"));
        assert_eq!(wiki("../../a.png", "Physics"), None);
        assert_eq!(wiki("other/b.png", ""), None);
        assert_eq!(inline("a.png", "Physics"), Some("Physics/a.png"));
        assert_eq!(inline("../a.png", "Physics"), Some("a.png"));
        assert_eq!(inline("Physics/a.png", "Zoo"), Some("Physics/a.png"));
        assert_eq!(files.spell("a.png", "Zoo", "").as_deref(), Some("a.png"));
        assert_eq!(
            files.spell("Zoo/b.png", "Physics", "").as_deref(),
            Some("b.png")
        );
        assert_eq!(
            files.spell("Physics/deep/b.png", "", "").as_deref(),
            Some("Physics/deep/b.png")
        );
    }
}
