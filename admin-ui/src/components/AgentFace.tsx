// The face of an agent, drawn by the same script as on the live screens (routes/live/page/faces.js). It is asked for from the hub when the first
// face is shown, so there is one copy. Until it is there, or when it cannot be loaded, a plain circle stands in.
import { useComputedColorScheme } from '@mantine/core';
import { useReducedMotion } from '@mantine/hooks';
import { useEffect, useRef, useState } from 'react';

interface Look { x: number; y: number; r: number; colour: string; state: string; t?: number; ground?: string; helpers?: { state: string; bare?: boolean }[]; age?: number }
interface Faces { draw: (ctx: CanvasRenderingContext2D, look: Look) => void; next: (state: string, t: number) => number; still: (state: string) => number; SPACE: number }
declare global { interface Window { liveFaces?: Faces } }

// The colours of the agents on the live screens (.c0 to .c5 in live.css)
const COLOURS = ['#ff6f43', '#b9a8ff', '#7fdcc0', '#86c5ff', '#ff9fc6', '#cbe36b'];
export const agentColour = (index: number) => COLOURS[index] ?? '#e9e6dc';

let asked: Promise<Faces> | null = null;
function faces() {
  asked ??= new Promise<Faces>((resolve, reject) => {
    if (window.liveFaces) { resolve(window.liveFaces); return; }
    const script = document.createElement('script');
    script.src = '/live/faces.js';
    script.onload = () => (window.liveFaces ? resolve(window.liveFaces) : reject(new Error('no faces')));
    script.onerror = () => { asked = null; script.remove(); reject(new Error('no faces')); };
    document.head.append(script);
  });
  return asked;
}

export function AgentFace({ colour, state, helpers = 0, size = 64 }: { colour: number; state: string; helpers?: number; size?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [lib, setLib] = useState<Faces | null>(window.liveFaces ?? null);
  const calm = useReducedMotion();
  const ground = useComputedColorScheme('light') === 'dark' ? '#131826' : '#ffffff';
  const hex = agentColour(colour);
  useEffect(() => {
    let on = true;
    if (!lib) faces().then((f) => { if (on) setLib(() => f); }, () => {});
    return () => { on = false; };
  }, [lib]);
  useEffect(() => {
    const c = canvas.current;
    const ctx = c?.getContext('2d');
    if (!lib || !c || !ctx) return undefined;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const began = performance.now();
    const small = Array.from({ length: Math.min(3, helpers) }, () => ({ state: 'running', bare: true }));
    let frame = 0, timer = 0, last = 0;
    c.width = c.height = Math.round(size * dpr);
    const paint = (t: number) => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size, size);
      lib.draw(ctx, { x: size / 2, y: size / 2, r: size / 2 / 1.5, colour: hex, state, t, age: calm ? 1 : t, ground, helpers: small });
    };
    if (calm) { paint(lib.still(state)); return undefined; }
    const step = (at: number) => {
      if (at - last >= 32) {
        last = at;
        const t = Math.max(0, at - began) / 1000;
        paint(t);
        const rest = lib.next(state, t);
        if (rest === Infinity) return;
        if (rest > 0) { timer = window.setTimeout(() => { frame = requestAnimationFrame(step); }, rest * 1000); return; }
      }
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, [lib, state, helpers, size, calm, ground, hex]);
  return (
    <span className="ab-face" aria-hidden="true" style={{ width: size, height: size }}>
      {!lib && <span style={{ width: size / 1.5, height: size / 1.5, background: hex }} />}
      <canvas ref={canvas} style={{ width: size, height: size, display: lib ? 'block' : 'none' }} />
    </span>
  );
}
