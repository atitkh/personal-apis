// Hub settings: typed key/value rows in hub_settings (migration 014), admin-only. A key without a row has its default.
// Editable keys are the ones in DEFS (validated here); internal keys (last_backup_error) are written by the services.
//   timezone            IANA zone the hub calls "today" in (default DIGEST_TZ, else America/Chicago)
//   timezone.follow_trips  bool, default true: "today" follows the running trip's zone (services/lib/tz.js); filed days stay in timezone
//   timezone.follow_location  bool, default true: the zone where the phone says he stays comes before the trip's (services/timeZone.js)
//   backup.enabled      bool, default true
//   backup.dir          absolute path, default <data dir>/backups
//   backup.every_hours  integer 1..168, default 24
//   backup.keep         integer 1..90, default 7
//   backup.verify_after bool, default true: check each scheduled backup after writing it
//   lifelog.retention_days  integer 1..36500 or null (default null = keep forever). Stored only: no job deletes
//                       anything yet, and the Settings page does not show it.
//   lifelog_from_locations  write (default) or off: whether visits and trips are filed as lifelog episodes
//   lifelog_from_work       write (default) or off: whether work Atit was part of is filed as lifelog episodes (services/workLifelog.js)
//                       (services/locationEpisodes.js)
//   lifelog_from_calendar  write (default) or off: whether calendar events that are over are filed as lifelog episodes
//                       (services/calendarEpisodes.js)
//   papers.dir          absolute path inside /papers, default null = <PAPERS_DIR>/repo (the Papers-Hub clone)
//   gitea_base_url      http(s) URL the hub reaches Gitea at, no credentials (default http://host.docker.internal:9999).
//                       The API token is NOT a setting: it is read from the GITEA_ACCESS_TOKEN environment variable.
//   gitea_public_url    http(s) URL people open Gitea links at, no credentials (default https://git.atitkharel.com.np); every link the hub shows or stores uses it.
//   gitea_refresh_hours integer 0..168, default 6: how often the hub refreshes linked repos' activity (0 = off)
//   tailscale_sync      bool, default true: the hub reads Tailscale's local status socket (no Tailscale on the host = idle, never an error)
//   tailscale_refresh_minutes integer 0..1440, default 15 (0 = off: only Sync now)
//   tailscale_ignore_mobile   bool, default false: true stops iOS/Android peers being suggested as devices (registered ones still sync)
//   tailscale_stale_days      integer 1..3650, default 180: peers offline longer are not suggested; unlinked devices offline longer are pruned
//   tailscale_offline_alert_hours integer 0..8760, default 24 (0 = off): a linked device offline this long raises a briefing item
//   tailscale_auto_prune      bool, default true: delete unlinked, unreferenced devices that left the tailnet or went stale
//   papers_repo               owner/name of the Papers-Hub repo on Gitea (default atitkh/Papers-Hub); cloned to <PAPERS_DIR>/repo (services/papersGit.js)
//   papers_fetch_minutes      integer 0..1440, default 5 (0 = off): how often the hub fetches the Papers-Hub remote
//   papers.overleaf_pull_minutes integer 0..1440, default 10 or env OVERLEAF_PULL_MINUTES (0 = off): how often every Overleaf-linked paper is pulled
//   papers.overleaf_autopublish_minutes integer 0..1440, default 5 (0 = off): quiet time after the last paper/ edit before an 'automatic' paper is published
//   papers_push               bool, default false: push the hub's commits to Gitea after each edit (off until Atit turns it on)
//   publications.orcid        ORCID iD whose public works the publications sync reads (services/publications.js)
//   publications.auto         bool, default false: sync the publications by itself
//   publications.every        daily (default) or weekly
//   places.search_url         https URL of the Nominatim search the Places page asks, only when Atit presses Search (services/placeSearch.js);
//                             default OpenStreetMap's own, empty = off
//   signals.keep_days         integer 0..36500, default 0 (= for good): how long the work signals are kept (services/signalStore.js)
//   locations.quiet_hours     integer 0..720, default 24 (0 = off): warn when no location source sent a point for this long (services/locationQuiet.js)
//   tailscale_socket          absolute path of tailscaled's socket (default /var/run/tailscale/tailscaled.sock)
const path = require('path');

class SettingError extends Error {
    constructor(message, key) {
        super(message);
        this.name = 'SettingError';
        this.status = 400;
        this.code = 'bad_setting';
        this.key = key;
    }
}

const FALLBACK_TZ = 'America/Chicago';
const defaultTz = () => process.env.DIGEST_TZ || FALLBACK_TZ;

function validTz(v) {
    if (typeof v !== 'string' || !v.trim() || v.length > 60) return false;
    try { new Intl.DateTimeFormat('en-US', { timeZone: v.trim() }); return true; } catch (e) { return false; }
}

const bool = (key) => (v) => {
    if (v === true || v === 'true' || v === '1' || v === 1) return true;
    if (v === false || v === 'false' || v === '0' || v === 0) return false;
    throw new SettingError(`${key} must be true or false.`, key);
};
const int = (key, min, max) => (v) => {
    const n = typeof v === 'number' ? v : /^\s*\d+\s*$/.test(String(v)) ? Number(v) : NaN;
    if (!Number.isInteger(n) || n < min || n > max) throw new SettingError(`${key} must be a whole number from ${min} to ${max}.`, key);
    return n;
};

// Each def: parse (value -> clean value, throws SettingError), serialize (clean -> text), read (text -> value), def(conn) default.
const DEFS = {
    timezone: {
        parse: (v) => {
            if (!validTz(v)) throw new SettingError('timezone must be an IANA time zone name such as America/Chicago.', 'timezone');
            return String(v).trim();
        },
        def: () => defaultTz(),
    },
    'timezone.follow_trips': { parse: bool('timezone.follow_trips'), def: () => true },
    'timezone.follow_location': { parse: bool('timezone.follow_location'), def: () => true },
    'backup.enabled': { parse: bool('backup.enabled'), def: () => true },
    'backup.dir': {
        parse: (v) => {
            if (typeof v !== 'string' || !v.trim()) throw new SettingError('backup.dir must be a folder path.', 'backup.dir');
            const s = v.trim();
            if (s.length > 500 || s.includes('\0')) throw new SettingError('backup.dir is not a usable path.', 'backup.dir');
            if (!path.isAbsolute(s)) throw new SettingError('backup.dir must be an absolute path (it starts with /).', 'backup.dir');
            return path.resolve(s);
        },
        def: (conn) => defaultBackupDir(conn),
    },
    'backup.every_hours': { parse: int('backup.every_hours', 1, 168), def: () => 24 },
    'backup.keep': { parse: int('backup.keep', 1, 90), def: () => 7 },
    'backup.verify_after': { parse: bool('backup.verify_after'), def: () => true },
    'lifelog.retention_days': { parse: int('lifelog.retention_days', 1, 36500), def: () => null },
};
const GITEA_DEFAULT_URL = 'http://host.docker.internal:9999';
DEFS.gitea_base_url = {
    parse: (v) => {
        const bad = () => new SettingError('gitea_base_url must be an http or https address such as http://host.docker.internal:9999 (no user name, password or query).', 'gitea_base_url');
        if (typeof v !== 'string' || !v.trim() || v.length > 200) throw bad();
        let u;
        try { u = new URL(v.trim()); } catch (e) { throw bad(); }
        if (!/^https?:$/.test(u.protocol) || !u.hostname || u.username || u.password || u.search || u.hash) throw bad();
        return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
    },
    def: () => GITEA_DEFAULT_URL,
};
const GITEA_PUBLIC_DEFAULT = 'https://git.atitkharel.com.np';
DEFS.gitea_public_url = {
    parse: (v) => {
        const bad = () => new SettingError('gitea_public_url must be an http or https address such as https://git.example.com (no user name, password or query).', 'gitea_public_url');
        if (typeof v !== 'string' || !v.trim() || v.length > 200) throw bad();
        let u;
        try { u = new URL(v.trim()); } catch (e) { throw bad(); }
        if (!/^https?:$/.test(u.protocol) || !u.hostname || u.username || u.password || u.search || u.hash) throw bad();
        return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
    },
    def: () => GITEA_PUBLIC_DEFAULT,
};
DEFS.gitea_refresh_hours = { parse: int('gitea_refresh_hours', 0, 168), def: () => 6 };
DEFS.tailscale_sync = { parse: bool('tailscale_sync'), def: () => true };
DEFS.tailscale_refresh_minutes = { parse: int('tailscale_refresh_minutes', 0, 1440), def: () => 15 };
DEFS.tailscale_ignore_mobile = { parse: bool('tailscale_ignore_mobile'), def: () => false };
DEFS.tailscale_stale_days = { parse: int('tailscale_stale_days', 1, 3650), def: () => 180 };
DEFS.tailscale_offline_alert_hours = { parse: int('tailscale_offline_alert_hours', 0, 8760), def: () => 24 };
DEFS.tailscale_auto_prune = { parse: bool('tailscale_auto_prune'), def: () => true };
const TS_SOCKET = '/var/run/tailscale/tailscaled.sock';
DEFS.tailscale_socket = {
    parse: (v) => {
        if (typeof v !== 'string' || !v.trim() || v.length > 300 || v.includes('\0') || !path.isAbsolute(v.trim())) {
            throw new SettingError('tailscale_socket must be an absolute path such as /var/run/tailscale/tailscaled.sock.', 'tailscale_socket');
        }
        return path.resolve(v.trim());
    },
    def: () => TS_SOCKET,
};
DEFS.papers_fetch_minutes = { parse: int('papers_fetch_minutes', 0, 1440), def: () => 5 };
// papers.dir: folder of the Papers-Hub clone inside the container; null = default <PAPERS_DIR>/repo (/papers/repo). Must be inside /papers.
// Changing it only points the next papers git call elsewhere; no file is moved or deleted.
DEFS['papers.dir'] = {
    parse: (v) => {
        const bad = (m) => new SettingError(m, 'papers.dir');
        if (typeof v !== 'string' || !v.trim()) throw bad('papers.dir must be a folder path.');
        const s = v.trim();
        if (s.length > 500 || s.includes('\0')) throw bad('papers.dir is not a usable path.');
        if (!path.isAbsolute(s)) throw bad('papers.dir must be an absolute path (it starts with /).');
        const r = path.resolve(s);
        if (r === '/papers' || !r.startsWith('/papers/')) throw bad('papers.dir must be a folder inside /papers.');
        return r;
    },
    def: () => null,
};
DEFS['papers.overleaf_pull_minutes'] = { parse: int('papers.overleaf_pull_minutes', 0, 1440), def: () => { const e = parseInt(process.env.OVERLEAF_PULL_MINUTES, 10); return Number.isFinite(e) && e >= 0 && e <= 1440 ? e : 10; } };
DEFS['papers.overleaf_autopublish_minutes'] = { parse: int('papers.overleaf_autopublish_minutes', 0, 1440), def: () => 5 };
// Full URL of the Papers-Hub remote on any Git host; empty = the default (env PAPERS_REMOTE, else gitea_base_url/papers_repo).
DEFS['papers.remote_url'] = {
    parse: (v) => {
        // the value is never put in the message: it could hold a credential
        const bad = () => new SettingError('Repository URL must be a full http or https git address such as https://github.com/owner/repo.git (no user name, password, token or query).', 'papers.remote_url');
        if (typeof v !== 'string' || v.trim().length > 500) throw bad();
        const s = v.trim();
        let u;
        try { u = new URL(s); } catch (e) { throw bad(); }
        if (!/^https?:\/\/[^/\\@]+\/[^\\\s]+$/i.test(s) || u.username || u.password || u.search || u.hash || u.pathname === '/') throw bad();
        return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
    },
    def: () => '',
};
DEFS.papers_push = { parse: bool('papers_push'), def: () => false };
DEFS.papers_repo = {
    parse: (v) => {
        const s = typeof v === 'string' ? v.trim().replace(/\.git$/, '') : '';
        if (!/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(s) || s.includes('..')) throw new SettingError('papers_repo must be owner/name on Gitea, such as atitkh/Papers-Hub.', 'papers_repo');
        return s;
    },
    def: () => 'atitkh/Papers-Hub',
};
// The last character of an ORCID iD is an ISO 7064 mod 11-2 check digit.
const orcidOk = (s) => {
    const d = s.replace(/-/g, '');
    let t = 0;
    for (const c of d.slice(0, 15)) t = (t + Number(c)) * 2;
    const k = (12 - (t % 11)) % 11;
    return (k === 10 ? 'X' : String(k)) === d[15];
};
DEFS['publications.orcid'] = {
    parse: (v) => {
        const s = String(v == null ? '' : v).trim().replace(/^https?:\/\/orcid\.org\//i, '').toUpperCase();
        if (!/^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/.test(s) || !orcidOk(s)) throw new SettingError('ORCID iD looks like 0000-0002-1825-0097.', 'publications.orcid');
        return s;
    },
    def: () => '0009-0001-6174-7314',
};
DEFS['publications.auto'] = { parse: bool('publications.auto'), def: () => false };
DEFS['publications.every'] = {
    parse: (v) => { if (v !== 'daily' && v !== 'weekly') throw new SettingError('publications.every is daily or weekly.', 'publications.every'); return v; },
    def: () => 'daily',
};
DEFS.lifelog_from_locations = {
    parse: (v) => { if (v !== 'off' && v !== 'write') throw new SettingError('lifelog_from_locations is off or write.', 'lifelog_from_locations'); return v; },
    def: () => 'write',
};
DEFS.lifelog_from_calendar = {
    parse: (v) => { if (v !== 'off' && v !== 'write') throw new SettingError('lifelog_from_calendar is off or write.', 'lifelog_from_calendar'); return v; },
    def: () => 'write',
};
DEFS.lifelog_from_work = {
    parse: (v) => { if (v !== 'off' && v !== 'write') throw new SettingError('lifelog_from_work is off or write.', 'lifelog_from_work'); return v; },
    def: () => 'write',
};
DEFS['places.search_url'] = {
    parse: (v) => {
        const bad = () => new SettingError('places.search_url must be an https address such as https://nominatim.openstreetmap.org/search (no user name, password or query), or empty to switch the search off.', 'places.search_url');
        if (typeof v !== 'string' || v.length > 200) throw bad();
        if (!v.trim()) return '';
        let u;
        try { u = new URL(v.trim()); } catch (e) { throw bad(); }
        if (u.protocol !== 'https:' || !u.hostname || u.username || u.password || u.search || u.hash) throw bad();
        return `${u.origin}${u.pathname}`;
    },
    def: () => 'https://nominatim.openstreetmap.org/search',
};
DEFS['locations.quiet_hours'] = { parse: int('locations.quiet_hours', 0, 720), def: () => 24 };
DEFS['signals.keep_days'] = { parse: int('signals.keep_days', 0, 36500), def: () => 0 };
const KEYS = Object.keys(DEFS);
const INTERNAL = ['last_backup_error'];

// <data dir>/backups, or null for an in-memory database.
function defaultBackupDir(conn) {
    if (!conn || conn.memory || !conn.name) return null;
    return path.join(path.dirname(conn.name), 'backups');
}

function raw(conn, key) {
    const row = conn.prepare('SELECT value FROM hub_settings WHERE key = ?').get(key);
    return row ? row.value : undefined;
}

// The value of one setting: the stored one if it is still valid, else the default.
function get(conn, key) {
    if (!DEFS[key]) throw new SettingError(`Unknown setting ${String(key).slice(0, 40)}.`, key);
    const text = raw(conn, key);
    if (text !== undefined) {
        try { return DEFS[key].parse(text); } catch (e) { /* a bad stored value falls back to the default */ }
    }
    return DEFS[key].def(conn);
}

const isDefault = (conn, key) => raw(conn, key) === undefined;

// Every editable setting: { values, defaults, changed } (changed: keys that have their own row).
function all(conn) {
    const values = {};
    const defaults = {};
    const custom = [];
    for (const k of KEYS) {
        values[k] = get(conn, k);
        defaults[k] = DEFS[k].def(conn);
        if (!isDefault(conn, k)) custom.push(k);
    }
    return { values, defaults, custom };
}

// Validates and stores one setting. A null/empty value for backup.dir (or any key) goes back to the default (row removed).
// Returns { key, old, new } with the effective values; unchanged settings return changed false.
function set(conn, key, value) {
    if (!DEFS[key]) throw new SettingError(`Unknown setting ${String(key).slice(0, 40)}.`, key);
    const old = get(conn, key);
    if (value === null || (typeof value === 'string' && !value.trim() && ['backup.dir', 'papers.dir', 'papers.remote_url'].includes(key))) {
        conn.prepare('DELETE FROM hub_settings WHERE key = ?').run(key);
        const now = get(conn, key);
        return { key, old, new: now, changed: old !== now };
    }
    const clean = DEFS[key].parse(value);
    conn.prepare('INSERT INTO hub_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
        .run(key, String(clean), new Date().toISOString());
    return { key, old, new: clean, changed: old !== clean };
}

// Internal text values (last_backup_error): not validated as settings, never editable through the admin API.
function getInternal(conn, key) {
    if (!INTERNAL.includes(key)) throw new SettingError(`Unknown setting ${String(key).slice(0, 40)}.`, key);
    const v = raw(conn, key);
    return v === undefined ? null : v;
}
function setInternal(conn, key, value) {
    if (!INTERNAL.includes(key)) throw new SettingError(`Unknown setting ${String(key).slice(0, 40)}.`, key);
    if (value == null) conn.prepare('DELETE FROM hub_settings WHERE key = ?').run(key);
    else {
        conn.prepare('INSERT INTO hub_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
            .run(key, String(value).slice(0, 500), new Date().toISOString());
    }
}

// Checks one value against its rules without storing it; returns the clean value or throws SettingError.
function validate(key, value) {
    if (!DEFS[key]) throw new SettingError(`Unknown setting ${String(key).slice(0, 40)}.`, key);
    return DEFS[key].parse(value);
}
module.exports = { validate, get, set, all, getInternal, setInternal, defaultBackupDir, validTz, SettingError, KEYS, FALLBACK_TZ };
