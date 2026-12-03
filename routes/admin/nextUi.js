// Serves the built React admin (admin-ui/, output routes/admin/dist-next) at /admin-next, only when it has been built.
// The shell is plain static assets; every data call goes to /admin/api, which needs the admin session cookie.
const express = require('express');
const fs = require('fs');
const path = require('path');

const DIST_DIR = path.join(__dirname, 'dist-next');

function createNextUiRouter(dir = DIST_DIR) {
    if (!fs.existsSync(path.join(dir, 'index.html'))) return null;
    const router = express.Router();
    router.use(express.static(dir, { index: 'index.html', maxAge: '1h' }));
    router.get('*', (req, res) => res.sendFile(path.join(dir, 'index.html')));
    return router;
}

module.exports = { createNextUiRouter };
