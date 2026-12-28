-- Review history and test results. This is the user's own data and can't be rebuilt from the notes.
-- All times are Unix milliseconds.

CREATE TABLE cards (
    id TEXT PRIMARY KEY,
    -- FSRS memory state.
    stability REAL NOT NULL CHECK (stability > 0),
    difficulty REAL NOT NULL CHECK (difficulty BETWEEN 1 AND 10),
    due_at INTEGER NOT NULL,
    last_review_at INTEGER NOT NULL,
    reps INTEGER NOT NULL CHECK (reps > 0),
    lapses INTEGER NOT NULL CHECK (lapses >= 0),
    -- Set while no note contains the card. Its history stays, in case the card comes back.
    missing_since INTEGER
) STRICT, WITHOUT ROWID;
CREATE INDEX cards_due ON cards (due_at) WHERE missing_since IS NULL;

-- Only ever added to. The schedule can be worked out again from this table.
CREATE TABLE review_log (
    id INTEGER PRIMARY KEY,
    card_id TEXT NOT NULL REFERENCES cards,
    reviewed_at INTEGER NOT NULL,
    -- The user's date at that moment, as YYYY-MM-DD, so streaks survive a change of time zone.
    local_day TEXT NOT NULL CHECK (local_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    -- 1 Again, 2 Hard, 3 Good, 4 Easy.
    rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 4)
) STRICT;
CREATE INDEX review_log_day ON review_log (local_day);
CREATE INDEX review_log_card ON review_log (card_id, reviewed_at);

CREATE TABLE test_attempts (
    id INTEGER PRIMARY KEY,
    note_path TEXT NOT NULL,
    finished_at INTEGER NOT NULL,
    correct INTEGER NOT NULL CHECK (correct BETWEEN 0 AND total),
    total INTEGER NOT NULL CHECK (total > 0)
) STRICT;
CREATE INDEX test_attempts_note ON test_attempts (note_path, finished_at);

CREATE TABLE test_answers (
    attempt INTEGER NOT NULL REFERENCES test_attempts ON DELETE CASCADE,
    question_id TEXT NOT NULL,
    picked INTEGER NOT NULL CHECK (picked >= 0),
    correct INTEGER NOT NULL CHECK (correct IN (0, 1)),
    PRIMARY KEY (attempt, question_id)
) STRICT, WITHOUT ROWID;
