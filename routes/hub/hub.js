// The hub's private API: /hub/*. Every route needs an API key with the right scope, and a domain the
// operator has switched off answers 503 even to a valid key. Not listed in /api, not public.
const express = require('express');
const db = require('../../db');
const apiKeys = require('../../services/apiKeys');
const digests = require('../../services/digests');
const domains = require('../../services/domains');
const now = require('../../services/now');
const tz = require('../../services/lib/tz');
const { hubHandle } = require('../lib/handle');
const briefing = require('../../services/briefing');
const search = require('../../services/search');
const { requireKey, requireScope } = require('../../middleware/apiKey');
const { requireDomain } = require('../../middleware/domain');

const rateLimit = require('express-rate-limit');

const router = express.Router();
// Callers are machines with keys, so the global per-IP limit is skipped and this one is generous.
router.use(rateLimit({ windowMs: 15 * 60 * 1000, max: 1000, standardHeaders: true, legacyHeaders: false }));
router.use(express.json({ limit: '256kb' }));
router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
});

const read = [requireScope('digests:read'), requireDomain('digests')];
const write = [requireScope('digests:api-write'), requireDomain('digests')];

const handle = hubHandle;

// The time zone he is in, for jobs that run on his clock (?date=YYYY-MM-DD: on that day), why (location, trip, home) and since when, if known. It hints at where he is, so it takes a key that may
// read the lifelog or the trips anyway. Not in the activity log: jobs ask all day long.
const realDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
router.get('/timezone', requireKey(), handle((req, res, conn) => {
    const may = ['lifelog', 'trips'].filter((d) => apiKeys.hasScope(req.apiKey.scopes, `${d}:read`));
    if (!may.length) return res.status(403).json({ error: 'Forbidden', message: 'This key lacks the "lifelog:read" or "trips:read" scope' });
    const on = may.filter((d) => domains.isEnabled(conn, d));
    if (!on.length) return res.status(503).json({ error: 'domain_disabled', message: `The ${may[0]} domain is switched off.` });
    const { date } = req.query;
    if (date !== undefined && !realDate(String(date))) return res.status(400).json({ error: 'bad_date', message: 'date must be a date like 2027-03-01.' });
    // Where he will be is known from the trips only
    if (date && date > tz.todayIn(tz.hubTz(conn)) && !on.includes('trips')) {
        return res.status(403).json({ error: 'Forbidden', message: 'A date in the future needs the "trips:read" scope' });
    }
    const zone = tz.zoneInUse(conn, date ? tz.momentOf(conn, date) : new Date());
    // When he got somewhere by his phone is lifelog only
    const since = zone.since !== null && (zone.why !== 'location' || on.includes('lifelog')) ? new Date(zone.since).toISOString() : null;
    return res.json({ timezone: zone.tz, why: zone.why, since });
}));

// What is true about him now, at the level of the key (services/now.js)
router.get('/now', requireScope('now:read'), requireDomain('now'), handle((req, res, conn) => res.json(now.answer(conn, now.levelOf(req.apiKey.scopes)))));

// Fixed words first, so "search" is never read as a kind.
router.get('/digests', read, handle((req, res, conn) => {
    const { kind, from, to, limit, offset } = req.query;
    res.json({ digests: digests.list(conn, { kind, from, to, limit, offset }) });
}));

router.get('/digests/search', read, handle((req, res, conn) => {
    res.json({ results: digests.search(conn, req.query.q, { kind: req.query.kind, limit: req.query.limit }) });
}));

router.get('/digests/recent', read, handle((req, res, conn) => {
    res.json({ digests: digests.recent(conn, req.query.kind || 'daily', req.query.days || req.query.count) });
}));

router.get('/digests/:kind/latest', read, handle((req, res, conn) => {
    res.json(digests.latest(conn, req.params.kind));
}));

router.get('/digests/:kind/:period/revisions', read, handle((req, res, conn) => {
    res.json({ revisions: digests.revisions(conn, req.params.kind, req.params.period) });
}));

router.get('/digests/:kind/:period', read, handle((req, res, conn) => {
    res.json(digests.get(conn, req.params.kind, req.params.period, { rev: req.query.rev, visible: briefing.visibleDomainsFor(conn, req.apiKey) }));
}));

const audit = require('../../services/audit');

// The nightly job, the weekly review and the importer write here. Identifiers only in the audit row (kind, period, rev).
router.put('/digests/:kind/:period', write, handle((req, res, conn) => {
    const { body, source, model, meta, force, at } = req.body || {};
    const result = digests.put(conn, req.params.kind, req.params.period, {
        body, source, model, meta, at, force: force === true, actor: req.apiKey.name,
    }, { visible: briefing.visibleDomainsFor(conn, req.apiKey) });
    if (result.status === 'created' || result.status === 'updated') {
        audit.recordKey(conn, req.apiKey, result.status === 'created' ? 'digest_published' : 'digest_edited', { kind: req.params.kind, period: req.params.period, rev: result.rev }, req.ip);
    }
    res.status(result.status === 'created' ? 201 : 200).json(result);
}));

router.patch('/digests/:kind/:period', write, handle((req, res, conn) => {
    const { body, note } = req.body || {};
    const result = digests.edit(conn, req.params.kind, req.params.period, { body, note, actor: req.apiKey.name }, { visible: briefing.visibleDomainsFor(conn, req.apiKey) });
    if (result.status === 'updated') audit.recordKey(conn, req.apiKey, 'digest_edited', { kind: req.params.kind, period: req.params.period, rev: result.rev }, req.ip);
    res.json(result);
}));

router.post('/digests/:kind/:period/restore', write, handle((req, res, conn) => {
    const result = digests.restore(conn, req.params.kind, req.params.period, (req.body || {}).rev, req.apiKey.name, { visible: briefing.visibleDomainsFor(conn, req.apiKey) });
    if (result.status === 'updated') audit.recordKey(conn, req.apiKey, 'digest_restored', { kind: req.params.kind, period: req.params.period, rev: result.rev }, req.ip);
    res.json(result);
}));

// Needs briefing:read; what it shows follows the key's domain scopes and each domain's MCP mode, exactly as hub_overview does.
router.get('/briefing', requireScope('briefing:read'), handle((req, res, conn) => {
    const only = typeof req.query.domains === 'string' ? req.query.domains.split(',').map((d) => d.trim()).filter(Boolean) : undefined;
    res.json(briefing.collect(conn, { days: req.query.days, domains: only, visibleDomains: briefing.visibleDomainsFor(conn, req.apiKey) }));
}));

// Needs search:read; searches only the domains the key can read (same rule as the briefing).
router.get('/search', requireScope('search:read'), handle(async (req, res, conn) => {
    const only = typeof req.query.domains === 'string' ? req.query.domains.split(',').map((d) => d.trim()).filter(Boolean) : undefined;
    res.json(await search.searchHybrid(conn, req.query.q, { domains: only, perDomain: req.query.per_domain, mode: req.query.mode, visible: briefing.visibleDomainsFor(conn, req.apiKey) }));
}));

// Other domains keep their routes in their own file.
router.use('/places', require('./places')(handle));
router.use('/flights', require('./flights')(handle));
router.use('/deadlines', require('./deadlines')(handle));
router.use('/trips', require('./trips')(handle));
router.use('/projects', require('./projects')(handle));
router.use('/machines', require('./machines')(handle));
router.use('/papers', require('./papers')(handle));
router.use('/links', require('./links')(handle));
router.use('/preferences', require('./preferences')(handle));
router.use('/entities', require('./entities')(handle));
router.use('/notes', require('./notes')(handle));
router.use('/lifelog', require('./lifelog')(handle));

router.use((req, res) => res.status(404).json({ error: 'not_found', message: 'No such hub route.' }));

module.exports = router;
