-- Where each item sits in an outfit's collage. All fractions of the canvas (x, y = top-left corner, w = width; the height
-- follows the item's own photo), angle in radians, z = layer (higher is in front). NULL x = no saved place: the collage
-- is drawn with the automatic stack. canvas_ratio is the canvas width divided by its height (NULL = 0.625).
ALTER TABLE wardrobe_outfit_items ADD COLUMN x REAL;
ALTER TABLE wardrobe_outfit_items ADD COLUMN y REAL;
ALTER TABLE wardrobe_outfit_items ADD COLUMN w REAL;
ALTER TABLE wardrobe_outfit_items ADD COLUMN angle REAL;
ALTER TABLE wardrobe_outfit_items ADD COLUMN z INTEGER;
ALTER TABLE wardrobe_outfits ADD COLUMN canvas_ratio REAL;
