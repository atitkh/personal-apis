-- Project log order fix. Card bullets that carried only a date were stored at 12:00 America/Chicago of that day, so a note written
-- earlier the same day sorted before them. `timed`: 1 = the entry carried an explicit time, 0 = date only (NULL = unknown, read as
-- timed). The log is ordered by an effective key (timed ? at : the date's 00:00 Chicago, i.e. at minus the 12 hours it was shifted
-- by), then id; `at` itself is never rewritten. Backfill: a note written through the hub (created_at = at: it is stamped when it is added) is timed; an imported entry whose text starts with a date followed by HH:MM (allowing the
-- card's "- ", bold and backtick marks) is timed too. An approximate "~HH:MM" is not: the converter stored those at 12:00 Chicago like
-- a bare date (65 rows in the live data), so they are date only, like every other existing entry. SQLite has no regex, so the prefix
-- marks are stripped with ltrim and the shape is tested with GLOB.
ALTER TABLE project_log ADD COLUMN timed INTEGER CHECK (timed IS NULL OR timed IN (0, 1));

UPDATE project_log SET timed = CASE
    WHEN created_at = at THEN 1
    WHEN ltrim(text, '- *`') GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9][ T]*'
     AND (ltrim(substr(ltrim(text, '- *`'), 11), ' T*`') GLOB '[0-9]:[0-9][0-9]*'
       OR ltrim(substr(ltrim(text, '- *`'), 11), ' T*`') GLOB '[0-9][0-9]:[0-9][0-9]*')
    THEN 1 ELSE 0 END;
