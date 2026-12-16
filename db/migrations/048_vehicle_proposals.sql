-- What agents ask the owner to approve for vehicles: a new vehicle, a change to one, or fixing or deleting a log entry.
-- Nothing changes until approved. base is the target's updated_at when the proposal was filed.
CREATE TABLE vehicle_proposals (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    kind          TEXT NOT NULL CHECK (kind IN ('add_vehicle', 'edit_vehicle', 'edit_log', 'delete_log')),
    vehicle_id    INTEGER REFERENCES vehicles (id) ON DELETE CASCADE,
    log_kind      TEXT CHECK (log_kind IS NULL OR log_kind IN ('odometer', 'fuel', 'service')),
    entry_id      INTEGER,
    base          TEXT,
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
CREATE INDEX vehicle_proposals_status ON vehicle_proposals (status, id);
