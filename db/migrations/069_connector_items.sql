-- Which inputs of a connector's tools name the item a call is about (services/connectors.js, item_inputs). JSON, null: not set.
ALTER TABLE connectors ADD COLUMN item_inputs TEXT;
