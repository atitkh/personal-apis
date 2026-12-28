import { Tooltip } from '@mantine/core';
import { geoInterpolate, geoNaturalEarth1, geoPath, type GeoPermissibleObjects } from 'd3-geo';
import { feature } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import { useMemo } from 'react';
import world from 'world-atlas/countries-110m.json';
import type { MapData } from './FlightMap';

const W = 1100, H = 430, PAD = 46, CLOSEST = 900;
const countries = feature(world as unknown as Topology, (world as unknown as Topology).objects.countries as GeometryCollection);
type P = [number, number];

// The middle meridian that cuts the fewest routes at the edge of the map, then the one that keeps the airports closest together.
function middle(lines: { a: P; b: P; n: number }[]): number {
  if (!lines.length) return 0;
  let best = 0, score = Infinity;
  for (let c = -180; c < 180; c += 10) {
    const off = (lon: number) => ((lon - c + 540) % 360) - 180;
    let cut = 0, far = 0;
    for (const l of lines) {
      const it = geoInterpolate(l.a, l.b);
      let prev = off(l.a[0]);
      far = Math.max(far, Math.abs(prev), Math.abs(off(l.b[0])));
      for (let i = 1; i <= 24; i++) { const x = off(it(i / 24)[0]); if (Math.abs(x - prev) > 180) { cut += l.n; break; } prev = x; }
    }
    const s = cut * 1000 + far;
    if (s < score) { score = s; best = c; }
  }
  return best;
}

// Every route flown, on a map cut to where he has been. `running` routes (this trip's) are in orange.
export default function StatsMap({ data, running }: { data: MapData; running: string[] }) {
  const drawn = useMemo(() => {
    const by = new Map(data.airports.map((a) => [a.iata, a]));
    const routes = data.routes.filter((r) => by.has(r.a) && by.has(r.b)).map((r) => ({ ...r, from: [by.get(r.a)!.lon, by.get(r.a)!.lat] as P, to: [by.get(r.b)!.lon, by.get(r.b)!.lat] as P, now: running.includes([r.a, r.b].sort().join('-')) }));
    const projection = geoNaturalEarth1().rotate([-middle(routes.map((r) => ({ a: r.from, b: r.to, n: r.flights }))), 0]);
    // Fitted to the arcs too: over the Pacific they reach far north of both ends
    const all: GeoPermissibleObjects = { type: 'GeometryCollection', geometries: [{ type: 'MultiPoint', coordinates: data.airports.map((a) => [a.lon, a.lat]) }, ...routes.map((r) => ({ type: 'LineString' as const, coordinates: [r.from, r.to] }))] };
    projection.fitExtent([[PAD, PAD], [W - PAD, H - PAD]], all);
    const path = geoPath(projection);
    if (!(projection.scale() < CLOSEST)) { // one airport, or a few close together: not closer than this, in the middle
      projection.scale(CLOSEST).translate([0, 0]);
      const [[x0, y0], [x1, y1]] = path.bounds(all);
      projection.translate([W / 2 - (x0 + x1) / 2, H / 2 - (y0 + y1) / 2]);
    }
    const dots = data.airports.map((a) => { const [x, y] = projection([a.lon, a.lat]) as P; return { ...a, x, y }; }).sort((p, q) => q.visits - p.visits);
    const placed: P[] = [];
    const label = new Set<string>();
    for (const d of dots) if (placed.every(([x, y]) => Math.abs(x - d.x) > 38 || Math.abs(y - d.y) > 16)) { placed.push([d.x, d.y]); label.add(d.iata); }
    return { land: path(countries) ?? '', dots, label, routes: routes.sort((p, q) => Number(p.now) - Number(q.now)).map((r) => ({ ...r, d: path({ type: 'LineString', coordinates: [r.from, r.to] }) ?? '' })) };
  }, [data, running]);
  if (!data.airports.length) return null;
  const times = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`Map of ${drawn.routes.length} routes between ${drawn.dots.length} airports`} style={{ display: 'block', borderRadius: 'var(--mantine-radius-md)' }}>
      <path d={drawn.land} fill="var(--mantine-color-default-hover)" stroke="var(--app-border)" strokeWidth={0.7} />
      {drawn.routes.map((r) => (
        <Tooltip.Floating key={`${r.a}-${r.b}`} label={`${r.a} – ${r.b}: ${times(r.flights, 'flight')}`}>
          <g>
            <path d={r.d} fill="none" stroke={r.now ? 'var(--mantine-color-orange-5)' : 'var(--mantine-color-brand-5)'} strokeWidth={1 + Math.min(r.flights, 8) * 0.45} strokeLinecap="round" opacity={r.now ? 1 : 0.75} />
            <path d={r.d} fill="none" stroke="transparent" strokeWidth={10} />
          </g>
        </Tooltip.Floating>
      ))}
      {drawn.dots.map((a) => (
        <Tooltip.Floating key={a.iata} label={`${a.iata}${a.city ? `, ${a.city}` : ''}: ${times(a.visits, 'visit')}`}>
          <g>
            <circle cx={a.x} cy={a.y} r={2.2 + Math.sqrt(a.visits)} fill="var(--mantine-color-text)" stroke="var(--app-surface)" strokeWidth={1.5} />
          </g>
        </Tooltip.Floating>
      ))}
      {drawn.dots.filter((a) => drawn.label.has(a.iata)).map((a) => <text key={a.iata} x={a.x + 8} y={a.y - 7} fontSize={12} fontWeight={600} fill="var(--mantine-color-text)" stroke="var(--app-surface)" strokeWidth={4} paintOrder="stroke" pointerEvents="none">{a.iata}</text>)}
    </svg>
  );
}
