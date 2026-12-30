-- Which lifelog episode a visit or trip was filed as (services/locationEpisodes.js). The key is "visit 12" or "trip 5". The row stays when the
-- episode is deleted: what Atit removed is not filed again.
CREATE TABLE location_episodes (
    key        TEXT PRIMARY KEY,
    episode_id INTEGER NOT NULL
) WITHOUT ROWID;
