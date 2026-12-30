// A pin with a circle around it on a WorldMap. Both can be dragged; a tap on the map moves the pin, and so do the arrow keys when it has the focus.
import { useEffect, useRef } from 'react';
import type * as MapLibre from 'maplibre-gl';
import type { ReadyMap } from './MapMarker';
import { addCircles, onEdge, type Circle } from './viewLayers';

export const SMALLEST_M = 25;
export const LARGEST_M = 2000;
export const sizeWithin = (metres: number) => Math.round(Math.min(LARGEST_M, Math.max(SMALLEST_M, metres)));

const COLOUR = '#7c86ff';
const STEP = 10;           // pixels for an arrow key, five times as far with Shift
const ROOM_FOR_HANDLE = 28; // pixels: in a smaller circle the handle would lie on the pin
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const PIN = `<svg width="46" height="58" viewBox="0 0 46 58" aria-hidden="true"><path d="M23 56C10 40 3 32 3 22a20 20 0 0 1 40 0c0 10-7 18-20 34z" fill="${COLOUR}" stroke="#fff" stroke-width="3"/><circle cx="23" cy="22" r="7" fill="#fff"/></svg>`;

export function PlacePin({ on, pin, others, onMove, onSize }: {
  on: ReadyMap; pin: Circle | null; /** Shown only. */ others: Circle[]; onMove: (lat: number, lon: number) => void; onSize: (metres: number) => void;
}) {
  const now = useRef({ pin, onMove, onSize });
  now.current = { pin, onMove, onSize };
  const circles = useRef<ReturnType<typeof addCircles>>();
  const parts = useRef<{ marker: MapLibre.Marker; handle: MapLibre.Marker; place: () => void }>();

  useEffect(() => {
    const { map } = on;
    const made = addCircles(map, COLOUR);
    circles.current = made;
    const tap = (e: MapLibre.MapMouseEvent) => {
      if (e.originalEvent.target instanceof Element && e.originalEvent.target.closest('.maplibregl-marker')) return;
      now.current.onMove(e.lngLat.lat, e.lngLat.lng);
    };
    map.on('click', tap);
    return () => { map.off('click', tap); made.remove(); circles.current = undefined; };
  }, [on]);

  const there = !!pin;
  useEffect(() => {
    const start = now.current.pin;
    if (!there || !start) return;
    const { map, library } = on;
    const element = document.createElement('button');
    element.type = 'button';
    element.className = 'pm-pin';
    element.innerHTML = PIN;
    element.setAttribute('aria-label', 'The pin. The arrow keys move it.');
    const grip = document.createElement('div');
    grip.className = 'pm-handle';
    grip.setAttribute('aria-hidden', 'true'); // the slider does the same
    const handle = new library.Marker({ element: grip, draggable: true }).setLngLat(onEdge(start)).addTo(map);
    const marker = new library.Marker({ element, anchor: 'bottom', draggable: true }).setLngLat([start.lon, start.lat]).addTo(map);
    let sizing = false;
    const place = () => {
      const at = now.current.pin;
      if (!at) return;
      const edge = onEdge(at);
      grip.style.visibility = sizing || map.project(edge).x - map.project([at.lon, at.lat]).x >= ROOM_FOR_HANDLE ? '' : 'hidden';
      if (!sizing) handle.setLngLat(edge);
    };
    marker.on('drag', () => { const { lat, lng } = marker.getLngLat(); now.current.onMove(lat, lng); });
    handle.on('dragstart', () => { sizing = true; });
    handle.on('drag', () => now.current.onSize(sizeWithin(marker.getLngLat().distanceTo(handle.getLngLat()))));
    handle.on('dragend', () => { sizing = false; place(); });
    element.addEventListener('keydown', (e) => {
      const way = ARROWS[e.key];
      if (!way) return;
      e.preventDefault();
      e.stopPropagation(); // or the map moves too
      const by = e.shiftKey ? STEP * 5 : STEP;
      const { x, y } = map.project(marker.getLngLat());
      const to = map.unproject([x + way[0] * by, y + way[1] * by]);
      now.current.onMove(to.lat, to.lng);
      if (!map.getBounds().contains(to)) map.panTo(to);
    });
    map.on('zoom', place);
    parts.current = { marker, handle, place };
    return () => { map.off('zoom', place); marker.remove(); handle.remove(); parts.current = undefined; };
  }, [on, there]);

  useEffect(() => {
    circles.current?.show([...others.map((c) => ({ ...c, faint: true })), ...(pin ? [pin] : [])]);
    if (pin) parts.current?.marker.setLngLat([pin.lon, pin.lat]);
    parts.current?.place();
  }, [on, pin, others]);
  return null;
}
