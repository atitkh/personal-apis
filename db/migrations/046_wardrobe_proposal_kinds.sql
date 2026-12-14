-- Wardrobe suggestions can now cover any change: new item, outfit change (name, notes, items, layout), retire or restore,
-- delete an item or an outfit, and log a wear. The table is rebuilt because the old one only allowed two kinds
-- (a CHECK cannot be altered in SQLite). What changes:
--   kind        no CHECK: the code validates it, so a new kind never needs another rebuild
--   outfit_id   the outfit a suggestion is about (null for the others)
--   base_stamp  the outfit's updated_at when the suggestion was made, to notice a later change
--   item_id and outfit_id become ON DELETE SET NULL, so the record of an approved delete is kept
CREATE TABLE wardrobe_proposals_new (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    kind          TEXT NOT NULL,
    item_id       INTEGER REFERENCES wardrobe_items (id) ON DELETE SET NULL,
    outfit_id     INTEGER REFERENCES wardrobe_outfits (id) ON DELETE SET NULL,
    base_rev      INTEGER,
    base_stamp    TEXT,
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
INSERT INTO wardrobe_proposals_new (id, kind, item_id, base_rev, payload, reason, status, proposed_by, created_at, decided_by, decided_at, decision_note, result_ref)
    SELECT id, kind, item_id, base_rev, payload, reason, status, proposed_by, created_at, decided_by, decided_at, decision_note, result_ref FROM wardrobe_proposals;
DROP TABLE wardrobe_proposals;
ALTER TABLE wardrobe_proposals_new RENAME TO wardrobe_proposals;
CREATE INDEX wardrobe_proposals_status ON wardrobe_proposals (status, id);
