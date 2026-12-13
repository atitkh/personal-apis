-- An item can sit in a collage more than once (a pair of shoes is one item placed twice). extra holds the additional places as
-- JSON: [{ x, y, w, angle, z, flip }]. NULL = none.
ALTER TABLE wardrobe_outfit_items ADD COLUMN extra TEXT;
