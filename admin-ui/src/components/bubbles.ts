// Bubbles on a map: their size by time spent, and where the name of each goes so that nothing covers it. In pixels.
export interface Box { w: number; h: number }
/** `inside` and `beside` are the sizes of its label in either place. */
export interface Bubble { x: number; y: number; r: number; inside: Box; beside: Box }
/** The middle of the label, from the middle of the bubble. */
export interface LabelAt { dx: number; dy: number; inside: boolean }

const SMALLEST = 17; // the part to tap is larger, see .wa-bubble
const GAP = 5;
const FURTHER = 26;

/** The area goes with the time; the most time gets the radius `largest`. */
export const radiusOf = (ms: number, most: number, largest: number) => Math.max(SMALLEST, largest * Math.sqrt(ms / Math.max(1, most)));

interface Rect { left: number; right: number; top: number; bottom: number }
const rectOf = (b: Bubble, dx: number, dy: number, { w, h }: Box): Rect => ({ left: b.x + dx - w / 2, right: b.x + dx + w / 2, top: b.y + dy - h / 2, bottom: b.y + dy + h / 2 });
const shared = (a: Rect, b: Rect) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
// How deep a circle reaches into a rectangle
const reach = (b: Bubble, r: Rect) => Math.max(0, b.r - Math.hypot(b.x - Math.min(r.right, Math.max(r.left, b.x)), b.y - Math.min(r.bottom, Math.max(r.top, b.y))));

function* triesFor(b: Bubble): Generator<LabelAt> {
  const { inside, beside: { w, h } } = b;
  if (Math.hypot(inside.w, inside.h) / 2 <= b.r - 2) yield { dx: 0, dy: 0, inside: true };
  for (let step = 0; step < 5; step += 1) {
    const [x, y] = [b.r + GAP + w / 2 + step * FURTHER, b.r + GAP + h / 2 + step * FURTHER];
    for (const [dx, dy] of [[x, 0], [-x, 0], [0, y], [0, -y], [x, y], [-x, y], [x, -y], [-x, -y]]) yield { dx, dy, inside: false };
  }
}

/** The largest choose first: inside, then beside, then further away. When everything is taken, where the least is covered. */
export function placeLabels(bubbles: Bubble[]): LabelAt[] {
  const labels: LabelAt[] = [];
  const taken: Rect[] = [];
  for (const i of bubbles.map((_, n) => n).sort((a, b) => bubbles[b].r - bubbles[a].r)) {
    const b = bubbles[i];
    let best: { at: LabelAt; rect: Rect; cost: number } | undefined;
    for (const at of triesFor(b)) {
      const rect = rectOf(b, at.dx, at.dy, at.inside ? b.inside : b.beside);
      const cost = taken.reduce((n, t) => n + shared(rect, t), 0) * 10 + bubbles.reduce((n, o) => (o === b ? n : n + reach(o, rect)), 0);
      if (!best || cost < best.cost) best = { at, rect, cost };
      if (!cost) break;
    }
    labels[i] = best!.at;
    taken.push(best!.rect);
  }
  return labels;
}
