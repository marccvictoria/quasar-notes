//! What is known about newer versions of Quasar. Fetching and installing them is up to the app.

use serde::{Deserialize, Serialize};

const MOST_LINES: usize = 60;
const LONGEST_LINE: usize = 400;

/// What changed in a version. The text comes from the network, so it is only ever shown as text.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
#[cfg_attr(feature = "types", derive(ts_rs::TS))]
pub struct ReleaseNotes {
    /// For example `0.2.0`.
    pub version: String,
    /// The day it was released, as `2026-12-28`. Nothing while it is still being made.
    pub date: Option<String>,
    /// What is new, a sentence each.
    pub added: Vec<String>,
    /// What was wrong before, a sentence each.
    pub fixed: Vec<String>,
}

impl ReleaseNotes {
    /// Cuts what would be too long to show.
    #[must_use]
    pub fn trimmed(mut self) -> Self {
        for lines in [&mut self.added, &mut self.fixed] {
            lines.truncate(MOST_LINES);
            for line in lines {
                if line.chars().count() > LONGEST_LINE {
                    *line = line.chars().take(LONGEST_LINE).collect();
                }
            }
        }
        if self.date.as_ref().is_some_and(|date| date.len() != 10) {
            self.date = None;
        }
        self
    }
}

/// The last time Quasar asked for a newer version.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "types", derive(ts_rs::TS))]
pub struct LastCheck {
    /// In Unix milliseconds.
    #[cfg_attr(feature = "types", ts(type = "number"))]
    pub at: i64,
    /// The newer version, if there was one.
    pub found: Option<ReleaseNotes>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cuts_what_is_too_long() {
        let notes = ReleaseNotes {
            version: "1.0.0".to_owned(),
            date: Some("soon".to_owned()),
            added: vec!["é".repeat(1000); 100],
            fixed: vec!["Short.".to_owned()],
        }
        .trimmed();
        assert_eq!(notes.date, None);
        assert_eq!(notes.added.len(), MOST_LINES);
        assert_eq!(notes.added[0].chars().count(), LONGEST_LINE);
        assert_eq!(notes.fixed, ["Short."]);
    }
}
