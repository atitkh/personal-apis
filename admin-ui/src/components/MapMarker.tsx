// React content at a position of a WorldMap. Taken off the map when it is no longer drawn.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type * as MapLibre from 'maplibre-gl';
import type { MapLibrary } from './WorldMap';

export interface ReadyMap { map: MapLibre.Map; library: MapLibrary }

export function MapMarker({ on, at, level = 1, children }: { on: ReadyMap; at: [number, number]; level?: number; children: ReactNode }) {
  const [holder] = useState(() => {
    const el = document.createElement('div');
    el.setAttribute('aria-hidden', 'true'); // the page says the same in words
    return el;
  });
  const marker = useRef<MapLibre.Marker>();
  const [lon, lat] = at;
  useEffect(() => {
    const made = new on.library.Marker({ element: holder }).setLngLat([lon, lat]).addTo(on.map);
    marker.current = made;
    return () => { made.remove(); };
  }, [on, holder]); // moving it is the effect below
  useEffect(() => { marker.current?.setLngLat([lon, lat]); }, [lon, lat]);
  useEffect(() => { holder.style.zIndex = String(level); }, [holder, level]);
  return createPortal(children, holder);
}
