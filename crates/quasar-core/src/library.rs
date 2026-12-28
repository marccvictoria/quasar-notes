//! The Library: videos, books, articles and files the user keeps next to the notes.
//!
//! Files are in the vault's `Library` folder. What the user says about them is in the
//! [`Store`](crate::store::Store). [`Workspace`](crate::Workspace) keeps the two together.

use std::fmt::Write as _;
use std::fs::File;
use std::io::{Read, Write};
use std::path::Path;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::error::IoContext;
use crate::vault::{ContentHash, OWN_FOLDER, file_name_for, split_extension};
use crate::{Error, Result};

/// Where files go, relative to the vault.
pub const FOLDER: &str = "Library";
/// Files are read into memory to be shown.
pub const LARGEST_FILE: u64 = 512 * 1024 * 1024;
/// A picture for a card is far below this.
pub const LARGEST_COVER: usize = 4 * 1024 * 1024;
const LONGEST_TEXT: usize = 20_000;
const MOST_PEAKS: usize = 256;

/// An enum stored and sent under a fixed name for each value.
macro_rules! named {
    ($(#[$doc:meta])* $name:ident { $($(#[$each:meta])* $value:ident = $text:literal),* $(,)? }) => {
        $(#[$doc])*
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
        #[serde(rename_all = "lowercase")]
        #[cfg_attr(feature = "types", derive(ts_rs::TS))]
        pub enum $name { $($(#[$each])* $value),* }

        impl $name {
            /// Its name in the database.
            #[must_use]
            pub fn as_str(self) -> &'static str {
                match self { $(Self::$value => $text),* }
            }

            pub(crate) fn from_name(name: &str) -> Option<Self> {
                match name { $($text => Some(Self::$value),)* _ => None }
            }
        }
    };
}

named! {
    /// What an item is.
    Kind {
        /// A video on YouTube or elsewhere.
        Video = "video",
        /// A book.
        Book = "book",
        /// A web page.
        Article = "article",
        /// A PDF file, or a link to one.
        Pdf = "pdf",
        /// Sound: the user's own recording or a file.
        Recording = "recording",
        /// A picture.
        Image = "image",
    }
}

named! {
    /// The color of a card.
    Tint {
        /// No color.
        None = "none",
        /// Amber.
        Amber = "amber",
        /// Coral.
        Coral = "coral",
        /// Rose.
        Rose = "rose",
        /// Violet.
        Violet = "violet",
        /// Blue.
        Blue = "blue",
        /// Green.
        Green = "green",
    }
}

/// What the user can say about an item.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "types", derive(ts_rs::TS))]
pub struct Details {
    /// What it is.
    pub kind: Kind,
    /// Its title.
    pub title: String,
    /// The author or source.
    pub by: String,
    /// What it is about. Nothing means it isn't sorted yet.
    pub topic: Option<String>,
    /// Why it is worth keeping.
    pub note: String,
    /// A web address.
    pub url: Option<String>,
    /// How long it lasts.
    pub seconds: Option<f64>,
    /// Loudness over time, from 0 to 1.
    pub peaks: Option<Vec<f32>>,
    /// The color of its card.
    pub tint: Tint,
    /// Pinned items come first.
    pub pinned: bool,
}

impl Details {
    /// Cuts what is too long and drops numbers that can't be shown.
    pub(crate) fn repair(&mut self) {
        for text in [&mut self.title, &mut self.by, &mut self.note] {
            text.truncate(text.floor_char_boundary(LONGEST_TEXT));
        }
        self.topic = self
            .topic
            .take()
            .map(|topic| topic.trim().to_owned())
            .filter(|topic| !topic.is_empty());
        self.seconds = self.seconds.filter(|s| s.is_finite() && *s >= 0.0);
        if let Some(peaks) = &mut self.peaks {
            peaks.truncate(MOST_PEAKS);
            for peak in peaks {
                *peak = if peak.is_finite() {
                    peak.clamp(0.0, 1.0)
                } else {
                    0.0
                };
            }
        }
    }
}

/// Something in the Library.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "types", derive(ts_rs::TS))]
pub struct LibraryItem {
    /// Never changes.
    pub id: String,
    /// What the user said about it.
    #[serde(flatten)]
    pub details: Details,
    /// Its file, relative to the vault.
    pub file: Option<String>,
    /// True if the file isn't where it should be.
    pub missing: bool,
    /// When it was added, in Unix milliseconds.
    #[cfg_attr(feature = "types", ts(type = "number"))]
    pub added: i64,
}

/// A row of the database.
#[derive(Clone, Debug)]
pub(crate) struct Stored {
    pub item: LibraryItem,
    pub hash: Option<String>,
    pub deleted_at: Option<i64>,
    pub trash_id: Option<String>,
}

/// What a file turned out to be, whatever its name says.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FileType {
    /// How the Library shows it.
    pub kind: Kind,
    /// The extension it gets.
    pub extension: &'static str,
    /// Its media type.
    pub mime: &'static str,
}

/// Recognizes a file by its first bytes. Nothing if the Library can't show it.
///
/// Names can lie, and a web page with the name of a picture must never be treated as one.
#[must_use]
pub fn recognize(start: &[u8]) -> Option<FileType> {
    let is = |kind, extension, mime| {
        Some(FileType {
            kind,
            extension,
            mime,
        })
    };
    let at = |from: usize, what: &[u8]| start.get(from..).is_some_and(|s| s.starts_with(what));
    // Some programs put a few bytes before the header, and every reader accepts that.
    if start.windows(5).take(1024).any(|part| part == b"%PDF-") {
        return is(Kind::Pdf, "pdf", "application/pdf");
    }
    if at(0, b"\x89PNG\r\n\x1a\n") {
        return is(Kind::Image, "png", "image/png");
    }
    if at(0, b"\xff\xd8\xff") {
        return is(Kind::Image, "jpg", "image/jpeg");
    }
    if at(0, b"GIF87a") || at(0, b"GIF89a") {
        return is(Kind::Image, "gif", "image/gif");
    }
    if at(0, b"RIFF") && at(8, b"WEBP") {
        return is(Kind::Image, "webp", "image/webp");
    }
    if at(0, b"RIFF") && at(8, b"WAVE") {
        return is(Kind::Recording, "wav", "audio/wav");
    }
    if at(0, b"OggS") {
        return is(Kind::Recording, "ogg", "audio/ogg");
    }
    if at(0, b"fLaC") {
        return is(Kind::Recording, "flac", "audio/flac");
    }
    if at(4, b"ftypM4A") || at(4, b"ftypM4B") || (at(4, b"ftyp") && only_sound(start)) {
        return is(Kind::Recording, "m4a", "audio/mp4");
    }
    if at(0, b"\x1a\x45\xdf\xa3") && start.windows(4).any(|part| part == b"webm") {
        return is(Kind::Recording, "webm", "audio/webm");
    }
    // A tag, or a frame of MPEG layer 3.
    let frame = matches!(start, [0xff, second, ..] if second & 0xe6 == 0xe2);
    if at(0, b"ID3") || frame {
        return is(Kind::Recording, "mp3", "audio/mpeg");
    }
    None
}

/// True for an MP4 that lists its tracks near the start and has no pictures, such as a
/// recording made by the web view.
fn only_sound(start: &[u8]) -> bool {
    let mut rest = start;
    while let Some((size, from)) = rest.split_first_chunk::<4>() {
        let size = u32::from_be_bytes(*size) as usize;
        if from.starts_with(b"moov") {
            return rest.get(..size).is_some_and(|tracks| {
                let has = |what: &[u8]| tracks.windows(4).any(|part| part == what);
                has(b"soun") && !has(b"vide")
            });
        }
        // No box is smaller than its own head.
        match rest.get(size..) {
            Some(next) if size >= 8 => rest = next,
            _ => return false,
        }
    }
    false
}

/// What a recording is written as. Not every web view can make both.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[cfg_attr(feature = "types", derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub enum SoundFormat {
    /// Opus in WebM.
    Webm,
    /// Opus or AAC in MP4.
    Mp4,
}

impl SoundFormat {
    pub(crate) fn extension(self) -> &'static str {
        match self {
            Self::Webm => "webm",
            Self::Mp4 => "m4a",
        }
    }
}

/// What a file claims to be. Only its contents say whether that is true.
pub(crate) fn kind_by_name(path: &str) -> Option<Kind> {
    let name = path.rsplit('/').next().unwrap_or(path);
    let extension = split_extension(name).1.to_ascii_lowercase();
    Some(match extension.as_str() {
        ".pdf" => Kind::Pdf,
        ".png" | ".jpg" | ".jpeg" | ".gif" | ".webp" => Kind::Image,
        ".mp3" | ".m4a" | ".ogg" | ".oga" | ".opus" | ".wav" | ".flac" | ".webm" => Kind::Recording,
        _ => return None,
    })
}

/// Enough to find the tracks of a recording.
const START: usize = 4096;

pub(crate) fn recognize_file(file: &Path) -> Result<Option<FileType>> {
    let mut start = Vec::with_capacity(START);
    File::open(file)
        .and_then(|open| open.take(START as u64).read_to_end(&mut start))
        .context("read", file)?;
    Ok(recognize(&start))
}

pub(crate) fn hash_file(file: &Path) -> Result<ContentHash> {
    let mut hasher = Sha256::new();
    File::open(file)
        .and_then(|mut open| std::io::copy(&mut open, &mut Hashing(&mut hasher)))
        .context("read", file)?;
    Ok(finish(hasher))
}

struct Hashing<'a>(&'a mut Sha256);
impl Write for Hashing<'_> {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.update(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn finish(hasher: Sha256) -> ContentHash {
    let text = hasher.finalize().iter().fold(String::new(), |mut text, b| {
        let _ = write!(text, "{b:02x}"); // Writing to a string can't fail.
        text
    });
    ContentHash::from_stored(text)
}

/// A copy of a file on its way into the vault. Dropping it deletes the copy.
#[derive(Debug)]
pub struct Staged {
    pub(crate) copy: tempfile::NamedTempFile,
    pub(crate) hash: ContentHash,
    pub(crate) found: FileType,
    /// The file name without its extension, safe on every system.
    pub(crate) name: String,
    pub(crate) full_name: String,
}

/// Checks a file from anywhere on the computer and copies it next to the vault's own files.
///
/// Apart from [`Workspace`](crate::Workspace), so that copying a large file doesn't hold
/// everything else up.
///
/// # Errors
/// [`Error::UnsupportedFile`] if the Library can't show it, and [`Error::TooLarge`].
pub fn stage(root: &Path, source: &Path) -> Result<Staged> {
    let shown = source.file_name().map_or_else(
        || source.display().to_string(),
        |name| name.to_string_lossy().into_owned(),
    );
    let from = File::open(source).context("read", source)?;
    let data = from.metadata().context("read", source)?;
    if !data.is_file() {
        return Err(Error::UnsupportedFile(shown));
    }
    if data.len() > LARGEST_FILE {
        return Err(Error::TooLarge(shown));
    }
    take_copy(root, from, source, shown)
}

/// Like [`stage`], for something that was pasted or dropped and has no file of its own.
///
/// # Errors
/// See [`stage`].
pub fn stage_bytes(root: &Path, name: &str, bytes: &[u8]) -> Result<Staged> {
    // The name comes from another program and only counts as text.
    let shown = name.rsplit(['/', '\\']).next().unwrap_or(name).to_owned();
    let source = Path::new(&shown);
    take_copy(root, bytes, source, shown.clone())
}

fn take_copy(root: &Path, mut from: impl Read, source: &Path, shown: String) -> Result<Staged> {
    let mut start = Vec::with_capacity(START);
    from.by_ref()
        .take(START as u64)
        .read_to_end(&mut start)
        .context("read", source)?;
    let found = recognize(&start).ok_or_else(|| Error::UnsupportedFile(shown.clone()))?;

    let scratch = root.join(OWN_FOLDER).join("tmp");
    std::fs::create_dir_all(&scratch).context("create", &scratch)?;
    let mut builder = tempfile::Builder::new();
    builder.prefix(".quasar-");
    #[cfg(unix)]
    builder.permissions(std::os::unix::fs::PermissionsExt::from_mode(0o666));
    let mut copy = builder
        .tempfile_in(&scratch)
        .context("create a file in", &scratch)?;
    let mut from = start.as_slice().chain(from);
    let mut hasher = Sha256::new();
    let mut buffer = vec![0; 256 * 1024];
    let mut total = 0;
    loop {
        let read = from.read(&mut buffer).context("read", source)?;
        let part = buffer.get(..read).unwrap_or_default();
        if part.is_empty() {
            break;
        }
        total += part.len() as u64;
        // It may have grown since it was measured.
        if total > LARGEST_FILE {
            return Err(Error::TooLarge(shown));
        }
        hasher.update(part);
        copy.write_all(part).context("write", copy.path())?;
    }
    copy.as_file().sync_all().context("write", copy.path())?;
    Ok(Staged {
        copy,
        hash: finish(hasher),
        found,
        name: file_name_for(split_extension(&shown).0),
        full_name: shown,
    })
}

/// The details a file starts with.
pub(crate) fn details_of(found: FileType, stem: &str, full_name: &str) -> Details {
    let title = stem
        .split(['-', '_', ' '])
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    Details {
        kind: found.kind,
        title,
        by: if found.kind == Kind::Image {
            String::new()
        } else {
            full_name.to_owned()
        },
        topic: None,
        note: String::new(),
        url: None,
        seconds: None,
        peaks: None,
        tint: Tint::None,
        pinned: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_files_by_what_is_in_them() {
        for (start, extension) in [
            (&b"%PDF-1.7\n"[..], "pdf"),
            (b"\x00\x00junk%PDF-1.4", "pdf"),
            (b"\x89PNG\r\n\x1a\n....", "png"),
            (b"\xff\xd8\xff\xe0", "jpg"),
            (b"GIF89a", "gif"),
            (b"RIFF\0\0\0\0WEBPVP8 ", "webp"),
            (b"RIFF\0\0\0\0WAVEfmt ", "wav"),
            (b"OggS\0", "ogg"),
            (b"fLaC", "flac"),
            (b"\0\0\0\x20ftypM4A ", "m4a"),
            (b"\0\0\0\x10ftypmp42\0\0\0\0\0\0\0\x10moov..soun..", "m4a"),
            (b"\x1a\x45\xdf\xa3\x9fB\x82\x84webm", "webm"),
            (b"ID3\x04", "mp3"),
            (b"\xff\xfb\x90\x64", "mp3"),
        ] {
            assert_eq!(recognize(start).map(|f| f.extension), Some(extension));
        }
        for other in [
            &b""[..],
            b"\xff",
            b"<!doctype html><script>",
            b"<svg xmlns=",
            b"PK\x03\x04",
            b"MZ\x90",
            b"\x7fELF",
            b"RIFF\0\0\0\0AVI ",
            b"\0\0\0\x20ftypisom",
        ] {
            assert_eq!(recognize(other), None, "{other:?}");
        }
    }
}
