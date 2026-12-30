// What the views of the map page share: words, the date line, room for the panels, and the question for a new spot.
import { IconChevronLeft, IconChevronRight } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api';
import type { ReadyMap } from './MapMarker';
import { PLACE_KINDS } from './placeColours';
import { useAct } from './records';

export type View = 'day' | 'week';
/** Opens a day or a week; an empty date is today. */
export type Open = (date: string, view: View) => void;
export interface Spot { lat: number; lon: number; radius_m: number; ask: boolean; near?: string | null; time_of_day?: string }

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

/* ---------- words ---------- */

export const clock = (ms: number, zone: string) => new Date(ms).toLocaleTimeString('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit' }).toLowerCase();
export const lasting = (ms: number) => {
  const m = Math.max(1, Math.round(ms / MINUTE));
  if (m < 60) return `${m} min`;
  return m % 60 && m < 600 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.round(m / 60)} h`;
};
export const miles = (metres: number) => { const mi = metres / 1609.344; return `${mi < 10 ? Math.max(0.1, mi).toFixed(1) : Math.round(mi).toLocaleString()} mi`; };
export const onDate = (date: string, options: Intl.DateTimeFormatOptions) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', ...options });
export const dayAfter = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 24 * HOUR).toISOString().slice(0, 10);
export const isDate = (s: string) => /^20\d\d-\d\d-\d\d$/.test(s) && !Number.isNaN(Date.parse(s));

/* ---------- the date ---------- */

export function DateLine({ text, what, value, from, last, today, by, onOpen }: {
  text: string; what: string; value: string; /** The first day shown: with it, the steps go to the time right before and after. */ from?: string; /** The last day shown. */ last: string; today: string; /** Days to step. */ by: number; onOpen: (date: string) => void;
}) {
  const open = (to: string) => { if (isDate(to)) onOpen(today && to >= today ? '' : to); };
  return (
    <div className="wa-date wa-dim">
      <label className="wa-pick">
        {text}
        <input type="date" aria-label={what === 'day' ? 'Day' : what === 'week' ? 'Week of' : 'Month of'} value={value} max={today || undefined} onChange={(e) => open(e.currentTarget.value)}
          onClick={(e) => { try { e.currentTarget.showPicker(); } catch { /* the field itself still works */ } }} />
      </label>
      <button type="button" className="wa-step" aria-label={`Previous ${what}`} disabled={!value} onClick={() => open(from ? dayAfter(from, -1) : dayAfter(value, -by))}><IconChevronLeft size={18} /></button>
      <button type="button" className="wa-step" aria-label={`Next ${what}`} disabled={!value || (!!today && last >= today)} onClick={() => open(from ? dayAfter(last, 1) : dayAfter(value, by))}><IconChevronRight size={18} /></button>
    </div>
  );
}

export function LoadError({ what, error, again }: { what: string; error: Error; again: () => void }) {
  return (
    <section className="wa-panel wa-card" role="alert">
      <h2>The {what} did not load</h2>
      <div className="wa-dim">{error.message}</div>
      <div className="wa-ask"><button type="button" className="wa-button" onClick={again}>Try again</button></div>
    </section>
  );
}

/* ---------- the map ---------- */

interface Room { top: number; bottom: number; left: number; right: number }
export const onPhone = () => window.matchMedia('(max-width: 48em)').matches;

/** Room for the panels, but never more than the map has. */
export function roomFor(map: ReadyMap['map'], want: Room): Room {
  const { clientWidth: w, clientHeight: h } = map.getContainer();
  const [x, y] = [Math.min(1, (w * 0.7) / (want.left + want.right)), Math.min(1, (h * 0.7) / (want.top + want.bottom))];
  return { top: want.top * y, bottom: want.bottom * y, left: want.left * x, right: want.right * x };
}

/* ---------- questions ---------- */

export function SpotQuestion({ spot }: { spot: Spot }) {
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
