const router = require('express').Router();
const publicationService = require('./publicationService');
const path = require('path');
const { readJson } = require('./freshJson');
const { requireDomain } = require('../../middleware/domain');
// /atit is generated from the projects domain (published projects) plus the file's highlights; see the service.
const projection = require('../../services/portfolioProjection');
const media = require('../../services/portfolioMedia');

// atit.json is re-read when it changes on disk (freshJson), and is read only through the projection.
const ASHLESHA_JSON = path.join(__dirname, 'ashlesha', 'ashlesha.json');

// <atit>/<folder>/<id><ext>, or null if the id would reach outside that folder.
function assetPath(folder, id, ext) {
    const dir = path.join(__dirname, 'atit', folder);
    const file = path.join(dir, String(id) + ext);
    return file.startsWith(dir + path.sep) ? file : null;
}

// The asset name as the file system resolves it (folder-relative, no extension), for the ownership check.
const nameOf = (folder, file, ext) => path.relative(path.join(__dirname, 'atit', folder), file).split(path.sep).join('/').slice(0, -ext.length);

// An asset that only unpublished projects point at does not exist for the public.
const hidden = (kind, folder, file, ext) => projection.assetHidden(kind, nameOf(folder, file, ext));

// A file that moved to the media store: its old address forwards there. Answers true when it has replied. If the database
// cannot be read, the copy in the folder is served as before.
function forwarded(kind, name, res) {
    let to = null;
    try { to = media.forward(kind, name); } catch (err) { console.error(`Portfolio media: ${err.message}`); }
    if (!to) return false;
    if (!to.name) res.status(404).send('Error');
    else res.set({ 'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy': 'cross-origin', 'Cache-Control': 'public, max-age=300' }).redirect(302, `/portfolio/atit/media/${to.name}`);
    return true;
}

// A domain the operator switched off in the dashboard answers 503. With no readable database the portfolio
// stays on (see services/domains.js).
router.use(requireDomain('portfolio'));

router.get('/', (req, res) => {
    res.send('Welcome to Portfolio API');
});

router.get('/atit', (req, res) => {
    res.json(projection.atit());
});

router.get('/atit/md', (req, res) => {
    const id = req.query.id;
    const fs = require('fs');
    const filePath = assetPath('md', id, '.md');
    if (!filePath) return res.status(400).send('Error');

    // A project's page comes from the db: published with a page -> the page, otherwise 404. The ownership check
    // uses the name the file system would resolve (so `./15` is 15), not the raw query.
    const page = projection.page(nameOf('md', filePath, '.md'));
    if (page.owner === 'project') return page.text == null ? res.status(404).send('Error') : res.send(page.text);

    fs.readFile(filePath, 'utf8', (err, data) => {
        if (err) {
            return res.status(500).send('Error');
        }
        res.send(data);
    });
});

router.get('/atit/pdf', (req, res) => {
    const id = req.query.id;
    const fs = require('fs');
    const filePath = assetPath('pdf', id, '.pdf');
    if (!filePath) return res.status(400).send('Error');
    if (forwarded('pdf', nameOf('pdf', filePath, '.pdf'), res)) return;
    if (hidden('pdf', 'pdf', filePath, '.pdf')) return res.status(404).send('Error');

    fs.readFile(filePath, (err, data) => {
        if (err) {
            return res.status(500).send('Error');
        }
        res.contentType('application/pdf');
        res.send(data);
    });
});

router.get('/atit/img', (req, res) => {
    const id = req.query.id;
    const fs = require('fs');
    const filePath = assetPath('img', id, '.png');
    if (!filePath) return res.status(400).send('Error');
    if (forwarded('img', nameOf('img', filePath, '.png'), res)) return;
    if (hidden('img', 'img', filePath, '.png')) return res.status(404).send('Error');

    fs.readFile(filePath, (err, data) => {
        if (err) {
            return res.status(500).send('Error');
        }
        // Set CORS headers for cross-origin image requests
        res.header('Access-Control-Allow-Origin', '*');
        res.header('Cross-Origin-Resource-Policy', 'cross-origin');
        res.contentType('image/png');
        res.send(data);
    });
});

// Small self-contained demo pages (atit/demo/<name>/index.html), meant to be embedded in an iframe on
// the portfolio. The API's default X-Frame-Options (same origin only) is lifted for these, and replaced
// by a frame-ancestors list.
router.use('/atit/demo', (req, res, next) => {
    res.removeHeader('X-Frame-Options');
    res.header('Content-Security-Policy', "frame-ancestors 'self' https://atitkharel.com.np https://*.atitkharel.com.np http://localhost:*");
    res.header('Cross-Origin-Resource-Policy', 'cross-origin');
    next();
}, (req, res, next) => {
    // The demo folder (first path segment) of an unpublished project answers 404. Resolved like the static handler does.
    let rel;
    try { rel = decodeURIComponent(req.path); } catch (e) { return next(); }
    const dir = path.join(__dirname, 'atit', 'demo');
    const full = path.join(dir, rel);
    if (!full.startsWith(dir + path.sep)) return next();
    const first = path.relative(dir, full).split(path.sep)[0];
    if (first && projection.assetHidden('demo', first)) return res.status(404).send('Error');
    next();
}, require('express').static(require('path').join(__dirname, 'atit', 'demo'), { index: 'index.html' }));

// Animated images (GIF). Same folder as /atit/img, id without the extension.
router.get('/atit/gif', (req, res) => {
    const id = String(req.query.id || '');
    const fs = require('fs');
    const path = require('path');
    const dir = path.join(__dirname, 'atit', 'img');
    const filePath = path.join(dir, id + '.gif');

    // Stay inside the image folder.
    if (!filePath.startsWith(dir + path.sep)) {
        return res.status(400).send('Error');
    }
    if (forwarded('gif', nameOf('img', filePath, '.gif'), res)) return;
    if (projection.assetHidden('gif', path.relative(dir, filePath).split(path.sep).join('/').slice(0, -4))) return res.status(404).send('Error');

    fs.readFile(filePath, (err, data) => {
        if (err) {
            return res.status(404).send('Error');
        }
        res.header('Access-Control-Allow-Origin', '*');
        res.header('Cross-Origin-Resource-Policy', 'cross-origin');
        res.header('Cache-Control', 'public, max-age=86400');
        res.contentType('image/gif');
        res.send(data);
    });
});

// Stored media: pictures, animations and the 3D gallery's files, named by content (services/portfolioMedia.js).
// The name never changes meaning, so browsers keep it for a year; shared caches (the CDN) for an hour only, so
// unpublishing a project also takes its pictures away. no-transform keeps Content-Length, which the 3D loading bar needs.
router.get('/atit/media/:name', (req, res) => {
    let found = null;
    try { found = media.publicFile(req.params.name); } catch (err) { console.error(`Portfolio media: ${err.message}`); }
    if (!found) return res.set('Cache-Control', 'no-store').status(404).send('Error');
    res.set({
        'Access-Control-Allow-Origin': '*',
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'Content-Type': found.type,
    });
    res.sendFile(found.file, { cacheControl: false, headers: { 'Cache-Control': 'public, max-age=31536000, s-maxage=3600, immutable, no-transform' } }, (err) => {
        if (err && !res.headersSent) res.set('Cache-Control', 'no-store').status(404).send('Error');
    });
});

router.get('/ashlesha', (req, res) => {
    const ashleshaPortfolio = readJson(ASHLESHA_JSON);
    res.json(ashleshaPortfolio);
});

// NEW: Get publications from ORCID
router.get('/atit/publications', async (req, res) => {
    try {
        const atitPortfolio = projection.atit();
        const orcidId = atitPortfolio.social_links.orcid.split('/').pop(); // Extract ORCID ID from URL
        const useCache = req.query.cache !== 'false'; // Allow cache bypass with ?cache=false
        
        const publications = await publicationService.getPublications(orcidId, useCache);
        
        res.json({
            success: true,
            count: publications.length,
            cache: publicationService.getCacheStatus(),
            publications
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            error: 'Failed to fetch publications',
            message: error.message
        });
    }
});

// NEW: Merge publications with existing portfolio
router.get('/atit/full', async (req, res) => {
    try {
        const useCache = req.query.cache !== 'false';
        
        // Get static portfolio (the projection: published projects and highlights)
        const atitPortfolio = projection.atit();
        const orcidId = atitPortfolio.social_links.orcid.split('/').pop(); // Extract ORCID ID from URL
        
        // Get dynamic publications
        const publications = await publicationService.getPublications(orcidId, useCache);
        
        // Find highest ID in existing portfolio
        let maxId = Math.max(...atitPortfolio.portfolio.map(p => p.id || 0));
        
        // A paper that has its own entry in atit.json (matched by its `doi` field) is shown there, with its
        // detail page, and left out of the generated publication cards so it does not appear twice.
        const ownDois = new Set(atitPortfolio.portfolio.map(p => p.doi && String(p.doi).toLowerCase()).filter(Boolean));
        const generated = publications.filter(pub => !ownDois.has(String(pub.metadata && pub.metadata.doi).toLowerCase()));

        // Add IDs and images to publications
        const enhancedPublications = generated.map((pub, index) => {
            maxId++;
            return {
                id: maxId,
                image: 'https://i.imgur.com/cyFcMd7.jpeg', // Default research image
                video: '',
                ...pub
            };
        });
        
        // Merge portfolios
        const merged = {
            ...atitPortfolio,
            portfolio: [...atitPortfolio.portfolio, ...enhancedPublications]
        };
        
        res.json(merged);
    } catch (error) {
        // If publication fetch fails, return static portfolio only
        res.json(projection.atit());
    }
});

// NEW: Clear publications cache
router.post('/atit/publications/refresh', (req, res) => {
    publicationService.clearCache();
    res.json({
        success: true,
        message: 'Publications cache cleared'
    });
});


module.exports = router;