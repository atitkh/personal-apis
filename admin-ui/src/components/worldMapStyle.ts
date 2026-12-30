// The deep navy look of the street map. Every source, font and icon is on our own server (routes/admin/api/map.js).
import { DARK, layers, type Flavor } from '@protomaps/basemaps';
import type { StyleSpecification } from 'maplibre-gl';

const BG = '#0f1528';
const LAND = '#111930';
const WATER = '#13294a';
const PARK = '#12272c';
const BUILDING = '#161e36';
const ROAD = '#1e2848';
const ROAD_MAJOR = '#34406a';
const LABEL = '#64719a';

const API = '/admin/api/map';

function navy(): Flavor {
  const flavor: Record<string, unknown> = { ...DARK };
  for (const key of Object.keys(flavor)) {
    if (typeof flavor[key] !== 'string') continue;
    if (/_label_halo$|_halo$/.test(key)) flavor[key] = BG;
    else if (/_label|^roads_label/.test(key)) flavor[key] = LABEL;
    else if (/casing/.test(key)) flavor[key] = BG;
    else if (/major|highway|runway/.test(key)) flavor[key] = ROAD_MAJOR;
    else if (/minor|link|other|pier|railway|boundaries|tunnel|bridges/.test(key)) flavor[key] = ROAD;
    else if (/^(park|wood|scrub|zoo)/.test(key)) flavor[key] = PARK;
    else flavor[key] = LAND;
  }
  Object.assign(flavor, { background: BG, earth: BG, water: WATER, buildings: BUILDING });
  // Only Regular and Medium are shipped.
  Object.assign(flavor, { regular: 'Noto Sans Regular', bold: 'Noto Sans Medium', italic: 'Noto Sans Regular' });
  // The landcover colours of the dark theme are not navy, and the POI colours would be loud: leave both out.
  delete flavor.landcover;
  delete flavor.pois;
  return flavor as unknown as Flavor;
}

// Without the map file: one background layer, nothing to request.
export const plainStyle: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [{ id: 'background', type: 'background', paint: { 'background-color': BG } }],
};

export function mapStyle(origin: string): StyleSpecification {
  return {
    version: 8,
    glyphs: `${origin}${API}/fonts/{fontstack}/{range}.pbf`,
    sprite: `${origin}${API}/sprites/dark`,
    sources: { protomaps: { type: 'vector', url: `pmtiles://${origin}${API}/world.pmtiles` } },
    layers: layers('protomaps', navy(), { lang: 'en' }),
  };
}
