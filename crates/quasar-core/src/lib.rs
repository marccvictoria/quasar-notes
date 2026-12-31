//! Quasar's application logic: the vault, the search index, reviews and storage.
//!
//! This crate must not depend on Tauri. Keeping the desktop shell out means the
//! logic can be tested without a window and reused by a later sync feature.
//!
//! [`Workspace`] is the way in. It keeps the files, the index and the review
//! history in step. The modules below it each own one of those.

pub mod backup;
pub mod blocks;
pub mod bookshelf;
pub mod dashboard;
mod error;
pub mod export;
pub mod import;
pub mod index;
pub mod library;
pub mod markdown;
pub mod order;
pub mod preferences;
pub mod review;
pub mod store;
mod time;
pub mod updates;

pub mod vault;
pub mod watch;
mod workspace;

pub use error::{Error, Result};
pub use workspace::{
    Added, Attached, Clash, Deleted, GroupColor, History, Imported, ItemLink, Moved, Opened,
    Picture, Place, Recoverable, RenameReport, Session, Side, Split, TabGroup, Workspace,
};
