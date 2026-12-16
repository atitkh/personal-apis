-- Vehicles: the cars the owner keeps, with odometer readings, fill-ups and service records.
-- specs is a JSON object of shop quick-reference values; vin is private (never in lists, search or MCP).
CREATE TABLE vehicles (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    name           TEXT NOT NULL,
    make           TEXT,
    model          TEXT,
    year           INTEGER,
    trim           TEXT,
    plate          TEXT,
    color          TEXT,
    purchase_date  TEXT,
    purchase_price REAL,
    vin            TEXT,
    specs          TEXT NOT NULL DEFAULT '{}',
    notes          TEXT,
    status         TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
    current_rev    INTEGER NOT NULL DEFAULT 0,
    created_at     TEXT NOT NULL,
    updated_at     TEXT NOT NULL,
    updated_by     TEXT NOT NULL
);
CREATE TABLE vehicle_revisions (
    vehicle_id INTEGER NOT NULL REFERENCES vehicles (id) ON DELETE CASCADE,
    rev        INTEGER NOT NULL,
    snapshot   TEXT NOT NULL,
    source     TEXT NOT NULL,
    actor      TEXT NOT NULL,
    note       TEXT,
    at         TEXT NOT NULL,
    PRIMARY KEY (vehicle_id, rev)
);
CREATE TABLE vehicle_odometer (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    vehicle_id INTEGER NOT NULL REFERENCES vehicles (id) ON DELETE CASCADE,
    date       TEXT NOT NULL,
    miles      INTEGER NOT NULL CHECK (miles >= 0),
    notes      TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    actor      TEXT NOT NULL,
    deleted_at TEXT
);
CREATE TABLE vehicle_fuel (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    vehicle_id      INTEGER NOT NULL REFERENCES vehicles (id) ON DELETE CASCADE,
    date            TEXT NOT NULL,
    miles           INTEGER NOT NULL CHECK (miles >= 0),
    gallons         REAL NOT NULL CHECK (gallons > 0),
    unit_price      REAL,
    total           REAL,
    full_tank       INTEGER NOT NULL DEFAULT 1,
    missed_previous INTEGER NOT NULL DEFAULT 0,
    station         TEXT,
    notes           TEXT,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL,
    actor           TEXT NOT NULL,
    deleted_at      TEXT
);
CREATE TABLE vehicle_service (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    vehicle_id     INTEGER NOT NULL REFERENCES vehicles (id) ON DELETE CASCADE,
    date           TEXT NOT NULL,
    miles          INTEGER CHECK (miles IS NULL OR miles >= 0),
    category       TEXT NOT NULL,
    shop           TEXT,
    cost           REAL,
    parts          TEXT,
    next_due_miles INTEGER,
    next_due_date  TEXT,
    notes          TEXT,
    created_at     TEXT NOT NULL,
    updated_at     TEXT NOT NULL,
    actor          TEXT NOT NULL,
    deleted_at     TEXT
);
CREATE INDEX vehicle_odometer_date ON vehicle_odometer (vehicle_id, date);
CREATE INDEX vehicle_fuel_date ON vehicle_fuel (vehicle_id, date);
CREATE INDEX vehicle_service_date ON vehicle_service (vehicle_id, date);
