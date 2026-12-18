-- MCP relay: other MCP servers the owner connects so the hub can offer their approved tools (services/connectors.js).
-- The upstream credential is not in these tables: it is one encrypted hub_settings row per connector (services/secretRow.js).
CREATE TABLE connectors (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    name            TEXT NOT NULL UNIQUE,
    title           TEXT NOT NULL,
    prefix          TEXT NOT NULL UNIQUE,
    url             TEXT NOT NULL,
    auth_kind       TEXT NOT NULL DEFAULT 'bearer' CHECK (auth_kind IN ('bearer', 'header', 'none')),
    auth_header     TEXT,
    mode            TEXT NOT NULL DEFAULT 'off' CHECK (mode IN ('off', 'read', 'write')),
    last_status     TEXT CHECK (last_status IS NULL OR last_status IN ('ok', 'error')),
    last_error      TEXT,
    last_checked_at TEXT,
    last_call_at    TEXT,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL,
    updated_by      TEXT NOT NULL
);
-- Tools an upstream offers. A tool is exposed only while it is enabled, approved, unchanged since approval and still listed.
CREATE TABLE connector_tools (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    connector_id  INTEGER NOT NULL REFERENCES connectors (id) ON DELETE CASCADE,
    name          TEXT NOT NULL,
    description   TEXT,
    input_schema  TEXT NOT NULL,
    annotations   TEXT,
    def_hash      TEXT NOT NULL,
    approved_hash TEXT,
    access        TEXT CHECK (access IS NULL OR access IN ('read', 'write')),
    enabled       INTEGER NOT NULL DEFAULT 0,
    changed       INTEGER NOT NULL DEFAULT 0,
    seen_at       TEXT NOT NULL,
    gone_at       TEXT,
    UNIQUE (connector_id, name)
);
