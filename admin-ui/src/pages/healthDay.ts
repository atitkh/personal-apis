// The numbers behind the Health page: what the hub answers, the day cut into places and ways, and the steps of each hour shared among them.
import { WAYS, type Line, type Mode, type Part } from '../components/moving';
import { NEW_SPOT, placeColour } from '../components/placeColours';

export interface Value {
  measure: string; label: string; unit: string | null; known: boolean; day: string | null; value: number; low: number | null; high: number | null;
  usual?: number | null; usual_low?: number | null; usual_high?: number | null;
}
export interface HourOf { at: number; hour: number; values: Record<string, number> }
export interface HealthDay { date: string; today: string; now: number; tz: string; start_at: number; end_at: number; hours: HourOf[]; values: Value[] }
export interface HealthRange { from: string; to: string; days: { date: string; values: Value[] }[] }
export interface Visit {
  id: number; start_at: number; end_at: number | null; place_id: number | null; name: string | null; place_kind: string | null; airport_iata: string | null;
  lat: number | null; lon: number | null; spot: { lat: number; lon: number } | null;
  activity: 'walk' | 'run' | 'bike' | null; line?: Line; exact?: boolean; parts?: Part[] | null;
}
export interface Trip {
  id: number; start_at: number; end_at: number | null; mode: Mode; line: Line; exact: boolean; parts: Part[] | null;
  airports: { from: { lat: number; lon: number }; to: { lat: number; lon: number } } | null;
}
export interface PlacesDay { date: string; now: number; visits: Visit[]; trips: Trip[] }

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
const HOLE = 10 * MINUTE; // a shorter hole belongs to what was before it

/* ---------- words ---------- */

export const clock = (ms: number, zone: string) => new Date(ms).toLocaleTimeString('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit' }).toLowerCase();
export const lasting = (ms: number) => {
  const m = Math.max(1, Math.round(ms / MINUTE));
  if (m < 60) return `${m} min`;
  return m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`;
};
export const count = (n: number) => Math.round(n).toLocaleString('en-US');
export const about = (n: number) => count(n < 20 ? n : Math.round(n / 10) * 10);
export const miles = (metres: number) => `${(metres / 1609.344).toFixed(1)} mi`;
export const plural = (n: number, one: string, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;

/** Against the usual value; null when there is none. */
export function compared(value: number, usual: number | null | undefined) {
  if (!usual) return null;
  const percent = Math.round(((value / usual - 1) * 100) / 5) * 5;
  if (Math.abs(percent) < 10) return 'about your usual';
  if (percent >= 100) return `${(value / usual).toFixed(1).replace(/\.0$/, '')} times your usual`;
  return `${Math.abs(percent)}% ${percent > 0 ? 'more' : 'less'} than usual`;
}

/* ---------- the day in pieces ---------- */

export interface Piece { key: string; kind: 'place' | 'way' | 'unknown'; name: string; colour: string | null; start: number; end: number; visit?: Visit }

/** From the start of the day to its end or now, without holes and without overlaps. */
export function piecesOf(day: HealthDay, places: PlacesDay | undefined): Piece[] {
  const until = Math.min(day.end_at, Math.max(day.start_at, day.now));
  const cut = (r: { start_at: number; end_at: number | null }) => ({ start: Math.max(day.start_at, r.start_at), end: Math.min(until, r.end_at ?? until) });
  const found: Piece[] = [
    ...(places?.visits ?? []).map((visit): Piece => ({
      key: `place-${visit.place_id ?? visit.airport_iata ?? (visit.spot ? `${visit.spot.lat},${visit.spot.lon}` : `visit-${visit.id}`)}`,
      kind: 'place', name: visit.name ?? 'New spot', colour: visit.name ? placeColour(visit) : NEW_SPOT, visit, ...cut(visit),
    })),
    ...(places?.trips ?? []).map((trip): Piece => ({ key: 'way', kind: 'way', name: WAYS[trip.mode].doing, colour: null, ...cut(trip) })),
  ].sort((a, b) => a.start - b.start || a.end - b.end);
  const out: Piece[] = [];
  let at = day.start_at;
  const fill = (to: number) => {
    const last = out[out.length - 1];
    if (to <= at) return;
    if (last && to - at < HOLE) last.end = to;
    else out.push({ key: 'unknown', kind: 'unknown', name: 'Not known', colour: null, start: at, end: to });
    at = to;
  };
  for (const p of found) {
    if (p.end <= Math.max(at, p.start)) continue;
    fill(p.start);
    out.push({ ...p, start: at });
    at = p.end;
  }
  fill(until);
  return out;
}

const shared = (p: Piece, from: number, to: number) => Math.max(0, Math.min(p.end, to) - Math.max(p.start, from));

/** What an hour was spent on, in order, without the crumbs. */
export function during(pieces: Piece[], at: number) {
  const names = pieces.filter((p) => shared(p, at, at + HOUR) >= 3 * MINUTE).map((p) => p.name);
  return names.filter((n, i) => n !== names[i - 1]).join(', then ');
}

export interface Row { key: string; kind: Piece['kind']; name: string; colour: string | null; ms: number; steps: number; runs: Piece[] }

/** Time and steps of each place. An hour split between places is shared by time, so the steps are about right, not exact. */
export function rowsOf(day: HealthDay, pieces: Piece[]): Row[] {
  const rows = new Map<string, Row>();
  for (const p of pieces) {
    const row = rows.get(p.key) ?? { key: p.key, kind: p.kind, name: p.kind === 'way' ? 'On the way' : p.name, colour: p.colour, ms: 0, steps: 0, runs: [] };
    row.ms += p.end - p.start;
    row.runs.push(p);
    rows.set(p.key, row);
  }
  for (const h of day.hours) {
    const steps = h.values.steps ?? 0;
    const parts = pieces.map((p) => ({ p, ms: shared(p, h.at, h.at + HOUR) })).filter((x) => x.ms > 0);
    const all = parts.reduce((n, x) => n + x.ms, 0);
    if (steps && all) for (const { p, ms } of parts) rows.get(p.key)!.steps += (steps * ms) / all;
  }
  const last = { place: 0, way: 1, unknown: 2 };
  return [...rows.values()].sort((a, b) => last[a.kind] - last[b.kind] || b.ms - a.ms);
}

/** "until 8:41 am, from 6:39 pm" */
export function timesOf(day: HealthDay, row: Row) {
  const words = row.runs.map((r) => {
    const [early, late] = [r.start <= day.start_at, r.end >= Math.min(day.end_at, day.now)];
    if (early && late) return day.end_at > day.now ? 'all day so far' : 'all day';
    return early ? `until ${clock(r.end, day.tz)}` : late ? `from ${clock(r.start, day.tz)}` : clock(r.start, day.tz);
  });
  return words.length > 3 ? `${words.slice(0, 2).join(', ')} and ${words.length - 2} more times` : words.join(', ');
}
