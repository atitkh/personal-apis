// What a trip or a flight looks like on a live screen: only the fields listed here. No booking or seat references, notes or prices.
const flights = require('./flights');
const trips = require('./trips');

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

module.exports = { flight, trip };
