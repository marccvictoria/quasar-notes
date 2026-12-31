//! The bookshelf and the places in the books on it.

use rusqlite::{OptionalExtension, params};

use super::Store;
use crate::Result;
use crate::bookshelf::{Bookshelf, Reading};

impl Store {
    /// How the bookshelf is arranged. Nothing if the user never changed it.
    ///
    /// # Errors
    /// If the database can't be read.
    pub fn bookshelf(&self) -> Result<Option<Bookshelf>> {
        let row = self.db.query_row("SELECT data FROM bookshelf", [], |row| {
            let json: String = row.get(0)?;
            serde_json::from_str(&json).map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(
                    0,
                    rusqlite::types::Type::Text,
                    Box::new(error),
                )
            })
        });
        Ok(row.optional()?)
    }

    /// Replaces how the bookshelf is arranged.
    ///
    /// # Errors
    /// If the database can't be written. The old arrangement stays then.
    pub fn save_bookshelf(&self, shelf: &Bookshelf) -> Result<()> {
        let json = serde_json::to_string(shelf)
            .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
        self.db.execute(
            "INSERT INTO bookshelf (id, data) VALUES (1, ?1)
             ON CONFLICT (id) DO UPDATE SET data = excluded.data",
            [json],
        )?;
        Ok(())
    }

    /// Where the user stopped in each PDF whose length is known.
    ///
    /// # Errors
    /// If the database can't be read.
    pub fn reading(&self) -> Result<Vec<Reading>> {
        let mut query = self
            .db
            .prepare_cached("SELECT item_id, page, pages FROM reading")?;
        let rows = query.query_map([], |row| {
            Ok(Reading {
                id: row.get(0)?,
                page: row.get(1)?,
                pages: row.get(2)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Remembers where the user stopped in a PDF.
    ///
    /// # Errors
    /// If the page is past the last one, or the database can't be written.
    pub fn save_reading(&self, reading: &Reading) -> Result<()> {
        self.db.execute(
            "INSERT INTO reading (item_id, page, pages) VALUES (?1, ?2, ?3)
             ON CONFLICT (item_id) DO UPDATE SET page = excluded.page, pages = excluded.pages",
            params![reading.id, reading.page, reading.pages],
        )?;
        Ok(())
    }
}
