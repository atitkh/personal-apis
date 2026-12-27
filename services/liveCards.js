// What a trip or a flight looks like on a live screen: only the fields listed here. No booking or seat references, notes or prices.
const flights = require('./flights');
const trips = require('./trips');
const { hubTz } = require('./lib/tz');

const clip = (v, n) => (v == null || v === '' ? null : String(v).slice(0, n));

function flight(db, id, now = new Date()) {
    const f = flights.get(db, id, { now });
    const city = db.prepare('SELECT city, name FROM airports WHERE iata = ?');
    const place = (code) => { const a = code && city.get(code); return a ? a.city || a.name : null; };
    const at = (iso, tz) => (iso && tz ? flights.localIso(iso, tz) : null);
    const cancelled = f.status === 'cancelled' || f.source_says_cancelled;
    return {
        code: [f.airline_iata, f.flight_number].filter(Boolean).join(' '), airline: clip(f.airline_name, 40),
        from: f.origin_iata, from_city: clip(place(f.origin_iata), 40), to: f.dest_iata, to_city: clip(place(f.dest_iata), 40),
        dep: f.dep_local, arr: f.arr_local, est_dep: at(f.est_dep, f.dep_tz), est_arr: at(f.est_arr, f.arr_tz),
        status: cancelled ? 'cancelled' : f.status === 'completed' ? 'landed' : f.delay_min > 0 ? 'delayed' : 'scheduled',
        delay_min: cancelled ? null : f.delay_min || null,
        terminal: clip(f.dep_terminal, 8), gate: clip(f.dep_gate, 8), arr_terminal: clip(f.arr_terminal, 8), arr_gate: clip(f.arr_gate, 8), belt: clip(f.baggage_belt, 8),
    };
}

function trip(db, id, now = new Date()) {
    const t = trips.get(db, id, { now });
    const legs = t.flights.filter((f) => f.status !== 'cancelled').map((f) => {
        const c = flight(db, f.id, now);
        return { date: (c.dep || '').slice(0, 10) || null, time: (c.dep || '').slice(11) || null, kind: 'flight', title: `${c.from} to ${c.to}`, extra: c.code };
    });
    const rest = t.items.map((i) => ({ date: i.start_date, time: null, kind: i.kind, title: clip(i.title, 60), extra: clip(i.place, 40) }));
    return {
        title: clip(t.title, 80), destination: clip(t.destination, 60), start: t.start_date, end: t.end_date, phase: t.phase, days_to_start: t.days_to_start,
        rows: [...legs, ...rest].sort((a, b) => `${a.date || '9'}${a.time || ''}`.localeCompare(`${b.date || '9'}${b.time || ''}`)).slice(0, 8),
    };
}

const json = (v) => { try { return JSON.parse(v) || []; } catch (e) { return []; } };
const firstSentence = (s) => clip(String(s || '').replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s/)[0], 110);

// A project at a glance. The log is what agents write, so a screen that leaves that out gets the next step only.
function project(db, id, now, { notes = true } = {}) {
    const p = db.prepare('SELECT id, title, status, next_step, aliases, repos FROM projects WHERE id = ?').get(id);
    if (!p) throw new Error('no such project');
    const other = json(p.aliases).find((a) => String(a).toLowerCase() !== String(p.title).toLowerCase() && /\s/.test(a));
    const repo = json(p.repos)[0];
    return {
        title: clip(p.title, 80), status: p.status, chips: [clip(other, 30), clip(repo && repo.name, 30)].filter(Boolean), next: clip(p.next_step, 160),
        log: notes ? db.prepare('SELECT at, type, text FROM project_log WHERE project_id = ? ORDER BY at DESC, id DESC LIMIT 3').all(p.id).map((l) => ({ at: Date.parse(l.at), type: l.type, text: firstSentence(l.text) })) : [],
    };
}

// What is overdue or due within `days`, soonest first. No amounts, references or notes.
const SHOWN = 4;
function deadlines(db, days, now = new Date()) {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: hubTz(db, now), year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
    const rows = db.prepare("SELECT title, kind, due_date FROM deadlines WHERE status = 'active' AND due_date IS NOT NULL ORDER BY due_date, id").all()
        .map((d) => ({ title: clip(d.title, 70), kind: d.kind, date: d.due_date.slice(0, 10), days_left: Math.round((Date.parse(d.due_date.slice(0, 10)) - Date.parse(today)) / 86400000) }))
        .filter((d) => d.days_left <= days);
    return { days, rows: rows.slice(0, SHOWN), more: Math.max(0, rows.length - SHOWN) };
}

module.exports = { flight, trip, project, deadlines };
