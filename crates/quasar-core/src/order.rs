//! The order the user dragged notes and folders into.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// For each rearranged folder, the names in it from top to bottom. Folders end in `/`.
///
/// A folder without an entry is sorted by name. Names that no longer exist are kept, so
/// something restored from the trash gets its old place back.
///
/// When the user goes back to sorting by name, their order waits under the folder's path with
/// a `/` after it, which no folder has. Older versions leave such an entry alone.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Order(BTreeMap<String, Vec<String>>);

impl Order {
    /// The folders that have an order of their own.
    #[must_use]
    pub fn folders(&self) -> &BTreeMap<String, Vec<String>> {
        &self.0
    }

    /// Sets a folder's order. An empty list goes back to sorting by name.
    pub(crate) fn set(&mut self, folder: &str, names: Vec<String>) {
        if names.is_empty() {
            self.0.remove(folder);
        } else {
            self.0.insert(folder.to_owned(), names);
        }
    }

    /// Follows a renamed or moved item. Paths of folders end in `/`.
    /// Returns false if there was nothing to change.
    pub(crate) fn follow(&mut self, from: &str, to: &str) -> bool {
        let before = self.clone();
        let (old_folder, old_name) = split(from);
        let (new_folder, new_name) = split(to);
        for key in [old_folder.to_owned(), format!("{old_folder}/")] {
            let Some(names) = self.0.get_mut(&key) else {
                continue;
            };
            if old_folder == new_folder {
                for name in names.iter_mut().filter(|name| *name == old_name) {
                    new_name.clone_into(name);
                }
            } else {
                names.retain(|name| name != old_name);
            }
        }
        if from.ends_with('/') {
            let (old, new) = (from.trim_end_matches('/'), to.trim_end_matches('/'));
            self.0 = std::mem::take(&mut self.0)
                .into_iter()
                .map(|(folder, names)| {
                    let moved = moved_path(&folder, old, new);
                    (moved.unwrap_or(folder), names)
                })
                .collect();
        }
        *self != before
    }
}

fn split(path: &str) -> (&str, &str) {
    let end = path.trim_end_matches('/').len();
    path[..end]
        .rfind('/')
        .map_or(("", path), |at| (&path[..at], &path[at + 1..]))
}

/// Where a path ends up when the folder `from` becomes `to`. Nothing if it isn't inside.
pub(crate) fn moved_path(path: &str, from: &str, to: &str) -> Option<String> {
    let rest = path.strip_prefix(from)?;
    (rest.is_empty() || rest.starts_with('/')).then(|| format!("{to}{rest}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn order(entries: &[(&str, &[&str])]) -> Order {
        Order(
            entries
                .iter()
                .map(|(folder, names)| {
                    let names = names.iter().map(ToString::to_string).collect();
                    ((*folder).to_owned(), names)
                })
                .collect(),
        )
    }

    #[test]
    fn follows_what_moves() {
        let start = order(&[
            ("", &["B/", "A/"]),
            ("A", &["x.md", "C/"]),
            ("A/C", &["y.md"]),
        ]);
        let mut renamed = start.clone();
        assert!(renamed.follow("A/", "Z/"));
        assert_eq!(
            renamed,
            order(&[
                ("", &["B/", "Z/"]),
                ("Z", &["x.md", "C/"]),
                ("Z/C", &["y.md"])
            ])
        );
        let mut moved = start.clone();
        assert!(moved.follow("A/C/", "B/C/"));
        assert_eq!(
            moved,
            order(&[("", &["B/", "A/"]), ("A", &["x.md"]), ("B/C", &["y.md"])])
        );
        let mut waiting = order(&[("/", &["A/"]), ("A/", &["x.md"])]);
        assert!(waiting.follow("A/x.md", "A/y.md"));
        assert!(waiting.follow("A/", "Z/"));
        assert_eq!(waiting, order(&[("/", &["Z/"]), ("Z/", &["y.md"])]));
        let mut note = start.clone();
        assert!(note.follow("A/x.md", "A/new.md"));
        assert_eq!(note.0["A"], ["new.md", "C/"]);
        assert!(!start.clone().follow("Other/x.md", "Other/y.md"));
        assert_eq!(moved_path("AB/x", "A", "Z"), None);
    }
}
