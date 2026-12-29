// Where Atit was, on the map: one day with its routes, places and a time bar. The week comes next to it.
import { IconChevronLeft, IconChevronRight } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { MapMarker, type ReadyMap } from '../components/MapMarker';
import { addRouteLayers, along, arc, middle, showRoutes, WAYS, type Line, type Mode } from '../components/moving';
import { PLACE_KINDS, placeColour } from '../components/placeColours';
import { useAct } from '../components/records';
import WorldMap from '../components/WorldMap';
import './whereabouts.css';

interface Circle { lat: number; lon: number; radius_m: number }
interface Visit {
  id: number; start_at: number; end_at: number | null; ongoing: boolean; place_id: number | null; name: string | null; place_kind: string | null; airport_iata: string | null;
  lat: number | null; lon: number | null; spot: (Circle & { ask: boolean }) | null;
}
interface Airport { iata: string; name: string; lat: number; lon: number }
interface Trip {
  id: number; from_visit_id: number | null; to_visit_id: number | null; start_at: number; end_at: number | null; ongoing: boolean; distance: number | null; mode: Mode; ask: number;
  line: Line; exact: boolean; airports: { from: Airport; to: Airport } | null;
}
interface Day { date: string; today: string; now: number; tz: string; start_at: number; end_at: number; visits: Visit[]; trips: Trip[]; gaps: { start_at: number; end_at: number }[] }
type Item = { start: number; end: number } & ({ kind: 'visit'; visit: Visit } | { kind: 'trip'; trip: Trip } | { kind: 'gap' });

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/* ---------- words ---------- */

const clock = (ms: number, zone: string) => new Date(ms).toLocaleTimeString('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit' }).toLowerCase();
const lasting = (ms: number) => {
  const m = Math.max(1, Math.round(ms / MINUTE));
  if (m < 60) return `${m} min`;
  return m % 60 && m < 600 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.round(m / 60)} h`;
};
const miles = (metres: number) => { const mi = metres / 1609.344; return `${mi < 10 ? Math.max(0.1, mi).toFixed(1) : Math.round(mi).toLocaleString()} mi`; };
const onDate = (date: string, options: Intl.DateTimeFormatOptions) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', ...options });
const dayAfter = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 24 * HOUR).toISOString().slice(0, 10);
const isDate = (s: string) => /^20\d\d-\d\d-\d\d$/.test(s) && !Number.isNaN(Date.parse(s));
const nameOf = (v: Visit) => v.name ?? 'a new spot';

function between(d: Day, start: number, end: number | null) {
  const [early, late] = [start < d.start_at, end !== null && end > d.end_at];
  if (early && (late || end === null)) return late ? 'All day' : 'All day so far';
  if (early) return `Until ${clock(end!, d.tz)}`;
  if (end === null) return `Since ${clock(start, d.tz)}`;
  return late ? `From ${clock(start, d.tz)}` : `${clock(start, d.tz)} to ${clock(end, d.tz)}`;
}

function endsOf(d: Day, t: Trip) {
  const name = (id: number | null) => { const v = id !== null && d.visits.find((x) => x.id === id); return v ? nameOf(v) : null; };
  return t.airports ? { from: t.airports.from.iata, to: t.airports.to.iata } : { from: name(t.from_visit_id), to: name(t.to_visit_id) };
}
const wayTo = (d: Day, t: Trip, word: string) => { const { to } = endsOf(d, t); return to ? `${word} to ${to}` : word; };

function titleOf(d: Day, item: Item | undefined, at: number) {
  if (!item) return at >= d.now ? 'Not there yet' : 'Nothing known';
  if (item.kind === 'gap') return 'Nothing known';
  return item.kind === 'visit' ? `At ${nameOf(item.visit)}` : wayTo(d, item.trip, WAYS[item.trip.mode].doing);
}

/* ---------- the day as a list ---------- */

function itemsOf(d: Day): Item[] {
  const cut = (r: { start_at: number; end_at: number | null }) => ({ start: Math.max(d.start_at, r.start_at), end: Math.min(d.end_at, r.end_at ?? d.now) });
  return [
    ...d.visits.map((visit): Item => ({ kind: 'visit', visit, ...cut(visit) })),
    ...d.trips.map((trip): Item => ({ kind: 'trip', trip, ...cut(trip) })),
    ...d.gaps.map((g): Item => ({ kind: 'gap', ...cut(g) })),
  ].filter((i) => i.end > i.start).sort((a, b) => a.start - b.start || a.end - b.end);
}

// The last one that has started: small holes belong to what was before them
const itemAt = (items: Item[], at: number, now: number) => (at > now ? undefined : items.filter((i) => i.start <= at).pop());
const asks = (i: Item) => (i.kind === 'visit' ? !!i.visit.spot?.ask : i.kind === 'trip' && i.trip.ask === 1);
const lineOf = (t: Trip, now: number) => (t.airports ? arc(t.airports.from, t.airports.to, t.start_at, t.end_at ?? now) : t.line);

interface Pin { key: string; visit: Visit; at: [number, number]; ms: number; longest: number; first: number }
function pinsOf(items: Item[]): Pin[] {
  const pins = new Map<string, Pin>();
  for (const i of items) {
    if (i.kind !== 'visit' || i.visit.lat === null || i.visit.lon === null) continue;
    const { visit: v } = i;
    const key = String(v.place_id ?? v.airport_iata ?? (v.spot ? `${v.spot.lat},${v.spot.lon}` : `visit-${v.id}`));
    const ms = i.end - i.start;
    const pin = pins.get(key) ?? { key, visit: v, at: [v.lon!, v.lat!], ms: 0, longest: 0, first: i.start };
    pin.ms += ms;
    if (ms > pin.longest) Object.assign(pin, { longest: ms, visit: v, at: [v.lon, v.lat] });
    pins.set(key, pin);
  }
  return [...pins.values()];
}

/* ---------- the map ---------- */

// Room for the panels, but never more than the map has
function roomFor(map: ReadyMap['map']) {
  const { clientWidth: w, clientHeight: h } = map.getContainer();
  const phone = window.matchMedia('(max-width: 48em)').matches;
  const want = phone ? { top: 110, bottom: 290, left: 40, right: 70 } : { top: 90, bottom: 210, left: 350, right: 190 };
  const [x, y] = [Math.min(1, (w * 0.7) / (want.left + want.right)), Math.min(1, (h * 0.7) / (want.top + want.bottom))];
  return { top: want.top * y, bottom: want.bottom * y, left: want.left * x, right: want.right * x };
}

function DayOnMap({ on, day, items, at, onTime }: { on: ReadyMap; day: Day; items: Item[]; at: number; onTime: (ms: number) => void }) {
  const routes = useMemo(() => day.trips.map((trip) => ({ trip, mode: trip.mode, exact: trip.exact, line: lineOf(trip, day.now) })).filter((r) => r.line.length > 1), [day]);
  const pins = useMemo(() => pinsOf(items), [items]);
  useEffect(() => { showRoutes(on.map, routes); }, [on, routes]);

  // Each day is shown whole once; after that the map stays where it was moved to
  const shown = useRef('');
  useEffect(() => {
    const all = [...pins.map((p) => p.at), ...routes.flatMap((r) => r.line.map(([lon, lat]): [number, number] => [lon, lat]))];
    if (shown.current === day.date || !all.length) return;
    const bounds = all.reduce((b, p) => b.extend(p), new on.library.LngLatBounds(all[0], all[0]));
    on.map.fitBounds(bounds, { padding: roomFor(on.map), maxZoom: 15, duration: 0 });
    shown.current = day.date;
  }, [on, day.date, pins, routes]);

  const now = itemAt(items, at, day.now);
  const trip = now?.kind === 'trip' ? routes.find((r) => r.trip === now.trip) : undefined;
  const dot = trip ? along(trip.line, at) : now?.kind === 'visit' && now.visit.lon !== null && now.visit.lat !== null ? [now.visit.lon, now.visit.lat] as [number, number] : null;
  return (
    <>
      {routes.map(({ trip: t, line, exact }) => {
        const { icon: Icon, colour } = WAYS[t.mode];
        const start = Math.max(t.start_at, day.start_at);
        const text = t.airports ? `to ${t.airports.to.iata}` : t.mode === 'run' && t.distance ? miles(t.distance) : lasting((t.end_at ?? day.now) - t.start_at);
        return (
          <MapMarker key={`trip-${t.id}`} on={on} at={middle(line)} level={2}>
            <div className="wa-tag" style={{ background: colour }} onClick={() => onTime(start)}><Icon size={16} stroke={2.2} />{text}{!exact && <small>no exact route</small>}</div>
          </MapMarker>
        );
      })}
      {pins.map((p) => (
        <MapMarker key={p.key} on={on} at={p.at} level={3}>
          <div className="wa-pin" style={{ background: placeColour(p.visit) }} onClick={() => onTime(p.first)}><span><b>{p.visit.name ?? 'New spot'}</b>&ensp;{lasting(p.ms)}</span></div>
        </MapMarker>
      ))}
      {dot && <MapMarker on={on} at={dot} level={4}><div className="wa-dot" /></MapMarker>}
    </>
  );
}

/* ---------- questions ---------- */

function SpotQuestion({ spot }: { spot: Circle & { ask: boolean } }) {
  const client = useQueryClient();
  const act = useAct('whereabouts');
  const [naming, setNaming] = useState(false);
  const [label, setLabel] = useState('');
  const [kind, setKind] = useState('other');
  const [busy, setBusy] = useState(false);
  const places = useQuery({ queryKey: ['places', 'list'], queryFn: () => api<{ places: { id: number; label: string }[] }>('/places'), enabled: naming });
  const answer = async (action: string, more: object, done: string) => {
    setBusy(true);
    const { lat, lon, radius_m } = spot;
    await act(() => api(`/locations/spots/${action}`, { method: 'POST', body: JSON.stringify({ lat, lon, radius_m, ...more }) }), done);
    client.invalidateQueries({ queryKey: ['places'] }); // the Places page asks about the same spots
    setBusy(false);
  };
  if (!naming) {
    return (
      <div className="wa-ask">
        <button type="button" className="wa-button" data-main={spot.ask || undefined} disabled={busy} onClick={() => setNaming(true)}>Name this spot</button>
        {spot.ask && <button type="button" className="wa-button" data-quiet disabled={busy} onClick={() => answer('dismiss', {}, 'Ignored')}>Ignore</button>}
      </div>
    );
  }
  return (
    <form className="wa-ask" onSubmit={(e) => { e.preventDefault(); if (label.trim()) answer('save', { label: label.trim(), kind }, 'Saved'); }} onKeyDown={(e) => { if (e.key === 'Escape') setNaming(false); }}>
      <input className="wa-field" aria-label="Name" placeholder="Name" maxLength={80} autoFocus autoComplete="off" value={label} onChange={(e) => setLabel(e.currentTarget.value)} />
      <select className="wa-field" aria-label="Kind" value={kind} onChange={(e) => setKind(e.currentTarget.value)}>{PLACE_KINDS.map((k) => <option key={k} value={k}>{k[0].toUpperCase() + k.slice(1)}</option>)}</select>
      <button type="submit" className="wa-button" data-main disabled={busy || !label.trim()}>Save</button>
      <button type="button" className="wa-button" data-quiet onClick={() => setNaming(false)}>Cancel</button>
      {!!places.data?.places.length && (
        <select className="wa-field" aria-label="Part of a saved place" value="" disabled={busy} onChange={(e) => answer('part-of', { place_id: Number(e.currentTarget.value) }, 'Added')}>
          <option value="" disabled>Or part of a saved place</option>
          {places.data.places.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
      )}
    </form>
  );
}

function TrainQuestion({ trip }: { trip: Trip }) {
  const act = useAct('whereabouts');
  const [busy, setBusy] = useState(false);
  const answer = async (mode: Mode) => {
    setBusy(true);
    await act(() => api(`/locations/trips/${trip.id}/mode`, { method: 'POST', body: JSON.stringify({ mode }) }), 'Saved');
    setBusy(false);
  };
  return (
    <div className="wa-ask">
      <p><b>Was this a train?</b></p>
      <button type="button" className="wa-button" data-main style={{ '--colour': WAYS.train.colour } as CSSProperties} disabled={busy} onClick={() => answer('train')}>Train</button>
      <button type="button" className="wa-button" disabled={busy} onClick={() => answer('drive')}>Car</button>
    </div>
  );
}

/* ---------- panels ---------- */

function Card({ day, items, at, onTime }: { day: Day; items: Item[]; at: number; onTime: (ms: number) => void }) {
  if (!day.visits.length && !day.trips.length) {
    return (
      <section className="wa-panel wa-card" aria-label="This day">
        <h2>Nothing on this day</h2>
        <div className="wa-dim">No location reached the hub. The sources are in <Link className="wa-link" to="/settings/data">Settings, Personal data</Link>.</div>
      </section>
    );
  }
  const item = itemAt(items, at, day.now);
  const next = items.find((i) => i.kind !== 'gap' && i.start > (item?.start ?? at));
  const open = items.filter((i) => asks(i) && i !== item);
  const about = () => {
    if (!item) return null;
    if (item.kind === 'gap') return `No data from ${clock(item.start, day.tz)} to ${clock(item.end, day.tz)}`;
    const r = item.kind === 'visit' ? item.visit : item.trip;
    const took = lasting((r.end_at ?? day.now) - r.start_at);
    if (item.kind === 'visit') return `${between(day, r.start_at, r.end_at)}, ${took}`;
    const { from } = endsOf(day, item.trip);
    return `${item.trip.distance ? `${miles(item.trip.distance)}, ` : ''}${took}${from ? ` from ${from}` : ''}`;
  };
  return (
    <section className="wa-panel wa-card" aria-label="At this time">
      <div className="wa-small wa-dim">At {clock(at, day.tz)}</div>
      <h2>{titleOf(day, item, at)}</h2>
      <div className="wa-dim">{about()}</div>
      {item?.kind === 'trip' && !item.trip.exact && <div className="wa-small wa-dim">No exact route, only a few positions</div>}
      {item?.kind === 'visit' && item.visit.spot && <SpotQuestion key={item.visit.id} spot={item.visit.spot} />}
      {item?.kind === 'trip' && item.trip.ask === 1 && <TrainQuestion key={item.trip.id} trip={item.trip} />}
      {(next || open.length > 0) && (
        <div className="wa-next">
          {next && next.kind !== 'gap' && (
            <>
              <div className="wa-small wa-dim">Next</div>
              {next.kind === 'visit'
                ? <div><b>{next.visit.name ?? 'New spot'}</b>, {between(day, next.visit.start_at, next.visit.end_at).replace(/^(Since|From|Until)/, (w) => w.toLowerCase())}</div>
                : <div><b>{wayTo(day, next.trip, WAYS[next.trip.mode].noun)}</b>, {clock(next.start, day.tz)}</div>}
            </>
          )}
          {open.length > 0 && <button type="button" className="wa-link wa-small" style={{ marginTop: next ? 8 : 0 }} onClick={() => onTime(open[0].start)}>{open.length === 1 ? '1 more question' : `${open.length} more questions`} about this day</button>}
        </div>
      )}
    </section>
  );
}

const KEYS: Record<string, number> = { ArrowLeft: -5 * MINUTE, ArrowDown: -5 * MINUTE, ArrowRight: 5 * MINUTE, ArrowUp: 5 * MINUTE, PageDown: -HOUR, PageUp: HOUR };

function TimeBar({ day, items, at, onTime }: { day: Day; items: Item[]; at: number; onTime: (ms: number) => void }) {
  const long = day.end_at - day.start_at;
  const last = Math.min(day.end_at - MINUTE, Math.max(day.start_at, day.now));
  const go = (ms: number) => onTime(Math.min(last, Math.max(day.start_at, ms)));
  const percent = (ms: number) => `${(ms / long) * 100}%`;
  const drag = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    go(day.start_at + Math.round(((e.clientX - box.left) / box.width) * (long / MINUTE)) * MINUTE);
  };
  const press = (e: KeyboardEvent) => {
    const to = e.key === 'Home' ? day.start_at : e.key === 'End' ? last : KEYS[e.key] ? at + KEYS[e.key] * (e.shiftKey ? 12 : 1) : null;
    if (to === null || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    go(to);
  };
  const minutes = (ms: number) => Math.round((ms - day.start_at) / MINUTE);
  const hours = Array.from({ length: Math.ceil(long / (3 * HOUR)) }, (_, i) => i * 3 * HOUR).filter((ms) => long - ms > HOUR);
  return (
    <section className="wa-panel wa-bar" aria-label="Time of day">
      {/* Above the lane there is room for the steps of each hour */}
      <div
        className="wa-track" role="slider" tabIndex={0} aria-label="Time" aria-valuemin={0} aria-valuemax={minutes(last)} aria-valuenow={minutes(at)} aria-valuetext={`${clock(at, day.tz)}, ${titleOf(day, itemAt(items, at, day.now), at)}`}
        onKeyDown={press} onPointerDown={(e) => { if (e.button) return; e.currentTarget.setPointerCapture(e.pointerId); drag(e); }} onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) drag(e); }}
      >
        <div className="wa-lane">
          {items.map((i) => {
            const place = { left: percent(i.start - day.start_at), width: percent(i.end - i.start) };
            if (i.kind === 'gap') return <div key={`gap-${i.start}`} className="wa-seg" data-unknown title="Nothing known" style={place} />;
            if (i.kind === 'trip') return <div key={`trip-${i.trip.id}`} className="wa-seg" data-trip style={{ ...place, backgroundColor: WAYS[i.trip.mode].colour }} />;
            return <div key={`visit-${i.visit.id}`} className="wa-seg" style={{ ...place, backgroundColor: placeColour(i.visit) }}>{i.end - i.start > 1.5 * HOUR && <span>{i.visit.name ?? 'New spot'}</span>}</div>;
          })}
        </div>
        <div className="wa-now" style={{ left: percent(at - day.start_at) }} />
      </div>
      <div className="wa-hours wa-dim" aria-hidden="true">
        {hours.map((ms) => <span key={ms} style={{ left: percent(ms) }}>{new Date(day.start_at + ms).toLocaleTimeString('en-US', { timeZone: day.tz, hour: 'numeric' }).toLowerCase()}</span>)}
      </div>
    </section>
  );
}

/* ---------- the page ---------- */

export function Whereabouts() {
  const [params, setParams] = useSearchParams();
  const asked = isDate(params.get('date') ?? '') ? params.get('date')! : '';
  const found = useQuery({
    queryKey: ['whereabouts', 'day', asked],
    queryFn: () => api<Day>(`/locations/day${asked ? `?date=${asked}` : ''}`),
    refetchInterval: (q) => (q.state.data && q.state.data.date === q.state.data.today ? MINUTE : false),
  });
  const day = found.data;
  const items = useMemo(() => (day ? itemsOf(day) : []), [day]);
  const [on, setOn] = useState<ReadyMap | null>(null);
  const [picked, setPicked] = useState<{ date: string; at: number } | null>(null);
  const today = useRef('');
  if (day) today.current = day.today;

  const ready = useCallback((map: ReadyMap['map'], library: ReadyMap['library']) => setOn({ map, library }), []);
  useEffect(() => (on ? addRouteLayers(on.map) : undefined), [on]);
  useEffect(() => { if (on && !day) showRoutes(on.map, []); }, [on, day]);

  const date = day?.date ?? asked;
  const open = (to: string) => {
    if (!isDate(to) || (today.current && to > today.current)) return;
    const next = new URLSearchParams(params);
    if (to === today.current) next.delete('date'); else next.set('date', to);
    setParams(next);
  };
  // Until a time is picked: now, or the first question of an earlier day, or its noon
  const start = day && (day.date === day.today ? day.now : items.find(asks)?.start ?? day.start_at + 12 * HOUR);
  const at = day ? (picked?.date === day.date ? picked.at : Math.min(start!, day.end_at - MINUTE)) : 0;
  const onTime = (ms: number) => { if (day) setPicked({ date: day.date, at: ms }); };

  return (
    <div className="wa">
      <WorldMap onReady={ready}>
        <div className="wa-shade" />
        {on && day && <DayOnMap on={on} day={day} items={items} at={at} onTime={onTime} />}
        <header className="wa-head">
          <h1>{date ? onDate(date, { weekday: 'long' }) : 'Today'}</h1>
          <div className="wa-date wa-dim">
            <label className="wa-pick">
              {date ? onDate(date, { month: 'long', day: 'numeric', ...(today.current && date.slice(0, 4) !== today.current.slice(0, 4) ? { year: 'numeric' } : {}) }) : 'Loading'}
              <input type="date" aria-label="Day" value={date} max={today.current || undefined} onChange={(e) => open(e.currentTarget.value)}
                onClick={(e) => { try { e.currentTarget.showPicker(); } catch { /* the field itself still works */ } }} />
            </label>
            <button type="button" className="wa-step" aria-label="Previous day" disabled={!date} onClick={() => open(dayAfter(date, -1))}><IconChevronLeft size={18} /></button>
            <button type="button" className="wa-step" aria-label="Next day" disabled={!date || (!!today.current && date >= today.current)} onClick={() => open(dayAfter(date, 1))}><IconChevronRight size={18} /></button>
          </div>
        </header>
        <div className="wa-panel wa-switch" role="group" aria-label="Show">
          <button type="button" aria-pressed="true">Day</button>
          <button type="button" aria-pressed="false" disabled title="Not there yet">Week</button>
        </div>
        {found.error && !day && (
          <section className="wa-panel wa-card" role="alert">
            <h2>The day did not load</h2>
            <div className="wa-dim">{(found.error as Error).message}</div>
            <div className="wa-ask"><button type="button" className="wa-button" onClick={() => found.refetch()}>Try again</button></div>
          </section>
        )}
        {day && <Card day={day} items={items} at={at} onTime={onTime} />}
        {day && <TimeBar day={day} items={items} at={at} onTime={onTime} />}
      </WorldMap>
    </div>
  );
}
