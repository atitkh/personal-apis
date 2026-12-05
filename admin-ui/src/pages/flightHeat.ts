// Density heat layer for the flight map: airport glows and arc corridors add up on a grid, then a colour ramp.
export interface HeatSpot { x: number; y: number; weight: number }
export interface HeatLine { points: [number, number][]; weight: number }

// Gaussian kernel as [dx, dy, value] triples.
function kernel(sigma: number): [number, number, number][] {
  const r = Math.ceil(sigma * 2.5), out: [number, number, number][] = [];
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) out.push([dx, dy, Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma))]);
  return out;
}

export function heatDensity(w: number, h: number, spots: HeatSpot[], lines: HeatLine[]): Float32Array {
  const sum = new Float32Array(w * h), one = new Float32Array(w * h);
  const stamp = (k: [number, number, number][], x: number, y: number, put: (i: number, v: number) => void) => {
    const cx = Math.round(x), cy = Math.round(y);
    for (const [dx, dy, v] of k) {
      const px = cx + dx, py = cy + dy;
      if (px >= 0 && px < w && py >= 0 && py < h) put(py * w + px, v);
    }
  };
  const spotKernel = kernel(7), lineKernel = kernel(4);
  for (const s of spots) stamp(spotKernel, s.x, s.y, (i, v) => { sum[i] += v * s.weight; });
  for (const l of lines) {
    // A route takes the maximum of its own stamps (so sampling density does not matter); routes then add up.
    const touched: number[] = [];
    for (let j = 1; j < l.points.length; j++) {
      const [ax, ay] = l.points[j - 1], [bx, by] = l.points[j];
      if (Math.abs(bx - ax) > w / 2) continue; // date line
      const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 2));
      for (let s = 0; s <= steps; s++) stamp(lineKernel, ax + ((bx - ax) * s) / steps, ay + ((by - ay) * s) / steps, (i, v) => {
        if (one[i] === 0) touched.push(i);
        if (v > one[i]) one[i] = v;
      });
    }
    for (const i of touched) { sum[i] += one[i] * l.weight * 0.6; one[i] = 0; }
  }
  return sum;
}

type Stop = [number, number, number, number, number]; // position, r, g, b, alpha
export const heatStops = (dark: boolean): Stop[] => dark
  ? [[0, 30, 60, 200, 0], [0.18, 40, 100, 255, 0.55], [0.4, 0, 200, 220, 0.72], [0.6, 255, 225, 40, 0.85], [0.8, 255, 60, 30, 0.93], [1, 255, 255, 255, 1]]
  : [[0, 60, 110, 230, 0], [0.18, 50, 100, 230, 0.5], [0.4, 0, 165, 200, 0.68], [0.6, 250, 200, 0, 0.85], [0.8, 225, 35, 25, 0.93], [1, 255, 245, 225, 1]];

export const heatGradient = (dark: boolean) =>
  `linear-gradient(to right, ${heatStops(dark).map(([p, r, g, b, a]) => `rgba(${r},${g},${b},${a}) ${p * 100}%`).join(', ')})`;

// PNG data URL of the coloured density. The peak is at least 4, so a lone flight stays a modest glow.
export function heatImage(w: number, h: number, density: Float32Array, dark: boolean): string {
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  const stops = heatStops(dark), lut = new Uint8ClampedArray(256 * 4);
  for (let n = 0; n < 256; n++) {
    const t = n / 255, hi = Math.max(1, stops.findIndex((s) => s[0] >= t));
    const p = stops[hi - 1], q = stops[hi], f = (t - p[0]) / (q[0] - p[0]);
    for (let c = 0; c < 4; c++) lut[n * 4 + c] = (p[c + 1] + (q[c + 1] - p[c + 1]) * f) * (c === 3 ? 255 : 1);
  }
  let peak = 4;
  for (const v of density) if (v > peak) peak = v;
  const img = ctx.createImageData(w, h);
  for (let i = 0; i < density.length; i++) {
    const n = Math.round(Math.sqrt(density[i] / peak) * 255) * 4;
    img.data.set(lut.subarray(n, n + 4), i * 4);
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL();
}
