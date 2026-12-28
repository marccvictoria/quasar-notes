-- The blocks on the dashboard, in order, as JSON. There is no row until the user changes
-- something, so an emptied dashboard stays empty while a new one gets the usual blocks.
CREATE TABLE dashboard (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    blocks TEXT NOT NULL CHECK (json_valid(blocks))
) STRICT;
