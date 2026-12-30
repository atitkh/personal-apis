// What the views of the map page share: words, the date line and room for the panels.
import { IconChevronLeft, IconChevronRight } from '@tabler/icons-react';
import type { ReadyMap } from './MapMarker';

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
