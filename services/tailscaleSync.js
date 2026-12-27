// Tailscale sync (stage 8, migration 033, services/adapters/tailscale.js): the hub reads Tailscale's local status socket and keeps
// the device records (the machine registry, services/machines.js; migration 040) in step with the tailnet: online or not, last seen.
//
// NO TAILSCALE ON THE HOST IS A NORMAL STATE. Nothing here throws for it: sync/tick/start answer a state ('unavailable' and a plain
// reason), write no audit row, raise no briefing item, prune nothing, and log one info line only when a working setup stops (or comes
// back). Earlier synced data stays and is shown with its last seen / synced time. The hub boots and runs the same with no socket.
//
// MATCHING (never guessed): a node's Tailscale id (machine_status.ts_node_id) first; else the node's hostname or the first label of
// its DNS name against a device's name or alias (any case). Exactly one device that no other node wants is taken and the tailnet
// hostname becomes an alias when missing; several are 'ambiguous' and left alone (counted, never suggested). Peers no device
// claims become suggestions (Add creates a device, Dismiss hides it for good: the node id is the key). Nothing creates or deletes
// a machine on its own except the prune below.
//
// PRUNE (tailscale_auto_prune): only after a SUCCESSFUL read with at least one peer. A device that has a machine_status row (the
// sync matched it), zero links, no project location or deployment host naming it, and that is no longer in the peer list or has been
// offline longer than tailscale_stale_days, is deleted (at most 5 per sync). Its last state and revisions are kept in machine_prunes
// so it can be put back by hand; the audit row `machine_pruned` has ids and the reason, never a name. A device with any link or
// project is never pruned: it stays, shows offline with its last seen, and raises the offline briefing item.
// PRIVACY: tailnet IPs live only in machine_status.tailnet_ips and in the admin machine detail; no REST, MCP, search or graph output.
const tailscale = require('./adapters/tailscale');
const settings = require('./settings');
const entities = require('./entities');
const machines = require('./machines');
const audit = require('./audit');
const { homeTz, todayIn } = require('./lib/tz');

const TICK_MS = 60 * 1000;
const DAY_MS = 86400000;
const PRUNE_MAX = 5;
const ALIAS_CAP = 60;

const lc = (s) => String(s == null ? '' : s).toLowerCase();
const label = (s) => lc(s).split('.')[0];
const parse = (v, fallback) => { try { const x = JSON.parse(v); return x == null ? fallback : x; } catch (e) { return fallback; } };
const clock = (opts) => { const n = opts && opts.now; const d = typeof n === 'function' ? n() : n; return d instanceof Date ? d : d ? new Date(d) : new Date(); };

class TailscaleError extends entities.EntityError {}
const bad = (code, message, status = 400) => new TailscaleError(status, code, message);

const config = (conn) => ({
    on: settings.get(conn, 'tailscale_sync'),
    minutes: settings.get(conn, 'tailscale_refresh_minutes'),
    ignoreMobile: settings.get(conn, 'tailscale_ignore_mobile'),
    staleDays: settings.get(conn, 'tailscale_stale_days'),
    alertHours: settings.get(conn, 'tailscale_offline_alert_hours'),
    autoPrune: settings.get(conn, 'tailscale_auto_prune'),
    socket: settings.get(conn, 'tailscale_socket'),
});

/* ---------- state ---------- */

const syncRow = (conn) => conn.prepare('SELECT * FROM machine_sync WHERE id = 1').get();

// { state: unknown|available|unavailable, reason, attempted_at, synced_at, counts } for the Settings page.
function state(conn) {
    const r = syncRow(conn);
    return {
        state: r.state, reason: r.reason || null, attempted_at: r.attempted_at, synced_at: r.synced_at,
        counts: { peers: r.peers, matched: r.matched, suggested: pendingCount(conn), ambiguous: r.ambiguous, pruned: r.pruned },
    };
}

function setState(conn, st, reason, at, extra) {
    const was = syncRow(conn).state;
    const e = extra || {};
    conn.prepare(`UPDATE machine_sync SET state = ?, reason = ?, attempted_at = ?,
        synced_at = COALESCE(?, synced_at), peers = COALESCE(?, peers), matched = COALESCE(?, matched), suggested = COALESCE(?, suggested),
        ambiguous = COALESCE(?, ambiguous), pruned = COALESCE(?, pruned) WHERE id = 1`)
        .run(st, reason || null, at, e.synced_at || null, e.peers == null ? null : e.peers, e.matched == null ? null : e.matched,
            e.suggested == null ? null : e.suggested, e.ambiguous == null ? null : e.ambiguous, e.pruned == null ? null : e.pruned);
    // One info line per change of a working setup; "never had Tailscale" (unknown -> unavailable) stays silent.
    if (was !== st && !(was === 'unknown' && st === 'unavailable')) {
        console.info(st === 'available' ? 'Tailscale sync: reading the tailnet' : `Tailscale sync: ${reason || 'unavailable'}`);
    }
}

/* ---------- matching ---------- */

const nodeKeys = (n) => [...new Set([lc(n.hostname), lc(n.dns_name), label(n.hostname), label(n.dns_name)].filter(Boolean))];
const deviceKeys = (d) => [...new Set([lc(d.name), ...d.aliases.map(lc)].filter(Boolean))];

// nodes: [Node]; devices: [{ id, name, aliases }]; byNode: Map node_id -> machine_id (existing machine_status). Pure.
// -> { matches: [{ node, machine_id, by: 'id'|'name' }], ambiguous: [Node], unmatched: [Node] }
function matchNodes(nodes, devices, byNode, byMachine) {
    const matches = [];
    const claimed = new Set();
    const rest = [];
    const present = new Set(nodes.map((n) => n.node_id));
    for (const n of nodes) {
        const id = byNode.get(n.node_id);
        if (id != null && devices.some((d) => d.id === id)) { matches.push({ node: n, machine_id: id, by: 'id' }); claimed.add(id); } else rest.push(n);
    }
    // A device whose old node left the list (re-registered machine) can be claimed again by name.
    const free = devices.filter((d) => !claimed.has(d.id) && !(byMachine.has(d.id) && present.has(byMachine.get(d.id))));
    const cand = new Map();
    for (const n of rest) {
        const keys = new Set(nodeKeys(n));
        cand.set(n.node_id, free.filter((d) => deviceKeys(d).some((k) => keys.has(k))).map((d) => d.id));
    }
    const wanted = new Map();
    for (const ids of cand.values()) if (ids.length === 1) wanted.set(ids[0], (wanted.get(ids[0]) || 0) + 1);
    const ambiguous = [];
    const unmatched = [];
    for (const n of rest) {
        const ids = cand.get(n.node_id);
        if (ids.length === 0) unmatched.push(n);
        else if (ids.length === 1 && wanted.get(ids[0]) === 1) matches.push({ node: n, machine_id: ids[0], by: 'name' });
        else ambiguous.push(n);
    }
    return { matches, ambiguous, unmatched };
}

// A phone often reports HostName 'localhost' (or the same name as its twin): the Tailscale node name (first label of the DNS name,
// e.g. iphone-14) is the name that tells them apart. A generic or shared HostName is replaced by it; other nodes pass through. Pure.
const GENERIC_HOSTS = new Set(['', 'localhost']);
function withNodeNames(nodes) {
    const count = new Map();
    for (const n of nodes) count.set(lc(n.hostname), (count.get(lc(n.hostname)) || 0) + 1);
    return nodes.map((n) => {
        const nodeName = label(n.dns_name);
        const generic = GENERIC_HOSTS.has(lc(n.hostname)) || count.get(lc(n.hostname)) > 1;
        return generic && nodeName && lc(nodeName) !== lc(n.hostname) ? { ...n, hostname: nodeName } : n;
    });
}

// Machines other people shared into the tailnet (named alike, not yours) are never suggested; a device that already names one still syncs.
function eligible(n, cfg, nowMs) {
    if (n.shared) return false;
    if (cfg.ignoreMobile && n.mobile) return false;
    if (!n.online && n.last_seen && nowMs - Date.parse(n.last_seen) > cfg.staleDays * DAY_MS) return false;
    return true;
}

/* ---------- reading the rows ---------- */

const pendingCount = (conn) => conn.prepare("SELECT COUNT(*) AS n FROM machine_suggestions WHERE status = 'new'").get().n;

// Links on the machine, and on its old device entity while scripts/machines-apply.js has not moved them yet.
const linkCount = (conn, id) => {
    const m = conn.prepare('SELECT entity_id FROM machines WHERE id = ?').get(id);
    const one = (d, i) => conn.prepare('SELECT COUNT(*) AS n FROM links WHERE (from_domain = ? AND from_id = ?) OR (to_domain = ? AND to_id = ?)').get(d, String(i), d, String(i)).n;
    return one('machines', id) + (m && m.entity_id != null ? one('entities', m.entity_id) : 0);
};

// Ids of devices some project names as a location or deployment host (by host_id, or by the name text of an old row).
function referencedIds(conn, devices) {
    const out = new Set();
    const byName = new Map();
    for (const d of devices) for (const k of deviceKeys(d)) byName.set(k, d.id);
    for (const p of conn.prepare('SELECT locations, deployments FROM projects').all()) {
        for (const x of [...parse(p.locations, []), ...parse(p.deployments, [])]) {
            if (!x || typeof x !== 'object') continue;
            if (x.host_id != null) out.add(Number(x.host_id));
            if (x.host && byName.has(lc(x.host))) out.add(byName.get(lc(x.host)));
        }
    }
    return out;
}

const deviceRows = (conn) => conn.prepare("SELECT id, name, aliases FROM machines WHERE kind = 'device' ORDER BY id").all().map((r) => ({ id: r.id, name: r.name, aliases: parse(r.aliases, []).filter((a) => typeof a === 'string') }));

/* ---------- sync ---------- */

let busy = false;

function upsertStatus(conn, machineId, n, nowIso) {
    const lastSeen = n.online ? nowIso : n.last_seen;
    const vals = [n.node_id, n.hostname, n.dns_name, n.os, n.online ? 1 : 0, lastSeen, JSON.stringify(n.ips), n.exit_node ? 1 : 0, nowIso];
    const have = conn.prepare('SELECT id FROM machine_status WHERE machine_id = ?').get(machineId);
    if (have) {
        conn.prepare(`UPDATE machine_status SET ts_node_id = ?, ts_hostname = ?, dns_name = ?, os = ?, online = ?, last_seen = COALESCE(?, last_seen),
            tailnet_ips = ?, exit_node = ?, in_peer_list = 1, synced_at = ? WHERE id = ?`).run(...vals, have.id);
    } else {
        conn.prepare(`INSERT INTO machine_status (ts_node_id, ts_hostname, dns_name, os, online, last_seen, tailnet_ips, exit_node, in_peer_list, synced_at, machine_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`).run(...vals, machineId);
    }
}

// The tailnet hostname as an alias when the device does not have it yet (name matches count).
function addAlias(conn, machineId, n) {
    const alias = label(n.dns_name || n.hostname).slice(0, ALIAS_CAP);
    if (!alias) return;
    try {
        const m = machines.need(conn, machineId);
        const have = parse(m.aliases, []);
        if (lc(m.name) === alias || have.some((a) => lc(a) === alias) || have.length >= entities.ALIAS_MAX) return;
        // a savepoint: an alias another machine holds is refused, and that must not undo the sync
        conn.transaction(() => machines.update(conn, machineId, { aliases: [...have, alias], note: 'tailnet hostname from the Tailscale sync' }, 'tailscale', { admin: true }))();
    } catch (e) { /* an alias that does not fit is not worth a failed sync */ }
}

function prune(conn, cfg, nodes, nowIso, nowMs) {
    const done = [];
    if (!cfg.autoPrune) return done;
    const devices = deviceRows(conn);
    const refs = referencedIds(conn, devices);
    const present = new Set(nodes.map((n) => n.node_id));
    const rows = conn.prepare(`SELECT s.* FROM machine_status s JOIN machines m ON m.id = s.machine_id WHERE m.kind = 'device' ORDER BY s.last_seen, s.id`).all();
    for (const s of rows) {
        if (done.length >= PRUNE_MAX) break;
        if (refs.has(s.machine_id) || linkCount(conn, s.machine_id) > 0) continue;
        const gone = !present.has(s.ts_node_id);
        const stale = !s.online && s.last_seen && nowMs - Date.parse(s.last_seen) > cfg.staleDays * DAY_MS;
        if (!gone && !stale) continue;
        const m = conn.prepare('SELECT * FROM machines WHERE id = ?').get(s.machine_id);
        const revisions = conn.prepare('SELECT rev, snapshot, source, actor, note, at FROM machine_revisions WHERE machine_id = ? ORDER BY rev').all(s.machine_id);
        const { access_notes: _a, vault_ref: _v, ...kept } = m;
        const ledger = Number(conn.prepare('INSERT INTO machine_prunes (machine_id, reason, snapshot, revisions, status_row, at) VALUES (?, ?, ?, ?, ?, ?)')
            .run(s.machine_id, gone ? 'gone' : 'stale', JSON.stringify({ ...kept, aliases: parse(m.aliases, []), access_notes: m.access_notes, vault_ref: m.vault_ref }),
                JSON.stringify(revisions), JSON.stringify(s), nowIso).lastInsertRowid);
        machines.remove(conn, s.machine_id, { confirm: true });
        done.push({ machine_id: s.machine_id, reason: gone ? 'gone' : 'stale', ledger_id: ledger });
    }
    return done;
}

function apply(conn, cfg, read, nowIso, nowMs) {
    const nodes = withNodeNames([...(read.self ? [read.self] : []), ...read.peers]);
    const devices = deviceRows(conn);
    const rows = conn.prepare('SELECT machine_id, ts_node_id FROM machine_status').all();
    const byNode = new Map(rows.map((r) => [r.ts_node_id, r.machine_id]));
    const byMachine = new Map(rows.map((r) => [r.machine_id, r.ts_node_id]));
    const { matches, ambiguous, unmatched } = matchNodes(nodes, devices, byNode, byMachine);
    for (const m of matches) {
        if (m.by === 'name') {
            // a node id another device row still holds (it was re-pointed above in this run) would break the unique key: free it first
            conn.prepare('DELETE FROM machine_status WHERE ts_node_id = ? AND machine_id != ?').run(m.node.node_id, m.machine_id);
        }
        upsertStatus(conn, m.machine_id, m.node, nowIso);
        if (m.by === 'name') addAlias(conn, m.machine_id, m.node);
    }
    const seen = new Set(matches.map((m) => m.machine_id));
    const present = new Set(nodes.map((n) => n.node_id));
    // devices the tailnet no longer lists: kept (offline, last seen as it was), marked out of the peer list
    for (const r of conn.prepare('SELECT id, machine_id, ts_node_id FROM machine_status').all()) {
        if (seen.has(r.machine_id) || present.has(r.ts_node_id)) continue;
        conn.prepare('UPDATE machine_status SET online = 0, in_peer_list = 0, synced_at = ? WHERE id = ?').run(nowIso, r.id);
    }
    // suggestions
    const keep = new Set();
    for (const n of unmatched) {
        if (!eligible(n, cfg, nowMs)) continue;
        keep.add(n.node_id);
        const have = conn.prepare('SELECT id FROM machine_suggestions WHERE ts_node_id = ?').get(n.node_id);
        const vals = [n.hostname, n.dns_name, n.os, n.online ? 1 : 0, n.online ? nowIso : n.last_seen, nowIso];
        if (have) conn.prepare('UPDATE machine_suggestions SET hostname = ?, dns_name = ?, os = ?, online = ?, last_seen = ?, seen_at = ? WHERE id = ?').run(...vals, have.id);
        else conn.prepare("INSERT INTO machine_suggestions (hostname, dns_name, os, online, last_seen, seen_at, ts_node_id, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'new')").run(...vals, n.node_id);
    }
    for (const s of conn.prepare("SELECT id, ts_node_id FROM machine_suggestions WHERE status = 'new'").all()) {
        if (!keep.has(s.ts_node_id)) conn.prepare('DELETE FROM machine_suggestions WHERE id = ?').run(s.id);
    }
    const pruned = read.peers.length > 0 ? prune(conn, cfg, nodes, nowIso, nowMs) : [];
    return { nodes: nodes.length, matched: matches.length, ambiguous: ambiguous.length, suggested: keep.size, pruned };
}

// One read of Tailscale and the sync. Never throws for a Tailscale problem. Answers
// { ran, ok, state, reason?, counts? } ('busy' when one is already running).
async function sync(conn, opts = {}) {
    if (busy) return { ran: false, skipped: 'busy' };
    busy = true;
    try {
        const cfg = config(conn);
        const now = clock(opts);
        const nowIso = now.toISOString();
        const read = await tailscale.readStatus({ socketPath: opts.socketPath || cfg.socket, timeoutMs: opts.timeoutMs });
        if (!read.ok) {
            setState(conn, 'unavailable', read.reason, nowIso);
            return { ran: true, ok: false, state: 'unavailable', error: read.error, reason: read.reason };
        }
        let out;
        conn.transaction(() => { out = apply(conn, cfg, read, nowIso, now.getTime()); })();
        for (const p of out.pruned) audit.record(conn, 'tailscale', 'machine_pruned', { machine_id: p.machine_id, reason: p.reason, ledger_id: p.ledger_id, count: out.pruned.length });
        setState(conn, 'available', null, nowIso, { synced_at: nowIso, peers: out.nodes, matched: out.matched, suggested: pendingCount(conn), ambiguous: out.ambiguous, pruned: out.pruned.length });
        return { ran: true, ok: true, state: 'available', counts: { peers: out.nodes, matched: out.matched, suggested: pendingCount(conn), ambiguous: out.ambiguous, pruned: out.pruned.length } };
    } catch (e) {
        // A bug or a database problem must not stop the hub either; the state says so without a stack trace.
        try { setState(conn, 'unavailable', 'The Tailscale sync could not finish', new Date().toISOString()); } catch (e2) { /* nothing more to do */ }
        return { ran: true, ok: false, state: 'unavailable', error: 'error', reason: 'The Tailscale sync could not finish' };
    } finally {
        busy = false;
    }
}

// Runs when the setting is on, the interval is not 0 and the last attempt is older than it.
async function tick(conn, opts = {}) {
    try {
        const cfg = config(conn);
        if (!cfg.on) return { ran: false, skipped: 'off' };
        if (!cfg.minutes) return { ran: false, skipped: 'off' };
        const now = clock(opts);
        const last = syncRow(conn).attempted_at;
        if (last && now.getTime() - Date.parse(last) < cfg.minutes * 60000) return { ran: false, skipped: 'not due' };
        return await sync(conn, opts);
    } catch (e) {
        return { ran: false, error: 'error' };
    }
}

// First look soon after boot, then a wake every minute (each wake reads the settings and the interval again).
function start(getDb) {
    const run = () => tick(getDb()).catch(() => {});
    setTimeout(run, 30 * 1000).unref();
    setInterval(run, TICK_MS).unref();
}

/* ---------- suggestions (admin) ---------- */

const shapeSuggestion = (r) => ({
    id: r.id, hostname: r.hostname, dns_name: r.dns_name || null, os: r.os || null, online: r.online === 1, last_seen: r.last_seen || null,
    status: r.status, machine_id: r.machine_id || null, seen_at: r.seen_at,
});

function suggestions(conn, { status = 'new' } = {}) {
    const rows = status === 'all'
        ? conn.prepare('SELECT * FROM machine_suggestions ORDER BY hostname COLLATE NOCASE, id').all()
        : conn.prepare('SELECT * FROM machine_suggestions WHERE status = ? ORDER BY hostname COLLATE NOCASE, id').all(['new', 'dismissed', 'accepted'].includes(status) ? status : 'new');
    return rows.map(shapeSuggestion);
}

const needSuggestion = (conn, id) => {
    const r = Number.isInteger(Number(id)) && conn.prepare('SELECT * FROM machine_suggestions WHERE id = ?').get(Number(id));
    if (!r) throw bad('not_found', `There is no Tailscale suggestion ${String(id).slice(0, 20)}.`, 404);
    return r;
};

const osWord = (os) => ({ ios: 'iOS', macos: 'macOS', linux: 'Linux', windows: 'Windows', android: 'Android', freebsd: 'FreeBSD' }[lc(os)] || (os ? String(os) : null));

// Add: creates the device (name = hostname, alias = DNS name, description) and its machine_status row. Admin only; one tap.
function accept(conn, id, actor) {
    return conn.transaction(() => {
        const s = needSuggestion(conn, id);
        if (s.status === 'accepted') throw bad('already_accepted', 'That device was already added.', 409);
        const os = osWord(s.os);
        const description = `Device.${os ? ` ${os}.` : ''} On the tailnet as ${label(s.dns_name || s.hostname) || s.hostname}.`;
        const aliases = s.dns_name && lc(s.dns_name) !== lc(s.hostname) ? [s.dns_name.slice(0, ALIAS_CAP)] : [];
        const made = machines.create(conn, { kind: 'device', name: s.hostname, aliases, description, ...(os ? { os } : {}) }, actor, { admin: true });
        const nowIso = new Date().toISOString();
        const known = conn.prepare('SELECT ts_node_id FROM machine_status WHERE ts_node_id = ?').get(s.ts_node_id);
        if (known) conn.prepare('DELETE FROM machine_status WHERE ts_node_id = ?').run(s.ts_node_id);
        conn.prepare(`INSERT INTO machine_status (machine_id, ts_node_id, ts_hostname, dns_name, os, online, last_seen, tailnet_ips, exit_node, in_peer_list, synced_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, '[]', 0, 1, ?)`).run(made.id, s.ts_node_id, s.hostname, s.dns_name, s.os, s.online, s.last_seen, nowIso);
        conn.prepare("UPDATE machine_suggestions SET status = 'accepted', machine_id = ?, decided_at = ? WHERE id = ?").run(made.id, nowIso, s.id);
        return { status: 'accepted', id: made.id, kind: 'device', rev: made.rev, suggestion_id: s.id };
    })();
}

function dismiss(conn, id) {
    return conn.transaction(() => {
        const s = needSuggestion(conn, id);
        if (s.status === 'dismissed') return { status: 'unchanged', suggestion_id: s.id };
        conn.prepare("UPDATE machine_suggestions SET status = 'dismissed', decided_at = ? WHERE id = ?").run(new Date().toISOString(), s.id);
        return { status: 'dismissed', suggestion_id: s.id };
    })();
}

const auditDetail = (r) => ({ suggestion_id: r.suggestion_id, ...(r.id != null ? { machine_id: r.id } : {}), status: r.status });

/* ---------- reading status for the surfaces ---------- */

// Per machine id: { online (true/false; null while Tailscale is unavailable/unknown), last_seen }. No IPs, safe for REST and MCP.
function statusMap(conn) {
    const st = syncRow(conn).state === 'available';
    const m = new Map();
    for (const r of conn.prepare('SELECT machine_id, online, last_seen FROM machine_status').all()) m.set(r.machine_id, { online: st ? r.online === 1 : null, last_seen: r.last_seen || null });
    return m;
}

// One device for REST and MCP `get`: { online, last_seen } or null (not a synced device). No IPs, no hostnames, no node ids.
function publicDetail(conn, machineId) {
    const r = conn.prepare('SELECT online, last_seen FROM machine_status WHERE machine_id = ?').get(machineId);
    if (!r) return null;
    return { online: syncRow(conn).state === 'available' ? r.online === 1 : null, last_seen: r.last_seen || null };
}

// The admin machine page: everything the sync knows about one device (the IPs only here), or null.
function detail(conn, machineId) {
    const r = conn.prepare('SELECT * FROM machine_status WHERE machine_id = ?').get(machineId);
    if (!r) return null;
    const ok = syncRow(conn).state === 'available';
    return {
        online: ok ? r.online === 1 : null, last_seen: r.last_seen || null, synced_at: r.synced_at, in_peer_list: r.in_peer_list === 1,
        hostname: r.ts_hostname || null, dns_name: r.dns_name || null, os: r.os || null, exit_node: r.exit_node === 1, ips: parse(r.tailnet_ips, []),
    };
}

// Briefing items (domain machines): a device that HOSTS something (a project location or deployment names it; an entity link alone does
// not count) that has been offline
// longer than tailscale_offline_alert_hours. Only while the last read worked; ids carry the outage's start date, so a webhook fires once
// per outage and again for a new one; the item goes by itself when the device is back. No IPs.
function offlineItems(conn, now = new Date()) {
    const cfg = config(conn);
    if (!cfg.alertHours || syncRow(conn).state !== 'available') return [];
    const tz = homeTz(conn);
    const rows = conn.prepare(`SELECT s.machine_id, s.last_seen, m.name FROM machine_status s JOIN machines m ON m.id = s.machine_id
        WHERE m.kind = 'device' AND s.online = 0 AND s.last_seen IS NOT NULL ORDER BY s.last_seen, s.machine_id`).all();
    if (!rows.length) return [];
    const refs = referencedIds(conn, deviceRows(conn));
    const out = [];
    for (const r of rows) {
        if (now.getTime() - Date.parse(r.last_seen) < cfg.alertHours * 3600000) continue;
        if (!refs.has(r.machine_id)) continue; // only machines that host something raise an alert
        const since = todayIn(tz, new Date(r.last_seen));
        // The id is unchanged by migration 040 (a machine kept its entity's number), so a webhook does not send an outage twice.
        out.push({ id: `machines:${r.machine_id}:offline-${since}`, severity: 'attention', text: `${r.name} has been offline since ${since}`, date: since, ref: { domain: 'machines', id: String(r.machine_id) } });
    }
    return out;
}

module.exports = {
    TailscaleError, config, state, sync, tick, start, matchNodes, suggestions, accept, dismiss, auditDetail, statusMap, detail, publicDetail, offlineItems, pendingCount,
};
