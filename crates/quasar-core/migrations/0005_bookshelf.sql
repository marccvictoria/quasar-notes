-- How the bookshelf in the Library is arranged, with its pets and decorations, as JSON. There is
-- no row until the user changes something.
CREATE TABLE bookshelf (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    data TEXT NOT NULL CHECK (json_valid(data))
) STRICT;

-- How long a PDF in the Library is and where the user stopped reading. It doesn't refer to
-- library_items, because changing an item replaces its row, and a cascade would forget the place.
CREATE TABLE reading (
    item_id TEXT PRIMARY KEY CHECK (length(item_id) BETWEEN 1 AND 64),
    -- 0 until the user has read in it.
    page INTEGER NOT NULL CHECK (page BETWEEN 0 AND pages),
    pages INTEGER NOT NULL CHECK (pages >= 1)
) STRICT, WITHOUT ROWID;
