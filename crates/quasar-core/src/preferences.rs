//! Choices that belong to this computer and not to a vault: looks, name, recent vaults.

use std::collections::BTreeMap;
use std::fs;
use std::io::{ErrorKind, Write as _};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::Result;
use crate::error::IoContext;
use crate::updates::LastCheck;

const MOST_RECENT: usize = 8;
/// Far more than there are actions, and longer than any of their keys.
const MOST_SHORTCUTS: usize = 64;
const LONGEST_SHORTCUT: usize = 40;
/// A photo is stored as a 192 pixel square, which is far below this.
const LARGEST_PHOTO: usize = 400 * 1024;

/// Everything in `settings.json`. Missing or unknown entries never stop it from loading.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    /// What the user chose in Settings.
    pub preferences: Preferences,
    /// Vaults opened before, latest first.
    pub recent: Vec<PathBuf>,
    /// The last time Quasar asked for a newer version.
    pub last_check: Option<LastCheck>,
}

/// A color for each stage of a note, as `#rrggbb`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
#[cfg_attr(feature = "types", derive(ts_rs::TS))]
pub struct StageColors {
    /// Quick thoughts.
    pub fleeting: String,
    /// Notes on something read or watched.
    pub literature: String,
    /// Finished ideas.
    pub permanent: String,
    /// Notes about a day.
    pub daily: String,
}

impl Default for StageColors {
    fn default() -> Self {
        Self {
            fleeting: "#e5604d".to_owned(),
            literature: "#3f8cf5".to_owned(),
            permanent: "#2e9e5b".to_owned(),
            daily: "#8f6bf0".to_owned(),
        }
    }
}

/// What the constellation shows.
#[allow(clippy::struct_excessive_bools)] // Each is a switch of its own in Settings.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
#[cfg_attr(feature = "types", derive(ts_rs::TS))]
pub struct SkyOptions {
    /// Lines between notes that link to each other.
    pub links: bool,
    /// A mark for each folder, with lines to the notes in it.
    pub folders: bool,
    /// Notes that no other note is linked with.
    pub loose: bool,
    /// Names under the stars. Without this, only around the star that is pointed at.
    pub names: bool,
    /// How large the stars are.
    #[cfg_attr(feature = "types", ts(type = "'small' | 'medium' | 'large'"))]
    pub size: String,
    /// The specks in the background.
    pub dust: bool,
    /// A comet wherever the empty sky is clicked.
    pub comets: bool,
    /// Let the sky grow the first time it is seen after a start.
    pub animate: bool,
}

impl Default for SkyOptions {
    fn default() -> Self {
        Self {
            links: true,
            folders: false,
            loose: true,
            names: true,
            size: "medium".to_owned(),
            dust: true,
            comets: true,
            animate: true,
        }
    }
}

/// What the user chose in Settings.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
#[cfg_attr(feature = "types", derive(ts_rs::TS))]
pub struct Preferences {
    /// `light`, `dark` or `system`.
    #[cfg_attr(feature = "types", ts(type = "'light' | 'dark' | 'system'"))]
    pub appearance: String,
    /// The color theme.
    #[cfg_attr(feature = "types", ts(type = "'quasar' | 'ember' | 'nebula'"))]
    pub family: String,
    /// The accent color, as `#rrggbb`.
    pub accent: String,
    /// Open the hidden sidebar when the pointer touches the edge.
    pub hover: bool,
    /// Let panels that float show what is behind them.
    pub glass: bool,
    /// How many new cards to bring in each day. Nothing means all at once.
    pub new_cards: Option<u32>,
    /// Bring each card back on the day it would be forgotten. Without this, nothing is due.
    pub schedule: bool,
    /// Play an animation after the last card or a finished test.
    pub celebrate: bool,
    /// List the notes that link to the open one.
    pub backlinks: bool,
    /// Show the Atomic folder.
    pub atomic: bool,
    /// Show the folder with the notes' pictures.
    pub attachments: bool,
    /// Color the icons of notes that have a stage.
    pub show_stages: bool,
    /// The colors for that.
    pub stage_colors: StageColors,
    /// What the constellation shows.
    pub constellation: SkyOptions,
    /// The highlighter used last in a PDF, as `#rrggbb`.
    pub marker: String,
    /// Shortcuts the user changed, by action: `Ctrl+K`, or nothing for an action without one.
    /// The interface knows the actions and leaves out what can't work.
    #[cfg_attr(feature = "types", ts(type = "Record<string, string | null>"))]
    pub shortcuts: BTreeMap<String, Option<String>>,
    /// How the Library shows its items.
    #[cfg_attr(feature = "types", ts(type = "'grid' | 'list' | 'shelf'"))]
    pub library_layout: String,
    /// What the Library groups its items by. `topic` follows the order of the bookshelf, which is
    /// by topic until the user changes it.
    #[cfg_attr(feature = "types", ts(type = "'none' | 'topic' | 'kind'"))]
    pub library_group: String,
    /// Ask for a newer version once a day.
    pub check_updates: bool,
    /// The user's name.
    pub name: String,
    /// Show the avatar in the sidebar and on the dashboard.
    pub show_avatar: bool,
    /// The painted avatar. An unknown one shows as the first.
    pub avatar: String,
    /// The time of day in the window behind it. `clock` follows this computer's.
    #[cfg_attr(
        feature = "types",
        ts(type = "'clock' | 'morning' | 'day' | 'evening' | 'night'")
    )]
    pub avatar_light: String,
    /// A photo to use instead, as a data URL.
    pub photo: Option<String>,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            appearance: "light".to_owned(),
            family: "quasar".to_owned(),
            accent: "#f59a23".to_owned(),
            hover: true,
            glass: true,
            new_cards: Some(20),
            schedule: true,
            celebrate: true,
            backlinks: true,
            atomic: false,
            attachments: false,
            show_stages: true,
            stage_colors: StageColors::default(),
            constellation: SkyOptions::default(),
            marker: "#ffd84d".to_owned(),
            shortcuts: BTreeMap::new(),
            library_layout: "grid".to_owned(),
            library_group: "none".to_owned(),
            // Quasar only goes online when the user asks it to.
            check_updates: false,
            name: String::new(),
            show_avatar: true,
            avatar: "glasses".to_owned(),
            avatar_light: "clock".to_owned(),
            photo: None,
        }
    }
}

impl Preferences {
    /// Replaces values the interface couldn't use. The file may have been edited by hand.
    fn repair(&mut self) {
        let usual = Self::default();
        if !["light", "dark", "system"].contains(&self.appearance.as_str()) {
            self.appearance = usual.appearance;
        }
        if !["quasar", "ember", "nebula"].contains(&self.family.as_str()) {
            self.family = usual.family;
        }
        if !["grid", "list", "shelf"].contains(&self.library_layout.as_str()) {
            self.library_layout = usual.library_layout;
        }
        if !["none", "topic", "kind"].contains(&self.library_group.as_str()) {
            self.library_group = usual.library_group;
        }
        if !["clock", "morning", "day", "evening", "night"].contains(&self.avatar_light.as_str()) {
            self.avatar_light = usual.avatar_light;
        }
        if !["small", "medium", "large"].contains(&self.constellation.size.as_str()) {
            self.constellation.size = usual.constellation.size;
        }
        let (colors, known) = (&mut self.stage_colors, usual.stage_colors);
        for (color, usual) in [
            (&mut self.accent, usual.accent),
            (&mut self.marker, usual.marker),
            (&mut colors.fleeting, known.fleeting),
            (&mut colors.literature, known.literature),
            (&mut colors.permanent, known.permanent),
            (&mut colors.daily, known.daily),
        ] {
            if !color.strip_prefix('#').is_some_and(is_color) {
                *color = usual;
            }
        }
        self.shortcuts.retain(|action, keys| {
            action.len() <= LONGEST_SHORTCUT
                && keys
                    .as_ref()
                    .is_none_or(|keys| keys.len() <= LONGEST_SHORTCUT)
        });
        if self.shortcuts.len() > MOST_SHORTCUTS {
            self.shortcuts.clear();
        }
        self.name = self.name.chars().take(40).collect();
        if self.photo.as_ref().is_some_and(|photo| {
            photo.len() > LARGEST_PHOTO || !photo.starts_with("data:image/jpeg;base64,")
        }) {
            self.photo = None;
        }
    }
}

/// True for six hexadecimal digits.
pub(crate) fn is_color(digits: &str) -> bool {
    digits.len() == 6 && digits.bytes().all(|b| b.is_ascii_hexdigit())
}

impl Settings {
    /// Reads the file. A damaged one is set aside and the defaults are used, because
    /// settings must never keep the app from starting.
    #[must_use]
    pub fn load(file: &Path) -> Self {
        let bytes = match fs::read(file) {
            Ok(bytes) => bytes,
            Err(error) => {
                if error.kind() != ErrorKind::NotFound {
                    tracing::warn!(%error, "could not read the settings");
                }
                return Self::default();
            }
        };
        let mut settings: Self = serde_json::from_slice(&bytes).unwrap_or_else(|error| {
            tracing::warn!(%error, "set damaged settings aside");
            let _ = fs::rename(file, file.with_extension("damaged.json"));
            Self::default()
        });
        settings.preferences.repair();
        settings
    }

    /// Writes the file in one step.
    ///
    /// # Errors
    /// If it can't be written.
    pub fn save(&self, file: &Path) -> Result<()> {
        write_json(file, self)
    }

    /// Changes the preferences. Unusable values are replaced by the defaults.
    pub fn set_preferences(&mut self, mut preferences: Preferences) {
        preferences.repair();
        self.preferences = preferences;
    }

    /// Puts a vault at the top of the list.
    pub fn remember(&mut self, vault: &Path) {
        self.recent.retain(|known| known != vault);
        self.recent.insert(0, vault.to_owned());
        self.recent.truncate(MOST_RECENT);
    }

    /// Takes a vault off the list. Its folder stays as it is.
    pub fn forget(&mut self, vault: &Path) {
        self.recent.retain(|known| known != vault);
    }
}

/// Writes a file outside the vault so that a crash leaves either the old or the new one.
pub(crate) fn write_json(file: &Path, value: &impl Serialize) -> Result<()> {
    let folder = file.parent().unwrap_or(Path::new("."));
    fs::create_dir_all(folder).context("create", folder)?;
    let mut new = tempfile::NamedTempFile::new_in(folder).context("create a file in", folder)?;
    serde_json::to_writer_pretty(&mut new, value)
        .map_err(std::io::Error::from)
        .and_then(|()| new.flush())
        .and_then(|()| new.as_file().sync_all())
        .context("write", file)?;
    crate::vault::replace(new, file)
        .map_err(|error| error.error)
        .context("write", file)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn survives_anything_in_the_file() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("deep/settings.json");
        assert_eq!(Settings::load(&file), Settings::default());

        let mut settings = Settings::default();
        settings.preferences.name = "Ada".to_owned();
        settings.preferences.shortcuts = BTreeMap::from([
            ("search".to_owned(), Some("Ctrl+P".to_owned())),
            ("back".to_owned(), None),
        ]);
        settings.remember(Path::new("/a"));
        settings.remember(Path::new("/b"));
        settings.remember(Path::new("/a"));
        settings.save(&file).unwrap();
        assert_eq!(Settings::load(&file), settings);
        assert_eq!(settings.recent, [PathBuf::from("/a"), "/b".into()]);
        settings.forget(Path::new("/b"));
        settings.forget(Path::new("/unknown"));
        assert_eq!(settings.recent, [PathBuf::from("/a")]);

        fs::write(
            &file,
            r##"{"preferences":{"accent":"red; }","appearance":"x","photo":"https://example.com/a.png","glass":false,"newCards":null,"schedule":false,"marker":"url(x)","avatarLight":"noon","constellation":{"folders":true,"size":"huge"},"stageColors":{"daily":"#123456","fleeting":"no"}},"later":1}"##,
        )
        .unwrap();
        let repaired = Settings::load(&file).preferences;
        assert_eq!(
            repaired,
            Preferences {
                glass: false,
                new_cards: None,
                schedule: false,
                constellation: SkyOptions {
                    folders: true,
                    ..SkyOptions::default()
                },
                stage_colors: StageColors {
                    daily: "#123456".to_owned(),
                    ..StageColors::default()
                },
                ..Preferences::default()
            }
        );

        fs::write(&file, "{broken").unwrap();
        assert_eq!(Settings::load(&file), Settings::default());
        assert!(folder.path().join("deep/settings.damaged.json").exists());
    }
}
