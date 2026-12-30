// Where is a place: a pin and a circle on the map, with a search. ?place=ID for a saved place, ?new=1 for a new one.
// The address never holds a position. Nothing is searched before the button is pressed.
import { IconSearch, IconX } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { isLink, positionIn, type Position } from '../components/coordinates';
import { api } from '../api';
import { MapMarker, type ReadyMap } from '../components/MapMarker';
import { LARGEST_M, PlacePin, SMALLEST_M, sizeWithin } from '../components/PlacePin';
import { howFar, placeKindOf, PoiLine } from '../components/poi';
import { useAct } from '../components/records';
import { kindOptions } from '../components/SpotQuestion';
import { onEdge, type Circle } from '../components/viewLayers';
import { LoadError, onPhone, roomFor } from '../components/whereabouts';
import WorldMap from '../components/WorldMap';
import './whereabouts.css';
import './placeMap.css';

interface Rule { id: number; type: string; lat: number | null; lon: number | null; radius_m: number | null; exclude: boolean | number }
interface Place { id: number; label: string; kind: string; rules: Rule[] }
interface Unset { place_id: number; label: string; kind: string }
interface Spots { places: (Circle & { place_id: number })[]; unset?: Unset[] }
interface Result { name: string; kind: string | null; address: string | null; lat: number; lon: number; distance_m: number | null; from: 'map' | 'openstreetmap' }
interface Found { results: Result[]; osm: 'asked' | 'cached' | 'off' | 'busy' | 'failed' | 'not_asked' }
interface Week { days: { segments: { key?: string }[] }[]; places: { key: string; lat: number | null; lon: number | null }[] }
type Own = Circle & { id: number };

// How large a circle starts, in metres
const START_SIZE: Record<string, number> = { campus: 300, transit: 150, other: 100 };
const sizeOf = (kind: string) => START_SIZE[kind] ?? 75;
const RATIO = LARGEST_M / SMALLEST_M; // each step of the slider is the same share larger
const toSlider = (metres: number) => (Math.log(metres / SMALLEST_M) / Math.log(RATIO)) * 100;
const fromSlider = (at: number) => sizeWithin(SMALLEST_M * RATIO ** (at / 100));

const NO_ANSWER: Partial<Record<Found['osm'], string>> = {
  off: 'The search on OpenStreetMap is off. These are only the names on your own map.',
  busy: 'OpenStreetMap is busy. Try again in a moment.',
  failed: 'OpenStreetMap did not answer. Try again later.',
};
const none: Own[] = [];
const noCircle = { places: [], unset: [] } as Spots;

const round = (n: number) => Number(n.toFixed(6));
const inWorld = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180; // the map can be turned past the date line

function look(map: ReadyMap['map'], circles: Circle[], duration: number) {
  const points = circles.flatMap((c) => [0, 0.5, 1, 1.5].map((t) => onEdge(c, t * Math.PI)));
  const [lons, lats] = [points.map((p) => p[0]), points.map((p) => p[1])];
  const room = onPhone() ? { top: 80, bottom: map.getContainer().clientHeight * 0.56 + 40, left: 40, right: 40 } : { top: 90, bottom: 110, left: 470, right: 90 };
  map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding: roomFor(map, room), maxZoom: 17, duration });
}

function shownArea(map: ReadyMap['map']) {
  const b = map.getBounds();
  const [w, s, e, n] = [Math.max(-180, b.getWest()), Math.max(-90, b.getSouth()), Math.min(180, b.getEast()), Math.min(90, b.getNorth())];
  return w < e && s < n ? [[w, s], [e, n]] : null;
}

function newestStay(week?: Week) {
  const at = new Map(week?.places.map((p) => [p.key, p]));
  for (const day of [...(week?.days ?? [])].reverse()) {
    for (const s of [...day.segments].reverse()) {
      const p = s.key ? at.get(s.key) : undefined;
      if (p && p.lat !== null && p.lon !== null) return [p.lon, p.lat] as [number, number];
    }
  }
  return null;
}

/* ---------- the search ---------- */

const MAX_WORDS = 120; // what the hub takes

function Search({ on, chosen, onChoose, onPosition, onResults }: { on: ReadyMap | null; chosen: Result | null; onChoose: (r: Result) => void; onPosition: (p: Position) => void; onResults: (some: boolean) => void }) {
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [found, setFound] = useState<(Found & { q: string }) | null>(null);
  const [placed, setPlaced] = useState(false);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  // Coordinates and links are read here, they are no search
  const place = (text: string) => {
    const at = on && positionIn(text);
    if (!at) return false;
    setFound(null);
    onResults(false);
    setError('');
    setPlaced(true);
    onPosition(at);
    return true;
  };
  const search = async (everywhere: boolean) => {
    const words = q.trim();
    if (!words || !on || busy || place(words)) return;
    setPlaced(false);
    if (isLink(words)) {
      setFound(null);
      setError('There are no coordinates in that link. Short links hide them: open it in the browser and copy the long address, or copy the coordinates.');
      return;
    }
    if (words.length > MAX_WORDS) { setError(`Search for at most ${MAX_WORDS} characters.`); return; }
    setBusy(true);
    setError('');
    const ask = (anywhere: boolean) => api<Found>('/places/search', { method: 'POST', body: JSON.stringify({ q: words, bounds: shownArea(on.map), anywhere }) });
    try {
      let got = await ask(everywhere);
      if (!everywhere && !got.results.length) got = await ask(true); // nothing in the area shown
      if (!live.current) return;
      setFound({ ...got, q: words });
      onResults(got.results.length > 0);
    } catch (e) {
      if (live.current) setError((e as Error).message);
    }
    if (live.current) setBusy(false);
  };
  const problem = found && NO_ANSWER[found.osm];
  return (
    <div className="sq">
      <form className="pm-line" role="search" onSubmit={(e) => { e.preventDefault(); search(false); }}>
        <label className="pm-find"><IconSearch size={18} /><input aria-label="Name, address or coordinates" placeholder="Name, address or coordinates" maxLength={2000} onPaste={(e) => { const text = e.clipboardData.getData('text'); if (place(text)) { e.preventDefault(); setQ(text.trim()); } }} autoComplete="off" enterKeyHint="search" value={q} onChange={(e) => setQ(e.currentTarget.value)} /></label>
        <button type="submit" className="pm-button" data-main disabled={busy || !on || !q.trim()}>{busy ? 'Searching' : 'Search'}</button>
      </form>
      <p className="pm-note">Everywhere asks OpenStreetMap. Only what you type is sent, never where you were. You can paste coordinates or a Google Maps link too, those stay here.</p>
      <div aria-live="polite">
        {error && <p className="pm-note" role="alert">{error}</p>}
        {placed && <p className="pm-note">The pin is on the pasted coordinates.</p>}
        {found && !found.results.length && <p className="pm-note">Nothing found for “{found.q}”. Try other words, or tap the map.</p>}
        {problem && <p className="pm-note">{problem}</p>}
      </div>
      {!!found?.results.length && (
        <div className="sq-list" role="group" aria-label="Results">
          {found.results.map((r, i) => (
            <button key={i} type="button" className="sq-row" data-on={r === chosen || undefined} aria-pressed={r === chosen} onClick={() => onChoose(r)}>
              <PoiLine name={r.name} kind={r.kind} address={r.address} end={r === chosen ? 'on the map' : r.distance_m === null ? undefined : howFar(r.distance_m)} />
            </button>
          ))}
        </div>
      )}
      {found?.osm === 'not_asked' && <button type="button" className="wa-link wa-small" style={{ minHeight: 40 }} disabled={busy} onClick={() => search(true)}>Search everywhere</button>}
      {found?.results.some((r) => r.from === 'openstreetmap') && <p className="pm-note">Search: <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a></p>}
    </div>
  );
}

/* ---------- one place ---------- */

function Panel({ on, id, onNext }: { on: ReadyMap | null; /** Empty for a new place. */ id: string; onNext: (id: number) => void }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const act = useAct('places');
  const item = useQuery({ queryKey: ['places', 'item', id], queryFn: () => api<Place>(`/places/${id}`), enabled: !!id });
  const spots = useQuery({ queryKey: ['places', 'spots'], queryFn: () => api<Spots>('/locations/spots') });
  const place = id ? item.data : undefined;
  const { places: proposals, unset = [] } = spots.data ?? noCircle;
  const circles = useMemo(() => place?.rules.flatMap((r): Own[] => (r.type === 'radius' && !r.exclude && r.lat !== null && r.lon !== null && r.radius_m !== null
    ? [{ id: r.id, lat: r.lat, lon: r.lon, radius_m: r.radius_m }] : [])) ?? none, [place]);

  const [pin, setPin] = useState<Circle | null>(null);
  const [ruleId, setRuleId] = useState<number | null>(null);
  const [chosen, setChosen] = useState<Result | null>(null);
  const [results, setResults] = useState(false);
  const [label, setLabel] = useState('');
  const [kind, setKind] = useState('other');
  const [busy, setBusy] = useState(false);
  const sized = useRef(false); // a size that was chosen stays; else it goes by the kind
  const size = sizeOf(id ? place?.kind ?? 'other' : kind);

  /* Where it starts, once: its circle, the spot the hub proposes, or around the newest stays */
  const known = !!on && !item.isFetching && !spots.isFetching && (!id || !!place);
  const proposed = id ? proposals.find((p) => String(p.place_id) === id) : undefined;
  const week = useQuery({ queryKey: ['whereabouts', 'week', ''], queryFn: () => api<Week>('/locations/week'), enabled: known && !circles.length && !proposed });
  const started = useRef(false);
  useEffect(() => {
    if (started.current || !on || !known) return;
    const first = circles[0] ?? proposed;
    if (!first && week.isLoading) return;
    started.current = true;
    if (first) {
      look(on.map, circles.length ? circles : [first], 0);
      if (circles.length > 1) return; // which one comes first
      setPin({ lat: first.lat, lon: first.lon, radius_m: sizeWithin(first.radius_m) });
      sized.current = true;
      if (circles.length) setRuleId(circles[0].id);
      return;
    }
    const near = newestStay(week.data);
    on.map.jumpTo(near ? { center: near, zoom: 13 } : { center: [0, 20], zoom: 1 });
  }, [on, known, circles, proposed, week.isLoading, week.data]);

  const move = (lat: number, lon: number) => {
    if (circles.length > 1 && ruleId === null) return;
    setPin((old) => ({ lat, lon, radius_m: old?.radius_m ?? size }));
    setChosen(null);
  };
  const resize = (radius_m: number) => { sized.current = true; setPin((old) => old && { ...old, radius_m }); };
  const toKind = (to: string) => {
    setKind(to);
    if (!sized.current) setPin((old) => old && { ...old, radius_m: sizeOf(to) });
  };
  const take = (circle: Own) => {
    setRuleId(circle.id);
    setPin({ lat: circle.lat, lon: circle.lon, radius_m: sizeWithin(circle.radius_m) });
    setChosen(null);
    sized.current = true;
    if (on) look(on.map, [circle], 600);
  };
  const choose = (r: Result) => {
    if (circles.length > 1 && ruleId === null) return;
    const as = placeKindOf(r.kind);
    if (!id) { setLabel(r.name.slice(0, 80)); setKind(as); }
    const next = { lat: r.lat, lon: r.lon, radius_m: sized.current && pin ? pin.radius_m : id ? size : sizeOf(as) };
    setPin(next);
    setChosen(r);
    if (on) look(on.map, [next], 600);
  };
  const toPosition = (p: Position) => {
    if (circles.length > 1 && ruleId === null) return;
    const next = { ...p, radius_m: pin?.radius_m ?? size };
    setPin(next);
    setChosen(null);
    if (on) look(on.map, [next], 600);
  };
  const others = useMemo(() => circles.filter((c) => c.id !== ruleId), [circles, ruleId]);

  /* The places that still have none */
  const index = unset.findIndex((p) => String(p.place_id) === id);
  const rest = [...unset.slice(index + 1), ...unset.slice(0, Math.max(0, index))];
  const next = rest[0];

  const save = async () => {
    if (!pin || (!id && !label.trim())) return;
    setBusy(true);
    const spot = { lat: round(pin.lat), lon: round(inWorld(pin.lon)), radius_m: pin.radius_m };
    const saved = await act(() => (id
      ? api(`/places/${id}/spot`, { method: 'PUT', body: JSON.stringify({ ...spot, ...(ruleId === null ? {} : { rule_id: ruleId }) }) })
      : api('/locations/spots/save', { method: 'POST', body: JSON.stringify({ ...spot, label: label.trim(), kind }) })), `${place?.label ?? label.trim()} saved`);
    if (saved) {
      client.invalidateQueries({ queryKey: ['whereabouts'] }); // the days are worked out again
      if (index >= 0 && next) onNext(next.place_id); else navigate('/places');
      return;
    }
    if (id) item.refetch(); // it may have more circles by now
    setBusy(false);
  };

  if (item.error && !place) return <LoadError what="place" error={item.error} again={() => item.refetch()} />;
  const which = circles.length > 1 && ruleId === null;
  const hint = which ? 'Choose the circle to change.' : pin ? 'Search, or drag the pin.' : 'Search, or tap the map.';
  return (
    <>
      {on && <PlacePin on={on} pin={pin} others={others} onMove={move} onSize={resize} />}
      {on && circles.length > 1 && circles.map((c, i) => c.id !== ruleId && (
        <MapMarker key={c.id} on={on} at={[c.lon, c.lat]}><div className="pm-number" onClick={() => take(c)}><span>{i + 1}</span></div></MapMarker>
      ))}
      <section className="wa-panel pm-panel" aria-label="Set on map">
        <header>
          <h1>{id ? `Where is ${place?.label ?? 'it'}?` : 'Where is the new place?'}</h1>
          {pin && <b>{howFar(pin.radius_m)}</b>}
          <button type="button" className="pm-close" aria-label="Close" onClick={() => navigate('/places')}><IconX size={18} /></button>
        </header>
        <div className="pm-scroll">
          <div className="wa-dim pm-hint">{id && place ? `You are setting ${place.label}. ${hint}` : hint}</div>
          {circles.length > 1 && (
            <div className="pm-line" role="group" aria-label="Which circle">
              {circles.map((c, i) => <button key={c.id} type="button" className="pm-button" aria-pressed={c.id === ruleId} onClick={() => take(c)}>{i + 1}: {howFar(c.radius_m)}</button>)}
            </div>
          )}
          {!which && <Search on={on} chosen={chosen} onChoose={choose} onPosition={toPosition} onResults={setResults} />}
          {!id && (
            <div className="sq pm-line">
              <input className="sq-field" aria-label="Name" placeholder="Name of the place" maxLength={80} autoComplete="off" value={label} onChange={(e) => setLabel(e.currentTarget.value)} />
              <select className="sq-field" aria-label="Kind" value={kind} onChange={(e) => toKind(e.currentTarget.value)}>{kindOptions}</select>
            </div>
          )}
          {!pin && !which && on && <button type="button" className="wa-link wa-small" style={{ minHeight: 40 }} onClick={() => { const { lat, lng } = on.map.getCenter(); move(lat, lng); }}>Put a pin in the middle of the map</button>}
          {pin && (
            <div className="pm-size" data-results={results || undefined}>
              <div><span>Size of the circle</span><b>{howFar(pin.radius_m)}</b></div>
              <input type="range" min={0} max={100} step={1} aria-label="Size of the circle" aria-valuetext={howFar(pin.radius_m)} value={toSlider(pin.radius_m)}
                style={{ '--at': `${toSlider(pin.radius_m)}%` } as CSSProperties} onChange={(e) => resize(fromSlider(Number(e.currentTarget.value)))} />
            </div>
          )}
        </div>
        <div className="pm-save">
          <button type="button" className="pm-button" data-main disabled={!pin || busy || (!id && !label.trim())} onClick={save}>{id ? `Save as ${place?.label ?? 'this place'}` : 'Save this spot'}</button>
          <button type="button" className="pm-button" onClick={() => navigate('/places')}>Cancel</button>
        </div>
      </section>
      {next && (
        <div className="wa-panel pm-next">
          <span>{rest.length}{index >= 0 ? ' more' : ''} {rest.length === 1 ? 'place has' : 'places have'} no spot yet</span>
          <button type="button" className="pm-button" disabled={busy} onClick={() => onNext(next.place_id)}>Skip to {next.label}</button>
        </div>
      )}
    </>
  );
}

export function PlaceMap() {
  const [params, setParams] = useSearchParams();
  const [on, setOn] = useState<ReadyMap | null>(null);
  const ready = useCallback((map: ReadyMap['map'], library: ReadyMap['library']) => setOn({ map, library }), []);
  const id = /^\d+$/.test(params.get('place') ?? '') ? params.get('place')! : '';
  if (!id && params.get('new') !== '1') return <Navigate to="/places" replace />;
  return (
    <div className="wa">
      <WorldMap onReady={ready}>
        <Panel key={id || 'new'} on={on} id={id} onNext={(to) => setParams({ place: String(to) })} />
      </WorldMap>
    </div>
  );
}
