// The ways of moving: words, colour, icon and line of each, and their layers on a WorldMap.
import { IconBike, IconBus, IconCar, IconPlane, IconRoute, IconRun, IconTrain, IconWalk, type Icon } from '@tabler/icons-react';
import type * as MapLibre from 'maplibre-gl';

export type Mode = 'walk' | 'run' | 'bike' | 'drive' | 'train' | 'bus' | 'flight' | 'unknown';
export type Line = [lon: number, lat: number, ms: number][];
interface Way {
  noun: string;
  doing: string;
  colour: string;
  icon: Icon;
  width: number;
  /** In line widths. None is a solid line. */
  dash?: [number, number];
  cap: 'round' | 'butt';
  /** Dark marks on top of the line. */
  inner?: { width: number; dash: [number, number]; cap: 'round' | 'butt' };
}

export const WAYS: Record<Mode, Way> = {
  walk: { noun: 'Walk', doing: 'Walking', colour: '#7ff0c2', icon: IconWalk, width: 5, dash: [0, 1.9], cap: 'round' },
  run: { noun: 'Run', doing: 'Running', colour: '#ff8fa3', icon: IconRun, width: 5, dash: [1.1, 1.7], cap: 'round' },
  bike: { noun: 'Bike ride', doing: 'Riding', colour: '#ffd166', icon: IconBike, width: 4, dash: [3, 2], cap: 'butt' },
  drive: { noun: 'Drive', doing: 'Driving', colour: '#98a1ff', icon: IconCar, width: 5, cap: 'round' },
  train: { noun: 'Train', doing: 'On the train', colour: '#4fd0e6', icon: IconTrain, width: 7, cap: 'butt', inner: { width: 3, dash: [2.5, 2.5], cap: 'butt' } },
  bus: { noun: 'Bus', doing: 'On the bus', colour: '#b5e853', icon: IconBus, width: 7, cap: 'round', inner: { width: 3, dash: [0, 3], cap: 'round' } },
  flight: { noun: 'Flight', doing: 'Flying', colour: '#ffffff', icon: IconPlane, width: 3, dash: [2.5, 2.5], cap: 'butt' },
  unknown: { noun: 'Way', doing: 'On the way', colour: '#a9b4d0', icon: IconRoute, width: 4, dash: [1.5, 1.5], cap: 'butt' },
};
const MODES = Object.keys(WAYS) as Mode[];

// The first trip of a kind has the colour of its kind, the next ones get their own: there and back on one road are told apart
const MORE = ['#ffb25e', '#f58af0', '#5ec8ff', '#f0e86c', '#ff8a70', '#6fe39a', '#c9a0ff', '#e6c7a3'];
export function tripColours(trips: { mode: Mode }[]): string[] {
  const seen = new Set<Mode>();
  let next = 0;
  return trips.map(({ mode }) => {
    if (!seen.has(mode)) { seen.add(mode); return WAYS[mode].colour; }
    return MORE[next++ % MORE.length];
  });
}
const DARK = '#0a0e1a';

/** A stretch of a way. A likely one has no points: it is the way he usually takes there. */
export interface Part { likely: boolean; line: Line }
export interface Route { mode: Mode; colour: string; /** A way around inside one place: it shares no road. */ around?: boolean; line: Line; exact: boolean; parts: Part[] | null }

/** The whole way of a trip, with its likely stretches. */
export const wholeLine = (t: { line: Line; parts: Part[] | null }): Line => (t.parts ? t.parts.flatMap((p) => p.line) : t.line);

const SOURCE = 'routes';
const LIKELY = { width: 4, dash: [2, 1.6], opacity: 0.6 }; // dashed and lighter, whatever the way of moving
// To the right of the way he went, in pixels: two ways on one road lie side by side, there and back as in traffic. Further trips lie further out
const SHIFT = [3, 3, 8, 8];
const shared = (r: Route) => !r.around && r.mode !== 'flight';
function shiftOf(routes: Route[], i: number) {
  const ways = routes.filter(shared);
  return ways.length < 2 || !shared(routes[i]) ? 0 : SHIFT[ways.indexOf(routes[i]) % SHIFT.length];
}
// From far away the pixels would be wider than the bends: no shift there. The zoom has to be outermost in such an expression
const OFFSET: MapLibre.ExpressionSpecification = ['interpolate', ['linear'], ['zoom'], 10, 0, 13, ['get', 'shift']];
const collection = (routes: Route[]): GeoJSON.FeatureCollection => ({
  type: 'FeatureCollection',
  features: routes.flatMap((r, i) => (r.parts ?? [{ likely: false, line: r.line }]).filter((p) => p.line.length > 1).map((p) => ({
    type: 'Feature' as const, properties: { mode: r.mode, colour: r.colour, shift: shiftOf(routes, i), exact: r.exact, likely: p.likely }, geometry: { type: 'LineString' as const, coordinates: p.line.map(([lon, lat]) => [lon, lat]) },
  }))),
});

/** Adds the empty layers. The answer takes them away again. */
export function addRouteLayers(map: MapLibre.Map): () => void {
  const layers: string[] = [];
  // The pattern is one per layer, so each way of moving has its own. Lines that are no exact route are thinner
  const add = (id: string, paint: MapLibre.LineLayerSpecification['paint'], filter?: MapLibre.FilterSpecification, cap: 'round' | 'butt' = 'round') => {
    map.addLayer({ id: `routes-${id}`, type: 'line', source: SOURCE, ...(filter ? { filter } : {}), layout: { 'line-cap': cap, 'line-join': 'round' }, paint: { 'line-offset': OFFSET, ...paint } });
    layers.push(`routes-${id}`);
  };
  const thick = (width: number): MapLibre.ExpressionSpecification => ['case', ['get', 'exact'], width, width * 0.55];
  const colour: MapLibre.ExpressionSpecification = ['get', 'colour'];
  map.addSource(SOURCE, { type: 'geojson', data: collection([]) });
  add('glow', { 'line-color': colour, 'line-width': 17, 'line-blur': 14, 'line-opacity': 0.45 }, ['all', ['get', 'exact'], ['!', ['get', 'likely']]] as unknown as MapLibre.FilterSpecification);
  add('casing', { 'line-color': DARK, 'line-width': thick(9), 'line-opacity': 0.6 });
  for (const m of MODES) {
    const { width, dash, cap, inner } = WAYS[m];
    const only = ['all', ['==', ['get', 'mode'], m], ['!', ['get', 'likely']]] as unknown as MapLibre.FilterSpecification;
    add(m, { 'line-color': colour, 'line-width': thick(width), ...(dash ? { 'line-dasharray': dash } : {}) }, only, cap);
    if (inner) add(`${m}-inner`, { 'line-color': DARK, 'line-width': thick(inner.width), 'line-dasharray': inner.dash }, only, inner.cap);
  }
  add('likely', { 'line-color': colour, 'line-width': LIKELY.width, 'line-opacity': LIKELY.opacity, 'line-dasharray': LIKELY.dash }, ['get', 'likely'] as unknown as MapLibre.FilterSpecification, 'butt');
  return () => {
    try {
      for (const id of layers) map.removeLayer(id);
      map.removeSource(SOURCE);
    } catch { /* the map itself is gone already */ }
  };
}

export function showRoutes(map: MapLibre.Map, routes: Route[]) {
  (map.getSource(SOURCE) as MapLibre.GeoJSONSource | undefined)?.setData(collection(routes));
}

/** A flight as an arc, bent to the north, the short way around the world. */
export function arc(from: { lon: number; lat: number }, to: { lon: number; lat: number }, start: number, end: number): Line {
  const east = ((to.lon - from.lon + 540) % 360) - 180;
  const north = to.lat - from.lat;
  const far = Math.hypot(east, north);
  const side = east < 0 ? -1 : 1;
  const top = { lon: from.lon + east / 2 - (north / 2) * 0.5 * side, lat: Math.min(80, from.lat + north / 2 + Math.abs(east / 2) * 0.5) };
  const steps = far > 0 ? 48 : 1;
  return Array.from({ length: steps + 1 }, (_, i) => {
    const f = i / steps;
    const [a, b, c] = [(1 - f) ** 2, 2 * f * (1 - f), f ** 2];
    return [a * from.lon + b * top.lon + c * (from.lon + east), a * from.lat + b * top.lat + c * to.lat, start + (end - start) * f];
  });
}

/** Where on a line at that time. */
export function along(line: Line, at: number): [number, number] | null {
  if (!line.length) return null;
  const i = line.findIndex((p) => p[2] >= at);
  if (i === 0) return [line[0][0], line[0][1]];
  if (i < 0) return [line[line.length - 1][0], line[line.length - 1][1]];
  const [a, b] = [line[i - 1], line[i]];
  const f = b[2] > a[2] ? (at - a[2]) / (b[2] - a[2]) : 1;
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
}

/** Half way, by length: where its tag goes. */
export function middle(line: Line): [number, number] {
  const flat = Math.cos((line[0][1] * Math.PI) / 180);
  const steps = line.slice(1).map((p, i) => Math.hypot((p[0] - line[i][0]) * flat, p[1] - line[i][1]));
  let left = steps.reduce((a, b) => a + b, 0) / 2;
  for (const [i, d] of steps.entries()) {
    if (left <= d) {
      const f = d ? left / d : 0;
      return [line[i][0] + (line[i + 1][0] - line[i][0]) * f, line[i][1] + (line[i + 1][1] - line[i][1]) * f];
    }
    left -= d;
  }
  return [line[0][0], line[0][1]];
}
