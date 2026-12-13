const fs = require('fs');
const db = require('../../../db');
const wardrobePhotos = require('../../../services/wardrobePhotos');

const NOT_FOUND = { error: 'There is no such photo.' };

module.exports = (api) => {
    // A stored wardrobe photo by its content name. The session guard in admin.js runs first. Names never change for the
    // same picture, so the browser may keep the file for a year.
    api.get('/wardrobe/photo/:name', (req, res) => {
        const file = wardrobePhotos.pathFor(db.get(), req.params.name);
        if (!file) return res.status(404).json(NOT_FOUND);
        fs.readFile(file, (err, data) => {
            if (err) return res.status(404).json(NOT_FOUND);
            res.set({ 'Content-Type': 'image/webp', 'Cache-Control': 'private, max-age=31536000, immutable' });
            res.send(data);
        });
    });
};
