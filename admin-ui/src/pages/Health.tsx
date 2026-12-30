// Health: a day as a 24-hour ring, coloured by place with the steps of each hour around it, and the week to pick a day from.
import { Alert, Button, Skeleton, VisuallyHidden } from '@mantine/core';
import { IconChevronLeft, IconChevronRight } from '@tabler/icons-react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { MapMarker, type ReadyMap } from '../components/MapMarker';
import { addRouteLayers, arc as flightArc, showRoutes, tripColours, WAYS, wholeLine } from '../components/moving';
import WorldMap from '../components/WorldMap';
import {
  about, clock, compared, count, during, HOUR, lasting, miles, MINUTE, piecesOf, plural, rowsOf, timesOf,
  type HealthDay, type HealthRange, type Piece, type PlacesDay, type Row, type Value,
} from './healthDay';
import './health.css';

const onDate = (date: string, options: Intl.DateTimeFormatOptions) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', ...options });
const dayAfter = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 24 * HOUR).toISOString().slice(0, 10);
const isDate = (s: string) => /^20\d\d-\d\d-\d\d$/.test(s) && !Number.isNaN(Date.parse(s));
const mondayOf = (date: string) => dayAfter(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));
const valueOf = (values: Value[], measure: string) => values.find((v) => v.measure === measure);

/* ---------- the ring ---------- */

const C = 330; // the middle; the drawing is twice as wide
const turn = (r: number, f: number) => `${(C + r * Math.sin(f * 2 * Math.PI)).toFixed(2)} ${(C - r * Math.cos(f * 2 * Math.PI)).toFixed(2)}`;
// A piece of a ring between two radii, from and to in parts of the whole turn
function band(r0: number, r1: number, from: number, to: number) {
  const end = Math.min(to, from + 0.9995); // a whole turn would be no arc at all
  const big = end - from > 0.5 ? 1 : 0;
  return `M${turn(r1, from)}A${r1} ${r1} 0 ${big} 1 ${turn(r1, end)}L${turn(r0, end)}A${r0} ${r0} 0 ${big} 0 ${turn(r0, from)}Z`;
}

function Ring({ day, pieces, rows }: { day: HealthDay; pieces: Piece[]; rows: Row[] }) {
  const [hovered, setHovered] = useState<number | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const n = day.hours.length;
  const shown = hovered ?? picked;
  const hour = shown === null ? undefined : day.hours[shown];
  const part = (ms: number) => (ms - day.start_at) / (day.end_at - day.start_at);
  const most = Math.max(1, ...day.hours.map((h) => h.values.steps ?? 0));
  const steps = valueOf(day.values, 'steps');
  const distance = valueOf(day.values, 'distance');
  const floors = valueOf(day.values, 'floors');
  const running = day.now < day.end_at;

  const span = (at: number) => `${clock(at, day.tz)} to ${clock(at + HOUR, day.tz)}`;
  const stepsIn = (i: number) => (day.hours[i].at >= day.now ? 'Not there yet' : day.hours[i].values.steps === undefined ? 'No steps counted' : plural(day.hours[i].values.steps, 'step'));
  const versus = steps && (running ? (steps.usual ? `so far, usually ${about(steps.usual)} in a day` : 'so far') : compared(steps.value, steps.usual));
  const foot = [distance && `${miles(distance.value)} on foot`, floors && plural(floors.value, 'floor')].filter(Boolean).join(', ');
  const places = rows.filter((r) => r.kind === 'place').length;
  const road = rows.find((r) => r.kind === 'way');
  const went = [places > 0 && plural(places, 'place'), road && `${lasting(road.ms)} on the way`].filter(Boolean).join(', ');
  const whole = `Whole day, ${steps ? plural(steps.value, 'step') : 'no steps counted'}`;

  // 0 is the whole day, then the hours
  const press = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const at = picked === null ? 0 : picked + 1;
    const to = { ArrowRight: at + 1, ArrowUp: at + 1, ArrowLeft: at - 1, ArrowDown: at - 1, PageUp: at + 6, PageDown: at - 6, Home: 1, End: n, Escape: 0 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    setHovered(null);
    setPicked(to <= 0 ? null : Math.min(n, to) - 1);
  };

  return (
    <section className="hl-ring" aria-label="The day by hour">
      <svg
        className="hl-dial" viewBox="0 0 660 660" role="slider" tabIndex={0} aria-label="Hour of the day" aria-valuemin={0} aria-valuemax={n} aria-valuenow={picked === null ? 0 : picked + 1}
        aria-valuetext={picked === null ? whole : [span(day.hours[picked].at), stepsIn(picked), during(pieces, day.hours[picked].at)].filter(Boolean).join(', ')}
        onKeyDown={press} onPointerLeave={() => setHovered(null)} onBlur={() => setPicked(null)}
      >
        <circle cx={C} cy={C} r={222} fill="none" stroke="var(--hl-track)" strokeWidth={38} />
        {pieces.map((p) => {
          const [a, b] = [part(p.start), part(p.end)];
          const space = b - a > 0.008 ? 0.0018 : 0;
          const [r0, r1] = p.kind === 'way' ? [215, 229] : [203, 241];
          return <path key={`${p.key}-${p.start}`} d={band(r0, r1, a + space, b - space)} fill={p.colour ?? (p.kind === 'way' ? 'var(--hl-way)' : 'var(--hl-unknown)')} />;
        })}
        {day.hours.map((h, i) => {
          const v = h.values.steps ?? 0;
          if (h.at >= day.now) return null;
          return <path key={h.at} d={band(253, 256 + (v / most) * 56, (i + 0.12) / n, (i + 0.88) / n)} fill="var(--hl-steps)" opacity={i === shown ? 1 : v ? 0.3 + (0.7 * v) / most : 0.18} />;
        })}
        {shown !== null && <path d={band(198, 318, shown / n, (shown + 1) / n)} fill="none" stroke="var(--hl-strong)" strokeWidth={2} />}
        {([[0, 'midnight', 0], [6, '6 am', -14], [12, 'noon', 0], [18, '6 pm', 14]] as const).map(([at, name, aside]) => {
          const i = day.hours.findIndex((h) => h.hour === at);
          if (i < 0) return null;
          const f = (i / n) * 2 * Math.PI;
          return <text key={at} x={C + 180 * Math.sin(f) + aside} y={C - 180 * Math.cos(f) + 5}>{name}</text>;
        })}
        {/* What the pointer meets: the whole slice of an hour */}
        {day.hours.map((h, i) => (
          <path key={h.at} d={band(150, 326, i / n, (i + 1) / n)} fill="transparent"
            onPointerMove={(e) => { if (e.pointerType === 'mouse') setHovered(i); }} onClick={() => setPicked(picked === i ? null : i)} />
        ))}
      </svg>
      <div className="hl-centre">
        {hour ? (
          <>
            <p className="hl-dim">{span(hour.at)}</p>
            <div className="hl-total">{hour.at < day.now && hour.values.steps !== undefined ? count(hour.values.steps) : '–'}</div>
            <p className="hl-unit">{hour.at < day.now && hour.values.steps !== undefined ? 'steps' : stepsIn(shown!)}</p>
            <div className="hl-gap" />
            <p>{during(pieces, hour.at)}</p>
          </>
        ) : (
          <>
            <div className="hl-total">{steps ? count(steps.value) : '–'}</div>
            <p className="hl-unit">{steps ? 'steps' : 'No steps counted'}</p>
            {versus && <p className="hl-small">{versus}</p>}
            <div className="hl-gap" />
            {went && <p>{went}</p>}
            {foot && <p className="hl-dim hl-small">{foot}</p>}
          </>
        )}
      </div>
      <VisuallyHidden>
        <table>
          <caption>Steps and places by hour</caption>
          <thead><tr><th scope="col">Hour</th><th scope="col">Steps</th><th scope="col">Where</th></tr></thead>
          <tbody>{day.hours.map((h, i) => (h.at < day.now ? <tr key={h.at}><th scope="row">{span(h.at)}</th><td>{stepsIn(i)}</td><td>{during(pieces, h.at)}</td></tr> : null))}</tbody>
        </table>
      </VisuallyHidden>
    </section>
  );
}

/* ---------- the week ---------- */

function Week({ date, today, usual, onOpen }: { date: string; today: string; usual: number | null; onOpen: (date: string) => void }) {
  const from = mondayOf(date);
  const sunday = dayAfter(from, 6);
  const to = sunday > today ? today : sunday;
  const found = useQuery({ queryKey: ['health', 'range', from, to], queryFn: () => api<HealthRange>(`/health/range?from=${from}&to=${to}`) });
  const steps = new Map((found.data?.days ?? []).map((d) => [d.date, valueOf(d.values, 'steps')?.value]));
  const most = Math.max(1, usual ?? 0, ...[...steps.values()].map((v) => v ?? 0));
  const next = dayAfter(date, 7);
  return (
    <section aria-label="The week">
      <div className="hl-head">
        <div>
          <h2>{from === mondayOf(today) ? 'This week' : `${onDate(from, { month: 'short', day: 'numeric' })} to ${onDate(sunday, { month: 'short', day: 'numeric' })}`}</h2>
          <div className="hl-dim hl-small">{found.error ? 'The week did not load' : usual ? `Steps a day. The line is your usual, ${about(usual)}` : 'Steps a day'}</div>
        </div>
        <div style={{ display: 'flex' }}>
          <button type="button" className="hl-step" aria-label="Previous week" onClick={() => onOpen(dayAfter(date, -7))}><IconChevronLeft size={18} /></button>
          <button type="button" className="hl-step" aria-label="Next week" disabled={sunday >= today} onClick={() => onOpen(next > today ? today : next)}><IconChevronRight size={18} /></button>
        </div>
      </div>
      <div className="hl-week">
        {Array.from({ length: 7 }, (_, i) => dayAfter(from, i)).map((d) => {
          const v = steps.get(d);
          return (
            <button key={d} type="button" className="hl-day" aria-pressed={d === date} disabled={d > today} onClick={() => onOpen(d)}
              aria-label={`${onDate(d, { weekday: 'long', month: 'long', day: 'numeric' })}${d > today || !found.data ? '' : v === undefined ? ', no steps counted' : `, ${plural(v, 'step')}`}`}>
              <span className="hl-column">
                {v !== undefined && <i style={{ height: `${Math.max(3, (v / most) * 100)}%` }} />}
                {usual ? <u style={{ bottom: `${(usual / most) * 100}%` }} /> : null}
              </span>
              <span>{v === undefined ? '–' : count(v)}</span>
              <span className="hl-dim">{onDate(d, { weekday: 'short' })}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

/* ---------- the small map ---------- */

interface Pin { row: Row; at: [number, number] }

function DayOnMap({ on, date, routes, pins }: { on: ReadyMap; date: string; routes: Parameters<typeof showRoutes>[1]; pins: Pin[] }) {
  useEffect(() => addRouteLayers(on.map), [on]);
  useEffect(() => { showRoutes(on.map, routes); }, [on, routes]);
  useEffect(() => {
    const all = [...pins.map((p) => p.at), ...routes.flatMap((r) => r.line.map(([lon, lat]): [number, number] => [lon, lat]))];
    if (!all.length) return;
    const bounds = all.reduce((b, p) => b.extend(p), new on.library.LngLatBounds(all[0], all[0]));
    on.map.fitBounds(bounds, { padding: { top: 40, bottom: 40, left: 40, right: 110 }, maxZoom: 14, duration: 0 });
  }, [on, date, routes, pins]);
  return <>{pins.map((p) => <MapMarker key={p.row.key} on={on} at={p.at} level={3}><div className="hl-pin" style={{ background: p.row.colour ?? undefined }}><span><b>{p.row.name}</b>&ensp;{lasting(p.row.ms)}</span></div></MapMarker>)}</>;
}

function SmallMap({ places, rows }: { places: PlacesDay; rows: Row[] }) {
  const [on, setOn] = useState<ReadyMap | null>(null);
  const ready = useCallback((map: ReadyMap['map'], library: ReadyMap['library']) => {
    map.getCanvas().tabIndex = -1; // a picture here: the link over it goes to the real one
    setOn({ map, library });
  }, []);
  const colours = useMemo(() => tripColours(places.trips), [places]);
  const routes = useMemo(() => [...places.trips.map((t, i) => ({
    mode: t.mode, colour: colours[i], exact: t.exact, parts: t.parts, line: t.airports ? flightArc(t.airports.from, t.airports.to, t.start_at, t.end_at ?? places.now) : wholeLine(t),
  })), ...places.visits.flatMap((v) => (v.activity && v.line ? [{ mode: v.activity, colour: WAYS[v.activity].colour, around: true, exact: !!v.exact, parts: v.parts ?? null, line: wholeLine({ line: v.line, parts: v.parts ?? null }) }] : []))].filter((r) => r.line.length > 1), [places, colours]);
  const pins = useMemo(() => rows.flatMap((row): Pin[] => {
    const long = row.runs.filter((r) => r.visit && r.visit.lat !== null && r.visit.lon !== null).sort((a, b) => b.end - b.start - (a.end - a.start))[0]?.visit;
    return long ? [{ row, at: [long.lon!, long.lat!] }] : [];
  }), [rows]);
  if (!routes.length && !pins.length) return null;
  return (
    <section className="hl-map hl-order-map" aria-label="Map of the day">
      <WorldMap onReady={ready}>
        {on && <DayOnMap on={on} date={places.date} routes={routes} pins={pins} />}
        <Link className="hl-open" to={`/whereabouts?date=${places.date}`} aria-label="Open this day on the map" />
      </WorldMap>
    </section>
  );
}

/* ---------- the rest ---------- */

function TimeList({ day, rows, failed }: { day: HealthDay; rows: Row[]; failed: boolean }) {
  const nothing = !rows.some((r) => r.kind !== 'unknown');
  return (
    <section className="hl-order-list" aria-label="Where the time went">
      <div className="hl-head"><h2>Where the time went</h2>{!nothing && <span className="hl-dim hl-small">steps are about, shared by time</span>}</div>
      {nothing ? <p className="hl-dim">{failed ? 'The places did not load.' : 'No places are known for this day.'}</p> : (
        <ul className="hl-list">
          {rows.filter((r) => r.kind !== 'unknown' || r.ms >= 10 * MINUTE).map((r) => (
            <li key={r.key}>
              <i style={{ background: r.colour ?? (r.kind === 'way' ? 'var(--hl-way)' : 'var(--hl-unknown)') }} />
              <div><b>{r.name}</b>{r.kind === 'place' && <div className="hl-dim hl-small">{timesOf(day, r)}</div>}</div>
              <div>{lasting(r.ms)}<div className="hl-dim hl-small">about {plural(Number(about(r.steps).replace(/,/g, '')), 'step')}</div></div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const WORKOUT = ['heart_rate', 'active_energy', 'resting_energy', 'exercise_time'];
const IN_THE_RING = ['steps', 'distance', 'floors'];

function amountOf(v: Value, n = v.value) {
  if (v.unit === 'min') return n ? lasting(n * MINUTE) : '0 min';
  const text = n.toLocaleString('en-US', { maximumFractionDigits: v.unit === 'kcal' ? 0 : 1 });
  return v.unit ? `${text}${v.unit === '%' ? '' : ' '}${v.unit}` : text;
}
const ranged = (v: Value) => (v.low !== null && v.high !== null && v.low !== v.high ? `${v.low.toLocaleString('en-US', { maximumFractionDigits: 1 })} to ${amountOf(v, v.high)}` : amountOf(v));
const nameOf = (v: Value) => { const s = v.known ? v.label : v.label.replace(/_/g, ' '); return s[0].toUpperCase() + s.slice(1); };

function More({ values }: { values: Value[] }) {
  const workout = WORKOUT.flatMap((m) => valueOf(values, m) ?? []);
  const others = values.filter((v) => !WORKOUT.includes(v.measure) && !IN_THE_RING.includes(v.measure));
  const heart = valueOf(workout, 'heart_rate');
  if (!workout.length && !others.length) return null;
  return (
    <div className="hl-order-more" style={{ display: 'grid', gap: 12 }}>
      {workout.length > 0 && (
        <section className="hl-tile" aria-label="Workout">
          <h2>Workout</h2>
          <dl>
            {heart && (heart.low !== null && heart.high !== null
              ? <><div><dt className="hl-dim hl-small">Lowest heart rate</dt><dd className="hl-big">{amountOf(heart, heart.low)}</dd></div><div><dt className="hl-dim hl-small">Highest heart rate</dt><dd className="hl-big">{amountOf(heart, heart.high)}</dd></div></>
              : <div><dt className="hl-dim hl-small">Heart rate</dt><dd className="hl-big">{amountOf(heart)}</dd></div>)}
            {workout.filter((v) => v !== heart).map((v) => <div key={v.measure}><dt className="hl-dim hl-small">{v.label}</dt><dd className="hl-big">{amountOf(v)}</dd></div>)}
          </dl>
        </section>
      )}
      {others.length > 0 && (
        <section className="hl-tiles" aria-label="Other values of the day">
          {others.map((v) => (
            <div key={v.measure} className="hl-tile">
              <div className="hl-dim hl-small">{nameOf(v)}</div>
              <div className="hl-big">{ranged(v)}</div>
              {v.usual != null && <div className="hl-dim hl-small">usually {amountOf(v, v.usual)}</div>}
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

/* ---------- the page ---------- */

export function Health() {
  const [params, setParams] = useSearchParams();
  const asked = isDate(params.get('date') ?? '') ? params.get('date')! : '';
  const query = asked ? `?date=${asked}` : '';
  const isToday = (d?: { date: string; today: string }) => (d && d.date === d.today ? 5 * MINUTE : false);
  const found = useQuery({ queryKey: ['health', 'day', asked], queryFn: () => api<HealthDay>(`/health/day${query}`), placeholderData: keepPreviousData, refetchInterval: (q) => isToday(q.state.data) });
  const day = found.data;
  const where = useQuery({
    queryKey: ['whereabouts', 'day', asked], queryFn: () => api<PlacesDay & { today: string }>(`/locations/day${query}`), placeholderData: keepPreviousData, refetchInterval: (q) => isToday(q.state.data),
  });
  const places = day && where.data?.date === day.date ? where.data : undefined; // while the next day loads the two may differ
  const pieces = useMemo(() => (day ? piecesOf(day, places) : []), [day, places]);
  const rows = useMemo(() => (day ? rowsOf(day, pieces) : []), [day, pieces]);

  const today = day?.today ?? '';
  const date = asked || today;
  const open = (to: string) => {
    if (!isDate(to) || (today && to > today)) return;
    const next = new URLSearchParams(params);
    if (to === today) next.delete('date'); else next.set('date', to);
    setParams(next);
  };
  const empty = !!day && !day.values.length && !pieces.some((p) => p.kind !== 'unknown') && !where.isPending && !where.isPlaceholderData;

  return (
    <div className="hl">
      <header>
        <h1>{date ? onDate(date, { weekday: 'long', month: 'long', day: 'numeric' }) : 'Health'}</h1>
        <div className="hl-date hl-dim">
          <label className="hl-pick">
            {!date ? 'Loading' : date === today ? 'Today' : onDate(date, { year: 'numeric' })}, pick a day
            <input type="date" aria-label="Day" value={date} max={today || undefined} onChange={(e) => open(e.currentTarget.value)}
              onClick={(e) => { try { e.currentTarget.showPicker(); } catch { /* the field itself still works */ } }} />
          </label>
          <button type="button" className="hl-step" aria-label="Previous day" disabled={!date} onClick={() => open(dayAfter(date, -1))}><IconChevronLeft size={18} /></button>
          <button type="button" className="hl-step" aria-label="Next day" disabled={!date || !today || date >= today} onClick={() => open(dayAfter(date, 1))}><IconChevronRight size={18} /></button>
        </div>
      </header>
      {found.error && <Alert color="red" mt="md" title="The day did not load">{(found.error as Error).message} <Button size="compact-xs" variant="light" onClick={() => found.refetch()}>Try again</Button></Alert>}
      {found.isPending && <Skeleton h={420} mt="lg" radius="lg" />}
      {day && (
        <div className="hl-page" data-old={found.isPlaceholderData || undefined} aria-busy={found.isPlaceholderData}>
          <div className="hl-col">
            {empty ? <p className="hl-empty">Nothing was counted on this day.</p> : <Ring key={day.date} day={day} pieces={pieces} rows={rows} />}
            <Week date={date} today={today} usual={valueOf(day.values, 'steps')?.usual ?? null} onOpen={open} />
          </div>
          {!empty && (
            <div className="hl-col">
              {places && <SmallMap places={places} rows={rows} />}
              <TimeList day={day} rows={rows} failed={!!where.error} />
              <More values={day.values} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
