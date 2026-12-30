// Home Assistant as a source, over its WebSocket API. The hub only reads there. It follows the chosen entities live and no others.
//
// A change is a sign to look, a few seconds later, when the check-in it belongs to is whole: the history is read again with some overlap, the
// changes that are not in it yet are added, and rules.points() / rules.health() make the same points and values of it every time. So a break, a
// restart and an ordinary change all go the same way, and what was stored before is a duplicate.
//
// No state, name or address ends up in an error or a log.
const { HubError } = require('../errors');
const webSocket = require('../lib/webSocket');
const { guard } = require('./address');
const rules = require('./homeAssistantRules');

const HOUR_MS = 3600000;
const OVERLAP_MS = 3 * HOUR_MS;
const KEPT_MS = 11 * 24 * HOUR_MS; // Home Assistant keeps about 10 days
const HEALTH_DAYS = 2; // full days before today are worked out again
const timing = { settle: rules.GAP / 1000 + 1000 }; // tests make it shorter
const TIMES = { answer: 60000, signIn: 10000, ping: 30000, pong: 10000 };
const LIVE_MAX = 20000;

const problem = (code, message, final = false) => Object.assign(new HubError(502, code, message), { final });
const ERRORS = {
    refused: () => problem('refused', 'Home Assistant refused the token.', true),
    redirect: () => problem('redirect', 'The address sends on to another one. Give the final address.'),
    no_websocket: () => problem('no_websocket', 'There is an answer at the address, but not from Home Assistant.'),
    address_refused: () => problem('address_refused', 'The name now points to an address that is not allowed. http is only for an address inside your network.'),
    unreachable: () => problem('unreachable', 'Home Assistant does not answer at this address.'),
    lost: () => problem('lost', 'The connection to Home Assistant was lost.'),
    command: () => problem('command', 'Home Assistant did not answer a question. It may still be starting.'),
};

/* ---------- a signed-in connection ---------- */

// Resolves to { call(type, params, onEvent), close(), closed } or rejects with one of ERRORS.
async function signIn(address, token) {
    const waiting = new Map(); // id -> { resolve, reject, timer }
    const events = new Map(); // id -> onEvent
    let next = 1;
    let signedIn = null;
    let end;
    const closed = new Promise((resolve) => { end = resolve; });
    const auth = new Promise((resolve, reject) => { signedIn = { resolve, reject }; });
    auth.catch(() => {}); // it may fail before anyone waits for it
    let socket = null;
    const drop = () => {
        signedIn.reject(ERRORS.lost());
        for (const w of waiting.values()) { clearTimeout(w.timer); w.reject(ERRORS.lost()); }
        waiting.clear();
        end();
    };
    const take = (m) => {
        if (m.type === 'auth_required') { if (socket) socket.send(JSON.stringify({ type: 'auth', access_token: token })); else asked = true; }
        else if (m.type === 'auth_ok') signedIn.resolve();
        else if (m.type === 'auth_invalid') signedIn.reject(ERRORS.refused());
        else if (m.type === 'event') events.get(m.id)?.(m.event);
        else if (m.type === 'result' || m.type === 'pong') {
            const w = waiting.get(m.id);
            if (!w) return;
            waiting.delete(m.id);
            clearTimeout(w.timer);
            if (m.type === 'pong' || m.success) w.resolve(m.result);
            else w.reject(ERRORS.command());
        }
    };
    let asked = false;
    try {
        socket = await webSocket.open(`${address}/api/websocket`, {
            lookup: guard(address),
            timeout: TIMES.signIn,
            onMessage: (text) => { try { take(JSON.parse(text)); } catch (e) { socket?.close(); } },
            onClose: drop,
        });
    } catch (err) {
        throw (ERRORS[err.code] || ERRORS.unreachable)();
    }
    if (asked) socket.send(JSON.stringify({ type: 'auth', access_token: token }));
    const timer = setTimeout(() => signedIn.reject(ERRORS.unreachable()), TIMES.signIn);
    try { await auth; } catch (err) { socket.close(); throw err; } finally { clearTimeout(timer); }

    const call = (type, params = {}, onEvent = null, wait = TIMES.answer) => new Promise((resolve, reject) => {
        const id = next++;
        if (onEvent) events.set(id, onEvent);
        waiting.set(id, { resolve, reject, timer: setTimeout(() => { waiting.delete(id); reject(ERRORS.command()); }, wait) });
        socket.send(JSON.stringify({ id, type, ...params }));
    });
    return { call, close: () => socket.close(), closed };
}

/* ---------- what there is ---------- */

const KINDS = new Set(['device_tracker', 'sensor', 'binary_sensor']);

// { items: [{ item, name, device, kind, unit, suggested }], others }: no state and no attribute.
async function discover({ address, token }) {
    const ha = await signIn(address, token);
    try {
        const none = () => []; // an older version, or a token without the right: no devices then
        const [states, entities, devices] = await Promise.all([ha.call('get_states'), ha.call('config/entity_registry/list').catch(none), ha.call('config/device_registry/list').catch(none)]);
        const deviceNames = new Map(devices.map((d) => [d.id, d.name_by_user || d.name || null]));
        const deviceOf = new Map(entities.map((e) => [e.entity_id, e.device_id]));
        const usable = states.filter((s) => KINDS.has(s.entity_id.split('.')[0]));
        const phones = new Set(usable.filter((s) => s.entity_id.startsWith('device_tracker.') && s.attributes?.source_type === 'gps').map((s) => deviceOf.get(s.entity_id) || s.entity_id));
        const found = usable.map(({ entity_id: item, attributes: a = {} }) => {
            const device = devices.find((d) => d.id === deviceOf.get(item));
            return {
                item, name: a.friendly_name || item, kind: a.device_class || item.split('.')[0], unit: a.unit_of_measurement || null,
                device: deviceNames.get(device?.id) || null, owner: deviceOf.get(item) || item, ownerName: device ? `${deviceNames.get(device.id) || ''} ${device.model || ''}` : null,
            };
        });
        const suggested = rules.suggest(found, phones);
        const items = found.map(({ owner, ownerName, ...one }) => ({ ...one, suggested: suggested.get(one.item) || null }));
        items.sort((x, y) => (x.device === null) - (y.device === null) || String(x.device).localeCompare(String(y.device)) || x.name.localeCompare(y.name));
        return { items, others: states.length - items.length };
    } finally { ha.close(); }
}

async function test({ address, token }) {
    const ha = await signIn(address, token);
    try { await ha.call('get_config'); } finally { ha.close(); }
}

/* ---------- following ---------- */

// ctx is described in index.js. { ended, stop }: `ended` rejects when the connection is lost or something goes wrong, and resolves after stop().
function start(ctx) {
    let stopped = false;
    let ha = null;
    let stopWaiting;
    const stopping = new Promise((resolve) => { stopWaiting = resolve; });
    const timers = new Set();
    const later = (fn, wait) => { if (stopped) return null; const t = setTimeout(() => { timers.delete(t); fn(); }, wait); t.unref(); timers.add(t); return t; };

    const roles = new Map();
    for (const f of ctx.feeds) roles.set(f.item, (roles.get(f.item) || new Set()).add(f.role));
    const itemsWith = (test_) => [...roles].filter(([, r]) => [...r].some(test_)).map(([item]) => item);
    const forPlaces = itemsWith((r) => r.startsWith('phone.'));
    const forHealth = itemsWith((r) => !r.startsWith('phone.'));
    // Steps are read as a sign of life too, once the phone's place is followed
    const atPlaces = forPlaces.length ? itemsWith((r) => rules.CHECK_IN.has(r) || r === 'phone.address') : [];

    async function follow() {
        ha = await signIn(ctx.address, ctx.token);
        if (stopped) return;
        const zone = (await ha.call('get_config')).time_zone;
        const states = new Map(); // item -> { s, a } now
        let live = []; // { item, t, s, a } that came in since the connection
        let healthChanged = true;
        let timer = null;
        let fail;
        const failed = new Promise((_, reject) => { fail = reject; });
        failed.catch(() => {});

        const history = async (items, since, now) => {
            if (!items.length) return new Map();
            const got = await ha.call('history/history_during_period', {
                start_time: new Date(since).toISOString(), end_time: new Date(now).toISOString(), entity_ids: items,
                include_start_time_state: true, significant_changes_only: false, minimal_response: false, no_attributes: false,
            });
            const out = new Map();
            for (const item of items) {
                const rows = (got[item] || []).map((r) => ({ t: rules.micros(r.lu ?? r.lc), s: r.s, a: r.a || {} }));
                const there = new Set(rows.map((r) => r.t));
                for (const r of live) if (r.item === item && r.t >= since * 1000 && !there.has(r.t)) rows.push(r);
                if (rows.length) out.set(item, rows.sort((x, y) => x.t - y.t));
            }
            return out;
        };

        async function pass() {
            timer = null;
            const now = Date.now();
            const { readUntil, notBefore } = ctx.state();
            const oldest = now - KEPT_MS;
            const until = now - timing.settle; // what is newer may be half a check-in
            const seen = [];
            const note = (rows, since, wanted) => {
                for (const [item, list] of rows) for (const r of list) if (wanted(item) && r.t > since * 1000 + 1e6) seen.push({ item, at: rules.ms(r.t) });
            };

            const since = Math.max(oldest, (readUntil ?? 0) - OVERLAP_MS);
            const places = await history(atPlaces, since, now);
            const healthNow = healthChanged;
            healthChanged = false;
            const healthSince = Math.max(oldest, Math.min(rules.midnight(zone, now * 1000, HEALTH_DAYS), rules.midnight(zone, (readUntil ?? 0) * 1000 || oldest * 1000)) / 1000);
            const measures = healthNow ? await history(forHealth, healthSince, now) : new Map();
            if (stopped) return;

            const points = rules.points(places, roles, since * 1000, until * 1000).filter((p) => Date.parse(p.at) >= notBefore);
            const values = { hours: [], days: [] };
            for (const [item, rows] of measures) {
                const unit = rows.find((r) => r.a.unit_of_measurement)?.a.unit_of_measurement ?? states.get(item)?.a.unit_of_measurement ?? null;
                for (const role of roles.get(item)) {
                    if (role.startsWith('phone.')) continue;
                    const got = rules.health(role, unit, rows, zone, healthSince * 1000, notBefore * 1000);
                    values.hours.push(...got.hours);
                    values.days.push(...got.days);
                }
            }
            if (points.length) ctx.points(points);
            if (values.hours.length || values.days.length) ctx.health(values);
            note(places, since, (item) => forPlaces.includes(item));
            note(measures, healthSince, (item) => !forPlaces.includes(item));
            ctx.handled(until, seen);

            live = live.filter((r) => r.t > (now - OVERLAP_MS) * 1000).slice(-LIVE_MAX);
            if (live.some((r) => r.t > until * 1000)) { healthChanged = true; look(); }
        }
        // Never two at once: the next change asks again
        let busy = false;
        function look() {
            if (timer || stopped) return;
            timer = later(async () => {
                if (busy) { timer = null; look(); return; }
                busy = true;
                try { await pass(); } catch (err) { fail(err); } finally { busy = false; }
            }, timing.settle);
        }

        const changed = (item, s, a, seconds) => {
            states.set(item, { s, a });
            if (typeof seconds !== 'number') return;
            live.push({ item, t: rules.micros(seconds), s, a });
            if (forHealth.includes(item)) healthChanged = true;
            look();
        };
        await ha.call('subscribe_entities', { entity_ids: [...roles.keys()] }, (event) => {
            for (const [item, x] of Object.entries(event.a || {})) if (roles.has(item)) changed(item, x.s, x.a || {}, x.lu ?? x.lc);
            for (const [item, diff] of Object.entries(event.c || {})) {
                if (!roles.has(item)) continue;
                const was = states.get(item) || { s: 'unknown', a: {} };
                const a = { ...was.a, ...(diff['+']?.a || {}) };
                for (const k of diff['-']?.a || []) delete a[k];
                changed(item, diff['+']?.s ?? was.s, a, diff['+']?.lu ?? diff['+']?.lc);
            }
        });
        if (stopped) return;
        busy = true;
        try { await pass(); } finally { busy = false; }
        if (stopped) return;
        ctx.connected();
        look(); // what the first look left out as too new
        (function ping() {
            later(() => { ha.call('ping', {}, null, TIMES.pong).then(ping, () => fail(ERRORS.lost())); }, TIMES.ping);
        }());
        await Promise.race([failed, stopping, ha.closed.then(() => { throw ERRORS.lost(); })]);
    }

    const finish = () => { for (const t of timers) clearTimeout(t); timers.clear(); ha?.close(); };
    const ended = follow().finally(finish).catch((err) => { if (!stopped) throw err; });
    return { ended, stop: () => { stopped = true; stopWaiting(); finish(); return ended; } };
}

module.exports = {
    title: 'Home Assistant',
    source: 'home-assistant', // of its points and values, and of the token that can pause them (services/locationKeys.js)
    live: true, // follows changes; a type that is read on a schedule goes by every_seconds
    settings: { address: 'http://homeassistant.local:8123', token: 'A long-lived access token, from your profile in Home Assistant' },
    roles: rules.ROLES,
    itemRe: /^[a-z0-9_]{1,64}\.[a-z0-9_]{1,190}$/,
    discover, test, start, timing,
};
