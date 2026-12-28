//! Interactive blocks the user has run on this computer.
//!
//! A block runs by itself only if its exact code is in this list. The list is kept outside
//! the vault and its backups: a vault from somebody else must not be able to bring its own
//! approval. Losing it costs one press of Run per block.

use std::collections::BTreeSet;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::preferences::write_json;
use crate::vault::ContentHash;

/// What happens when a note with a block opens.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
#[cfg_attr(feature = "types", derive(ts_rs::TS), ts(export))]
pub enum Standing {
    /// The code never ran here. It waits for the user.
    New,
    /// The user ran exactly this code before. It runs by itself.
    Ran,
    /// The code froze Quasar or used too much memory. It waits for the user.
    Off,
}

/// The list, by the hash of each block's code.
#[derive(Debug)]
pub struct Known {
    file: PathBuf,
    list: List,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct List {
    ran: BTreeSet<String>,
    off: BTreeSet<String>,
}

fn hash(code: &str) -> String {
    ContentHash::of(code.as_bytes()).as_str().to_owned()
}

impl Known {
    /// Reads the list. One that can't be read counts as empty, so every block asks again.
    #[must_use]
    pub fn load(file: PathBuf) -> Self {
        let list = std::fs::read(&file)
            .ok()
            .and_then(|json| serde_json::from_slice(&json).ok())
            .unwrap_or_default();
        Self { file, list }
    }

    /// Whether exactly this code may run by itself.
    #[must_use]
    pub fn standing(&self, code: &str) -> Standing {
        let hash = hash(code);
        // A damaged list could hold a block twice. Waiting is the safe answer.
        if self.list.off.contains(&hash) {
            Standing::Off
        } else if self.list.ran.contains(&hash) {
            Standing::Ran
        } else {
            Standing::New
        }
    }

    /// Remembers that the user ran this code.
    ///
    /// # Errors
    /// If the list can't be written. It still counts until the app closes.
    pub fn allow(&mut self, code: &str) -> Result<()> {
        let hash = hash(code);
        let was_off = self.list.off.remove(&hash);
        if self.list.ran.insert(hash) || was_off {
            write_json(&self.file, &self.list)?;
        }
        Ok(())
    }

    /// Stops this code from running by itself until the user runs it again.
    ///
    /// # Errors
    /// If the list can't be written. It still counts until the app closes.
    pub fn turn_off(&mut self, code: &str) -> Result<()> {
        let hash = hash(code);
        self.list.ran.remove(&hash);
        if self.list.off.insert(hash) {
            write_json(&self.file, &self.list)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remembers_exactly_the_code_that_ran() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("deep/blocks.json");
        let mut known = Known::load(file.clone());
        assert_eq!(known.standing("<p>a</p>"), Standing::New);
        known.allow("<p>a</p>").unwrap();
        known.allow("<p>a</p>").unwrap();

        let known = Known::load(file.clone());
        assert_eq!(known.standing("<p>a</p>"), Standing::Ran);
        assert_eq!(known.standing("<p>a</p> "), Standing::New);
        assert_eq!(known.standing(""), Standing::New);
        assert!(!std::fs::read_to_string(file).unwrap().contains("<p>"));
    }

    #[test]
    fn a_block_that_was_turned_off_stays_off_until_it_runs_again() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("blocks.json");
        let mut known = Known::load(file.clone());
        known.allow("loop").unwrap();
        known.turn_off("loop").unwrap();
        let mut known = Known::load(file.clone());
        assert_eq!(known.standing("loop"), Standing::Off);
        known.allow("loop").unwrap();
        assert_eq!(Known::load(file).standing("loop"), Standing::Ran);
    }

    #[test]
    fn a_damaged_list_approves_nothing() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("blocks.json");
        for damage in ["{broken", "{}", "[1]", "", r#"{"ran":[1],"off":[]}"#] {
            std::fs::write(&file, damage).unwrap();
            let mut known = Known::load(file.clone());
            assert_eq!(known.standing("a"), Standing::New);
            known.allow("a").unwrap();
            assert_eq!(Known::load(file.clone()).standing("a"), Standing::Ran);
        }
    }
}
