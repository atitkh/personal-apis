-- Health values that sources send (services/health.js): how many steps in an hour, the heart rate of a day. Sensitive like the lifelog. A measure
-- is a slug and open-ended, so what a watch brings one day needs no new table. Distances are in metres. One row per key and source: a later value
-- replaces the earlier one.
CREATE TABLE health_hours (
    at      INTEGER NOT NULL,                        -- the start of the hour, UTC milliseconds
    measure TEXT NOT NULL,                           -- "steps", "distance", "floors"
    value   REAL NOT NULL,                           -- the amount inside the hour
    source  TEXT NOT NULL,                           -- the source of the token (location_source_keys)
    PRIMARY KEY (at, measure, source)
) WITHOUT ROWID;

CREATE TABLE health_days (
    date       TEXT NOT NULL,                        -- local date, as the source counts its days
    measure    TEXT NOT NULL,
    value      REAL NOT NULL,                        -- the total, or the last one measured
    low        REAL,
    high       REAL,
    unit       TEXT,
    source     TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (date, measure, source)
) WITHOUT ROWID;

-- A day that was forgotten before it was over. location_forgotten remembers a range only up to that moment, which is not the whole day, and the
-- value of the day, sent again in the evening, would bring the morning back.
CREATE TABLE health_forgotten_days (
    date TEXT PRIMARY KEY
) WITHOUT ROWID;
