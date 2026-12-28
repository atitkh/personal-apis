// The dashboard's Stats page: read-only aggregates over the hub's tables, one function per section. Admin only:
// nothing here is served on /hub or over MCP. Money (deadline amounts) appears in exactly one place, the deadlines
// section's `cost` block; every other section carries counts, dates and labels only.
const domains = require('./domains');
const apiKeys = require('./apiKeys');
const audit = require('./audit');
const { homeTz, hubTz, todayIn, startOfDay } = require('./lib/tz');

const RANGES = { 30: 30, 90: 90, 365: 365, all: null };
const ALL_CAP_DAYS = 3660; // "all" still stops at about ten years back
const TOP_KINDS = 6;
const TOP_KEYS = 6;

// '30' | '90' | '365' | 'all' (default 90). Null for anything else.
function cleanRange(v) {
    if (v === undefined || v === null || v === '') return '90';
    const s = String(v).trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(RANGES, s) ? s : null;
}

/* ---------- dates (YYYY-MM-DD strings, calendar math in UTC) ---------- */

const DAY = 86400000;
const toMs = (d) => Date.parse(`${d}T00:00:00Z`);
const addDays = (d, n) => new Date(toMs(d) + n * DAY).toISOString().slice(0, 10);
const dayDiff = (a, b) => Math.round((toMs(b) - toMs(a)) / DAY);
const weekOf = (d) => addDays(d, -((new Date(toMs(d)).getUTCDay() + 6) % 7)); // the Monday
const monthOf = (d) => d.slice(0, 7);
function addMonthsTo(d, n) {
    const [y, m, day] = d.split('-').map(Number);
    const total = y * 12 + (m - 1) + n;
    const ny = Math.floor(total / 12);
    const nm = (total % 12) + 1;
    const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
    return `${String(ny).padStart(4, '0')}-${String(nm).padStart(2, '0')}-${String(Math.min(day, last)).padStart(2, '0')}`;
}

// The window a request covers: its first and last local date and the bucket size the charts use
// (days up to 90 days, weeks for a year, months for everything).
function windowFor(range, today, earliest) {
    const days = RANGES[range];
    let from;
    if (days) from = addDays(today, -(days - 1));
    else {
        const floor = addDays(today, -(ALL_CAP_DAYS - 1));
        from = earliest && earliest > floor ? earliest : (earliest ? floor : addDays(today, -89));
        if (from > today) from = today;
    }
    const bucket = days && days <= 90 ? 'day' : (days === 365 ? 'week' : 'month');
    return { range, from, to: today, bucket, days: dayDiff(from, today) + 1 };
}

const bucketOf = (bucket, d) => (bucket === 'day' ? d : bucket === 'week' ? weekOf(d) : monthOf(d));

// Every bucket label from `from` to `to`, so a series has its empty days too.
function bucketList(bucket, from, to) {
    const out = [];
    if (bucket === 'month') {
        for (let d = `${monthOf(from)}-01`; monthOf(d) <= monthOf(to); d = addMonthsTo(d, 1)) out.push(monthOf(d));
    } else {
        const step = bucket === 'week' ? 7 : 1;
        for (let d = bucketOf(bucket, from); d <= to; d = addDays(d, step)) out.push(d);
    }
    return out;
}

// Keeps the `n` largest keys of a count map and folds the rest into "other".
function topKeys(counts, n) {
    const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    const keep = sorted.slice(0, n).map(([k]) => k);
    return { keep, folded: sorted.length > n };
}

// [{ bucket, count }] rows grouped by series name into { labels, series: [{ name, values }] } with zeros filled in.
function stack(rows, labels, n) {
    const totals = new Map();
    for (const r of rows) totals.set(r.name, (totals.get(r.name) || 0) + r.n);
    const { keep, folded } = topKeys(totals, n);
    const names = folded ? [...keep, 'other'] : keep;
    const index = new Map(labels.map((l, i) => [l, i]));
    const series = names.map((name) => ({ name, values: labels.map(() => 0) }));
    const byName = new Map(series.map((s) => [s.name, s]));
    for (const r of rows) {
        const i = index.get(r.bucket);
        if (i === undefined) continue;
        const s = byName.get(keep.includes(r.name) ? r.name : 'other');
        s.values[i] += r.n;
    }
    return { labels, series };
}

/* ---------- sections ---------- */

function totals(conn) {
    return {
        domains: domains.list(conn).map((d) => ({ name: d.name, title: d.title, enabled: d.enabled, records: d.records, label: d.recordLabel })),
    };
}

function lifelog(conn, w) {
    const eps = conn.prepare(`SELECT e.local_date, e.kind, e.start_at, e.end_at, COALESCE(p.label, e.place) AS place
        FROM lifelog_episodes e LEFT JOIN places p ON p.id = e.place_id
        WHERE e.status = 'active' AND e.local_date >= ? AND e.local_date <= ?`).all(w.from, w.to);
    const labels = bucketList(w.bucket, w.from, w.to);
    const minutes = (r) => {
        if (!r.end_at) return 0;
        const m = (Date.parse(r.end_at) - Date.parse(r.start_at)) / 60000;
        return Number.isFinite(m) && m > 0 ? Math.min(m, 24 * 60) : 0;
    };

    const perBucket = new Map();
    const kinds = new Map();
    const places = new Map();
    const heat = Array.from({ length: 7 }, () => Array(24).fill(0));
    // The clock where he was at that moment, looked up once an hour
    const formats = new Map();
    const zones = new Map();
    const partsAt = (t) => {
        const hour = Math.floor(t.getTime() / 3600000);
        if (!zones.has(hour)) zones.set(hour, hubTz(conn, t));
        const zone = zones.get(hour);
        if (!formats.has(zone)) formats.set(zone, new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'short', hour: 'numeric', hourCycle: 'h23' }));
        return formats.get(zone).formatToParts(t);
    };
    const WD = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
    for (const r of eps) {
        const key = `${bucketOf(w.bucket, r.local_date)}\u0000${r.kind}`;
        perBucket.set(key, (perBucket.get(key) || 0) + 1);
        const k = kinds.get(r.kind) || { kind: r.kind, episodes: 0, minutes: 0 };
        k.episodes += 1;
        k.minutes += minutes(r);
        kinds.set(r.kind, k);
        if (r.place) {
            const p = places.get(r.place) || { place: r.place, episodes: 0, minutes: 0 };
            p.episodes += 1;
            p.minutes += minutes(r);
            places.set(r.place, p);
        }
        const t = new Date(r.start_at);
        if (!Number.isNaN(t.getTime())) {
            const got = Object.fromEntries(partsAt(t).map((x) => [x.type, x.value]));
            const wd = WD[got.weekday];
            const hr = Number(got.hour) % 24;
            if (wd !== undefined && Number.isInteger(hr)) heat[wd][hr] += 1;
        }
    }
    const rows = [...perBucket.entries()].map(([key, n]) => { const [bucket, name] = key.split('\u0000'); return { bucket, name, n }; });

    const obs = conn.prepare(`SELECT local_date, source, COUNT(*) AS n FROM lifelog_observations
        WHERE local_date >= ? AND local_date <= ? GROUP BY local_date, source`).all(w.from, w.to)
        .map((r) => ({ bucket: bucketOf(w.bucket, r.local_date), name: r.source, n: r.n }));
    const round = (x) => ({ ...x, minutes: Math.round(x.minutes) });
    return {
        episodes: eps.length,
        observations: obs.reduce((s, r) => s + r.n, 0),
        episodes_by_kind: stack(rows, labels, TOP_KINDS),
        kinds: [...kinds.values()].map(round).sort((a, b) => b.episodes - a.episodes),
        top_places: [...places.values()].map(round).sort((a, b) => b.minutes - a.minutes || b.episodes - a.episodes).slice(0, 8),
        observations_by_source: stack(obs, labels, TOP_KINDS),
        heatmap: { rows: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], cols: 24, values: heat },
    };
}

// Hours of the day, from the lifelog. Time counts once per kind: two projects at once are not two hours an hour, and breaks between stretches
// of work are not work. Different kinds may overlap (work during a class) and are each counted.
const HOUR_KINDS = ['work', 'meeting', 'class', 'drive'];
const GLANCE_WEEKS = 13;
function union(list) {
    const out = [];
    for (const [a, b] of [...list].sort((x, y) => x[0] - y[0])) {
        const last = out[out.length - 1];
        if (last && a <= last[1]) last[1] = Math.max(last[1], b); else out.push([a, b]);
    }
    return out;
}

function life(conn, w) {
    const { spans } = require('./lifelog');
    const before = RANGES[w.range] ? addDays(w.from, -w.days) : null;
    const step = w.bucket === 'month' ? 'month' : 'week';
    const first = step === 'month' ? `${monthOf(w.from)}-01` : weekOf(w.from);
    const eps = conn.prepare(`SELECT e.local_date AS day, e.kind, e.start_at, e.end_at, e.detail, COALESCE(p.label, e.place) AS place
        FROM lifelog_episodes e LEFT JOIN places p ON p.id = e.place_id
        WHERE e.status = 'active' AND e.local_date >= ? AND e.local_date <= ?`).all(before && before < first ? before : first, w.to);
    // One list per day and kind, without overlaps
    const lists = new Map();
    for (const e of eps) {
        if (!HOUR_KINDS.includes(e.kind)) continue;
        const key = `${e.day} ${e.kind}`;
        lists.set(key, [...(lists.get(key) || []), ...spans(e)]);
    }
    const days = [...lists].map(([key, list]) => ({ day: key.slice(0, 10), kind: key.slice(11), spans: union(list) }))
        .map((d) => ({ ...d, minutes: d.spans.reduce((s, [a, b]) => s + (b - a) / 60000, 0) }));
    const inRange = (d) => d.day >= w.from;
    const figures = (list, episodes) => Object.fromEntries(HOUR_KINDS.map((k) => [k, {
        minutes: Math.round(list.filter((d) => d.kind === k).reduce((s, d) => s + d.minutes, 0)), count: episodes.filter((e) => e.kind === k).length,
        days: list.filter((d) => d.kind === k && d.minutes > 0).length,
    }]));
    const oldest = conn.prepare("SELECT MIN(local_date) AS d FROM lifelog_episodes WHERE status = 'active'").get().d;
    const wasIn = (d) => d.day >= before && d.day < w.from;
    const labels = bucketList(step, w.from, w.to);
    const at = new Map(labels.map((l, i) => [l, i]));
    const series = HOUR_KINDS.map((name) => ({ name, values: labels.map(() => 0) }));
    for (const d of days) { const i = at.get(bucketOf(step, d.day)); if (i !== undefined) series[HOUR_KINDS.indexOf(d.kind)].values[i] += d.minutes; }
    // Whole weeks, Monday to Sunday: at most the last quarter of a year, and none from before the lifelog began
    const glance = new Map();
    const from = [weekOf(w.from), addDays(weekOf(w.to), -7 * (GLANCE_WEEKS - 1)), oldest && oldest <= w.to ? weekOf(oldest) : ''].sort().pop();
    for (let d = from; d <= w.to; d = addDays(d, 1)) glance.set(d, { day: d, minutes: {} });
    for (const d of days) if (glance.has(d.day)) glance.get(d.day).minutes[d.kind] = Math.round(d.minutes);
    // Minutes active in each hour of the week, on the clock where he was
    const heat = Array.from({ length: 7 }, () => Array(24).fill(0));
    const zones = new Map();
    const clock = (ms) => {
        const hour = Math.floor(ms / 3600000);
        if (!zones.has(hour)) zones.set(hour, hubTz(conn, new Date(ms)));
        const zone = zones.get(hour);
        const p = new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(new Date(ms));
        const get = (t) => p.find((x) => x.type === t).value;
        return { wd: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(get('weekday')), hour: Number(get('hour')) % 24, minute: Number(get('minute')) };
    };
    const active = new Map();
    for (const d of days.filter(inRange)) active.set(d.day, [...(active.get(d.day) || []), ...d.spans]);
    for (const [a, b] of union([...active.values()].flat())) {
        for (let t = a; t < b;) {
            const c = clock(t);
            const next = Math.min(b, t + (60 - c.minute) * 60000);
            heat[c.wd][c.hour] += (next - t) / 60000;
            t = next;
        }
    }
    const places = new Map();
    for (const e of eps.filter((x) => x.kind === 'stay' && x.place && x.day >= w.from)) places.set(e.place, [...(places.get(e.place) || []), ...spans(e)]);
    return {
        days: w.days, count: figures(days.filter(inRange), eps.filter(inRange)),
        previous: before && oldest && oldest <= before ? figures(days.filter(wasIn), eps.filter(wasIn)) : null,
        hours: { bucket: step, labels, series: series.map((s) => ({ ...s, values: s.values.map(Math.round) })) },
        glance: [...glance.values()], heat: heat.map((r) => r.map(Math.round)),
        places: [...places].map(([place, list]) => ({ place, minutes: Math.round(union(list).reduce((s, [a, b]) => s + (b - a) / 60000, 0)) })).filter((p) => p.minutes)
            .sort((a, b) => b.minutes - a.minutes).slice(0, 7),
    };
}

// All-time, from flights.stats (the Passport numbers), so the page and the Passport agree.
function flights(conn) {
    const s = require('./flights').stats(conn);
    return {
        scope: 'all',
        flights: s.flights,
        distance_km: s.distance_km,
        hours: s.hours,
        airports: s.airports,
        countries: s.countries,
        airlines: s.airlines,
        upcoming: s.upcoming,
        completed: s.flights,
        cancelled: s.delays ? s.delays.cancelled : 0,
        per_year: s.per_year,
        top_airports: s.top_airports.slice(0, 8).map((a) => ({ iata: a.iata, city: a.city, visits: a.visits })),
        top_airlines: s.top_airlines.slice(0, 8).map((a) => ({ iata: a.iata, name: a.name, flights: a.flights })),
    };
}

// All-time per year (by start date); cancelled trips are left out.
function trips(conn, now = new Date()) {
    const rows = conn.prepare(`SELECT id, title, kind, start_date, end_date FROM trips
        WHERE start_date IS NOT NULL AND (status_override IS NULL OR status_override != 'cancelled')`).all();
    const years = new Map();
    const kinds = new Map();
    for (const r of rows) {
        const y = r.start_date.slice(0, 4);
        const p = years.get(y) || { year: y, trips: 0, nights: 0 };
        p.trips += 1;
        if (r.end_date && r.end_date > r.start_date) p.nights += dayDiff(r.start_date, r.end_date);
        years.set(y, p);
        kinds.set(r.kind, (kinds.get(r.kind) || 0) + 1);
    }
    const cancelled = conn.prepare("SELECT COUNT(*) AS n FROM trips WHERE status_override = 'cancelled'").get().n;
    return {
        scope: 'all',
        trips: rows.length,
        cancelled,
        per_year: [...years.values()].sort((a, b) => (a.year < b.year ? -1 : 1)),
        by_kind: [...kinds.entries()].map(([kind, n]) => ({ kind, trips: n })).sort((a, b) => b.trips - a.trips),
        list: rows.map((r) => ({ id: r.id, title: r.title, kind: r.kind || 'other', start: r.start_date, end: r.end_date || r.start_date })).sort((a, b) => (a.start < b.start ? -1 : 1)),
        // The routes of the trip that is running now, for the map: "DFW-HKG", ends in alphabetical order like the map's own
        running: conn.prepare(`SELECT f.origin_iata AS a, f.dest_iata AS b FROM flights f JOIN trips t ON t.id = f.trip_id
            WHERE f.status != 'cancelled' AND COALESCE(t.status_override, '') != 'cancelled' AND t.start_date <= ? AND COALESCE(t.end_date, t.start_date) >= ?`)
            .all(...Array(2).fill(todayIn(hubTz(conn, now), now))).map((f) => [f.a, f.b].sort().join('-')),
    };
}

// What the project logs say: entries by type against the period before, by project and by week.
const LOG_TYPES = ['shipped', 'decision', 'blocker'];
const GRID_PROJECTS = 10;
function work(conn, w, tz) {
    const day = (at) => todayIn(tz, new Date(at));
    const before = RANGES[w.range] ? addDays(w.from, -w.days) : null;
    const rows = conn.prepare('SELECT p.slug, p.title, l.at, l.type FROM project_log l JOIN projects p ON p.id = l.project_id WHERE l.at >= ? ORDER BY l.at')
        .all(new Date(toMs(before || `${monthOf(w.from)}-01`) - 8 * DAY).toISOString()).map((r) => ({ ...r, day: day(r.at) })).filter((r) => r.day <= w.to);
    const now = rows.filter((r) => r.day >= w.from);
    // The first week or month of a chart is shown whole, or its bar would dip for no reason; the figures above count the range only
    const drawn = (bucket) => rows.filter((r) => r.day >= (bucket === 'month' ? `${monthOf(w.from)}-01` : bucketOf(bucket, w.from)));
    const count = (list) => ({ ...Object.fromEntries(LOG_TYPES.map((t) => [t, list.filter((r) => r.type === t).length])), entries: list.length, projects: new Set(list.map((r) => r.slug)).size });
    // A comparison only when the logs reach back over the whole period before
    const first = conn.prepare('SELECT MIN(at) AS at FROM project_log').get().at;
    const previous = before && first && day(first) <= before ? count(rows.filter((r) => r.day >= before && r.day < w.from)) : null;
    const labels = bucketList(w.bucket, w.from, w.to);
    const index = new Map(labels.map((l, i) => [l, i]));
    const projects = new Map();
    for (const r of drawn(w.bucket)) {
        const p = projects.get(r.slug) || { slug: r.slug, title: r.title, total: 0, values: labels.map(() => 0) };
        p.total += 1;
        p.values[index.get(bucketOf(w.bucket, r.day))] += 1;
        projects.set(r.slug, p);
    }
    const ranked = [...projects.values()].sort((a, b) => b.total - a.total || (a.title < b.title ? -1 : 1));
    const step = w.bucket === 'month' ? 'month' : 'week';
    const weeks = bucketList(step, w.from, w.to);
    const at = new Map(weeks.map((l, i) => [l, i]));
    const series = LOG_TYPES.map((name) => ({ name, values: weeks.map(() => 0) }));
    for (const r of drawn(step)) {
        const s = series[LOG_TYPES.indexOf(r.type)];
        if (s) s.values[at.get(bucketOf(step, r.day))] += 1;
    }
    const papers = conn.prepare("SELECT slug, title, status, deadline FROM papers ORDER BY CASE status WHEN 'revision' THEN 0 WHEN 'submitted' THEN 1 WHEN 'accepted' THEN 2 ELSE 3 END, title").all();
    return {
        bucket: w.bucket, count: count(now), previous, all_projects: conn.prepare('SELECT COUNT(*) AS n FROM projects').get().n,
        tasks_done: new Set(conn.prepare("SELECT task_id, at FROM agent_task_log WHERE status = 'done' AND at >= ?").all(new Date(toMs(w.from) - DAY).toISOString()).filter((r) => { const d = day(r.at); return d >= w.from && d <= w.to; }).map((r) => r.task_id)).size,
        grid: { labels, projects: ranked.slice(0, GRID_PROJECTS), more: Math.max(0, ranked.length - GRID_PROJECTS) },
        by_type: { bucket: step, labels: weeks, series },
        papers: domains.isEnabled(conn, 'papers') ? {
            total: papers.length, by_status: Object.fromEntries([...new Set(papers.map((p) => p.status))].map((s) => [s, papers.filter((p) => p.status === s).length])),
            current: papers.filter((p) => ['drafting', 'submitted', 'revision', 'accepted'].includes(p.status)).slice(0, 6),
        } : null,
    };
}

// The charges an item makes between `start` and `end` (exclusive): its due date stepped by its cycle (or its repeat
// when no cycle is set); a one-off counts once.
function chargeDates(row, start, end) {
    const cycleMonths = { monthly: 1, quarterly: 3, yearly: 12 }[row.cycle];
    const repeatMonths = { monthly: 1, yearly: 12, every_n_months: row.repeat_n || 0 }[row.repeat_kind] || 0;
    const repeats = row.cycle === 'weekly' || Boolean(cycleMonths || repeatMonths);
    const out = [];
    let d = row.due_date;
    if (!repeats) return d >= start && d < end ? [d] : [];
    let k = 0;
    // Step from the original due date (not from the previous result) so month-end days do not drift.
    const at = (i) => (row.cycle === 'weekly' ? addDays(row.due_date, 7 * i) : addMonthsTo(row.due_date, i * (cycleMonths || repeatMonths)));
    while (d < start && k < 100000) { k += 1; d = at(k); }
    while (d < end && out.length < 600) { out.push(d); k += 1; d = at(k); }
    return out;
}

function deadlines(conn, w, tz) {
    const svc = require('./deadlines');
    const rows = conn.prepare('SELECT * FROM deadlines').all();
    const byKind = new Map();
    const windows = { urgent: 0, attention: 0, later: 0, done: 0, ended: 0 };
    const now = new Date();
    for (const r of rows) {
        byKind.set(r.kind, (byKind.get(r.kind) || 0) + (r.status === 'active' ? 1 : 0));
        if (r.status === 'active') windows[svc.windowOf(r, svc.daysLeft(r.due_date, now, tz))] += 1;
        else windows[r.status] += 1;
    }
    // The next 12 calendar months, this one included.
    const start = `${monthOf(w.to)}-01`;
    const end = addMonthsTo(start, 12);
    const months = bucketList('month', start, addDays(end, -1));
    const perMonth = new Map(months.map((m) => [m, {}]));
    const total = {};
    let items = 0;
    for (const r of rows) {
        if (r.status !== 'active' || r.amount_cents == null || !r.currency) continue;
        const dates = chargeDates(r, start, end);
        if (dates.length) items += 1;
        for (const d of dates) {
            const m = perMonth.get(monthOf(d));
            if (!m) continue;
            m[r.currency] = (m[r.currency] || 0) + r.amount_cents;
            total[r.currency] = (total[r.currency] || 0) + r.amount_cents;
        }
    }
    return {
        active: rows.filter((r) => r.status === 'active').length,
        by_kind: [...byKind.entries()].filter(([, n]) => n > 0).map(([kind, n]) => ({ kind, active: n })).sort((a, b) => b.active - a.active),
        by_window: windows,
        cost: {
            from: months[0],
            currencies: Object.keys(total).sort(),
            months: months.map((m) => ({ month: m, cents: perMonth.get(m) })),
            total_cents: total,
            items,
        },
    };
}

function digests(conn, w) {
    const rows = conn.prepare(`SELECT d.period, length(r.body) AS chars FROM digests d
        JOIN digest_revisions r ON r.digest_id = d.id AND r.rev = d.current_rev
        WHERE d.kind = 'daily' AND d.period >= ? AND d.period <= ?`).all(w.from, w.to);
    const have = new Map(rows.map((r) => [r.period, r.chars || 0]));
    const days = [];
    for (let d = w.from; d <= w.to; d = addDays(d, 1)) days.push({ day: d, chars: have.has(d) ? have.get(d) : null });
    const weeks = new Map();
    for (const r of rows) {
        const wk = weekOf(r.period);
        const p = weeks.get(wk) || { week: wk, digests: 0, chars: 0 };
        p.digests += 1;
        p.chars += r.chars || 0;
        weeks.set(wk, p);
    }
    const weekly = conn.prepare("SELECT COUNT(*) AS n FROM digests WHERE kind = 'weekly' AND period >= ?").get(`${w.from.slice(0, 4)}-W00`).n;
    return {
        days,
        present: rows.length,
        total: days.length,
        avg_chars: rows.length ? Math.round(rows.reduce((s, r) => s + (r.chars || 0), 0) / rows.length) : 0,
        per_week: bucketList('week', w.from, w.to).map((wk) => {
            const p = weeks.get(wk);
            return { week: wk, digests: p ? p.digests : 0, avg_chars: p ? Math.round(p.chars / p.digests) : 0 };
        }),
        weekly_digests: weekly,
    };
}

function graph(conn, w, tz) {
    const on = (name) => domains.isEnabled(conn, name);
    const out = {};
    const growthBucket = w.bucket === 'month' ? 'month' : 'week';
    const labels = bucketList(growthBucket, w.from, w.to);
    const growth = (sql, name) => {
        const from = new Date(startOfDay(w.from, tz)).toISOString();
        const rows = conn.prepare(sql).all(from);
        const before = conn.prepare(sql.replace('SELECT created_at FROM', 'SELECT COUNT(*) AS n FROM').replace('>= ?', '< ?')).get(from).n;
        const values = labels.map(() => 0);
        const index = new Map(labels.map((l, i) => [l, i]));
        for (const r of rows) {
            const i = index.get(bucketOf(growthBucket, todayIn(tz, new Date(r.created_at))));
            if (i !== undefined) values[i] += 1;
        }
        let run = before;
        return { name, values, cumulative: values.map((v) => (run += v)) };
    };
    const series = [];
    if (on('entities')) {
        out.entities_by_kind = conn.prepare('SELECT kind, COUNT(*) AS n FROM entities GROUP BY kind ORDER BY n DESC').all()
            .map((r) => ({ kind: r.kind, entities: r.n }));
    }
    if (on('notes')) series.push(growth('SELECT created_at FROM notes WHERE removed_at IS NULL AND created_at >= ?', 'notes'));
    if (on('links')) {
        out.links_by_rel = conn.prepare('SELECT rel, COUNT(*) AS n FROM links GROUP BY rel ORDER BY n DESC, rel LIMIT 15').all()
            .map((r) => ({ rel: r.rel, links: r.n }));
        series.push(growth('SELECT created_at FROM links WHERE created_at >= ?', 'links'));
        // The links 'hubs' logic, without records of domains that are off.
        out.top_connected = require('./graph').hubs(conn, { limit: 20 }).filter((n) => on(n.domain)).slice(0, 10)
            .map((n) => ({ domain: n.domain, id: n.id, title: n.title, kind: n.kind, date: n.date, degree: n.degree }));
    }
    out.growth = { bucket: growthBucket, labels, series };
    return out;
}

function search(conn) {
    const s = require('./embeddings').status(conn);
    return {
        enabled: s.enabled,
        model: s.model,
        indexed: s.indexed,
        total: s.total,
        domains: s.domains.map((d) => ({ domain: d.domain, title: d.title, indexed: d.indexed, total: d.total })),
        last_run: s.last_run || null,
        last_error: s.last_error || null,
    };
}

// MCP calls per bucket per key, from the 'mcp_call' audit rows (REST /hub calls are not logged per call, so they are not here).
function agents(conn, w, tz) {
    const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: tz });
    const since = new Date(toMs(w.from) - DAY).toISOString();
    const rows = conn.prepare("SELECT at, actor, detail FROM audit_log WHERE action = 'mcp_call' AND at >= ?").all(since);
    const names = new Map(apiKeys.list(conn).map((k) => [k.id, k.name]));
    const counts = new Map();
    let failed = 0;
    let calls = 0;
    for (const r of rows) {
        const day = fmt.format(new Date(r.at));
        if (day < w.from || day > w.to) continue;
        let detail = null;
        try { detail = JSON.parse(r.detail || 'null'); } catch (e) { /* keep the count */ }
        const id = audit.keyIdOf(detail);
        const name = (id !== null && names.get(id)) || r.actor || 'unknown';
        const key = `${bucketOf(w.bucket, day)}\u0000${name}`;
        counts.set(key, (counts.get(key) || 0) + 1);
        calls += 1;
        if (detail && detail.ok === false) failed += 1;
    }
    const list = [...counts.entries()].map(([k, n]) => { const [bucket, name] = k.split('\u0000'); return { bucket, name, n }; });
    return { source: 'mcp', calls, failed, by_key: stack(list, bucketList(w.bucket, w.from, w.to), TOP_KEYS) };
}

/* ---------- the page ---------- */

// Each section: its function and the domains it needs (skipped, not failed, when they are all off).
const SECTIONS = {
    totals: { needs: [], run: (c) => totals(c) },
    lifelog: { needs: ['lifelog'], run: (c, w) => lifelog(c, w) },
    life: { needs: ['lifelog'], run: (c, w) => life(c, w) },
    flights: { needs: ['flights'], run: (c) => flights(c) },
    trips: { needs: ['trips'], run: (c, w, tz, now) => trips(c, now) },
    work: { needs: ['projects'], run: (c, w, tz) => work(c, w, tz) },
    deadlines: { needs: ['deadlines'], run: (c, w, tz) => deadlines(c, w, tz) },
    digests: { needs: ['digests'], run: (c, w) => digests(c, w) },
    graph: { needs: ['entities', 'links', 'notes'], run: (c, w, tz) => graph(c, w, tz) },
    search: { needs: [], run: (c) => search(c) },
    agents: { needs: [], run: (c, w, tz) => agents(c, w, tz) },
};

// The earliest date any range-based section has data for, so "all" starts there.
function earliest(conn, tz) {
    const q = (sql) => { try { const { d } = conn.prepare(sql).get(); return d && d.length > 10 ? todayIn(tz, new Date(d)) : d || null; } catch (e) { return null; } }; // a time becomes its day at home
    const list = [
        q('SELECT MIN(at) AS d FROM project_log'),
        q('SELECT MIN(local_date) AS d FROM lifelog_episodes'),
        q('SELECT MIN(local_date) AS d FROM lifelog_observations'),
        q("SELECT MIN(period) AS d FROM digests WHERE kind = 'daily'"),
        q('SELECT MIN(created_at) AS d FROM notes'),
        q('SELECT MIN(created_at) AS d FROM links'),
        q("SELECT MIN(at) AS d FROM audit_log WHERE action = 'mcp_call'"),
    ].filter((d) => d && /^\d{4}-\d{2}-\d{2}$/.test(d));
    return list.sort()[0] || null;
}

// `only` limits the sections (tests). Throws nothing: a failing section answers { error }.
function collect(conn, { range = '90', now = new Date(), only } = {}) {
    const r = cleanRange(range);
    if (!r) throw Object.assign(new Error('range must be one of 30, 90, 365, all.'), { status: 400 });
    const tz = homeTz(conn);
    const today = todayIn(tz, now);
    const w = windowFor(r, today, r === 'all' ? earliest(conn, tz) : null);
    const sections = {};
    for (const [name, def] of Object.entries(SECTIONS)) {
        if (only && !only.includes(name)) continue;
        if (def.needs.length && !def.needs.some((d) => domains.isEnabled(conn, d))) {
            sections[name] = { skipped: 'disabled', domains: def.needs };
            continue;
        }
        try { sections[name] = def.run(conn, w, tz, now); } catch (err) { sections[name] = { error: err.message }; }
    }
    return { range: r, from: w.from, to: w.to, bucket: w.bucket, tz, generated_at: now.toISOString(), sections };
}

module.exports = { collect, cleanRange, chargeDates, windowFor, bucketList, SECTIONS };
