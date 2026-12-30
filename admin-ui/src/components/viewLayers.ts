// The layers of the views over a longer time on a WorldMap: heat, roads by use, and the cover over what is not explored.
// Each adds its own and answers with what takes them away again.
import type * as MapLibre from 'maplibre-gl';

export type Box = [west: number, south: number, east: number, north: number];
export interface Road { n: number; line: [number, number][] }
export type Row = [south: number, north: number, runs: [west: number, east: number][]];

type Layer = Exclude<MapLibre.LayerSpecification, MapLibre.BackgroundLayerSpecification | MapLibre.CustomLayerInterface>;
const collection = (features: GeoJSON.Feature[]): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features });

function put(map: MapLibre.Map, source: string, features: GeoJSON.Feature[], layers: Layer[], tolerance?: number) {
  map.addSource(source, { type: 'geojson', data: collection(features), ...(tolerance === undefined ? {} : { tolerance }) });
  for (const layer of layers) map.addLayer(layer);
  return () => {
    try {
      for (const { id } of layers) map.removeLayer(id);
      map.removeSource(source);
    } catch { /* the map itself is gone already */ }
  };
}

/* ---------- heat ---------- */

// By the logarithm: a month at home is a few times a road used every day, not a thousand times. A road used once still shows.
const weightOf = (minutes: number) => Math.max(0.07, Math.log2(1 + minutes) ** 1.3 / 6);

export function addHeat(map: MapLibre.Map, cells: [number, number, number][]) {
  return put(map, 'heat', cells.map(([lon, lat, minutes]) => ({ type: 'Feature', properties: { w: weightOf(minutes) }, geometry: { type: 'Point', coordinates: [lon, lat] } })), [{
    id: 'heat', type: 'heatmap', source: 'heat',
    paint: {
      'heatmap-weight': ['get', 'w'], 'heatmap-opacity': 0.9,
      // Further out more squares fall on the same spot
      'heatmap-intensity': ['interpolate', ['linear'], ['zoom'], 7, 0.08, 10, 0.25, 12.5, 0.55, 15, 0.9],
      'heatmap-radius': ['interpolate', ['exponential', 1.6], ['zoom'], 7, 10, 12.5, 26, 16, 70],
      'heatmap-color': ['interpolate', ['linear'], ['heatmap-density'], 0, 'rgba(43,47,143,0)', 0.12, '#2b2f8f', 0.35, '#7b3fd1', 0.6, '#e0509a', 0.82, '#ff9f5a', 1, '#fff1b8'],
    },
  }]);
}

/* ---------- habits ---------- */

export function addRoads(map: MapLibre.Map, roads: Road[]) {
  const most = Math.max(4, ...roads.map((r) => r.n));
  const some = 1 + (most - 1) * 0.3;
  const by = (few: number | string, middle: number | string, many: number | string) => ['interpolate', ['linear'], ['get', 'n'], 1, few, some, middle, most, many] as unknown as MapLibre.ExpressionSpecification;
  const line = (id: string, times: number, blur: number, opacity: number): Layer => ({
    id, type: 'line', source: 'roads', layout: { 'line-cap': 'round', 'line-join': 'round', 'line-sort-key': ['get', 'n'] },
    paint: { 'line-color': by('#4a5bd6', '#8f7bff', '#ffd8a8'), 'line-width': by(2.5 * times, 6 * times, 13 * times), 'line-blur': blur, 'line-opacity': opacity },
  });
  return put(map, 'roads', roads.map(({ n, line: coordinates }) => ({ type: 'Feature', properties: { n }, geometry: { type: 'LineString', coordinates } })), [line('roads-glow', 2.2, 14, 0.35), line('roads', 1, 0, 0.85)]);
}

/* ---------- explored ---------- */

const END = 85; // as far north and south as the map goes
const square = (w: number, s: number, e: number, n: number): GeoJSON.Feature => ({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] } });

// Dark everywhere but in the squares, in strips from west to east
function coverOf(rows: Row[]) {
  const out: GeoJSON.Feature[] = [];
  let up = -END;
  for (const [south, north, runs] of rows) {
    if (south > up) out.push(square(-180, up, 180, south));
    let at = -180;
    for (const [west, east] of runs) {
      if (west > at) out.push(square(at, south, west, north));
      at = east;
    }
    if (at < 180) out.push(square(at, south, 180, north));
    up = north;
  }
  if (up < END) out.push(square(-180, up, 180, END));
  return out;
}

export function addExplored(map: MapLibre.Map, rows: Row[], fresh: Box[]) {
  // Tolerance 0: no small square may be left out when the map is far away
  const cover = put(map, 'cover', coverOf(rows), [{ id: 'cover', type: 'fill', source: 'cover', paint: { 'fill-color': '#070a14', 'fill-opacity': 0.82, 'fill-antialias': false } }], 0);
  const green = put(map, 'fresh', fresh.map((b) => square(...b)), [{ id: 'fresh', type: 'fill', source: 'fresh', paint: { 'fill-color': '#7ff0c2', 'fill-opacity': 0.3, 'fill-outline-color': '#7ff0c2' } }], 0);
  return () => { green(); cover(); };
}

/* ---------- circles of places ---------- */

export interface Circle { lat: number; lon: number; radius_m: number; faint?: boolean }
const M_PER_DEGREE = 111195;
/** The point of the circle straight east (0) or further round, in radians. */
export const onEdge = ({ lat, lon, radius_m }: Circle, turn = 0): [number, number] => [
  lon + (radius_m / M_PER_DEGREE / Math.max(0.01, Math.cos((lat * Math.PI) / 180))) * Math.cos(turn), lat + (radius_m / M_PER_DEGREE) * Math.sin(turn),
];

export function addCircles(map: MapLibre.Map, colour: string) {
  const strength = (faint: number, full: number) => ['case', ['get', 'faint'], faint, full] as unknown as MapLibre.ExpressionSpecification;
  const remove = put(map, 'circles', [], [
    { id: 'circles', type: 'fill', source: 'circles', paint: { 'fill-color': colour, 'fill-opacity': strength(0.08, 0.2) } },
    { id: 'circles-edge', type: 'line', source: 'circles', paint: { 'line-color': colour, 'line-width': 2, 'line-dasharray': [3, 2], 'line-opacity': strength(0.5, 1) } },
  ], 0);
  const show = (circles: Circle[]) => map.getSource<MapLibre.GeoJSONSource>('circles')?.setData(collection(circles.map((c) => ({
    type: 'Feature', properties: { faint: !!c.faint }, geometry: { type: 'Polygon', coordinates: [Array.from({ length: 73 }, (_, i) => onEdge(c, ((i % 72) * Math.PI) / 36))] },
  }))));
  return { show, remove };
}
