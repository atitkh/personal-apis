-- Tailscale sync (stage 8, services/tailscaleSync.js). The hub reads Tailscale's local status socket itself; with no Tailscale on
-- the host nothing here is ever written and nothing fails.
-- machine_status: what Tailscale says about a device entity (one row per device; goes with the entity). Tailnet IPs are admin-only:
-- no REST, MCP, search or graph output reads that column.
-- machine_suggestions: peers no device claims yet, for a person to Add or Dismiss (never creates an entity by itself).
-- machine_prunes: ledger of devices the sync deleted (unlinked, gone or stale); the snapshot and revisions are kept as JSON so
-- one can be put back by hand. machine_sync: one row, the state of the last attempt.
CREATE TABLE machine_status (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_id   INTEGER NOT NULL UNIQUE REFERENCES entities (id) ON DELETE CASCADE,
    ts_node_id  TEXT NOT NULL UNIQUE,
    ts_hostname TEXT,
    dns_name    TEXT,
    os          TEXT,
    online      INTEGER NOT NULL DEFAULT 0 CHECK (online IN (0, 1)),
    last_seen   TEXT,
    tailnet_ips TEXT NOT NULL DEFAULT '[]',
    exit_node   INTEGER NOT NULL DEFAULT 0 CHECK (exit_node IN (0, 1)),
    in_peer_list INTEGER NOT NULL DEFAULT 1 CHECK (in_peer_list IN (0, 1)),
    synced_at   TEXT NOT NULL
);

CREATE TABLE machine_suggestions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    ts_node_id  TEXT NOT NULL UNIQUE,
    hostname    TEXT NOT NULL,
    dns_name    TEXT,
    os          TEXT,
    online      INTEGER NOT NULL DEFAULT 0 CHECK (online IN (0, 1)),
    last_seen   TEXT,
    status      TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'dismissed', 'accepted')),
    entity_id   INTEGER,
    seen_at     TEXT NOT NULL,
    decided_at  TEXT
);

CREATE TABLE machine_prunes (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_id   INTEGER NOT NULL,
    reason      TEXT NOT NULL CHECK (reason IN ('gone', 'stale')),
    snapshot    TEXT NOT NULL,
    revisions   TEXT NOT NULL,
    status_row  TEXT NOT NULL,
    at          TEXT NOT NULL
);

CREATE TABLE machine_sync (
    id           INTEGER PRIMARY KEY CHECK (id = 1),
    state        TEXT NOT NULL DEFAULT 'unknown' CHECK (state IN ('unknown', 'available', 'unavailable')),
    reason       TEXT,
    attempted_at TEXT,
    synced_at    TEXT,
    peers        INTEGER NOT NULL DEFAULT 0,
    matched      INTEGER NOT NULL DEFAULT 0,
    suggested    INTEGER NOT NULL DEFAULT 0,
    ambiguous    INTEGER NOT NULL DEFAULT 0,
    pruned       INTEGER NOT NULL DEFAULT 0
);
INSERT INTO machine_sync (id) VALUES (1);
