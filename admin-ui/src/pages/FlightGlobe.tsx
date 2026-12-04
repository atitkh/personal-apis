import { Button, Group, Text, useComputedColorScheme } from '@mantine/core';
import { geoDistance, geoGraticule10, geoInterpolate, geoOrthographic, geoPath } from 'd3-geo';
import { feature } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import { useEffect, useMemo, useRef, useState } from 'react';
import world from 'world-atlas/countries-110m.json';
import type { MapData } from './FlightMap';

const land = feature(world as unknown as Topology, (world as unknown as Topology).objects.land as GeometryCollection);
const grid = geoGraticule10();
const SIZE = 500, RADIUS = 205, SPIN = 0.006, ZOOM_MIN = 0.8, ZOOM_MAX = 2.5, ZOOM_STEP = 1.2, FRICTION = 0.92;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
// Kept for the page's life, so the year switcher redraws without losing the view.
const memo: { rot: [number, number] | null; zoom: number; spin: boolean } = { rot: null, zoom: 1, spin: true };

export default function FlightGlobe({ data, airport }: { data: MapData; airport?: string }) {
  const dark = useComputedColorScheme('light') === 'dark';
  const canvas = useRef<HTMLCanvasElement>(null);
  const reduced = useMemo(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches, []);
  const [spin, setSpin] = useState(memo.spin && !reduced);
  const [tip, setTip] = useState<{ x: number; y: number; text: string } | null>(null);
  const model = useMemo(() => { // same airport filter as the flat map
    const by = new Map(data.airports.map((a) => [a.iata, a]));
    const routes = data.routes.filter((r) => by.has(r.a) && by.has(r.b) && (!airport || r.a === airport || r.b === airport));
    const codes = new Set(routes.flatMap((r) => [r.a, r.b]));
    const airports = data.airports.filter((a) => codes.has(a.iata)).sort((p, q) => q.visits - p.visits);
    return { by, routes, airports, max: Math.max(1, ...routes.map((r) => r.flights)) };
  }, [data, airport]);
  // Centre on the chosen airport, else the busiest one.
  const start = (): [number, number] => { const a = (airport && model.by.get(airport)) || model.airports[0]; return a ? [-a.lon, clamp(-a.lat, -60, 60)] : [0, -20]; };
  const view = useRef({ rot: memo.rot ?? start(), zoom: memo.zoom, vx: 0, vy: 0, dirty: true });
  const spinning = useRef(spin);
  spinning.current = spin;
  const pointers = useRef(new Map<number, [number, number]>());

  const touch = () => { view.current.dirty = true; setTip(null); };
  const stop = () => { memo.spin = false; setSpin(false); };
  const zoomBy = (f: number) => { view.current.zoom = clamp(view.current.zoom * f, ZOOM_MIN, ZOOM_MAX); stop(); touch(); };
  const turn = (dLon: number, dLat: number) => { const [l, p] = view.current.rot; view.current.rot = [l + dLon, clamp(p + dLat, -90, 90)]; touch(); };
  const reset = () => { Object.assign(view.current, { rot: start(), zoom: 1, vx: 0, vy: 0 }); touch(); };

  const hits = useRef<{ x: number; y: number; text: string }[]>([]);
  useEffect(() => { view.current.dirty = true; }, [model, dark]);
  useEffect(() => {
    const el = canvas.current!, ctx = el.getContext('2d')!;
    const ink = dark ? '#74c0fc' : '#1971c2', sea = dark ? '#141517' : '#f8f9fa', fill = dark ? '#373a40' : '#dee2e6',
      line = dark ? '#2c2e33' : '#dee2e6', text = dark ? '#c1c2c5' : '#343a40', halo = dark ? '#141517' : '#fff';
    const draw = () => {
      const v = view.current, px = Math.round(el.clientWidth * (window.devicePixelRatio || 1)) || SIZE;
      if (el.width !== px) { el.width = px; el.height = px; }
      ctx.setTransform(px / SIZE, 0, 0, px / SIZE, 0, 0);
      ctx.clearRect(0, 0, SIZE, SIZE);
      const projection = geoOrthographic().scale(RADIUS * v.zoom).translate([SIZE / 2, SIZE / 2]).rotate([v.rot[0], v.rot[1]]).clipAngle(90);
      const path = geoPath(projection, ctx);
      const paint = (shape: Parameters<typeof path>[0], style: { fill?: string; stroke?: string; width?: number; alpha?: number }) => {
        ctx.beginPath(); path(shape); ctx.globalAlpha = style.alpha ?? 1;
        if (style.fill) { ctx.fillStyle = style.fill; ctx.fill(); }
        if (style.stroke) { ctx.strokeStyle = style.stroke; ctx.lineWidth = style.width ?? 0.5; ctx.stroke(); }
        ctx.globalAlpha = 1;
      };
      paint({ type: 'Sphere' }, { fill: sea, stroke: dark ? '#5c5f66' : '#adb5bd', width: 1 });
      paint(grid, { stroke: line });
      paint(land, { fill, stroke: dark ? '#5c5f66' : '#adb5bd' });
      ctx.lineCap = 'round';
      hits.current = [];
      const centre: [number, number] = [-v.rot[0], -v.rot[1]];
      const seen = (p: [number, number]) => geoDistance(p, centre) < Math.PI / 2;
      model.routes.forEach((r) => {
        const a = model.by.get(r.a)!, b = model.by.get(r.b)!, t = r.flights / model.max;
        paint({ type: 'LineString', coordinates: [[a.lon, a.lat], [b.lon, b.lat]] }, { stroke: ink, width: 0.8 + t * 2.4, alpha: 0.4 + t * 0.5 });
        const it = geoInterpolate([a.lon, a.lat], [b.lon, b.lat]);
        for (let i = 1; i < 20; i++) {
          const p = it(i / 20);
          if (!seen(p)) continue;
          const [x, y] = projection(p)!;
          hits.current.push({ x, y, text: `${r.a} – ${r.b}: ${r.flights} flight${r.flights === 1 ? '' : 's'}` });
        }
      });
      const placed: [number, number][] = [];
      ctx.font = '11px Inter, sans-serif';
      model.airports.forEach((a) => {
        if (!seen([a.lon, a.lat])) return;
        const [x, y] = projection([a.lon, a.lat])!;
        ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2);
        ctx.fillStyle = ink; ctx.strokeStyle = halo; ctx.lineWidth = 1; ctx.fill(); ctx.stroke();
        hits.current.unshift({ x, y, text: `${a.iata}${a.city ? `, ${a.city}` : ''}: ${a.visits} visit${a.visits === 1 ? '' : 's'}` });
        if (placed.every(([qx, qy]) => Math.hypot(qx - x, qy - y) > 28)) {
          placed.push([x, y]);
          ctx.lineWidth = 3; ctx.strokeText(a.iata, x + 6, y - 5);
          ctx.fillStyle = text; ctx.fillText(a.iata, x + 6, y - 5);
        }
      });
    };
    let frame = 0, last = performance.now();
    const tick = (now: number) => {
      const v = view.current, dt = Math.min(50, now - last);
      last = now;
      if (!pointers.current.size) {
        if (spinning.current) { v.rot = [v.rot[0] + SPIN * dt, v.rot[1]]; v.dirty = true; }
        else if (Math.abs(v.vx) + Math.abs(v.vy) > 0.05) { v.rot = [v.rot[0] + v.vx, clamp(v.rot[1] + v.vy, -90, 90)]; v.vx *= FRICTION; v.vy *= FRICTION; v.dirty = true; }
      }
      if (v.dirty || el.width !== Math.round(el.clientWidth * (window.devicePixelRatio || 1))) { v.dirty = false; draw(); }
      memo.rot = v.rot; memo.zoom = v.zoom;
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    // Not a React handler: those are passive and cannot stop the page scrolling.
    const wheel = (e: WheelEvent) => { e.preventDefault(); zoomBy(Math.exp(-e.deltaY * 0.0015)); };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => { cancelAnimationFrame(frame); el.removeEventListener('wheel', wheel); };
  }, [model, dark]);

  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, [e.clientX, e.clientY]);
    view.current.vx = view.current.vy = 0;
    stop();
  };
  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const box = e.currentTarget.getBoundingClientRect(), prev = pointers.current.get(e.pointerId);
    if (!prev) {
      const x = (e.clientX - box.left) * SIZE / box.width, y = (e.clientY - box.top) * SIZE / box.height;
      const hit = hits.current.find((h) => Math.hypot(h.x - x, h.y - y) < 9);
      setTip(hit ? { x: e.clientX - box.left, y: e.clientY - box.top, text: hit.text } : null);
      return;
    }
    const other = [...pointers.current].find(([id]) => id !== e.pointerId)?.[1];
    pointers.current.set(e.pointerId, [e.clientX, e.clientY]);
    if (other) { // pinch
      const before = Math.hypot(prev[0] - other[0], prev[1] - other[1]);
      if (before) zoomBy(Math.hypot(e.clientX - other[0], e.clientY - other[1]) / before);
      return;
    }
    const k = (SIZE / box.width) * 180 / (Math.PI * RADIUS * view.current.zoom);
    const dx = (e.clientX - prev[0]) * k, dy = -(e.clientY - prev[1]) * k;
    if (!reduced) { view.current.vx = dx; view.current.vy = dy; }
    turn(dx, dy);
  };
  const up = (e: React.PointerEvent) => { pointers.current.delete(e.pointerId); };
  const key = (e: React.KeyboardEvent) => {
    const steps: Record<string, [number, number]> = { ArrowLeft: [-10, 0], ArrowRight: [10, 0], ArrowUp: [0, -10], ArrowDown: [0, 10] };
    if (steps[e.key]) { stop(); turn(...steps[e.key]); }
    else if (e.key === '+' || e.key === '=') zoomBy(ZOOM_STEP);
    else if (e.key === '-') zoomBy(1 / ZOOM_STEP);
    else if (e.key === 'Home') reset();
    else return;
    e.preventDefault();
  };

  return (
    <div>
      <div style={{ position: 'relative', maxWidth: SIZE, margin: '0 auto' }}>
        <canvas ref={canvas} tabIndex={0} role="img" aria-label={`Globe of ${model.routes.length} routes between ${model.airports.length} airports. Arrow keys turn it, plus and minus zoom.`}
          style={{ width: '100%', aspectRatio: '1', display: 'block', touchAction: 'none', cursor: 'grab' }}
          onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={() => setTip(null)} onDoubleClick={reset} onKeyDown={key} />
        {tip && <div style={{ position: 'absolute', left: tip.x + 10, top: tip.y + 10, pointerEvents: 'none', padding: '2px 8px', borderRadius: 4, fontSize: 12, background: dark ? '#373a40' : '#212529', color: '#fff' }}>{tip.text}</div>}
      </div>
      <Group justify="center" gap="xs" mt="xs">
        <Button size="compact-sm" variant="default" aria-label="Zoom out" onClick={() => zoomBy(1 / ZOOM_STEP)}>−</Button>
        <Button size="compact-sm" variant="default" aria-label="Zoom in" onClick={() => zoomBy(ZOOM_STEP)}>+</Button>
        <Button size="compact-sm" variant="default" onClick={reset}>Reset</Button>
        {!reduced && <Button size="compact-sm" variant={spin ? 'filled' : 'default'} aria-pressed={spin} onClick={() => { memo.spin = !spin; view.current.vx = view.current.vy = 0; setSpin(!spin); }}>Spin</Button>}
      </Group>
      <Text size="xs" c="dimmed" ta="center" mt={4}>Drag to turn, scroll or pinch to zoom, double-click to reset.</Text>
    </div>
  );
}
