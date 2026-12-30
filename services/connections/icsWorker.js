// Reads the text of a calendar, in a thread of its own (ics.js): ical.js can loop for ever on a rule that never matches, and a big file takes seconds.
// Nothing here is logged, and an answer never says what was wrong with a text.
const crypto = require('crypto');
const { parentPort, workerData } = require('worker_threads');
const ical = require('ical.js');

const ICAL = ical.default || ical;
const MAX_WALK = 20000;     // occurrences walked for one event
const MAX_EVENTS = 20000;   // events handed back
const DAY_MS = 86400000;

/* ---------- time zones ---------- */

const formats = new Map();
function formatOf(tzid) {
    if (!formats.has(tzid)) {
        let f = null;
        try { f = new Intl.DateTimeFormat('en-US', { timeZone: tzid, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }); } catch (e) { /* not a name we know */ }
        formats.set(tzid, f);
    }
    return formats.get(tzid);
}
function offsetAt(f, at) {
    const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - at;
}
// A zone the file only names
class NamedZone extends ICAL.Timezone {
    constructor(tzid) { super({ tzid }); this.format = formatOf(tzid); }

    utcOffset(t) {
        const wall = Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second);
        const first = offsetAt(this.format, wall - offsetAt(this.format, wall));
        return offsetAt(this.format, wall - first) / 1000;
    }
}

/* ---------- one event ---------- */

const instant = (t) => t.toUnixTime() * 1000;
const isDate = (t) => t.isDate;
const clean = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const emailOf = (v) => String(v || '').replace(/^mailto:/i, '').trim().toLowerCase();

function reader(root, { zone, owners }) {
    const own = new Map();
    for (const z of root.getAllSubcomponents('vtimezone')) {
        const id = z.getFirstPropertyValue('tzid');
        if (id && z.getAllSubcomponents().length) own.set(String(id), new ICAL.Timezone(z));
    }
    const named = new Map();
    const usual = [root.getFirstPropertyValue('x-wr-timezone'), zone, 'UTC'].find((z) => z && formatOf(String(z)));
    const zoneOf = (tzid) => {
        if (tzid && own.has(tzid)) return own.get(tzid);
        const id = tzid && formatOf(tzid) ? tzid : String(usual); // no zone, or one nobody knows: that of the calendar
        if (!named.has(id)) named.set(id, new NamedZone(id));
        return named.get(id);
    };
    const inZone = (t, prop) => {
        if (t.isDate || t.zone === ICAL.Timezone.utcTimezone) return t;
        return new ICAL.Time({ year: t.year, month: t.month, day: t.day, hour: t.hour, minute: t.minute, second: t.second, isDate: false }, zoneOf(prop.getParameter('tzid')));
    };
    const timesOf = (c, name) => c.getAllProperties(name).flatMap((p) => p.getValues().map((v) => inZone(v instanceof ICAL.Period ? v.start : v, p)));
    const timeOf = (c, name) => timesOf(c, name)[0] || null;

    // Its own times and words; `skip` when it is not for the lifelog
    function details(c) {
        const start = timeOf(c, 'dtstart');
        if (!start) throw new Error('no_start');
        const end = timeOf(c, 'dtend');
        const duration = c.getFirstPropertyValue('duration');
        const allDay = isDate(start) || String(c.getFirstPropertyValue('x-microsoft-cdo-alldayevent')).toUpperCase() === 'TRUE';
        let length = 0;
        if (!allDay && end) length = instant(end) - instant(start);
        else if (!allDay && duration) length = duration.toSeconds() * 1000;
        const declined = c.getAllProperties('attendee').some((a) => String(a.getParameter('partstat')).toUpperCase() === 'DECLINED'
            && (owners.includes(emailOf(a.getFirstValue())) || owners.includes(emailOf(a.getParameter('email')))));
        const off = String(c.getFirstPropertyValue('status')).toUpperCase() === 'CANCELLED';
        return {
            start, length,
            skip: allDay || off || declined || !(length >= 0) || length > DAY_MS,
            title: clean(c.getFirstPropertyValue('summary')), place: clean(c.getFirstPropertyValue('location')),
        };
    }

    // The original starts of a series up to `to`, as instants. `cut`: there were too many to walk.
    function startsOf(c, start, to) {
        const starts = new Set([instant(start)]);
        let walked = 0;
        let cut = false;
        for (const p of c.getAllProperties('rrule')) {
            const rule = p.getFirstValue();
            if (rule.until?.isDate && !isDate(start)) rule.until = new ICAL.Time({ year: rule.until.year, month: rule.until.month, day: rule.until.day, hour: 23, minute: 59, second: 59 }, start.zone);
            const it = rule.iterator(start);
            for (let t = it.next(); t; t = it.next()) {
                const at = instant(t);
                if (at > to) break;
                if (++walked > MAX_WALK) { cut = true; break; }
                starts.add(at);
            }
        }
        for (const t of timesOf(c, 'rdate')) starts.add(instant(t));
        const days = new Set();
        for (const t of timesOf(c, 'exdate')) { if (isDate(t)) days.add(t.toString()); else starts.delete(instant(t)); }
        if (days.size) for (const at of starts) if (days.has(ICAL.Time.fromJSDate(new Date(at), true).convertToZone(start.zone).toString().slice(0, 10))) starts.delete(at);
        return { starts, cut };
    }
    return { details, timeOf, startsOf };
}

/* ---------- the file ---------- */

function read({ text, from, to, zone, owners, skip, seen }) {
    const jcal = ICAL.parse(text);
    const roots = (Array.isArray(jcal[0]) ? jcal : [jcal]).map((j) => new ICAL.Component(j));
    if (roots.some((r) => r.name !== 'vcalendar')) throw new Error('not_calendar');
    const out = { name: clean(roots[0].getFirstPropertyValue('x-wr-calname')) || null, count: 0, events: [], unsure: [], complete: true };
    const mail = emailOf(out.name);
    const mine = mail.includes('@') ? [...owners, mail] : owners;

    const groups = new Map(); // UID -> { r, master, others: Map(original start -> component) }
    for (const root of roots) {
        const r = reader(root, { zone, owners: mine });
        for (const c of root.getAllSubcomponents('vevent')) {
            const uid = c.getFirstPropertyValue('uid');
            if (!uid) { out.complete = false; continue; }
            const g = groups.get(uid) || { r, master: null, others: new Map() };
            groups.set(uid, g);
            const newer = (old) => !old || (c.getFirstPropertyValue('sequence') || 0) >= (old.getFirstPropertyValue('sequence') || 0);
            try {
                const original = r.timeOf(c, 'recurrence-id');
                if (!original) { if (newer(g.master)) { g.master = c; g.r = r; } }
                else { const at = instant(original); if (newer(g.others.get(at))) g.others.set(at, c); }
            } catch (e) { g.broken = true; }
        }
    }
    out.count = groups.size;

    let n = 0;
    for (const [uid, g] of groups) {
        const event = crypto.createHash('sha256').update(String(uid)).digest('hex').slice(0, 20);
        n += 1;
        Atomics.store(seen, 0, n); // the other side stops this thread when one event takes too long, and leaves that one out
        if (skip.includes(n)) { out.unsure.push(event); continue; }
        const add = (original, start, d) => {
            if (d.skip || start + d.length < from || start > to) return;
            if (out.events.length >= MAX_EVENTS) { out.complete = false; return; }
            out.events.push({ event: original === null ? event : `${event} ${new Date(original).toISOString()}`, title: d.title, place: d.place, start, end: start + d.length });
        };
        try {
            if (g.broken) throw new Error('bad_original');
            for (const [original, c] of g.others) { const d = g.r.details(c); add(original, instant(d.start), d); }
            if (!g.master) continue;
            const d = g.r.details(g.master);
            const repeats = ['rrule', 'rdate'].some((name) => g.master.getFirstProperty(name));
            if (!repeats) { if (!g.others.has(instant(d.start))) add(null, instant(d.start), d); continue; }
            if (d.skip) continue;
            const { starts, cut } = g.r.startsOf(g.master, d.start, to);
            if (cut) out.unsure.push(event);
            for (const at of starts) if (!g.others.has(at)) add(at, at, d);
        } catch (e) { out.unsure.push(event); }
    }
    return out;
}

let answer;
try { answer = { ok: true, ...read({ ...workerData, seen: new Int32Array(workerData.seen) }) }; } catch (e) { answer = { ok: false }; }
parentPort.postMessage(answer);
