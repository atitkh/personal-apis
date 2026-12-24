-- Publications (hub note 26, services/publications.js). papers gains the public facts of a published paper; the values in papers are the
-- hub's own and always win. paper_source_values keeps what the sources (CrossRef, OpenAlex, Semantic Scholar) last said per field, so a
-- different value can be shown beside the saved one. citation_count always comes from the source and is not part of a revision.
-- pub_venue is the official venue; `venue` stays the free-text one.
ALTER TABLE papers ADD COLUMN doi TEXT;                     -- lower case, no https://doi.org/
ALTER TABLE papers ADD COLUMN pub_authors TEXT;             -- as printed, comma separated
ALTER TABLE papers ADD COLUMN abstract TEXT;
ALTER TABLE papers ADD COLUMN pub_venue TEXT;
ALTER TABLE papers ADD COLUMN publisher TEXT;
ALTER TABLE papers ADD COLUMN pages TEXT;
ALTER TABLE papers ADD COLUMN pub_date TEXT;                -- YYYY, YYYY-MM or YYYY-MM-DD
ALTER TABLE papers ADD COLUMN citation_count INTEGER;
ALTER TABLE papers ADD COLUMN citations_at TEXT;            -- when the count was last confirmed by a source
CREATE UNIQUE INDEX papers_doi ON papers (doi) WHERE doi IS NOT NULL;

CREATE TABLE paper_source_values (
    paper_id    INTEGER NOT NULL REFERENCES papers (id) ON DELETE CASCADE,
    field       TEXT NOT NULL,
    value       TEXT NOT NULL,
    source      TEXT NOT NULL,         -- crossref | openalex | semanticscholar
    seen_at     TEXT NOT NULL,
    PRIMARY KEY (paper_id, field)
);

-- One row each time the number changes.
CREATE TABLE paper_citations (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    paper_id    INTEGER NOT NULL REFERENCES papers (id) ON DELETE CASCADE,
    count       INTEGER NOT NULL,
    source      TEXT NOT NULL,
    at          TEXT NOT NULL
);
CREATE INDEX paper_citations_paper ON paper_citations (paper_id, id DESC);

-- What the sources said about one DOI says nothing about another.
CREATE TRIGGER papers_doi_changed AFTER UPDATE OF doi ON papers WHEN OLD.doi IS NOT NULL AND OLD.doi IS NOT NEW.doi BEGIN
    DELETE FROM paper_source_values WHERE paper_id = NEW.id;
    DELETE FROM paper_citations WHERE paper_id = NEW.id;
    UPDATE papers SET citation_count = NULL, citations_at = NULL WHERE id = NEW.id;
END;

-- Works on ORCID that no paper has. A dismissed one stays dismissed.
CREATE TABLE publication_suggestions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    work_key    TEXT NOT NULL UNIQUE,  -- doi:<doi> or orcid:<put-code> for a work without a DOI
    doi         TEXT,
    data        TEXT NOT NULL,         -- JSON {title, venue, date, type}
    status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'dismissed')),
    paper_id    INTEGER REFERENCES papers (id) ON DELETE SET NULL,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    decided_at  TEXT
);
CREATE INDEX publication_suggestions_status ON publication_suggestions (status);

-- One row per source, plus `run` for the whole sync.
CREATE TABLE publication_sync (
    source      TEXT PRIMARY KEY,
    last_try_at TEXT,
    last_ok_at  TEXT,
    last_error  TEXT
);
