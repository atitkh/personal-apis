// Settings: the hub time zone, the backup schedule and Gitea (base URL, refresh interval; never the token). Admin session only; never over /hub or MCP.
// Shape (GET and PUT body): { timezone, backup: { enabled, dir, every_hours, keep, verify_after }, gitea: { base_url, public_url, refresh_hours }, tailscale: { sync, refresh_minutes, ignore_mobile, stale_days, offline_alert_hours, auto_prune, socket }, publications: { orcid, auto, every }, places: { search_url } }. PUT is partial: only the
// keys sent change; every one is checked before any is saved. backup.dir null (or empty) goes back to the default folder.
const settings = require('../../../services/settings');
const backup = require('../../../services/backup');
const overleafToken = require('../../../services/overleafToken');
const papersGit = require('../../../services/papersGit');
const papersGitToken = require('../../../services/papersGitToken');
const papersOverleaf = require('../../../services/papersOverleaf');
const { zoneInUse } = require('../../../services/lib/tz');
const timeZone = require('../../../services/timeZone');
const fs = require('fs');
const path = require('path');

const BACKUP_KEYS = ['enabled', 'dir', 'every_hours', 'keep', 'verify_after'];
const PAPERS_KEYS = ['dir', 'overleaf_pull_minutes', 'overleaf_autopublish_minutes'];
const GITEA_KEYS = ['base_url', 'public_url', 'refresh_hours'];
const TS_KEYS = ['sync', 'refresh_minutes', 'ignore_mobile', 'stale_days', 'offline_alert_hours', 'auto_prune', 'socket'];
const PUB_KEYS = ['orcid', 'auto', 'every'];
const PLACES_KEYS = ['search_url'];
const SIGNALS_KEYS = ['keep_days'];
const LOCATIONS_KEYS = ['quiet_hours'];

const shape = (conn) => {
    const { values, defaults, custom } = settings.all(conn);
    const pick = (v) => ({
        timezone: v.timezone,
        timezone_follow_trips: v['timezone.follow_trips'],
        timezone_follow_location: v['timezone.follow_location'],
        backup: Object.fromEntries(BACKUP_KEYS.map((k) => [k, v[`backup.${k}`]])),
        papers: Object.fromEntries(PAPERS_KEYS.map((k) => [k, v[`papers.${k}`]])),
        gitea: Object.fromEntries(GITEA_KEYS.map((k) => [k, v[`gitea_${k}`]])),
        tailscale: Object.fromEntries(TS_KEYS.map((k) => [k, v[`tailscale_${k}`]])),
        publications: Object.fromEntries(PUB_KEYS.map((k) => [k, v[`publications.${k}`]])),
        places: Object.fromEntries(PLACES_KEYS.map((k) => [k, v[`places.${k}`]])),
        signals: Object.fromEntries(SIGNALS_KEYS.map((k) => [k, v[`signals.${k}`]])),
        locations: Object.fromEntries(LOCATIONS_KEYS.map((k) => [k, v[`locations.${k}`]])),
    });
    // gitea_token_set: only whether GITEA_ACCESS_TOKEN is set in the environment, never the token.
    return { settings: pick(values), defaults: pick(defaults), custom, zone_in_use: zoneInUse(conn), status: backup.status(conn), gitea_token_set: require('../../../services/adapters/gitea').configured() };
};

// { timezone, backup: {..} } -> [[key, value], ...]; unknown keys are a 400.
function flatten(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new settings.SettingError('Send an object of settings.', null);
    const out = [];
    for (const [k, v] of Object.entries(body)) {
        if (k === 'timezone') out.push(['timezone', v]);
        else if (k === 'timezone_follow_trips') out.push(['timezone.follow_trips', v]);
        else if (k === 'timezone_follow_location') out.push(['timezone.follow_location', v]);
        else if (k === 'backup' && v && typeof v === 'object' && !Array.isArray(v)) {
            for (const [bk, bv] of Object.entries(v)) {
                if (!BACKUP_KEYS.includes(bk)) throw new settings.SettingError(`Unknown backup setting ${String(bk).slice(0, 40)}.`, `backup.${bk}`);
                out.push([`backup.${bk}`, bv]);
            }
        } else if (k === 'papers' && v && typeof v === 'object' && !Array.isArray(v)) {
            for (const [pk, pv] of Object.entries(v)) {
                if (!PAPERS_KEYS.includes(pk)) throw new settings.SettingError(`Unknown papers setting ${String(pk).slice(0, 40)}.`, `papers.${pk}`);
                out.push([`papers.${pk}`, pv]);
            }
        } else if (k === 'gitea' && v && typeof v === 'object' && !Array.isArray(v)) {
            for (const [gk, gv] of Object.entries(v)) {
                if (!GITEA_KEYS.includes(gk)) throw new settings.SettingError(`Unknown gitea setting ${String(gk).slice(0, 40)}.`, `gitea_${gk}`);
                out.push([`gitea_${gk}`, gv]);
            }
        } else if (k === 'tailscale' && v && typeof v === 'object' && !Array.isArray(v)) {
            for (const [tk, tv] of Object.entries(v)) {
                if (!TS_KEYS.includes(tk)) throw new settings.SettingError(`Unknown tailscale setting ${String(tk).slice(0, 40)}.`, `tailscale_${tk}`);
                out.push([`tailscale_${tk}`, tv]);
            }
        } else if (k === 'publications' && v && typeof v === 'object' && !Array.isArray(v)) {
            for (const [pk, pv] of Object.entries(v)) {
                if (!PUB_KEYS.includes(pk)) throw new settings.SettingError(`Unknown publications setting ${String(pk).slice(0, 40)}.`, `publications.${pk}`);
                out.push([`publications.${pk}`, pv]);
            }
        } else if (k === 'places' && v && typeof v === 'object' && !Array.isArray(v)) {
            for (const [pk, pv] of Object.entries(v)) {
                if (!PLACES_KEYS.includes(pk)) throw new settings.SettingError(`Unknown places setting ${String(pk).slice(0, 40)}.`, `places.${pk}`);
                out.push([`places.${pk}`, pv]);
            }
        } else if (k === 'signals' && v && typeof v === 'object' && !Array.isArray(v)) {
            for (const [pk, pv] of Object.entries(v)) {
                if (!SIGNALS_KEYS.includes(pk)) throw new settings.SettingError(`Unknown signals setting ${String(pk).slice(0, 40)}.`, `signals.${pk}`);
                out.push([`signals.${pk}`, pv]);
            }
        } else if (k === 'locations' && v && typeof v === 'object' && !Array.isArray(v)) {
            for (const [pk, pv] of Object.entries(v)) {
                if (!LOCATIONS_KEYS.includes(pk)) throw new settings.SettingError(`Unknown locations setting ${String(pk).slice(0, 40)}.`, `locations.${pk}`);
                out.push([`locations.${pk}`, pv]);
            }
        } else throw new settings.SettingError(`Unknown setting ${String(k).slice(0, 40)}.`, k);
    }
    if (!out.length) throw new settings.SettingError('Nothing to change.', null);
    return out;
}

module.exports = (api, ctx) => {
    const { db, audit } = ctx;
    const handler = (fn) => (req, res) => {
        try {
            fn(req, res, db.get());
        } catch (err) {
            if (err instanceof settings.SettingError || err instanceof backup.DirError) {
                return res.status(400).json({ error: err.message, ...(err.key ? { field: err.key } : {}) });
            }
            console.error('admin settings error:', err);
            res.status(500).json({ error: 'Something went wrong.' });
        }
    };

    // The error object is not logged: it could hold what was sent.
    const asyncHandler = (fn) => async (req, res) => {
        try { await fn(req, res, db.get()); } catch (err) {
            console.error('admin settings async error:', err.code || err.name);
            res.status(500).json({ error: 'Something went wrong.' });
        }
    };

    api.get('/settings', handler((req, res, conn) => res.json(shape(conn))));

    api.put('/settings', handler((req, res, conn) => {
        const pairs = flatten(req.body);
        // check everything first, so a bad field saves nothing
        const clean = pairs.map(([k, v]) => {
            if (k === 'papers.dir' && v !== null && !(typeof v === 'string' && !v.trim())) settings.validate('papers.dir', v);
            if (k === 'backup.dir' && v !== null && !(typeof v === 'string' && !v.trim())) backup.allowedDir(v);
            return [k, v];
        });
        const changes = [];
        conn.transaction(() => {
            for (const [k, v] of clean) {
                const r = settings.set(conn, k, v);
                if (r.changed) changes.push(r);
            }
            if (changes.some((c) => c.key.startsWith('timezone'))) timeZone.check(conn, Date.now(), { notBefore: Date.now() });
        })();
        for (const c of changes) audit.record(conn, 'admin', 'setting_changed', { key: c.key, from: c.old, to: c.new }, req.ip);
        res.json({ ok: true, changed: changes.map((c) => c.key), ...shape(conn) });
    }));

    // Writes and deletes a small file in the folder (made if missing) and says how much room is left.
    // Read-only look at the clone folder: never creates, moves or deletes anything.
    api.post('/settings/papers-dir/test', handler((req, res, conn) => {
        const input = req.body && typeof req.body.dir === 'string' && req.body.dir.trim() ? req.body.dir : null;
        const resolved = input ? settings.validate('papers.dir', input) : path.join(process.env.PAPERS_DIR || '/papers', 'repo');
        const out = { ok: false, resolved, exists: false, is_repo: false, writable: false };
        try {
            const st = fs.statSync(resolved);
            out.exists = true;
            if (!st.isDirectory()) { out.error = `${resolved} exists but is not a folder.`; return res.json(out); }
            out.is_repo = fs.existsSync(path.join(resolved, '.git'));
            try { fs.accessSync(resolved, fs.constants.W_OK); out.writable = true; } catch (e) { /* reported below */ }
            out.ok = out.writable;
            if (!out.writable) out.error = `Cannot write in ${resolved}.`;
        } catch (e) { out.ok = true; out.note = 'The folder does not exist yet; the clone is made there at the next sync.'; out.writable = null; }
        res.json(out);
    }));

    // Papers git sync: remote, push, fetch interval and the write-only Git access token.
    const gitShape = (conn) => {
        const cfg = papersGit.config(conn);
        return {
            remote_url: settings.get(conn, 'papers.remote_url'),
            effective_remote: cfg.remote ? papersGit.redact(cfg.remote, cfg) : null,
            token: { source: papersGitToken.resolve(conn, { remote: cfg.remote, giteaBase: settings.get(conn, 'gitea_base_url') }).source, ...papersGitToken.info(conn) },
            push: cfg.push,
            fetch_minutes: cfg.fetchMinutes,
        };
    };
    const GIT_FIELDS = { remote_url: 'papers.remote_url', push: 'papers_push', fetch_minutes: 'papers_fetch_minutes' };

    api.get('/settings/papers-git', handler((req, res, conn) => res.json(gitShape(conn))));

    api.put('/settings/papers-git', asyncHandler(async (req, res, conn) => {
        const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
        const unknown = Object.keys(body).find((k) => k !== 'token' && !Object.prototype.hasOwnProperty.call(GIT_FIELDS, k));
        if (unknown !== undefined) return res.status(400).json({ error: `Unknown field ${unknown.slice(0, 40)}.` });
        const changes = [];
        const hasToken = body.token !== undefined;
        try {
            conn.transaction(() => {
                for (const [field, key] of Object.entries(GIT_FIELDS)) {
                    if (body[field] === undefined) continue;
                    const r = settings.set(conn, key, field === 'remote_url' && body[field] === '' ? null : body[field]);
                    if (r.changed) changes.push(r);
                }
                if (hasToken) papersGitToken.set(conn, body.token);
            })();
        } catch (e) {
            if (e instanceof settings.SettingError) return res.status(400).json({ error: e.message, field: e.key === 'papers.remote_url' ? 'remote_url' : e.key });
            if (e instanceof papersGitToken.TokenError) return res.status(e.status).json({ error: e.message, field: 'token' });
            throw e;
        }
        for (const c of changes) audit.record(conn, 'admin', 'setting_changed', { key: c.key, from: c.old, to: c.new }, req.ip);
        if (hasToken) audit.record(conn, 'admin', 'papers_git_token_saved', {}, req.ip);
        if (hasToken || changes.some((c) => c.key === 'papers.remote_url')) await papersGit.remoteChanged(papersGit.config(conn));
        res.json(gitShape(conn));
    }));

    api.delete('/settings/papers-git/token', asyncHandler(async (req, res, conn) => {
        if (papersGitToken.clear(conn)) {
            audit.record(conn, 'admin', 'papers_git_token_removed', {}, req.ip);
            await papersGit.remoteChanged(papersGit.config(conn));
        }
        res.json(gitShape(conn));
    }));

    api.post('/settings/papers-git/test', asyncHandler(async (req, res, conn) => {
        res.json(await papersGit.testRemote(papersGit.config(conn)));
    }));

    // The Overleaf token: write-only. No answer, audit row or log line ever carries it.
    api.get('/settings/overleaf', handler((req, res, conn) => {
        res.json(overleafToken.status(conn));
    }));

    api.put('/settings/overleaf', handler((req, res, conn) => {
        try { overleafToken.set(conn, (req.body || {}).token); } catch (e) {
            if (!(e instanceof overleafToken.TokenError)) throw e;
            return res.status(e.status).json({ error: e.message, code: e.code, field: 'token' });
        }
        audit.record(conn, 'admin', 'overleaf_token_saved', {}, req.ip);
        res.json(overleafToken.status(conn));
    }));

    api.delete('/settings/overleaf', handler((req, res, conn) => {
        if (overleafToken.clear(conn)) audit.record(conn, 'admin', 'overleaf_token_removed', {}, req.ip);
        res.json(overleafToken.status(conn));
    }));

    api.post('/settings/overleaf/test', asyncHandler(async (req, res, conn) => {
        const given = (req.body || {}).project_id;
        const id = given == null || given === '' ? null : papersOverleaf.parseProjectId(given);
        if (given != null && given !== '' && !id) return res.status(400).json({ error: 'project_id is an Overleaf project URL or its 24-character id.', code: 'bad_project_id', field: 'project_id' });
        res.json(await papersOverleaf.testAccess(conn, id));
    }));

    api.post('/settings/backup-dir/test', handler((req, res) => {
        res.json(backup.checkDir(req.body && req.body.dir));
    }));
};
