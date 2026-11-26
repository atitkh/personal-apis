-- OAuth for /hub/mcp (services/oauth.js): MCP clients such as custom connectors register themselves, Atit approves them
-- on a consent page in the dashboard, and they get short-lived access tokens. Only SHA-256 hashes of codes and tokens are
-- stored. Clients are public (PKCE, no secret). A grant is one approval: its access and refresh tokens share grant_id,
-- and revoking the grant ends them all.
CREATE TABLE oauth_clients (
    client_id     TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    redirect_uris TEXT NOT NULL,        -- JSON array
    metadata      TEXT NOT NULL,        -- JSON: the registered client information (no secret)
    created_at    TEXT NOT NULL
);

-- An authorization request waiting on the consent page (10 minutes).
CREATE TABLE oauth_pending (
    id             TEXT PRIMARY KEY,    -- random, in the consent page URL
    client_id      TEXT NOT NULL REFERENCES oauth_clients (client_id) ON DELETE CASCADE,
    redirect_uri   TEXT NOT NULL,
    code_challenge TEXT NOT NULL,
    state          TEXT,
    scopes         TEXT NOT NULL DEFAULT '[]',  -- JSON: what the client asked for (a hint only)
    resource       TEXT,
    created_at     TEXT NOT NULL,
    expires_at     TEXT NOT NULL
);

CREATE TABLE oauth_grants (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id    TEXT NOT NULL REFERENCES oauth_clients (client_id) ON DELETE CASCADE,
    scopes       TEXT NOT NULL,         -- JSON array, chosen on the consent page
    created_at   TEXT NOT NULL,
    last_used_at TEXT,
    revoked_at   TEXT
);
CREATE INDEX oauth_grants_client ON oauth_grants (client_id);

-- Authorization codes: 10 minutes, single use.
CREATE TABLE oauth_codes (
    code_hash      TEXT PRIMARY KEY,
    grant_id       INTEGER NOT NULL REFERENCES oauth_grants (id) ON DELETE CASCADE,
    client_id      TEXT NOT NULL,
    redirect_uri   TEXT NOT NULL,
    code_challenge TEXT NOT NULL,
    resource       TEXT,
    expires_at     TEXT NOT NULL,
    used_at        TEXT
);

-- Access (hat_, 1 hour) and refresh (hrt_, 30 days, rotated on use) tokens.
CREATE TABLE oauth_tokens (
    token_hash TEXT PRIMARY KEY,
    kind       TEXT NOT NULL CHECK (kind IN ('access', 'refresh')),
    grant_id   INTEGER NOT NULL REFERENCES oauth_grants (id) ON DELETE CASCADE,
    client_id  TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at    TEXT,                    -- refresh: when it was rotated (using it again revokes the grant)
    revoked_at TEXT
);
CREATE INDEX oauth_tokens_grant ON oauth_tokens (grant_id);
