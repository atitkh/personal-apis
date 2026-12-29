// The faces of the agents: one place that draws a face in any state onto a canvas. It knows nothing about the page around it.
//   liveFaces.draw(ctx, { x, y, r, colour, state, t, ground, rim, look, helpers, shape })
//     x, y, r  the middle and the radius; what a face holds stays within SPACE radii around the middle
//     colour   of the face; ground is the colour behind it (dark when left out): lines around things and the eyes follow from both
//     t        seconds since the state began
//     age      seconds since it came this time, for what fades in; t when left out
//     rim      a ring of the ground around the face, in radii; look: [x, y], where the eyes go, in radii
//     shape    'square' for a helper: a rounded square, a little smaller than the circle, so that it looks as big; its rim as well
//     helpers  [{ state, bare }], for the state "helpers": who works for it, as squares (bare: only the face, without what it holds)
//   liveFaces.next(state, t)  seconds until the picture changes: 0 while it moves, Infinity when it stays as it is
//   liveFaces.still(state)    the t of the one picture that tells the state
(() => {
  'use strict';
  const SPACE = 2.2, INK = '#15130e', PAPER = '#f1f0ec', YELLOW = '#ffd84d', GREEN = '#8fdc8a', BLUE = '#7cc7ff';
  let g = null, seen = 1; // the canvas in hand, and how far its props have faded in
  const cl = (x) => Math.max(0, Math.min(1, x));
  const ease = (x) => { const u = cl(x); return u < 0.5 ? 4 * u ** 3 : 1 - (2 - 2 * u) ** 3 / 2; };
  const parts = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const mix = (a, b, t) => { const [p, q] = [parts(a), parts(b)]; return `#${p.map((v, i) => Math.round(v * (1 - t) + q[i] * t).toString(16).padStart(2, '0')).join('')}`; };
  const fade = (h, a) => h + Math.round(cl(a) * 255).toString(16).padStart(2, '0');
  const bright = (h) => { const [r, v, b] = parts(h); return (r * 0.3 + v * 0.59 + b * 0.11) / 255; };
  const blink = (t, o = 0) => { const u = (t + o) % 3.7; return u < 0.16 ? Math.abs(u - 0.08) / 0.08 : 1; };
  // Through a few places, each reached quickly and then held: how eyes move
  const hold = (t, list, d) => { const n = list.length, i = Math.floor(t / d) % n, u = ease((t % d) / 0.16), a = list[(i + n - 1) % n], b = list[i]; return a.map((v, k) => v + (b[k] - v) * u); };

  /* ---------- drawing, in radii of the face ---------- */
  const at = (x, y, k, f) => { g.save(); g.translate(x, y); g.scale(k, k); f(); g.restore(); };
  const circle = (x, y, r) => { g.beginPath(); g.arc(x, y, Math.max(0, r), 0, 7); };
  const dot = (x, y, r, c) => { circle(x, y, r); g.fillStyle = c; g.fill(); };
  const ring = (x, y, r, w, c) => { circle(x, y, r); g.lineWidth = w; g.strokeStyle = c; g.stroke(); };
  const box = (x, y, w, h, q, c) => { g.beginPath(); g.roundRect(x, y, w, h, q); g.fillStyle = c; g.fill(); };
  const line = (points, w, c) => { g.beginPath(); points.forEach((q, i) => (i ? g.lineTo(...q) : g.moveTo(...q))); g.lineWidth = w; g.strokeStyle = c; g.stroke(); };
  const alpha = (a) => { g.globalAlpha = cl(a) * seen; };
  const hand = (x, y, p) => { dot(x, y, 0.2, p.ground); dot(x, y, 0.15, p.face); };

  // What a face is made of on this ground. On a light one, white things get a dark line around them, and what stands free is dark.
  function paints(colour, ground) {
    const light = bright(ground) > 0.4, agent = light ? ground : colour;
    return { light, ground, face: colour, eye: bright(colour) < 0.25 ? '#ffffff' : INK, line: light ? INK : ground, free: light ? INK : PAPER,
      accent: bright(agent) > 0.6 ? mix(agent, INK, 0.35) : agent }; // on paper
  }

  /* ---------- the states ---------- */
  // Each gives, for a time, how the face looks. x, y: the eyes; w, h: their size (one number or one for each); mode: line or smile;
  // fx, fy: the whole face moves; sq: squashed; back and front: what is drawn behind and before it.
  const STATES = {
    awake: (t) => ({ h: 0.6 * (t % BLINK_S > BLINK_S - 0.16 ? Math.abs((t % BLINK_S) - BLINK_S + 0.08) / 0.08 : 1) }),
    reading: (t) => {
      const u = (t % 1.4) / 1.4, row = Math.floor((t % 4.2) / 1.4);
      return { x: u < 0.82 ? -0.16 + 0.32 * u / 0.82 : 0.16 - 0.32 * ease((u - 0.82) / 0.18), y: 0.02 + 0.05 * row, h: 0.46, fy: -0.12, front: (p) => {
        const leaf = cl(((t % 4.2) - 3.9) / 0.3);
        for (const s of [-1, 1]) {
          g.beginPath(); g.moveTo(0, 0.62); g.quadraticCurveTo(s * 0.4, 0.42, s * 0.86, 0.56); g.lineTo(s * 0.86, 1.18); g.quadraticCurveTo(s * 0.4, 1.04, 0, 1.24); g.closePath();
          g.fillStyle = PAPER; g.fill(); g.lineWidth = 0.07; g.strokeStyle = p.line; g.stroke();
        }
        for (const s of [-1, 1]) for (let k = 0; k < 3; k++) line([[s * 0.18, 0.75 + k * 0.13], [s * 0.7, 0.68 + k * 0.13]], 0.055, k === row && (s < 0) === (u < 0.5) ? p.accent : fade(INK, 0.25));
        if (leaf > 0 && leaf < 1) {
          const c = 0.86 * Math.cos(Math.PI * leaf), up = 0.35 * Math.sin(Math.PI * leaf);
          g.beginPath(); g.moveTo(0, 0.62); g.lineTo(c, 0.56 - up); g.lineTo(c, 1.18 - up); g.lineTo(0, 1.24); g.closePath(); g.fillStyle = '#dcd9d0'; g.fill();
        }
        hand(-0.88, 0.95, p); hand(0.88, 0.95, p);
      } };
    },
    searching: (t) => {
      const [mx, my] = hold(t, [[-0.34, -0.05], [0.36, 0.1], [0.1, -0.3], [-0.3, 0.28], [0.38, -0.2]], 0.75);
      return { x: mx * 0.5, y: my * 0.45, fx: mx * 0.14, front: (p) => {
        const lx = mx * 1.15, ly = my * 1.1 + 0.08, ex = (mx < 0 ? -0.27 : 0.27) + mx * 0.5;
        line([[lx + 0.36, ly + 0.36], [lx + 0.74, ly + 0.74]], 0.25, p.line); line([[lx + 0.36, ly + 0.36], [lx + 0.72, ly + 0.72]], 0.13, PAPER);
        if (p.light) ring(lx, ly, 0.46, 0.24, p.line);
        g.save(); circle(lx, ly, 0.46); g.clip(); g.fillStyle = mix(p.face, '#ffffff', 0.32); g.fill();
        box(lx + (ex - lx) * 0.5 - 0.2, ly - 0.36, 0.4, 0.76, 0.2, p.eye); g.restore();
        ring(lx, ly, 0.46, 0.12, PAPER); hand(lx + 0.74, ly + 0.74, p);
      } };
    },
    typing: (t) => {
      const k = Math.floor(t * 9) % 7, beat = Math.sin(t * 28);
      return { y: 0.14, x: 0.08 * Math.sin(t * 2.4), h: 0.38 * blink(t, 2), fy: -0.12 + 0.025 * beat, front: (p) => {
        box(-0.98, 0.7, 1.96, 0.62, 0.14, p.line); box(-0.92, 0.76, 1.84, 0.5, 0.11, PAPER);
        for (let a = 0; a < 2; a++) for (let b = 0; b < 7; b++) box(-0.8 + b * 0.235, 0.84 + a * 0.19, 0.17, 0.13, 0.03, (b === k && a === Math.floor(t * 9) % 2) || (b === (k + 3) % 7 && a === Math.floor(t * 4.5) % 2) ? p.accent : fade(INK, 0.22));
        hand(-0.42 + 0.06 * Math.sin(t * 5), 0.74 - 0.14 * Math.max(0, beat), p); hand(0.42 + 0.06 * Math.cos(t * 4), 0.74 - 0.14 * Math.max(0, -beat), p);
      } };
    },
    testing: (t) => ({ x: 0.04, y: 0.02, h: 0.5 * blink(t, 0.7), fx: -0.12, back: (p) => {
      ring(0, 0, 1.28, 0.1, fade(p.face, 0.2));
      g.beginPath(); g.arc(0, 0, 1.28, t * 3.2, t * 3.2 + 1.8); g.strokeStyle = p.face; g.stroke();
    }, front: (p) => at(0.98, 0.56, 0.86, () => {
      g.rotate(0.12 * Math.sin(t * 5));
      const glass = () => { g.beginPath(); g.moveTo(-0.15, -0.62); g.lineTo(-0.15, -0.2); g.lineTo(-0.5, 0.48); g.quadraticCurveTo(-0.52, 0.66, -0.34, 0.66); g.lineTo(0.34, 0.66); g.quadraticCurveTo(0.52, 0.66, 0.5, 0.48); g.lineTo(0.15, -0.2); g.lineTo(0.15, -0.62); g.closePath(); };
      if (p.light) line([[-0.24, -0.62], [0.24, -0.62]], 0.24, p.line);
      glass(); g.fillStyle = '#1a1a1d'; g.fill(); g.lineWidth = 0.24; g.strokeStyle = p.line; g.stroke();
      g.save(); glass(); g.clip(); g.fillStyle = BLUE; g.fillRect(-1, 0.12 + 0.03 * Math.sin(t * 4), 2, 1);
      for (let i = 0; i < 4; i++) { const v = (t * 0.9 + i * 0.27) % 1; dot(-0.2 + 0.14 * i, 0.6 - 0.5 * v, 0.055 * (1 - v * 0.4), '#ffffffcc'); }
      g.restore(); glass(); g.lineWidth = 0.1; g.strokeStyle = PAPER; g.stroke(); line([[-0.24, -0.62], [0.24, -0.62]], 0.12, PAPER);
      for (let i = 0; i < 2; i++) { const v = (t * 0.7 + i * 0.5) % 1; dot(0.08 * Math.sin(t * 3 + i * 3), -0.72 - 0.4 * v, 0.07, fade(p.light ? INK : BLUE, 1 - v)); }
    }) }),
    // A tower without an end: a brick lands on top, the tower sinks by one, and the lowest goes into the ground
    building: (t) => {
      const n = Math.floor(t / 1.2), u = (t / 1.2) % 1, H = 0.34, sink = H * ease((u - 0.45) / 0.45), nth = (list, m) => list[((m % list.length) + list.length) % list.length];
      return { x: 0.09, y: -0.12 + 0.2 * (ease(u / 0.35) - ease((u - 0.6) / 0.4)), h: 0.5 * blink(t), fx: -0.14, front: (p) => at(1, 0.06, 1.12, () => {
        g.save(); g.beginPath(); g.rect(-1, -2.4, 2, 3.46); g.clip();
        for (let m = n - 2; m <= n; m++) {
          const x = nth([-0.1, 0.1, -0.03, 0.13], m), y = 0.72 - H * (m - n + 2) + sink - (m === n ? 1.1 * (1 - ease(u / 0.35)) : 0);
          g.save(); if (m === n) alpha(u / 0.12);
          box(x - 0.3, y - 0.05, 0.6, 0.4, 0.08, p.line); box(x - 0.25, y, 0.5, 0.3, 0.06, nth([PAPER, '#ffc9b5', YELLOW], m)); g.restore();
        }
        g.restore(); line([[-0.5, 1.09], [0.5, 1.09]], 0.16, p.line); line([[-0.48, 1.09], [0.48, 1.09]], 0.08, PAPER);
      }) };
    },
    // A small terminal: a line is typed, then it scrolls up and the next one begins
    running: (t) => ({ x: 0.02, y: -0.06, h: 0.5 * blink(t, 1), fx: -0.1, front: (p) => at(0.62, 0.86, 0.98, () => {
      box(-0.68, -0.48, 1.36, 0.98, 0.2, p.line); box(-0.6, -0.4, 1.2, 0.82, 0.14, PAPER); box(-0.52, -0.32, 1.04, 0.66, 0.08, INK);
      const n = Math.floor(t / 1.7), u = (t / 1.7) % 1, up = 0.28 * ease((u - 0.76) / 0.24), long = (m) => [5, 3, 4, 2, 5, 4][((m % 6) + 6) % 6], typed = Math.min(long(n), Math.floor(u / 0.6 * long(n)));
      g.save(); g.beginPath(); g.rect(-0.52, -0.32, 1.04, 0.66); g.clip();
      for (let m = n - 2; m <= n + 1; m++) {
        const y = 0.15 + 0.28 * (m - n) - up, w = 0.108 * (m < n ? long(m) : m === n ? typed : 0);
        line([[-0.38, y - 0.08], [-0.29, y], [-0.38, y + 0.08]], 0.08, GREEN);
        if (w) box(-0.16, y - 0.045, w, 0.09, 0.03, PAPER);
        if (m === (up ? n + 1 : n) && (u < 0.6 || t % 0.5 < 0.3)) box(-0.13 + w, y - 0.1, 0.07, 0.2, 0.02, GREEN);
      }
      g.restore();
    }) }),
    looking: (t) => {
      const u = (t % 3) / 3, s = ease(cl(u * 6) - cl((u - 0.75) * 6));
      return { w: [0.27 + 0.13 * s, 0.26], h: [0.6 + 0.06 * s, 0.6 - 0.38 * s], x: 0.02, y: -0.04, fx: -0.14 + 0.05 * s, front: (p) => at(0.86, 0.76, 0.98, () => {
        g.rotate(0.07); box(-0.6, -0.52, 1.2, 1.02, 0.12, p.line); box(-0.52, -0.44, 1.04, 0.86, 0.08, PAPER);
        g.save(); g.beginPath(); g.roundRect(-0.43, -0.35, 0.86, 0.6, 0.04); g.clip(); g.fillStyle = '#8ec5ff'; g.fillRect(-1, -1, 2, 2); dot(0.22, -0.17, 0.1, YELLOW);
        g.beginPath(); g.moveTo(-0.5, 0.3); g.lineTo(-0.16, -0.1); g.lineTo(0.08, 0.14); g.lineTo(0.22, 0.02); g.lineTo(0.5, 0.3); g.closePath(); g.fillStyle = '#4f9d69'; g.fill();
        g.fillStyle = '#ffffff70'; g.fillRect(-0.6 + 1.5 * u, -1, 0.12, 2); g.restore(); hand(-0.55, 0.2, p);
      }) };
    },
    thinking: (t) => ({ x: hold(t, [[0.2], [0.2], [0.08]], 1.6)[0], y: -0.2, h: 0.42 * blink(t, 3), fx: -0.16, fy: 0.14 + 0.03 * Math.sin(t * 1.7), front: (p) => {
      const f = (k) => 0.04 * Math.sin(t * 2.2 + k), cx = 1.36, cy = -1.5 + f(2);
      const puffs = [[0.78, -0.72 + f(0), 0.1], [1, -0.98 + f(1), 0.15], ...[[-0.42, 0.04, 0.28], [-0.1, -0.16, 0.34], [0.3, -0.04, 0.3], [0.08, 0.14, 0.3], [-0.22, 0.14, 0.26]].map(([a, b, q]) => [cx + a, cy + b, q])];
      if (p.light) for (const [x, y, q] of puffs) dot(x, y, q + 0.08, p.line);
      for (const [x, y, q] of puffs) dot(x, y, q, PAPER);
      for (let i = 0; i < 3; i++) { const v = Math.max(0, Math.sin(t * 4 - i * 0.9)); dot(cx - 0.3 + i * 0.25, cy + 0.02 - 0.08 * v, 0.075, mix('#8b8880', p.accent, v)); }
    } }),
    // A belt moves on by one parcel, stands still for the stamp, and moves on: every parcel is another one
    saving: (t) => {
      const T = 1.5, n = Math.floor(t / T), u = (t / T) % 1, go = ease(u / 0.5), D = 0.95, X = 0.88, down = ease((u - 0.56) / 0.12) * (1 - ease((u - 0.76) / 0.16)), run = (n + go) * D;
      const nth = (list, m) => list[((m % list.length) + list.length) % list.length];
      return { x: 0.06 - 0.24 * Math.sin(Math.PI * cl(u / 0.5)), y: 0.1 + 0.04 * down, h: 0.48 * blink(t), fy: -0.26 + 0.03 * down, front: (p) => {
        box(-1.42, 0.92, 2.84, 0.36, 0.18, p.line); box(-1.35, 0.98, 2.7, 0.24, 0.12, PAPER);
        g.save(); g.beginPath(); g.roundRect(-1.35, 0.98, 2.7, 0.24, 0.12); g.clip(); for (let i = -1; i < 9; i++) { const x = -1.5 + i * 0.38 + (run % 0.38); line([[x, 1.24], [x + 0.1, 0.96]], 0.05, fade(INK, 0.35)); } g.restore();
        for (let k = -4; k < 2; k++) {
          const x = X + (k + go) * D, id = n - k, big = nth([0.52, 0.44, 0.56, 0.48], id), high = nth([0.42, 0.5, 0.36, 0.46], id), there = cl((1.42 - Math.abs(x)) / 0.3);
          if (!there) continue;
          const y = 0.96 - high, stamped = k >= 0 || (k === -1 && u > 0.68);
          g.save(); alpha(there);
          box(x - big / 2 - 0.05, y - 0.05, big + 0.1, high + 0.08, 0.08, p.line); box(x - big / 2, y, big, high, 0.05, nth(['#d9a066', '#e3b27c', '#cf9559'], id)); box(x - 0.06, y, 0.12, high * 0.42, 0.01, '#f4dcb0');
          if (stamped) { dot(x + big * 0.2, y + high * 0.68, 0.085, GREEN); }
          g.restore();
        }
        const top = 0.96 - nth([0.42, 0.5, 0.36, 0.46], n + 1), y = 0.12 + (top - 0.12) * down;
        box(X - 0.22, y - 0.17, 0.44, 0.19, 0.06, p.line); box(X - 0.12, y - 0.44, 0.24, 0.34, 0.09, p.line); box(X - 0.07, y - 0.4, 0.14, 0.3, 0.05, PAPER); box(X - 0.17, y - 0.13, 0.34, 0.12, 0.03, GREEN);
        hand(X, y - 0.42, p);
      } };
    },
    // A small ship on endless waves. Nothing in it begins or ends: only slow swings
    deploying: (t) => {
      const roll = 0.07 * Math.sin(t * 1.9), lift = 0.06 * Math.sin(t * 1.9 + 1.2), fx = -0.1 + roll * 0.9, fy = -0.24 + lift;
      return { x: 0.13 + 0.05 * Math.sin(t * 0.8), y: -0.04 + 0.03 * Math.sin(t * 1.1), h: 0.54 * blink(t), fx, fy, back: (p) => {
        g.save(); g.translate(-fx, -fy + lift); g.rotate(roll);
        for (let i = 0; i < 3; i++) { const v = (t * 0.32 + i / 3) % 1; dot(-1.14 - 0.55 * v, -0.5 - 0.75 * v + 0.05 * Math.sin(t * 2 + i), 0.1 + 0.13 * v, fade(p.free, 0.55 * Math.sin(Math.PI * v))); }
        box(-1.29, -0.42, 0.34, 1.2, 0.05, p.line); box(-1.23, -0.36, 0.22, 1.1, 0.03, PAPER); box(-1.23, -0.24, 0.22, 0.15, 0, '#e2574c');
        g.restore();
      }, front: (p) => {
        g.save(); g.translate(-fx, -fy + lift); g.rotate(roll);
        const hull = () => { g.beginPath(); g.moveTo(-1.42, 0.46); g.lineTo(1.62, 0.36); g.quadraticCurveTo(1.36, 1.02, 0.98, 1.3); g.lineTo(-1.06, 1.3); g.quadraticCurveTo(-1.36, 1, -1.42, 0.46); g.closePath(); };
        hull(); g.lineWidth = 0.14; g.strokeStyle = p.line; g.stroke(); g.fillStyle = PAPER; g.fill();
        g.save(); hull(); g.clip(); g.fillStyle = '#e2574c'; g.fillRect(-2, 0.86, 4, 1); g.restore();
        for (const x of [-0.62, 0, 0.62]) { dot(x, 0.66, 0.1, INK); dot(x, 0.66, 0.06, BLUE); }
        g.restore(); g.save(); g.translate(-fx, -fy);
        const wave = (y, a, k, speed, c) => { g.beginPath(); for (let i = 0; i <= 40; i++) { const x = -1.8 + i * 0.09, edge = Math.sqrt(Math.max(0, 1 - (x / 1.8) ** 2)); g.lineTo(x, y + 0.34 * (1 - edge) + a * edge * Math.sin(x * k + t * speed)); } g.quadraticCurveTo(1.2, 1.78, 0, 1.78); g.quadraticCurveTo(-1.2, 1.78, -1.8, y + 0.34); g.closePath(); g.lineWidth = 0.1; g.strokeStyle = p.line; g.stroke(); g.fillStyle = c; g.fill(); };
        wave(1.02, 0.08, 4.2, 2.6, '#4f9fe0'); wave(1.2, 0.07, 4.8, 3.4, BLUE);
        g.restore();
      } };
    },
    changed: (t) => {
      const u = t % 2.4, j = u < 0.55 ? Math.sin(Math.PI * u / 0.55) : 0, q = u > 0.55 && u < 0.75 ? Math.sin(Math.PI * (u - 0.55) / 0.2) * 0.12 : 0;
      return { fy: -0.42 * j, sq: q - 0.06 * j, mode: u < 1.3 ? 'smile' : null, h: 0.6, back: (p) => {
        const v = (u - 0.12) / 0.75;
        if (v <= 0 || v >= 1) return;
        for (let i = 0; i < 8; i++) {
          const a = i * Math.PI / 4 + 0.2, d = 1.1 + 0.75 * ease(v);
          at(Math.cos(a) * d, 0.42 * j + Math.sin(a) * d, 0.17 * (1 - v), () => {
            g.rotate(a); g.beginPath();
            for (let k = 0; k < 8; k++) { const m = k % 2 ? 0.38 : 1.2, b = k * Math.PI / 4; g.lineTo(Math.cos(b) * m, Math.sin(b) * m); }
            g.closePath(); g.fillStyle = i % 2 ? (p.light ? '#ffffff' : YELLOW) : p.face; g.fill();
          });
        }
      } };
    },
    needs: (t) => {
      const u = t % 2.2, j = u < 0.7 ? Math.abs(Math.sin(Math.PI * u / 0.35)) * (1 - u / 0.7) : 0;
      return { fy: -0.18 * j, y: -0.06, w: 0.32, h: 0.72 * blink(t, 1.4), back: (p) => {
        const v = (t % 1.1) / 1.1;
        if (p.light) ring(0, 0, 1.17, 0.3, p.line);
        ring(0, 0, 1.17, 0.14, YELLOW); ring(0, 0, 1.25 + 0.35 * v, 0.08, fade(p.light ? INK : YELLOW, 0.6 * (1 - v)));
      }, front: (p) => {
        at(1.02, -0.98, 1 + 0.08 * Math.sin(t * 6), () => { dot(0, 0, 0.5, p.line); dot(0, 0, 0.42, YELLOW); box(-0.075, -0.26, 0.15, 0.32, 0.07, INK); dot(0, 0.18, 0.085, INK); });
        const a = -0.5 + 0.45 * Math.sin(t * 9);
        hand(-1.12 + 0.24 * Math.sin(a), -0.28 - 0.24 * Math.cos(a), p);
      } };
    },
    done: (t) => ({ mode: 'smile', y: 0.02, back: (p) => {
      const v = t / 1.9;
      if (v >= 1) return;
      for (let i = 0; i < 14; i++) {
        const a = -Math.PI / 2 + (i - 6.5) * 0.21, d = 1.9 * (1 - (1 - v) ** 2);
        at(Math.cos(a) * d, Math.sin(a) * d + 1.9 * v * v, 1, () => { g.rotate(t * 5 + i); alpha((1 - v) * 3); box(-0.08, -0.04, 0.16, 0.09, 0.02, (p.light ? [INK, '#ffffff'] : [YELLOW, GREEN, BLUE, p.face, PAPER])[i % (p.light ? 2 : 5)]); });
      }
    }, front: (p) => at(0.8, 0.74, ease(t / 0.4), () => { dot(0, 0, 0.5, p.line); dot(0, 0, 0.42, GREEN); line([[-0.18, 0.01], [-0.05, 0.15], [0.19, -0.13]], 0.11, INK); }) }),
    asleep: (t) => ({ mode: 'line', y: 0.18, dim: 0.58, fy: 0.12, front: (p) => {
      g.beginPath(); g.moveTo(-0.86, -0.44); g.quadraticCurveTo(-0.5, -1.35, 0.5, -1.36); g.quadraticCurveTo(1.12, -1.3, 1.22, -0.72); g.quadraticCurveTo(0.98, -0.98, 0.72, -0.92); g.lineTo(0.86, -0.44); g.quadraticCurveTo(0, -0.86, -0.86, -0.44); g.closePath();
      if (p.light) { g.lineWidth = 0.14; g.strokeStyle = p.line; g.stroke(); }
      g.fillStyle = '#6f7fb5'; g.fill(); line([[-0.84, -0.46], [-0.4, -0.66], [0, -0.71], [0.4, -0.66], [0.84, -0.46]], 0.2, '#d8dcec'); dot(1.22, -0.66, p.light ? 0.21 : 0.15, p.light ? p.line : '#d8dcec'); dot(1.22, -0.66, 0.15, '#d8dcec');
      for (let i = 0; i < 2; i++) { const v = (t * 0.36 + i * 0.5) % 1, z = 0.11 + 0.08 * v; at(-1.12 - 0.3 * v, -0.62 - 0.85 * v, z, () => line([[-1, -1], [1, -1], [-1, 1], [1, 1]], 0.5, fade(p.light ? INK : '#d9cfc9', Math.sin(Math.PI * v) * 0.85))); }
    } }),
    helpers: (t, helpers) => {
      // One stands on the right, two on both sides, a third below; more than three are not told apart at this size
      const spots = [[0.98, 0.86], [-0.98, 0.86], [0, 1.24]], list = helpers.slice(0, spots.length);
      return { x: list.length > 1 ? hold(t, [[-0.16], [0.16]], 1.4)[0] : 0.14, y: 0.12, h: 0.56 * blink(t), fy: -0.16,
        front: (p) => list.forEach((q, i) => at(...spots[i], 0.42, () => { body('square', 1.24, p.ground); face(q.state === 'helpers' || !STATES[q.state] ? 'awake' : q.state, t + i, { ...p, shape: 'square' }, { bare: q.bare }); })) };
    },
  };
  // One picture that tells each state, for a screen that asks for less motion and for the states that come to rest
  const STILL = { awake: 1, reading: 0.7, searching: 0.6, typing: 1, testing: 0.9, building: 2, running: 1.1, looking: 1.2, thinking: 1, saving: 1, deploying: 1, changed: 1, needs: 1.09, done: 2, asleep: 0.9, helpers: 0.8 };
  const BLINK_S = 6.3, HOP_S = 1.3, WAVE_S = 6.6, WAVE_AGAIN_S = 11, PARTY_S = 2;
  function next(state, t) {
    if (state === 'awake') return Math.max(0, BLINK_S - 0.2 - (t % BLINK_S));
    if (state === 'needs') return t < WAVE_S || t % WAVE_AGAIN_S < 2.2 ? 0 : WAVE_AGAIN_S - (t % WAVE_AGAIN_S); // it may wait for hours
    if (state === 'asleep' || (state === 'changed' && t >= HOP_S) || (state === 'done' && t >= PARTY_S)) return Infinity;
    return 0;
  }

  const body = (shape, k, c) => (shape === 'square' ? box(-0.94 * k, -0.94 * k, 1.88 * k, 1.88 * k, 0.5 * k, c) : dot(0, 0, k, c));
  function face(state, t, p, { rim = 0, look = [0, 0], helpers = [], bare = false, age = t } = {}) {
    const e = STATES[state](t, helpers), into = ease(age / 0.25), two = (v, d) => (Array.isArray(v) ? v : [v ?? d, v ?? d]);
    const own = e.dim && !p.light ? { ...p, face: mix(p.face, '#141416', e.dim) } : p, before = seen;
    const [w, h] = [two(e.w, 0.27), two(e.h, 0.6)];
    seen = before * into;
    g.save(); g.translate((bare ? 0 : e.fx || 0) * into, (e.fy || 0) * (state === 'changed' ? 1 : into));
    if (rim) body(p.shape, 1 + rim, p.ground);
    if (e.back && !bare) { g.save(); alpha(1); e.back(own); g.restore(); }
    g.save(); g.scale(1 + (e.sq || 0), 1 - (e.sq || 0)); body(p.shape, 1, own.face);
    g.fillStyle = g.strokeStyle = own.eye;
    [-1, 1].forEach((s, i) => {
      const x = s * 0.27 + (e.x || 0) + look[0], y = (e.y || 0) + look[1], tall = Math.max(h[i], 0.07);
      g.beginPath();
      if (e.mode === 'smile') { g.arc(x, y + 0.1, 0.19, Math.PI * 1.12, Math.PI * 1.88); g.lineWidth = 0.13; g.stroke(); return; }
      if (e.mode === 'line') g.roundRect(x - 0.2, y - 0.055, 0.4, 0.11, 0.055); else g.roundRect(x - w[i] / 2, y - tall / 2, w[i], tall, Math.min(w[i], tall) / 2);
      g.fill();
    });
    g.restore();
    if (e.front && !bare) { g.save(); alpha(1); e.front(own); g.restore(); }
    g.restore();
    seen = before;
  }
  function draw(ctx, { x, y, r, colour, state, t = 0, ground = '#1a1a1d', rim, look, helpers, shape, age = t }) {
    g = ctx; seen = 1;
    const known = STATES[state] ? state : 'awake';
    g.save(); g.translate(x, y); g.scale(r, r); g.lineCap = g.lineJoin = 'round';
    const rests = next(known, t) > 0;
    face(known, rests ? STILL[known] : t, { ...paints(colour, ground), shape }, { rim, look, helpers, age: rests ? 1 : age });
    g.restore(); g = null;
  }

  window.liveFaces = { draw, next, still: (state) => STILL[state] ?? 1, states: Object.keys(STATES), SPACE };
})();
