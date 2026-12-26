-- Live screens: an agent can be left out (services/liveScreens.js), and a connector can count as personal (services/liveFeed.js).
ALTER TABLE live_agents ADD COLUMN shown INTEGER NOT NULL DEFAULT 1 CHECK (shown IN (0, 1));
ALTER TABLE connectors ADD COLUMN personal INTEGER NOT NULL DEFAULT 0 CHECK (personal IN (0, 1));
