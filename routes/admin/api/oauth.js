// OAuth for /hub/mcp: the consent page's calls (a waiting request, approve, deny) and Connected apps (list, revoke).
// The protocol endpoints themselves are in routes/oauth.js; see services/oauth.js.
const oauth = require('../../../services/oauth');

module.exports = (api, ctx) => {
    const { db } = ctx;

    const fail = (res, err, what) => {
        if (err instanceof oauth.ConsentError) return res.status(err.status).json({ error: err.message });
        console.error(`oauth ${what} failed:`, err.message);
        return res.status(500).json({ error: `Could not ${what}.` });
    };
    const needOn = (req, res, next) => (oauth.isEnabled() ? next() : res.status(404).json({ error: 'OAuth is off (set HUB_PUBLIC_URL).' }));

    // ---- consent page (/admin/consent.html?req=...) ----
    api.get('/oauth/pending/:id', needOn, (req, res) => {
        try { res.json(oauth.pending(db.get(), req.params.id)); } catch (err) { fail(res, err, 'load the request'); }
    });

    api.post('/oauth/pending/:id/approve', needOn, (req, res) => {
        try {
            const out = oauth.approve(db.get(), req.params.id, (req.body || {}).scopes, req.ip);
            res.json({ redirect: out.redirect });
        } catch (err) { fail(res, err, 'approve the request'); }
    });

    api.post('/oauth/pending/:id/deny', needOn, (req, res) => {
        try { res.json(oauth.deny(db.get(), req.params.id)); } catch (err) { fail(res, err, 'decline the request'); }
    });

    // ---- connected apps ----
    api.get('/oauth/apps', (req, res) => res.json(oauth.apps(db.get())));

    // What can be ticked for a connected app (the consent page's own list).
    api.get('/oauth/choices', (req, res) => {
        try { res.json(oauth.choices(db.get())); } catch (err) { fail(res, err, 'load the choices'); }
    });

    api.patch('/oauth/apps/:id', (req, res) => {
        try { res.json(oauth.updateGrant(db.get(), Number(req.params.id), (req.body || {}).scopes, req.ip)); } catch (err) { fail(res, err, 'change the app'); }
    });

    api.delete('/oauth/apps/:id', (req, res) => {
        if (!oauth.revokeGrant(db.get(), Number(req.params.id), req.ip)) return res.status(404).json({ error: 'No connected app with that id.' });
        res.json({ ok: true });
    });
};
