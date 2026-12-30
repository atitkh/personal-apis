// The street map of the world, from our own server. MapLibre and the style are loaded only when this is shown.
// The parent gives the height. Children are drawn over the map; onReady hands out the map and the library, to add routes and markers.
import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import type * as MapLibre from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-csp-worker.js?url';

/** What a page needs of the library, which is loaded with the map. */
export type MapLibrary = Pick<typeof MapLibre, 'Marker' | 'LngLatBounds'>;

export interface WorldMapProps {
  children?: ReactNode;
  onReady?: (map: MapLibre.Map, library: MapLibrary) => void;
  /** [[west, south], [east, north]], used when the map is made. */
  bounds?: MapLibre.LngLatBoundsLike;
  padding?: number | MapLibre.PaddingOptions;
  style?: CSSProperties;
  className?: string;
}

const KEPT = 150; // pieces, about 100 kB each

async function load() {
  const [csp, { Protocol, PMTiles, FetchSource }, styles] = await Promise.all([
    import('maplibre-gl/dist/maplibre-gl-csp'),
    import('pmtiles'),
    import('./worldMapStyle'),
    import('maplibre-gl/dist/maplibre-gl.css'),
  ]);
  const maplibre = csp.default as unknown as typeof MapLibre;
  maplibre.setWorkerUrl(workerUrl); // a file of our own: the page allows no blob workers
  // Pieces of the file that were read stay for this visit: the map asks for some of them again, and so does the next page with a map
  class KeptSource extends FetchSource {
    kept = new Map<string, ReturnType<InstanceType<typeof FetchSource>['getBytes']>>();
    version: string | undefined;
    getBytes(offset: number, length: number) {
      const key = `${offset} ${length}`;
      const had = this.kept.get(key);
      if (had) this.kept.delete(key); // back in below, as the newest
      const got = had ?? super.getBytes(offset, length); // without the signal to stop: another one may wait for the same piece
      this.kept.set(key, got);
      if (!had) {
        got.then(({ etag }) => {
          if (this.version && etag !== this.version) this.kept.clear(); // the file was replaced meanwhile
          this.version = etag;
        }, () => { if (this.kept.get(key) === got) this.kept.delete(key); });
      }
      if (this.kept.size > KEPT) this.kept.delete(this.kept.keys().next().value!);
      return got;
    }
  }
  const protocol = new Protocol();
  protocol.add(new PMTiles(new KeptSource(`${window.location.origin}/admin/api/map/world.pmtiles`)));
  maplibre.addProtocol('pmtiles', protocol.tile);
  return { maplibre, styles };
}
let library: ReturnType<typeof load> | undefined;

async function mapIsThere() {
  try {
    const res = await fetch('/admin/api/map/status', { credentials: 'same-origin' });
    return res.ok && (await res.json()).present === true;
  } catch {
    return false;
  }
}

export default function WorldMap({ children, onReady, bounds, padding = 0, style, className }: WorldMapProps) {
  const holder = useRef<HTMLDivElement>(null);
  const first = useRef({ bounds, padding });
  const ready = useRef(onReady);
  ready.current = onReady;

  useEffect(() => {
    let map: MapLibre.Map | undefined;
    let gone = false;
    library ??= load();
    Promise.all([library, mapIsThere()]).then(([{ maplibre, styles }, present]) => {
      if (gone || !holder.current) return;
      const at = first.current;
      map = new maplibre.Map({
        container: holder.current,
        style: present ? styles.mapStyle(window.location.origin) : styles.plainStyle,
        attributionControl: false, // the credit line below is always there
        ...(at.bounds ? { bounds: at.bounds, fitBoundsOptions: { padding: at.padding } } : { center: [0, 20], zoom: 1 }),
      });
      const made = map;
      // Not `load`: that waits until the whole world is drawn, and only then would the page move to where it wants to be
      made.once('style.load', () => { if (!gone) ready.current?.(made, maplibre); });
    }).catch((err) => {
      library = undefined; // try again next time
      console.error('The map could not start', err);
    });
    return () => {
      gone = true;
      map?.remove();
    };
  }, []);

  return (
    <div className={className} style={{ position: 'relative', height: '100%', overflow: 'hidden', background: '#0f1528', ...style }}>
      <div ref={holder} style={{ position: 'absolute', inset: 0 }} />
      {children}
      <a
        href="https://www.openstreetmap.org/copyright"
        target="_blank"
        rel="noreferrer"
        style={{ position: 'absolute', right: 8, bottom: 4, zIndex: 2, fontSize: 10, color: '#8a94b3', textDecoration: 'none' }}
      >
        © OpenStreetMap contributors
      </a>
    </div>
  );
}
