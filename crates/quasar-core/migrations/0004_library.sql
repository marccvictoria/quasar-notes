-- What the user keeps in the Library. The files are in the vault; everything said about them is
-- only here.
CREATE TABLE library_items (
    id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
    kind TEXT NOT NULL CHECK (kind IN ('video', 'book', 'article', 'pdf', 'recording', 'image')),
    title TEXT NOT NULL,
    -- The author or source.
    by_line TEXT NOT NULL,
    topic TEXT,
    note TEXT NOT NULL,
    url TEXT,
    -- Relative to the vault.
    file_path TEXT,
    -- Finds the file again after it was moved or renamed outside Quasar.
    file_hash TEXT,
    seconds REAL CHECK (seconds >= 0),
    -- Loudness over time, as a JSON list of numbers from 0 to 1.
    peaks TEXT CHECK (json_valid(peaks)),
    tint TEXT NOT NULL CHECK (tint IN ('none', 'amber', 'coral', 'rose', 'violet', 'blue', 'green')),
    pinned INTEGER NOT NULL CHECK (pinned IN (0, 1)),
    added_at INTEGER NOT NULL,
    -- Set while the item is in the trash. Its file is there under trash_id.
    deleted_at INTEGER,
    trash_id TEXT
) STRICT, WITHOUT ROWID;
