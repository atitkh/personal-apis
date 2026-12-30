-- Networks Atit marked as "not this place" (services/locationWifi.js): seeing one says nothing about being at that place. `network` is the name,
-- or the ID of the access point when it has none. For the admin pages only.
CREATE TABLE place_wifi_not (
    place_id INTEGER NOT NULL REFERENCES places(id) ON DELETE CASCADE,
    network  TEXT NOT NULL,
    PRIMARY KEY (place_id, network)
) WITHOUT ROWID;
