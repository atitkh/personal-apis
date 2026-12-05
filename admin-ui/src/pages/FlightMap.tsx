import { SegmentedControl, Skeleton, useComputedColorScheme } from '@mantine/core';
import { geoEquirectangular, geoGraticule10, geoInterpolate, geoPath } from 'd3-geo';
import { feature } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import { lazy, Suspense, useMemo, useState } from 'react';
import world from 'world-atlas/countries-110m.json';
import { heatDensity, heatGradient, heatImage } from './flightHeat';

export interface MapAirport { iata: string; city?: string | null; lat: number; lon: number; visits: number }
export interface MapRoute { a: string; b: string; flights: number }
export interface MapData { airports: MapAirport[]; routes: MapRoute[] }

const W = 960, H = 480;
const projection = geoEquirectangular().scale(W / (2 * Math.PI)).translate([W / 2, H / 2 + 20]);
const path = geoPath(projection);
const land = path(feature(world as unknown as Topology, (world as unknown as Topology).objects.land as GeometryCollection)) ?? '';
const grid = path(geoGraticule10()) ?? '';

const FlightGlobe = lazy(() => import('./FlightGlobe'));
export type MapView = 'routes' | 'heat' | 'globe';
export const MAP_KEY = 'hub-flights-mapview';
export const readMapView = (url: string | null): MapView => {
  const v = url ?? (typeof localStorage !== 'undefined' ? localStorage.getItem(MAP_KEY) : null);
  return v === 'heat' || v === 'globe' ? v : 'routes';
};

// Great-circle arc as projected points.
function arcPoints(a: MapAirport, b: MapAirport): [number, number][] {
  const it = geoInterpolate([a.lon, a.lat], [b.lon, b.lat]);
  return Array.from({ length: 41 }, (_, i) => projection(it(i / 40)) as [number, number]);
}

// The arc as a polyline; split where it jumps across the date line.
function arc(a: MapAirport, b: MapAirport): string {
  let d = '', prev: number | null = null;
  for (const [x, y] of arcPoints(a, b)) {
    d += `${prev === null || Math.abs(x - prev) > W / 2 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
    prev = x;
  }
  return d;
}

export default function FlightMap({ data, airport, view, onView }: { data: MapData; airport?: string; view: MapView; onView: (v: MapView) => void }) {
  const dark = useComputedColorScheme('light') === 'dark';
  const [tip, setTip] = useState<{ x: number; y: number; text: string } | null>(null);
  const by = useMemo(() => new Map(data.airports.map((a) => [a.iata, a])), [data]);
  const routes = useMemo(() => data.routes.filter((r) => by.has(r.a) && by.has(r.b) && (!airport || r.a === airport || r.b === airport)), [data, by, airport]);
  const used = useMemo(() => { const s = new Set<string>(); routes.forEach((r) => { s.add(r.a); s.add(r.b); }); return data.airports.filter((a) => s.has(a.iata)); }, [routes, data]);
  const maxVisits = Math.max(1, ...used.map((a) => a.visits));
  const labels = useMemo(() => { // declutter: busiest first, skip labels closer than 26px to a placed one
    const placed: [number, number][] = [];
    const out = new Set<string>();
    [...used].sort((p, q) => q.visits - p.visits).forEach((a) => {
      const [x, y] = projection([a.lon, a.lat]) as [number, number];
      if (placed.every(([px, py]) => Math.hypot(px - x, py - y) > 26)) { placed.push([x, y]); out.add(a.iata); }
    });
    return out;
  }, [used]);
  const ink = dark ? '#74c0fc' : '#1971c2', fill = dark ? '#25262b' : '#e9ecef', line = dark ? '#373a40' : '#ced4da', text = dark ? '#c1c2c5' : '#343a40';
  const heat = view === 'heat';
  const glow = useMemo(() => {
    if (!heat) return '';
    const spots = used.map((a) => { const [x, y] = projection([a.lon, a.lat]) as [number, number]; return { x, y, weight: a.visits }; });
    const lines = routes.map((r) => ({ points: arcPoints(by.get(r.a)!, by.get(r.b)!), weight: r.flights }));
    return heatImage(W, H, heatDensity(W, H, spots, lines), dark);
  }, [heat, used, routes, by, dark]);
  const show = (e: React.MouseEvent, text: string) => { const r = (e.currentTarget.closest('svg') as SVGSVGElement).getBoundingClientRect(); setTip({ x: e.clientX - r.left, y: e.clientY - r.top, text }); };
  return (
    <div style={{ position: 'relative' }}>
      <SegmentedControl size="xs" mb="xs" aria-label="Map view" value={view} onChange={(v) => onView(v as MapView)} data={[{ value: 'routes', label: 'Routes' }, { value: 'heat', label: 'Heat' }, { value: 'globe', label: 'Globe' }]} />
      {view === 'globe' ? <Suspense fallback={<Skeleton h={300} />}><FlightGlobe key={airport ?? ''} data={data} airport={airport} /></Suspense> : <>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`Map of ${routes.length} routes between ${used.length} airports`} onMouseLeave={() => setTip(null)}>
        <path d={grid} fill="none" stroke={line} strokeWidth={0.3} />
        <path d={land} fill={fill} stroke={line} strokeWidth={0.5} />
        {glow && <image href={glow} x={0} y={0} width={W} height={H} pointerEvents="none" />}
        {routes.map((r) => {
          const a = by.get(r.a)!, b = by.get(r.b)!;
          const d = arc(a, b);
          return (
            <g key={`${r.a}-${r.b}`} onMouseMove={(e) => show(e, `${r.a} – ${r.b}: ${r.flights} flight${r.flights === 1 ? '' : 's'}`)} onMouseLeave={() => setTip(null)}>
              {!heat && <path d={d} fill="none" stroke={ink} strokeLinecap="round" strokeWidth={1.1} opacity={0.55} />}
              <path d={d} fill="none" stroke="transparent" strokeWidth={8} />
            </g>
          );
        })}
        {used.map((a) => {
          const [x, y] = projection([a.lon, a.lat]) as [number, number];
          return (
            <g key={a.iata} onMouseMove={(e) => show(e, `${a.iata}${a.city ? `, ${a.city}` : ''}: ${a.visits} visit${a.visits === 1 ? '' : 's'}`)} onMouseLeave={() => setTip(null)}>
              <circle cx={x} cy={y} r={heat ? 1.5 + Math.sqrt(a.visits / maxVisits) * 4 : 2.5} fill={heat ? text : ink} stroke={dark ? '#141517' : '#fff'} strokeWidth={0.8} />
              {labels.has(a.iata) && <text x={x + 5} y={y - 4} fontSize={9} fill={text} stroke={dark ? '#141517' : '#fff'} strokeWidth={2.5} paintOrder="stroke">{a.iata}</text>}
            </g>
          );
        })}
      </svg>
      {heat && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, fontSize: 12, color: text }}>
          <span>fewer</span>
          <span aria-hidden style={{ width: 140, height: 8, borderRadius: 4, border: `1px solid ${line}`, background: heatGradient(dark) }} />
          <span>more flights</span>
        </div>
      )}
      </>}
      {view !== 'globe' && tip && <div style={{ position: 'absolute', left: tip.x + 10, top: tip.y + 30, pointerEvents: 'none', padding: '2px 8px', borderRadius: 4, fontSize: 12, background: dark ? '#373a40' : '#212529', color: '#fff' }}>{tip.text}</div>}
    </div>
  );
}
