// The question for a new spot, on the Places page and on the map: which of the names near it is it? The names come from the map file on the server.
// A name is only offered here. Nothing else shows it before it is saved.
import { IconPencil } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from '../api';
import { MapMarker, type ReadyMap } from './MapMarker';
import { NEW_SPOT } from './placeColours';
import { PLACE_KIND, PLACE_KINDS } from './placeKinds';
import { howFar, PoiIcon, PoiLine } from './poi';
import { useAct } from './records';
import { addCircles } from './viewLayers';
import './spotQuestion.css';

interface Circle { lat: number; lon: number; radius_m: number }
interface Name { name: string; kind: string | null; place_kind: string | null; lat: number; lon: number; distance_m: number }

const MOST = 4;
const SURE_M = 40;     // the nearest name is this close,
const SURE_TIMES = 1.5; // and the next one this many times as far
const LABEL_MAX = 80;
const CLOSE_ZOOM = 15; // further out the names would lie on each other
const HOUR = 3_600_000;

const isClear = ([first, ...others]: Name[]) => !!first && first.distance_m <= SURE_M && others.every((n) => n.distance_m >= SURE_TIMES * Math.max(1, first.distance_m));
export const kindOptions = PLACE_KINDS.map((k) => <option key={k} value={k}>{PLACE_KIND[k].label}</option>);

// True from the first time it is on the screen: a long list does not ask for all its names at once
function useSeen() {
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (seen || !ref.current) return;
    const watch = new IntersectionObserver((all) => { if (all.some((e) => e.isIntersecting)) setSeen(true); });
    watch.observe(ref.current);
    return () => watch.disconnect();
  }, [seen]);
  return { ref, seen };
}

function NamesOnMap({ on, spot, names, chosen, onPick }: { on: ReadyMap; spot: Circle; names: Name[]; chosen: number | null; onPick: (i: number) => void }) {
  const [close, setClose] = useState(() => on.map.getZoom() >= CLOSE_ZOOM);
  useEffect(() => {
    const look = () => setClose(on.map.getZoom() >= CLOSE_ZOOM);
    on.map.on('zoomend', look);
    return () => { on.map.off('zoomend', look); };
  }, [on]);
  const { lat, lon, radius_m } = spot;
  useEffect(() => {
    if (!close) return;
    const circles = addCircles(on.map, NEW_SPOT);
    circles.show([{ lat, lon, radius_m }]);
    return circles.remove;
  }, [on, close, lat, lon, radius_m]);
  if (!close) return null;
  return (
    <>
      {names.map((n, i) => (
        <MapMarker key={`${n.name}-${i}`} on={on} at={[n.lon, n.lat]} level={chosen === i ? 6 : 5}>
          <div className="sq-poi" data-on={chosen === i || undefined} onClick={() => onPick(i)}><PoiIcon kind={n.kind} size={14} />{n.name}</div>
        </MapMarker>
      ))}
    </>
  );
}

export function SpotQuestion({ spot, ask = true, about, stays, short, on }: {
  spot: Circle; /** False: it can get a name, but nobody asks. */ ask?: boolean; about?: ReactNode; stays?: number; /** One line until more is wanted, where there is little room. */ short?: boolean; on?: ReadyMap | null;
}) {
  const client = useQueryClient();
  const act = useAct('whereabouts');
  const { ref, seen } = useSeen();
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<number | 'other' | null>(null);
  const [typed, setTyped] = useState('');
  const [ownKind, setOwnKind] = useState('');
  const [busy, setBusy] = useState(false);
  const wanted = ask || open;
  const { lat, lon, radius_m } = spot;
  const found = useQuery({
    queryKey: ['place-names', lat, lon, radius_m], enabled: wanted && seen, staleTime: HOUR, gcTime: HOUR, retry: false,
    queryFn: () => api<{ available: boolean; names: Name[] }>('/places/names', { method: 'POST', body: JSON.stringify({ lat, lon, radius_m }) }),
  });
  const places = useQuery({ queryKey: ['places', 'list'], queryFn: () => api<{ places: { id: number; label: string }[] }>('/places'), enabled: wanted && seen });

  const names = found.data?.available ? found.data.names.slice(0, MOST) : [];
  const clear = isClear(found.data?.available ? found.data.names : []);
  const choice = picked ?? (!names.length ? 'other' : clear ? 0 : null);
  const chosen = typeof choice === 'number' ? names[choice] : undefined;
  const label = (chosen?.name ?? (choice === 'other' ? typed : '')).trim().slice(0, LABEL_MAX);
  const guessed = chosen?.place_kind ?? 'other';
  const kind = ownKind || (PLACE_KINDS.includes(guessed) ? guessed : 'other');
  const pick = (to: number | 'other') => { setPicked(to); setOwnKind(''); };

  const answer = async (action: string, more: object, done: string) => {
    setBusy(true);
    await act(() => api(`/locations/spots/${action}`, { method: 'POST', body: JSON.stringify({ lat, lon, radius_m, ...more }) }), done);
    client.invalidateQueries({ queryKey: ['places'] }); // both pages ask about the same spots
    setBusy(false);
  };
  const save = () => { if (label) answer('save', { label, kind }, 'Saved'); };
  const notAPlace = ask && <button type="button" className="sq-button" disabled={busy} onClick={() => answer('dismiss', {}, 'Dismissed')}>Not a place</button>;
  const partOf = !!places.data?.places.length && (
    <select className="sq-field" aria-label="Part of a saved place" value="" disabled={busy} onChange={(e) => answer('part-of', { place_id: Number(e.currentTarget.value) }, 'Added')}>
      <option value="" disabled>Part of a saved place</option>
      {places.data.places.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
    </select>
  );
  const title = clear ? `Is this ${names[0].name}?` : 'Which one is it?';

  const body = () => {
    if (!wanted) return <div className="sq-actions"><button type="button" className="sq-button" onClick={() => setOpen(true)}>Name this spot</button></div>;
    if (found.isPending) return <>{about && <small>{about}</small>}<p className="sq-note" role="status">Looking for names on the map</p></>;
    if (!names.length && !open) {
      return (
        <>
          {about && <small>{about}</small>}
          <div className="sq-actions"><button type="button" className="sq-button" data-main disabled={busy} onClick={() => setOpen(true)}>Name this spot</button>{notAPlace}</div>
          {partOf && <div className="sq-actions">{partOf}</div>}
        </>
      );
    }
    if (short && !open) {
      return (
        <>
          <div className="sq-title">{title}</div>
          {about && <small>{about}</small>}
          <div className="sq-actions">
            {clear && <button type="button" className="sq-button" data-main disabled={busy} onClick={save}>Yes, save it</button>}
            <button type="button" className="sq-button" data-main={!clear || undefined} disabled={busy} onClick={() => setOpen(true)}>{clear ? 'Other names' : 'Show names'}</button>
            {notAPlace}
          </div>
        </>
      );
    }
    return (
      <form onSubmit={(e) => { e.preventDefault(); save(); }} onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false); }}>
        {names.length > 0 && <div className="sq-title">{title}</div>}
        {about && <small>{about}</small>}
        {names.length > 0 && (
          <fieldset className="sq-list" aria-label={title}>
            {names.map((n, i) => (
              <label key={`${n.name}-${i}`} className="sq-row">
                <input type="radio" name={`name-${lat}-${lon}`} checked={choice === i} onChange={() => pick(i)} />
                <PoiLine name={n.name} kind={n.kind} end={howFar(n.distance_m)} />
              </label>
            ))}
            <label className="sq-row">
              <input type="radio" name={`name-${lat}-${lon}`} checked={choice === 'other'} onChange={() => pick('other')} />
              <span className="sq-icon" data-plain><IconPencil size={18} stroke={1.9} /></span>
              <span className="sq-name">A different name</span>
            </label>
          </fieldset>
        )}
        {choice !== null && (
          <div className="sq-actions">
            {choice === 'other' && <input className="sq-field" aria-label="Name" placeholder="Name" maxLength={LABEL_MAX} autoFocus autoComplete="off" value={typed} onChange={(e) => setTyped(e.currentTarget.value)} />}
            <select className="sq-field" aria-label="Kind" value={kind} onChange={(e) => setOwnKind(e.currentTarget.value)}>{kindOptions}</select>
          </div>
        )}
        <div className="sq-actions">
          <button type="submit" className="sq-button" data-main disabled={busy || !label}>{clear && choice === 0 ? 'Yes, save it' : 'Save'}</button>
          {notAPlace}
          {open && <button type="button" className="sq-button" onClick={() => setOpen(false)}>{names.length && ask ? 'Less' : 'Cancel'}</button>}
        </div>
        {partOf && <div className="sq-actions">{partOf}</div>}
        <p className="sq-note">{stays === 1 ? 'Your stay there gets the name too.' : `Your ${stays ? `${stays} ` : ''}stays there get the name too.`}{names.length > 0 && ' The names come from the map on your server.'}</p>
      </form>
    );
  };
  return (
    <div className="sq" ref={ref}>
      {body()}
      {on && wanted && names.length > 0 && <NamesOnMap on={on} spot={spot} names={names} chosen={typeof choice === 'number' ? choice : null} onPick={(i) => { pick(i); setOpen(true); }} />}
    </div>
  );
}
