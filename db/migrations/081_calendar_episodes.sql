-- Which lifelog episode a calendar event was filed as (services/calendarEpisodes.js). The key is "<connection> <event>". The row stays when the
-- episode or the connection is deleted: what Atit removed is not filed again.
CREATE TABLE calendar_episodes (
    key           TEXT PRIMARY KEY,
    connection_id INTEGER NOT NULL,                  -- no reference: the connection may be gone
    event         TEXT NOT NULL,                     -- a digest of the UID, for one of a series with its original start; the same in every calendar
    episode_id    INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX idx_calendar_episodes_event ON calendar_episodes (event);
CREATE INDEX idx_calendar_episodes_connection ON calendar_episodes (connection_id);
