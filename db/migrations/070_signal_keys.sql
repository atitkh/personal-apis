-- Tokens an agent's own tools use to report what kind of work is going on (services/signalKeys.js). They open POST /hub/signals and nothing
-- else, which is why they are not rows of api_keys. The signals themselves are never stored (services/signals.js).
CREATE TABLE signal_keys (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    agent        TEXT NOT NULL,          -- the actor name of the activity log: "openclaw", "oauth: Claude"
    label        TEXT NOT NULL,          -- where it is used, such as the machine
    key_hash     TEXT NOT NULL UNIQUE,   -- SHA-256 of the token
    key_prefix   TEXT NOT NULL,
    created_at   TEXT NOT NULL,
    last_used_at TEXT,
    revoked_at   TEXT
);
CREATE INDEX idx_signal_keys_agent ON signal_keys (agent);
