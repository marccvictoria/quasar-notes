-- What interactive blocks asked Quasar to remember, such as an answer. The ID is in the block's
-- fence in the note. A block that disappears keeps its row, in case it comes back.
CREATE TABLE block_state (
    block_id TEXT PRIMARY KEY CHECK (length(block_id) BETWEEN 1 AND 64),
    data TEXT NOT NULL CHECK (json_valid(data) AND length(data) <= 65536),
    saved_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
