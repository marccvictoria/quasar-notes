use std::path::{Path, PathBuf};

/// The result of a fallible operation in this crate.
pub type Result<T, E = Error> = std::result::Result<T, E>;

/// Everything that can go wrong in this crate.
///
/// Messages name files but never contain note text, so they are safe to log.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum Error {
    /// The path is absolute, hidden, climbs out of its folder or isn't a note.
    #[error("{0:?} is not a valid path inside a vault")]
    InvalidPath(String),
    /// The name has characters that files or links can't have.
    #[error("{0:?} can't be used as a name")]
    InvalidName(String),
    /// The path goes through a link that leads somewhere else.
    #[error("{0} leads outside the vault")]
    OutsideVault(String),
    /// Nothing is there.
    #[error("{0} does not exist")]
    NotFound(String),
    /// Something is already there.
    #[error("{0} already exists")]
    AlreadyExists(String),
    /// The file isn't UTF-8.
    #[error("{0} is not plain text")]
    NotText(String),
    /// The file is too large to open.
    #[error("{0} is too large to open")]
    TooLarge(String),
    /// The Library can't show this kind of file.
    #[error("{0} is not a PDF, picture or sound")]
    UnsupportedFile(String),
    /// The zip is damaged or uses something Quasar can't read.
    #[error("{0} can't be unpacked")]
    BadArchive(String),
    /// The zip needs a password.
    #[error("{0} is locked with a password")]
    LockedArchive(String),
    /// Unpacked, the zip would be larger than Quasar accepts.
    #[error("{0} unpacks to more than is allowed")]
    ArchiveTooLarge(String),
    /// There are more files than Quasar takes in at once, or folders too deep inside each other.
    #[error("{0} holds too many files or folders")]
    TooMany(String),
    /// There is nothing to import.
    #[error("{0} holds no notes or files that can be imported")]
    NothingToImport(String),
    /// The folder to import is the vault, is in it, or has it inside.
    #[error("{0} and the vault overlap")]
    OwnVault(String),
    /// Quasar puts notes there by itself, so the folder has to stay.
    #[error("{0} can't be moved, renamed or deleted")]
    KeptFolder(String),
    /// The disk has too little room. Nothing was written.
    #[error("{needed} bytes are needed and {free} are free")]
    NoRoom {
        /// How much is needed, in bytes.
        needed: u64,
        /// How much there is, in bytes.
        free: u64,
    },
    /// The user stopped it.
    #[error("stopped")]
    Stopped,
    /// The file changed after it was read. Nothing was written.
    #[error("{0} changed on disk")]
    Conflict(String),
    /// The requested change couldn't be made without risking the rest of the note. Nothing was written.
    #[error("{path} was left alone: {reason}")]
    UnsafeEdit {
        /// The note.
        path: String,
        /// Why the edit was refused.
        reason: &'static str,
    },
    /// The database was written by a later version of Quasar.
    #[error("{path} needs a newer version of Quasar (it uses format {found}, this version knows {known})", path = path.display())]
    NewerDatabase {
        /// The database file.
        path: PathBuf,
        /// Its format.
        found: i64,
        /// The newest format this version can read.
        known: i64,
    },
    /// The file isn't a Quasar database, or it is damaged.
    #[error("{path} is damaged or is not a Quasar file", path = .0.display())]
    Damaged(PathBuf),
    /// Reading or writing failed.
    #[error("could not {action} {path}: {source}", path = path.display())]
    Io {
        /// What was being done, as a verb.
        action: &'static str,
        /// The file or folder.
        path: PathBuf,
        /// The system's reason.
        source: std::io::Error,
    },
    /// A database operation failed.
    #[error("database error: {0}")]
    Database(#[from] rusqlite::Error),
    /// The date doesn't exist or doesn't fit the time that came with it.
    #[error("{0:?} is not today's date")]
    InvalidDate(String),
    /// The next date for a card couldn't be worked out.
    #[error("could not schedule a card: {0}")]
    Schedule(#[from] fsrs::FSRSError),
    /// The system couldn't watch the vault for changes.
    #[error("could not watch the vault: {0}")]
    Watch(#[from] notify::Error),
    /// The system's random number source failed.
    #[error("could not create an ID: {0}")]
    Random(#[from] getrandom::Error),
}

impl Error {
    /// A stable name the interface can match on to choose its own wording.
    #[must_use]
    pub fn code(&self) -> &'static str {
        match self {
            Self::InvalidPath(_) => "invalid_path",
            Self::InvalidName(_) => "invalid_name",
            Self::OutsideVault(_) => "outside_vault",
            Self::NotFound(_) => "not_found",
            Self::AlreadyExists(_) => "already_exists",
            Self::NotText(_) => "not_text",
            Self::TooLarge(_) => "too_large",
            Self::UnsupportedFile(_) => "unsupported_file",
            Self::BadArchive(_) => "bad_archive",
            Self::LockedArchive(_) => "locked_archive",
            Self::ArchiveTooLarge(_) => "archive_too_large",
            Self::TooMany(_) => "too_many",
            Self::NothingToImport(_) => "nothing_to_import",
            Self::OwnVault(_) => "own_vault",
            Self::KeptFolder(_) => "kept_folder",
            Self::NoRoom { .. } => "no_room",
            Self::Stopped => "stopped",
            Self::Conflict(_) => "conflict",
            Self::UnsafeEdit { .. } => "unsafe_edit",
            Self::NewerDatabase { .. } => "newer_database",
            Self::Damaged(_) => "damaged",
            Self::Io { .. } => "io",
            Self::Database(_) => "database",
            Self::InvalidDate(_) => "invalid_date",
            Self::Schedule(_) => "schedule",
            Self::Watch(_) => "watch",
            Self::Random(_) => "random",
        }
    }
}

/// Adds the action and path that a bare I/O error lacks.
pub(crate) trait IoContext<T> {
    fn context(self, action: &'static str, path: &Path) -> Result<T>;
}

impl<T> IoContext<T> for std::io::Result<T> {
    fn context(self, action: &'static str, path: &Path) -> Result<T> {
        self.map_err(|source| Error::Io {
            action,
            path: path.to_owned(),
            source,
        })
    }
}
