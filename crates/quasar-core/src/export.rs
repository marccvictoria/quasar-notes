//! Writes a copy of the vault as one zip that other programs can use.
//!
//! The notes and files are in it as they are. Review history comes twice: as a snapshot, so
//! that Quasar can carry on with it, and as JSON anyone can read.

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use serde::Serialize;
use tempfile::NamedTempFile;
use zip::result::ZipError;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, DateTime, ZipWriter};

use crate::error::IoContext;
use crate::import::{check, check_room};
use crate::index::IndexedCard;
use crate::time::{iso, now_ms, stamp};
use crate::vault::{OWN_FOLDER, strip_extension};
use crate::{Error, Result, Workspace};

/// The readable review history, at the top of the zip.
pub const HISTORY_FILE: &str = "review-history.json";

/// What an export would hold.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "types", derive(ts_rs::TS))]
pub struct ExportSize {
    /// How many notes there are.
    pub notes: usize,
    /// Their size in bytes.
    #[cfg_attr(feature = "types", ts(type = "number"))]
    pub notes_size: u64,
    /// How many other files there are.
    pub files: usize,
    /// Their size in bytes.
    #[cfg_attr(feature = "types", ts(type = "number"))]
    pub files_size: u64,
    /// How many reviews were done.
    #[cfg_attr(feature = "types", ts(type = "number"))]
    pub reviews: i64,
    /// The size of the review history in bytes. Zero if there is none to export.
    #[cfg_attr(feature = "types", ts(type = "number"))]
    pub history_size: u64,
}

#[derive(Debug)]
struct Entry {
    path: String,
    source: PathBuf,
    size: u64,
    modified: i64,
}

/// Everything that goes into an export, at one moment.
#[derive(Debug)]
pub struct Plan {
    entries: Vec<Entry>,
    /// Folders, so that empty ones come along.
    folders: Vec<String>,
    /// Small files written for the export.
    texts: Vec<(String, Vec<u8>)>,
    snapshot: Option<(String, NamedTempFile)>,
    skipped: Vec<String>,
    at: i64,
}

/// What came of an export.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Exported {
    /// The size of the zip in bytes.
    pub size: u64,
    /// Notes and files that couldn't be read and aren't in it.
    pub skipped: Vec<String>,
}

#[derive(Serialize)]
struct HistoryOut {
    format: &'static str,
    version: u32,
    exported: String,
    cards: Vec<CardOut>,
    tests: Vec<TestOut>,
}

#[derive(Serialize)]
struct CardOut {
    id: String,
    /// Nothing if the card isn't in any note now.
    note: Option<String>,
    question: Option<String>,
    answer: Option<String>,
    due: String,
    stability_days: f64,
    difficulty: f64,
    times_forgotten: u32,
    reviews: Vec<ReviewOut>,
}

#[derive(Serialize)]
struct ReviewOut {
    at: String,
    day: String,
    answer: &'static str,
}

#[derive(Serialize)]
struct TestOut {
    note: String,
    finished: String,
    correct: i64,
    total: i64,
    answers: Vec<AnswerOut>,
}

#[derive(Serialize)]
struct AnswerOut {
    question_id: String,
    question: Option<String>,
    /// Counted from 0, as in the note.
    picked: i64,
    correct: bool,
}

impl Workspace {
    /// How large an export would be.
    ///
    /// # Errors
    /// If the vault or the database can't be read.
    pub fn export_size(&self) -> Result<ExportSize> {
        let notes = self.vault().list()?.notes;
        let mut size = ExportSize {
            notes: notes.len(),
            notes_size: notes.iter().map(|note| note.size).sum(),
            reviews: self.reviews_done()?,
            history_size: if self.has_no_history()? {
                0
            } else {
                self.history_size()?
            },
            ..ExportSize::default()
        };
        for path in self.vault().files_in("") {
            if let Ok(data) = self.vault().root().join(path).metadata() {
                size.files += 1;
                size.files_size += data.len();
            }
        }
        Ok(size)
    }

    /// Gathers what goes into an export. Writing it can then happen while the vault is in use.
    ///
    /// # Errors
    /// If the vault or the database can't be read.
    pub fn plan_export(&self, files: bool, history: bool) -> Result<Plan> {
        let vault = self.vault();
        let listing = vault.list()?;
        let shown = |path: &PathBuf| {
            let path = path.strip_prefix(vault.root()).unwrap_or(path);
            path.to_string_lossy().into_owned()
        };
        let at = now_ms();
        let mut plan = Plan {
            entries: Vec::new(),
            folders: listing.folders.into_iter().collect(),
            texts: Vec::new(),
            snapshot: None,
            skipped: listing.skipped.iter().map(shown).collect(),
            at,
        };
        let mut paths: Vec<String> = listing.notes.iter().map(|n| n.path.to_string()).collect();
        if files {
            paths.extend(vault.files_in(""));
        }
        for path in paths {
            let data = vault
                .locate_file(&path)
                .and_then(|file| Ok((file.metadata().context("read", &file)?, file)));
            match data {
                Ok((data, source)) => plan.entries.push(Entry {
                    path,
                    source,
                    size: data.len(),
                    modified: data.modified().map_or(at, crate::time::to_ms),
                }),
                Err(_) => plan.skipped.push(path),
            }
        }
        plan.entries.sort_by(|a, b| a.path.cmp(&b.path));
        let order = vault.root().join(OWN_FOLDER).join("order.json");
        if let Ok(order) = std::fs::read(order) {
            plan.texts.push((format!("{OWN_FOLDER}/order.json"), order));
        }
        if history && !self.has_no_history()? {
            let name = format!("{OWN_FOLDER}/backups/{}.db", stamp(at));
            plan.snapshot = Some((name, self.copy_history()?));
            let json = serde_json::to_vec_pretty(&self.readable_history(at)?)
                .map_err(std::io::Error::from)
                .context("write", Path::new(HISTORY_FILE))?;
            // A file of the user's can have this name. It goes first.
            if !plan.entries.iter().any(|entry| entry.path == HISTORY_FILE) {
                plan.texts.push((HISTORY_FILE.to_owned(), json));
            }
        }
        Ok(plan)
    }

    fn readable_history(&self, at: i64) -> Result<HistoryOut> {
        let written: HashMap<String, IndexedCard> = self
            .index()
            .cards()?
            .into_iter()
            .filter_map(|card| Some((card.id.clone()?, card)))
            .collect();
        let past = self.history()?;
        let mut reviews: HashMap<String, Vec<ReviewOut>> = HashMap::new();
        for review in past.reviews {
            reviews.entry(review.card).or_default().push(ReviewOut {
                at: iso(review.at),
                day: review.day,
                answer: match review.rating {
                    1 => "again",
                    2 => "hard",
                    3 => "good",
                    _ => "easy",
                },
            });
        }
        let cards = past.cards.into_iter().map(|(id, schedule)| {
            let card = written.get(&id);
            CardOut {
                note: card.map(|card| card.note.to_string()),
                question: card.map(|card| card.question.clone()),
                answer: card.map(|card| card.answer.clone()),
                due: iso(schedule.due_at),
                stability_days: schedule.stability,
                difficulty: schedule.difficulty,
                times_forgotten: schedule.lapses,
                reviews: reviews.remove(&id).unwrap_or_default(),
                id,
            }
        });
        let tests = past.tests.into_iter().map(|test| TestOut {
            note: test.note,
            finished: iso(test.attempt.finished_at),
            correct: test.attempt.correct,
            total: test.attempt.total,
            answers: test
                .answers
                .into_iter()
                .map(|(id, picked, correct)| AnswerOut {
                    question: written.get(&id).map(|card| card.question.clone()),
                    question_id: id,
                    picked,
                    correct,
                })
                .collect(),
        });
        Ok(HistoryOut {
            format: "quasar-review-history",
            version: 1,
            exported: iso(at),
            cards: cards.collect(),
            tests: tests.collect(),
        })
    }
}

impl Plan {
    /// Writes the zip. It appears under its name when it is complete and replaces what was
    /// there. `progress` gets the bytes read so far and the number to read.
    ///
    /// # Errors
    /// [`Error::Stopped`] if `stop` was set, [`Error::NoRoom`], or if it can't be written.
    /// Nothing is left behind then.
    pub fn write(
        mut self,
        target: &Path,
        stop: &AtomicBool,
        mut progress: impl FnMut(u64, u64),
    ) -> Result<Exported> {
        let folder = match target.parent() {
            Some(folder) if !folder.as_os_str().is_empty() => folder,
            _ => Path::new("."),
        };
        let total = self.entries.iter().map(|entry| entry.size).sum();
        check_room(folder, total)?;
        let mut builder = tempfile::Builder::new();
        builder.prefix(".quasar-");
        #[cfg(unix)]
        builder.permissions(std::os::unix::fs::PermissionsExt::from_mode(0o666));
        let file = builder
            .tempfile_in(folder)
            .context("create a file in", folder)?;
        let failed = |error: ZipError| Error::Io {
            action: "write",
            path: target.to_owned(),
            source: match error {
                ZipError::Io(source) => source,
                error => std::io::Error::other(error),
            },
        };

        let mut zip = ZipWriter::new(BufWriter::new(file));
        let now = options(self.at);
        for folder in &self.folders {
            zip.add_directory(folder.as_str(), now).map_err(failed)?;
        }
        let mut done = 0;
        let mut buffer = vec![0; 256 * 1024];
        for entry in &self.entries {
            check(stop)?;
            let mut source = match File::open(&entry.source) {
                Ok(source) => source,
                // Moved or deleted since, or not for this user to read.
                Err(error) => {
                    tracing::warn!(%error, "left a file out of an export");
                    self.skipped.push(entry.path.clone());
                    continue;
                }
            };
            // Pictures, PDFs and sound are compressed already.
            let method = if strip_extension(&entry.path).is_some() {
                CompressionMethod::Deflated
            } else {
                CompressionMethod::Stored
            };
            let options = options(entry.modified)
                .compression_method(method)
                // With room to spare, as the file can have grown.
                .large_file(entry.size > u64::from(u32::MAX) / 2);
            zip.start_file(entry.path.as_str(), options)
                .map_err(failed)?;
            loop {
                check(stop)?;
                let read = source.read(&mut buffer).context("read", &entry.source)?;
                let part = buffer.get(..read).unwrap_or_default();
                if part.is_empty() {
                    break;
                }
                zip.write_all(part).context("write", target)?;
                done += part.len() as u64;
                progress(done.min(total), total);
            }
        }
        for (path, text) in &self.texts {
            zip.start_file(path.as_str(), now).map_err(failed)?;
            zip.write_all(text).context("write", target)?;
        }
        if let Some((path, snapshot)) = &mut self.snapshot {
            zip.start_file(path.as_str(), now).map_err(failed)?;
            let mut copy = File::open(snapshot.path()).context("read", snapshot.path())?;
            std::io::copy(&mut copy, &mut zip).context("write", target)?;
        }
        let file = zip
            .finish()
            .map_err(failed)?
            .into_inner()
            .map_err(std::io::IntoInnerError::into_error)
            .context("write", target)?;
        file.as_file().sync_all().context("write", target)?;
        let size = file.as_file().metadata().context("read", target)?.len();
        check(stop)?;
        file.persist(target)
            .map_err(|error| error.error)
            .context("write", target)?;
        Ok(Exported {
            size,
            skipped: self.skipped,
        })
    }
}

fn options(modified: i64) -> SimpleFileOptions {
    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .unix_permissions(0o644);
    // Zips have no time zone and can't hold years before 1980.
    let text = stamp(modified);
    let part = |from: usize, to: usize| text.get(from..to).and_then(|t| t.parse::<u16>().ok());
    let small = |from| part(from, from + 2).and_then(|n| u8::try_from(n).ok());
    let time = || {
        DateTime::from_date_and_time(
            part(0, 4)?,
            small(5)?,
            small(8)?,
            small(11)?,
            small(14)?,
            small(17)?,
        )
        .ok()
    };
    match time() {
        Some(time) => options.last_modified_time(time),
        None => options,
    }
}
