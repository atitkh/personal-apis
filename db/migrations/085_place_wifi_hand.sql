-- Networks Atit put at a place by hand (services/locationWifi.js): they count at once, from the first time they were seen. One place per network.
-- `network` is the name, or the ID of the access point when it has none. For the admin pages only.
CREATE TABLE place_wifi_hand (
    network  TEXT PRIMARY KEY,
    place_id INTEGER NOT NULL REFERENCES places(id) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE INDEX idx_place_wifi_hand_place ON place_wifi_hand (place_id);
