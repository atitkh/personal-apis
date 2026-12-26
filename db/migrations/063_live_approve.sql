-- Live screens that may approve waiting tasks (services/liveApprove.js). Off for every existing link. The PIN is kept as salt:scrypt.
ALTER TABLE live_screens ADD COLUMN can_approve INTEGER NOT NULL DEFAULT 0 CHECK (can_approve IN (0, 1));
ALTER TABLE live_screens ADD COLUMN pin_hash TEXT;
ALTER TABLE live_screens ADD COLUMN pin_fails INTEGER NOT NULL DEFAULT 0;
