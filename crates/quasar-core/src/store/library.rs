//! What the user keeps in the Library, without the files.

use rusqlite::{OptionalExtension, Row, params};

use super::Store;
use crate::Result;
use crate::library::{Details, Kind, LibraryItem, Stored, Tint};

const COLUMNS: &str = "id, kind, title, by_line, topic, note, url, file_path, file_hash, seconds, peaks, tint, pinned, added_at, deleted_at, trash_id";

fn unreadable(column: usize, what: &str) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(
        column,
        rusqlite::types::Type::Text,
        format!("unknown value {what:?}").into(),
    )
}

fn read(row: &Row<'_>) -> rusqlite::Result<Stored> {
    let (kind, tint): (String, String) = (row.get(1)?, row.get(11)?);
    let peaks: Option<String> = row.get(10)?;
    Ok(Stored {
        item: LibraryItem {
            id: row.get(0)?,
            details: Details {
                kind: Kind::from_name(&kind).ok_or_else(|| unreadable(1, &kind))?,
                title: row.get(2)?,
                by: row.get(3)?,
                topic: row.get(4)?,
                note: row.get(5)?,
                url: row.get(6)?,
                seconds: row.get(9)?,
                // They only draw the waves, so losing them must not hide the recording.
                peaks: peaks.and_then(|json| serde_json::from_str(&json).ok()),
                tint: Tint::from_name(&tint).ok_or_else(|| unreadable(11, &tint))?,
                pinned: row.get(12)?,
            },
            file: row.get(7)?,
            missing: false,
            added: row.get(13)?,
        },
        hash: row.get(8)?,
        deleted_at: row.get(14)?,
        trash_id: row.get(15)?,
    })
}

impl Store {
    /// Everything in the Library, the trash included, newest first.
    pub(crate) fn library(&self) -> Result<Vec<Stored>> {
        let mut query = self.db.prepare_cached(&format!(
            "SELECT {COLUMNS} FROM library_items ORDER BY added_at DESC, id"
        ))?;
        let rows = query.query_map([], read)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub(crate) fn library_item(&self, id: &str) -> Result<Option<Stored>> {
        let row = self.db.query_row(
            &format!("SELECT {COLUMNS} FROM library_items WHERE id = ?1"),
            [id],
            read,
        );
        Ok(row.optional()?)
    }

    /// Adds an item or replaces everything known about it.
    pub(crate) fn save_library_item(&self, stored: &Stored) -> Result<()> {
        let Stored { item, .. } = stored;
        let details = &item.details;
        let peaks = details
            .peaks
            .as_ref()
            .map(serde_json::to_string)
            .transpose()
            .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
        self.db.execute(
            &format!(
                "INSERT OR REPLACE INTO library_items ({COLUMNS})
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)"
            ),
            params![
                item.id,
                details.kind.as_str(),
                details.title,
                details.by,
                details.topic,
                details.note,
                details.url,
                item.file,
                stored.hash,
                details.seconds,
                peaks,
                details.tint.as_str(),
                details.pinned,
                item.added,
                stored.deleted_at,
                stored.trash_id,
            ],
        )?;
        Ok(())
    }

    /// Forgets what was in the trash, after its files were deleted for good.
    pub(crate) fn empty_library_trash(&self) -> Result<()> {
        let tx = self.db.unchecked_transaction()?;
        tx.execute(
            "DELETE FROM reading WHERE item_id IN
                 (SELECT id FROM library_items WHERE deleted_at IS NOT NULL)",
            [],
        )?;
        tx.execute("DELETE FROM library_items WHERE deleted_at IS NOT NULL", [])?;
        tx.commit()?;
        Ok(())
    }
}
