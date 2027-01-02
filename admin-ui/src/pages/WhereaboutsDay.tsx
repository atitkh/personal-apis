// One day on the map: its routes, places and a time bar with the steps of each hour.
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { MapMarker, type ReadyMap } from '../components/MapMarker';
import { addRouteLayers, along, arc, middle, showRoutes, tripColours, WAYS, wholeLine, type Line, type Mode, type Part } from '../components/moving';
import { placeColour } from '../components/placeColours';
import { useAct } from '../components/records';
import { SpotQuestion } from '../components/SpotQuestion';
import { clock, DateLine, HOUR, lasting, LoadError, miles, MINUTE, onDate, onPhone, roomFor, type Open, type Spot } from '../components/whereabouts';

interface Visit {
  id: number; start_at: number; end_at: number | null; ongoing: boolean; place_id: number | null; name: string | null; place_kind: string | null; airport_iata: string | null;
  lat: number | null; lon: number | null; spot: Spot | null;
  /** What he did there when he kept moving around in it, with his way. */
  activity: 'walk' | 'run' | 'bike' | null; distance: number | null; line?: Line; exact?: boolean; parts?: Part[] | null; about_m?: number | null;
}
interface Airport { iata: string; name: string; lat: number; lon: number }
interface Trip {
  id: number; from_visit_id: number | null; to_visit_id: number | null; start_at: number; end_at: number | null; ongoing: boolean; distance: number | null; mode: Mode; mode_by: string | null; ask: number;
  line: Line; exact: boolean; parts: Part[] | null; about_m: number | null; airports: { from: Airport; to: Airport } | null;
}
interface Day { date: string; today: string; now: number; tz: string; start_at: number; end_at: number; visits: Visit[]; trips: Trip[]; gaps: { start_at: number; end_at: number }[] }
type Item = { start: number; end: number } & ({ kind: 'visit'; visit: Visit } | { kind: 'trip'; trip: Trip } | { kind: 'gap' });

/* ---------- words ---------- */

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
const DID = { walk: 'Walked', run: 'Ran', bike: 'Rode' };
const farOf = (t: { about_m?: number | null; distance: number | null }) => (typeof t.about_m === 'number' ? `about ${miles(t.about_m)}` : t.distance ? miles(t.distance) : null);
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
const lineOf = (t: Trip, now: number) => (t.airports ? arc(t.airports.from, t.airports.to, t.start_at, t.end_at ?? now) : wholeLine(t));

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

const coloursOf = (day: Day) => { const list = tripColours(day.trips); return new Map(day.trips.map((t, i) => [t.id, list[i]])); };

/* ---------- the map ---------- */

function DayOnMap({ on, day, items, at, onTime }: { on: ReadyMap; day: Day; items: Item[]; at: number; onTime: (ms: number) => void }) {
  const colours = useMemo(() => coloursOf(day), [day]);
  const trips = useMemo(() => day.trips.map((trip) => ({ trip, mode: trip.mode, colour: colours.get(trip.id)!, exact: trip.exact, parts: trip.parts, line: lineOf(trip, day.now) })).filter((r) => r.line.length > 1), [day, colours]);
  const inside = useMemo(() => day.visits.flatMap((visit) => {
    if (!visit.activity || !visit.line) return [];
    const parts = visit.parts ?? null;
    const line = wholeLine({ line: visit.line, parts });
    return line.length > 1 ? [{ visit, mode: visit.activity, colour: WAYS[visit.activity].colour, around: true, exact: !!visit.exact, parts, line }] : [];
  }), [day]);
  const routes = useMemo(() => [...trips, ...inside], [trips, inside]);
  const pins = useMemo(() => pinsOf(items), [items]);
  useEffect(() => addRouteLayers(on.map), [on]); // before the routes are put in them
  useEffect(() => { showRoutes(on.map, routes); }, [on, routes]);

  // Each day is shown whole once; after that the map stays where it was moved to
  const shown = useRef('');
  useEffect(() => {
    const all = [...pins.map((p) => p.at), ...routes.flatMap((r) => r.line.map(([lon, lat]): [number, number] => [lon, lat]))];
    if (shown.current === day.date || !all.length) return;
    const bounds = all.reduce((b, p) => b.extend(p), new on.library.LngLatBounds(all[0], all[0]));
    const room = onPhone() ? { top: 160, bottom: 290, left: 40, right: 70 } : { top: 90, bottom: 210, left: 350, right: 190 };
    on.map.fitBounds(bounds, { padding: roomFor(on.map, room), maxZoom: 15, duration: 0 });
    shown.current = day.date;
  }, [on, day.date, pins, routes]);

  const now = itemAt(items, at, day.now);
  const trip = now?.kind === 'trip' ? trips.find((r) => r.trip === now.trip) : now?.kind === 'visit' ? inside.find((r) => r.visit === now.visit) : undefined;
  const dot = trip ? along(trip.line, at) : now?.kind === 'visit' && now.visit.lon !== null && now.visit.lat !== null ? [now.visit.lon, now.visit.lat] as [number, number] : null;
  return (
    <>
      {trips.map(({ trip: t, line, exact, colour }) => {
        const { icon: Icon } = WAYS[t.mode];
        const start = Math.max(t.start_at, day.start_at);
        const text = t.airports ? `to ${t.airports.to.iata}` : t.mode === 'run' && t.distance ? farOf(t) : lasting((t.end_at ?? day.now) - t.start_at);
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

const CHOICES: Mode[] = ['walk', 'run', 'bike', 'drive', 'bus', 'train'];

// The phone's guess can be wrong: what it really was, or back to the guess
function ChangeMode({ trip }: { trip: Trip }) {
  const act = useAct('whereabouts');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const mine = trip.mode_by === 'atit';
  const send = async (mode: Mode | 'auto') => {
    setBusy(true);
    await act(() => api(`/locations/trips/${trip.id}/mode`, { method: 'POST', body: JSON.stringify({ mode }) }), mode === 'auto' ? 'Worked out again' : 'Saved');
    setBusy(false);
    setOpen(false);
  };
  if (!open) {
    return <div className="wa-small" style={{ marginTop: 8 }}>{mine && <span className="wa-dim">Set by you. </span>}<button type="button" className="wa-link" onClick={() => setOpen(true)}>Change how you went</button></div>;
  }
  return (
    <div className="wa-ask" role="group" aria-label="How you went">
      <p><b>How did you go?</b></p>
      {CHOICES.map((m) => <button key={m} type="button" className="wa-button" aria-pressed={m === trip.mode} disabled={busy || (mine && m === trip.mode)} onClick={() => send(m)}>{WAYS[m].noun}</button>)}
      {mine && <button type="button" className="wa-button" data-quiet disabled={busy} onClick={() => send('auto')}>Let the hub decide</button>}
      <button type="button" className="wa-button" data-quiet disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
    </div>
  );
}

/* ---------- panels ---------- */

function Card({ on, day, items, at, onTime }: { on: ReadyMap | null; day: Day; items: Item[]; at: number; onTime: (ms: number) => void }) {
  if (!day.visits.length && !day.trips.length) {
    return (
      <section className="wa-panel wa-card" aria-label="This day">
        <h2>Nothing on this day</h2>
        <div className="wa-dim">No location reached the hub. See <Link className="wa-link" to="/connections/overland">Overland under Connections</Link>.</div>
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
    const far = farOf(item.trip);
    return `${far ? `${far}, ` : ''}${took}${from ? ` from ${from}` : ''}`;
  };
  return (
    <section className="wa-panel wa-card" aria-label="At this time">
      <div className="wa-small wa-dim">At {clock(at, day.tz)}</div>
      <h2>{titleOf(day, item, at)}</h2>
      <div className="wa-dim">{about()}</div>
      {item?.kind === 'visit' && item.visit.activity && farOf(item.visit) && <div className="wa-dim">{DID[item.visit.activity]} {farOf(item.visit)} here</div>}
      {item?.kind === 'trip' && !item.trip.exact && <div className="wa-small wa-dim">No exact route, only a few positions</div>}
      {item?.kind === 'trip' && item.trip.parts && <div className="wa-small wa-dim">The dashed part is the way you usually take</div>}
      {item?.kind === 'visit' && item.visit.spot && <SpotQuestion key={item.visit.id} spot={item.visit.spot} ask={item.visit.spot.ask} on={on} />}
      {item?.kind === 'trip' && item.trip.ask === 1 && <TrainQuestion key={item.trip.id} trip={item.trip} />}
      {item?.kind === 'trip' && item.trip.ask !== 1 && item.trip.mode !== 'flight' && !item.trip.ongoing && <ChangeMode key={`change ${item.trip.id}`} trip={item.trip} />}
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

interface Steps { at: number; steps: number }

function TimeBar({ day, items, steps, at, onTime }: { day: Day; items: Item[]; steps: Steps[]; at: number; onTime: (ms: number) => void }) {
  const colours = useMemo(() => coloursOf(day), [day]);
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
  const most = Math.max(...steps.map((h) => h.steps));
  const now = steps.find((h) => h.at <= at && at < h.at + HOUR);
  const hours = Array.from({ length: Math.ceil(long / (3 * HOUR)) }, (_, i) => i * 3 * HOUR).filter((ms) => long - ms > HOUR);
  return (
    <section className="wa-panel wa-bar" aria-label="Time of day">
      <div
        className="wa-track" role="slider" tabIndex={0} aria-label="Time" aria-valuemin={0} aria-valuemax={minutes(last)} aria-valuenow={minutes(at)} aria-valuetext={`${clock(at, day.tz)}, ${titleOf(day, itemAt(items, at, day.now), at)}${now ? `, ${Math.round(now.steps).toLocaleString()} steps this hour` : ''}`}
        onKeyDown={press} onPointerDown={(e) => { if (e.button) return; e.currentTarget.setPointerCapture(e.pointerId); drag(e); }} onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) drag(e); }}
      >
        {steps.length > 0 && (
          <div className="wa-steps" aria-hidden="true">
            {steps.map((h) => <i key={h.at} style={{ left: percent(h.at - day.start_at), width: percent(HOUR), height: `${(h.steps / most) * 100}%` }} />)}
          </div>
        )}
        <div className="wa-lane">
          {items.map((i) => {
            const place = { left: percent(i.start - day.start_at), width: percent(i.end - i.start) };
            if (i.kind === 'gap') return <div key={`gap-${i.start}`} className="wa-seg" data-unknown title="Nothing known" style={place} />;
            if (i.kind === 'trip') return <div key={`trip-${i.trip.id}`} className="wa-seg" data-trip style={{ ...place, backgroundColor: colours.get(i.trip.id) }} />;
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

/* ---------- all of it ---------- */

export function WhereaboutsDay({ on, asked, onOpen }: { on: ReadyMap | null; asked: string; onOpen: Open }) {
  const found = useQuery({
    queryKey: ['whereabouts', 'day', asked],
    queryFn: () => api<Day>(`/locations/day${asked ? `?date=${asked}` : ''}`),
    refetchInterval: (q) => (q.state.data && q.state.data.date === q.state.data.today ? MINUTE : false),
  });
  const day = found.data;
  const items = useMemo(() => (day ? itemsOf(day) : []), [day]);
  const [picked, setPicked] = useState<{ date: string; at: number } | null>(null);
  const today = useRef('');
  if (day) today.current = day.today;
  const date = day?.date ?? asked;

  // Without steps, or without an answer, the bar is there without them
  const health = useQuery({
    queryKey: ['whereabouts', 'steps', date], enabled: !!date,
    queryFn: () => api<{ hours: { at: number; values: { steps?: number } }[] }>(`/health/day?date=${date}`),
    refetchInterval: date && date === today.current ? 5 * MINUTE : false,
  });
  const steps = useMemo(() => (health.data?.hours ?? []).flatMap((h): Steps[] => (h.values.steps ? [{ at: h.at, steps: h.values.steps }] : [])), [health.data]);

  // Until a time is picked: now, or the first question of an earlier day, or its noon
  const start = day && (day.date === day.today ? day.now : items.find(asks)?.start ?? day.start_at + 12 * HOUR);
  const at = day ? (picked?.date === day.date ? picked.at : Math.min(start!, day.end_at - MINUTE)) : 0;
  const onTime = (ms: number) => { if (day) setPicked({ date: day.date, at: ms }); };

  return (
    <>
      <div className="wa-shade" />
      {on && day && <DayOnMap on={on} day={day} items={items} at={at} onTime={onTime} />}
      <header className="wa-head">
        <h1>{date ? onDate(date, { weekday: 'long' }) : 'Today'}</h1>
        <DateLine
          text={date ? onDate(date, { month: 'long', day: 'numeric', ...(today.current && date.slice(0, 4) !== today.current.slice(0, 4) ? { year: 'numeric' } : {}) }) : 'Loading'}
          what="day" value={date} last={date} today={today.current} by={1} onOpen={(to) => onOpen(to, 'day')}
        />
      </header>
      {found.error && !day && <LoadError what="day" error={found.error} again={() => found.refetch()} />}
      {day && <Card on={on} day={day} items={items} at={at} onTime={onTime} />}
      {day && <TimeBar day={day} items={items} steps={steps} at={at} onTime={onTime} />}
    </>
  );
}
