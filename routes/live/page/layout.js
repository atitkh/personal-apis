// Where the lines of the transit view lie (transit.js). Pure: lines [{ id, name, stations: [{ id, name, last }] }], their order kept, and the size
// -> { paths, stations, hub, parts }. With `keep`, the parts of the layout before, a line stays in its part of the screen. Rows left and right of a hub in the middle; a long line
// folds outward into further rows. Nothing can cross: lines nearer to the middle take the outer track of the trunk.
(function (root) {
  // the newest of them, in their order
  const fresh = (list, n) => { const keep = new Set([...list].sort((a, b) => b.last - a.last).slice(0, n)); return list.filter((x) => keep.has(x)); };
  const TRACK = 18, BEND = 22;
  function layout(lines, W, H, o = {}) {
    const { pad = 34, gapMin = 100, rowMin = 84, rowMax = 128, keep = new Map() } = o;
    const cx = W / 2, half = W / 2 - pad;
    const per = Math.max(1, Math.floor((half - 70) / gapMin));
    const side = Math.max(1, Math.floor((H / 2 - 50) / rowMin)); // rows above and below the middle one
    // Above and below on both sides: a line gets one of these, and the middle row as well when it is long; a fifth and sixth get a middle row
    const parts = []; for (const s of [1, -1]) for (const v of [-1, 1]) parts.push({ s, v, free: true });
    const mid = { 1: true, '-1': true };
    const out = { paths: [], stations: [], hub: { x: cx, y: 0 }, dropped: 0, parts: new Map() };
    const jobs = [];
    let spare = Math.max(0, lines.length - parts.length); // middle rows that a long line may not take
    const rank = ({ k }) => (!k ? 2 : k.mid ? 0 : 1);
    [...lines].map((l, i) => ({ l, i, k: keep.get(l.id) })).sort((a, b) => rank(a) - rank(b) || b.l.stations.length - a.l.stations.length || a.i - b.i).forEach(({ l, k }) => {
      const n = l.stations.length, rows = Math.ceil(n / per), stays = k && k.part < 0 && rows === 1 && mid[k.s];
      const part = stays ? null : k && k.part >= 0 && parts[k.part].free ? parts[k.part] : parts.find((p) => p.free);
      if (!part) {
        const s = stays ? k.s : mid[1] ? 1 : mid[-1] ? -1 : 0;
        if (!s) { out.dropped += n; return; }
        mid[s] = false; spare = Math.max(0, spare - 1); jobs.push({ l, s, v: 1, rows: [0] }); out.dropped += Math.max(0, n - per);
        out.parts.set(l.id, { part: -1, s, mid: true });
        return;
      }
      part.free = false;
      const list = [];
      if (rows > side && mid[part.s] && mid[1] + mid[-1] > spare) { mid[part.s] = false; list.push(0); }
      for (let r = 1; list.length < rows && r <= side; r++) list.push(r);
      out.dropped += Math.max(0, n - list.length * per);
      jobs.push({ l, s: part.s, v: part.v, rows: list });
      out.parts.set(l.id, { part: parts.indexOf(part), s: part.s, mid: list[0] === 0 });
    });
    const reach = (v) => Math.max(0, ...jobs.filter((j) => j.v === v).map((j) => j.rows[j.rows.length - 1]));
    const [up, down] = [reach(-1), reach(1)], rowH = Math.max(20, Math.min(rowMax, (H - 100) / Math.max(1, up + down))); // never negative, also when little is free
    const cy = (H - 100 - rowH * (up + down)) / 2 + 46 + rowH * up;
    out.hub.y = cy;
    for (const j of jobs) {
      const { l, s, v, rows } = j, use = fresh(l.stations, rows.length * per), X = (d) => cx + s * d, Y = (k) => cy + v * k * rowH;
      const first = rows[0], pts = [], places = [], each = Math.ceil(use.length / rows.length), start = 40 + TRACK;
      const gap = Math.max(20, Math.min(170, (half - start - 34 - (rows.length > 1 ? BEND : 0)) / each)), far = start + gap * each + (rows.length > 1 ? 8 : 0);
      if (first === 0) pts.push([cx, cy]); else pts.push([X(TRACK / 2), cy], [X(TRACK / 2), Y(first) - v * BEND], [X(TRACK / 2 + BEND), Y(first)]);
      let left = use.length, at = 0;
      rows.forEach((k, r) => {
        const y = Y(k), n = Math.min(each, left), outward = r % 2 === 0; left -= n;
        for (let i = 0; i < n; i++) { const d = start + gap * (outward ? i + 0.62 : each - i - 0.38); places.push([X(d), y]); }
        const last = places[places.length - 1];
        if (r === rows.length - 1 || !left) { pts.push(last); return; }
        const edge = outward ? far + 22 : start - 14, back = outward ? edge - BEND : edge + BEND;
        const y2 = Y(rows[r + 1]);
        pts.push([X(back), y], [X(edge), y + v * BEND], [X(edge), y2 - v * BEND], [X(back), y2]);
      });
      use.forEach((x, i) => out.stations.push({ ...x, line: l.id, x: places[i][0], y: places[i][1], w: gap - 8 }));
      out.paths.push({ id: l.id, name: l.name, points: pts, chip: [X(first === 0 ? start - 6 : TRACK / 2 + BEND + 4), Y(first), s] });
    }
    return out;
  }
  if (typeof module !== 'undefined') module.exports = { layout }; else root.transitLayout = layout;
})(this);
