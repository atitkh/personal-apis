-- Scopes the owner took away from a connected app. A client may still name them when it refreshes; it is then given
-- the smaller set instead of being refused. Naming a scope the grant never had is still refused.
ALTER TABLE oauth_grants ADD COLUMN removed_scopes TEXT NOT NULL DEFAULT '[]';
