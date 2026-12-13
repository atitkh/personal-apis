-- Suggestions an agent files for the owner to approve: a new outfit, or changes to fields of an item. Nothing in the wardrobe
-- changes until the owner approves. payload is JSON: new_outfit { name, notes, items }, item_change { changes, before }.
CREATE TABLE wardrobe_proposals (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    kind          TEXT NOT NULL CHECK (kind IN ('new_outfit', 'item_change')),
    item_id       INTEGER REFERENCES wardrobe_items (id) ON DELETE CASCADE,
    base_rev      INTEGER,
    payload       TEXT NOT NULL,
    reason        TEXT CHECK (reason IS NULL OR length(reason) <= 500),
    status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    proposed_by   TEXT NOT NULL,
    created_at    TEXT NOT NULL,
    decided_by    TEXT,
    decided_at    TEXT,
    decision_note TEXT CHECK (decision_note IS NULL OR length(decision_note) <= 500),
    result_ref    TEXT
);
CREATE INDEX wardrobe_proposals_status ON wardrobe_proposals (status, id);
