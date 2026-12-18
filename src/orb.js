// The Orb: Soleth in the Light and Dark looks (Forest keeps the mushroom). A glass sphere with a core of light and three rings.
// The orb drawing (approved as a separate prototype first).

/* ======================= The orb (this drawing code moves into Soleth as is) ======================= */
export const PALETTES = {
  dark:  { line: [232, 206, 160], hi: [255, 248, 232], core: [255, 247, 230], warm: [255, 210, 140], glass: [255, 236, 210], ground: [255, 222, 175], add: true,  boost: 1 },
  light: { line: [112, 80, 40],   hi: [255, 255, 255], core: [255, 250, 238], warm: [228, 152, 60],  glass: [120, 86, 48],  ground: [45, 30, 15],   add: false, boost: 1.45 },
};
const GREY = [170, 166, 160];
const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${Math.max(0, Math.min(1, a))})`;
const mix = (a, b, k) => [0, 1, 2].map((i) => Math.round(a[i] + (b[i] - a[i]) * k));
const TAU = Math.PI * 2;

// Each state is a set of numbers; the orb glides between them.
export const BASE = {
  tilt: 0.28, rot: -0.2, spread: 0.3, spin: 0.12, ringScale: 1, ringAlpha: 1, glass: 1,
  core: 1, bright: 0.78, halo: 1, sx: 1, sy: 1, lobe: 0, breathAmp: 0.05, breathSpeed: 1,
  dust: 0.35, swirl: 0, orbit: 0, pulses: 0, voice: 0, syllable: 0, work: 0, open: 0,
  dim: 0, warmth: 0, desat: 0, look: 0, scan: 0, focusMarks: 0, bob: 1, flat: 0,
};
export const STATES = {
  idle:      { label: "Idle", note: "A slow, calm breath" },
  listening: { label: "Listening", note: "Rings line up to face you; the core moves with your voice", tilt: 0.95, rot: -0.5, spread: 0.08, voice: 1, breathAmp: 0, sy: 1.1, dust: 0.15, bright: 0.86 },
  thinking:  { label: "Thinking", note: "The rings turn like a gyroscope; dust gathers around the core", tilt: 0.75, spread: 1.25, spin: 0.85, core: 0.74, lobe: 0.22, swirl: 1, dust: 0.9, orbit: 0.7, breathAmp: 0.02, bright: 0.82 },
  speaking:  { label: "Speaking", note: "The core is bright and pulses with the words", core: 1.25, bright: 1, halo: 1.45, syllable: 1, pulses: 0.6, tilt: 0.5, spread: 0.35, breathAmp: 0.02 },
  sleeping:  { label: "Sleeping", note: "Almost still: the rings lie flat and the light is low", flat: 1, dim: 0.72, bright: 0.18, core: 0.5, halo: 0.35, breathAmp: 0.035, breathSpeed: 0.3, spin: 0.008, dust: 0, glass: 0.7, bob: 0.15, ringAlpha: 0.7 },
  observing: { label: "Observing", note: "Watching your screen: the core turns into a lens and follows", look: 1, sx: 1.28, sy: 0.82, scan: 1, tilt: 0.4, spread: 0.2, dust: 0.2, bright: 0.85, halo: 0.85 },
  focus:     { label: "Focus", note: "Working with you: rings close in, everything goes still and sharp", ringScale: 0.84, spread: 0, tilt: 0, spin: 0.02, core: 0.68, bright: 0.95, halo: 0.6, breathAmp: 0.012, dust: 0.08, focusMarks: 1, bob: 0.2 },
  attention: { label: "Attention", note: "A reminder or a finished project: one clear pulse", flash: true },
  working:   { label: "Working", note: "Projects running: one small light goes round", work: 1, spin: 0.2 },
  receiving: { label: "File over it", note: "The rings open up to take it", open: 1, bright: 0.92, halo: 1.25, tilt: 0.15, spread: 0.1 },
  limit:     { label: "Limit or error", note: "Greyer and slower, nothing alarming", dim: 0.35, desat: 0.85, spin: 0.03, bright: 0.45, dust: 0.05, breathSpeed: 0.5 },
  happy:     { label: "Happy", note: "Warmer light, a slightly livelier breath", warmth: 1, bright: 0.9, halo: 1.2, breathSpeed: 1.3 },
  low:       { label: "Low", note: "Sad or bored: dimmer and slower", dim: 0.3, desat: 0.35, spin: 0.05, bright: 0.55, breathSpeed: 0.55, bob: 0.5 },
};
export const GROUPS = { main: ["idle", "listening", "thinking", "speaking", "sleeping"], work: ["observing", "focus"], moments: ["attention", "working", "receiving", "limit"], moods: ["happy", "low"] };
export const NEW = new Set(["observing", "focus"]);

// the three rings: a wide glass band, a fine gold line with a travelling glint, and a dotted scale
const RINGS = [
  { k: 0.93, kind: "band",  speed: 0.05, tiltOff: 0,     rotOff: 0 },
  { k: 0.75, kind: "metal", speed: 0.15, tiltOff: 0.18,  rotOff: 0.6 },
  { k: 0.57, kind: "dash",  speed: 0.4,  tiltOff: -0.14, rotOff: -0.5 },
];
const rnd = (() => { let s = 11; return () => ((s = (s * 16807) % 2147483647) / 2147483647); })();
const DUST = Array.from({ length: 18 }, () => ({ a: rnd() * TAU, r: 0.3 + rnd() * 0.55, h: rnd() * 2 - 1, sp: 0.15 + rnd() * 0.35, s: 0.5 + rnd() * 0.8, ph: rnd() * TAU }));

/* ---- The core as light: a white-hot centre and a warm glow that fills the glass (no solid ball, no outline) ---- */
function lightCore(ctx, P, x, y, cx, cy, R, S, cr, bright, warm, p, t) {
  const add = P.add ? "lighter" : "source-over";
  ctx.save();
  ctx.beginPath(); ctx.arc(cx, cy, R * 0.985, 0, TAU); ctx.clip();
  ctx.globalCompositeOperation = add;
  // the inside of the glass, lit by the core
  let g = ctx.createRadialGradient(x, y, 0, x, y, R * 1.05);
  g.addColorStop(0, rgba(warm, (P.add ? 0.3 : 0.32) * bright)); g.addColorStop(0.5, rgba(warm, (P.add ? 0.09 : 0.1) * bright)); g.addColorStop(1, rgba(warm, 0));
  ctx.fillStyle = g; ctx.fillRect(cx - R, cy - R, R * 2, R * 2);
  // fine lens lines around the light (they breathe with it)
  ctx.lineWidth = Math.max(0.6, S * 0.0045);
  for (const [k, a] of [[2.1, 0.32], [3.0, 0.2], [3.9, 0.12]]) {
    const rr = cr * k * (1 + Math.sin(t * 1.2 + k) * 0.03);
    ctx.strokeStyle = rgba(P.add ? warm : P.line, a * Math.min(1, bright + 0.2) * P.boost);
    ctx.beginPath(); ctx.ellipse(x, y, rr * p.sx, rr * p.sy, 0, 0, TAU); ctx.stroke();
  }
  // the glow
  const hr = cr * 3.2 * p.halo;
  g = ctx.createRadialGradient(x, y, 0, x, y, hr);
  g.addColorStop(0, rgba(warm, (P.add ? 0.85 : 0.6) * bright)); g.addColorStop(0.22, rgba(warm, (P.add ? 0.4 : 0.3) * bright)); g.addColorStop(1, rgba(warm, 0));
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, hr, 0, TAU); ctx.fill();
  ctx.restore();
  // the light itself: white-hot in the middle, its outline soft (the shape still changes with the state)
  ctx.save(); ctx.globalCompositeOperation = add;
  ctx.beginPath();
  for (let k = 0; k <= 56; k++) {
    const a = (k / 56) * TAU;
    const rr = cr * 1.15 * (1 + p.lobe * (0.55 * Math.sin(3 * a + t * 1.6) + 0.45 * Math.sin(2 * a - t * 1.1)));
    const px = x + Math.cos(a) * rr * p.sx, py = y + Math.sin(a) * rr * p.sy;
    k ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
  }
  g = ctx.createRadialGradient(x, y, 0, x, y, cr * 1.15 * Math.max(p.sx, p.sy));
  g.addColorStop(0, rgba([255, 255, 255], Math.min(1, bright + 0.25)));
  g.addColorStop(0.35, rgba(P.core, Math.min(1, bright + 0.1)));
  g.addColorStop(0.7, rgba(warm, 0.55 * bright));
  g.addColorStop(1, rgba(warm, 0));
  ctx.fillStyle = g; ctx.fill();
  ctx.restore();
}
/* ---- Outside the ball: a slowly turning scale (like the lens of an instrument) and a few small dots ---- */
const DOTS_OUT = [{ a: 0.4, r: 1.32, sp: 0.07, s: 1 }, { a: 2.5, r: 1.26, sp: -0.05, s: 0.8 }, { a: 4.1, r: 1.4, sp: 0.04, s: 0.7 }, { a: 5.4, r: 1.22, sp: -0.06, s: 0.9 }];
function sphereDetail(ctx, P, cx, cy, R, S, gold, life, p, t) {
  const calm = (1 - p.flat) * (1 - p.focusMarks) * (1 - p.orbit * 0.8) * (1 - p.scan * 0.7);
  const A = (a) => rgba(gold, a * P.boost * life);
  if (calm > 0.03) {
    const n = 26, a0 = 2.35 + t * 0.06, span = 1.3, tr = R * 1.13;
    ctx.lineWidth = Math.max(0.7, S * 0.005);
    for (let i = 0; i < n; i++) {
      const a = a0 + (span * i) / (n - 1), l = i % 5 === 0 ? S * 0.028 : S * 0.014;
      ctx.strokeStyle = A((i % 5 === 0 ? 0.5 : 0.32) * calm);
      ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * tr, cy + Math.sin(a) * tr); ctx.lineTo(cx + Math.cos(a) * (tr + l), cy + Math.sin(a) * (tr + l)); ctx.stroke();
    }
    ctx.strokeStyle = A(0.4 * calm);
    for (const a of [a0 - 0.18, a0 + span + 0.18]) { ctx.beginPath(); ctx.arc(cx + Math.cos(a) * (tr + S * 0.012), cy + Math.sin(a) * (tr + S * 0.012), Math.max(1, S * 0.011), 0, TAU); ctx.stroke(); }
  }
  const dots = (1 - p.flat) * Math.min(1, 0.4 + p.dust);
  if (dots > 0.03) {
    for (const d of DOTS_OUT) {
      const a = d.a + t * d.sp, r = R * d.r;
      ctx.fillStyle = A(0.45 * dots * (0.6 + 0.4 * Math.sin(t * 0.8 + d.a)));
      ctx.beginPath(); ctx.arc(cx + Math.cos(a) * r, cy + Math.sin(a) * r, Math.max(0.8, S * 0.008 * d.s), 0, TAU); ctx.fill();
    }
  }
}

/* ---- The sphere: one light from the top left, like a glass ball on a desk ---- */
function sphereBody(ctx, P, cx, cy, R, life, warm, lit) {
  const lx = cx - R * 0.38, ly = cy - R * 0.42;
  const k = 0.8 + life * 0.2;
  // the body: lit side to shadow side, so it reads as round
  let g = ctx.createRadialGradient(lx, ly, R * 0.04, cx + R * 0.1, cy + R * 0.12, R * 1.12);
  if (P.add) {
    g.addColorStop(0, `rgba(104,99,104,${0.9 * k})`); g.addColorStop(0.35, `rgba(40,38,43,${0.9 * k})`);
    g.addColorStop(0.82, `rgba(14,13,16,${0.94 * k})`); g.addColorStop(1, `rgba(6,6,8,${0.96 * k})`);
  } else {
    g.addColorStop(0, "rgba(255,255,255,0.98)"); g.addColorStop(0.38, "rgba(241,237,229,0.97)");
    g.addColorStop(0.8, "rgba(200,190,174,0.97)"); g.addColorStop(1, "rgba(168,156,138,0.98)");
  }
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.fill();
  // light that goes through the ball gathers at the bottom, on the side away from the light
  ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.clip();
  ctx.globalCompositeOperation = P.add ? "lighter" : "source-over";
  ctx.translate(cx + R * 0.16, cy + R * 0.66); ctx.scale(1, 0.55);
  g = ctx.createRadialGradient(0, 0, 0, 0, 0, R * 0.62);
  g.addColorStop(0, rgba(warm, (P.add ? 0.45 : 0.42) * Math.max(0.25, lit)));
  g.addColorStop(0.5, rgba(warm, (P.add ? 0.14 : 0.14) * Math.max(0.25, lit)));
  g.addColorStop(1, rgba(warm, 0));
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, R * 0.62, 0, TAU); ctx.fill();
  ctx.restore();
}
function sphereSurface(ctx, P, cx, cy, R, S, glassA, warm, lit, flash) {
  const hi = P.add ? P.hi : [255, 255, 255];
  ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.clip();
  // the edge is thicker glass: a little darker all round
  let g = ctx.createRadialGradient(cx, cy, R * 0.72, cx, cy, R);
  g.addColorStop(0, "rgba(0,0,0,0)"); g.addColorStop(1, P.add ? `rgba(0,0,0,${0.38 * glassA})` : `rgba(95,72,45,${0.2 * glassA})`);
  ctx.fillStyle = g; ctx.fillRect(cx - R, cy - R, R * 2, R * 2);
  // a thin rim of light: on the lit side and, warmer, on the far side (light coming back through)
  const w = R * 0.07;
  g = ctx.createLinearGradient(cx - R * 0.7, cy - R * 0.7, cx + R * 0.7, cy + R * 0.7);
  g.addColorStop(0, rgba(hi, (P.add ? 0.34 : 0.9) * glassA + flash * 0.3)); g.addColorStop(0.45, rgba(hi, 0));
  g.addColorStop(0.75, rgba(warm, 0)); g.addColorStop(1, rgba(warm, (P.add ? 0.4 : 0.35) * glassA * Math.max(0.4, lit)));
  ctx.globalCompositeOperation = P.add ? "lighter" : "source-over";
  ctx.strokeStyle = g; ctx.lineWidth = w; ctx.beginPath(); ctx.arc(cx, cy, R - w / 2, 0, TAU); ctx.stroke();
  // a window's reflection: a soft curved band on the top left
  ctx.save(); ctx.translate(cx - R * 0.3, cy - R * 0.5); ctx.rotate(-0.55);
  g = ctx.createLinearGradient(0, -R * 0.19, 0, R * 0.2);
  g.addColorStop(0, `rgba(255,255,255,${(P.add ? 0.42 : 0.95) * glassA})`); g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g; ctx.beginPath(); ctx.ellipse(0, 0, R * 0.46, R * 0.19, 0, 0, TAU); ctx.fill();
  ctx.restore();
  // light bouncing back from below, a faint arc near the bottom edge
  ctx.strokeStyle = rgba(hi, (P.add ? 0.1 : 0.55) * glassA); ctx.lineWidth = R * 0.035; ctx.lineCap = "round";
  ctx.beginPath(); ctx.arc(cx, cy, R * 0.88, 0.6 * Math.PI, 0.86 * Math.PI); ctx.stroke();
  ctx.restore();
  // one sharp glint
  g = ctx.createRadialGradient(cx - R * 0.5, cy - R * 0.5, 0, cx - R * 0.5, cy - R * 0.5, R * 0.08);
  g.addColorStop(0, `rgba(255,255,255,${0.95 * glassA})`); g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx - R * 0.5, cy - R * 0.5, R * 0.08, 0, TAU); ctx.fill();
  // the outline
  ctx.strokeStyle = P.add ? `rgba(255,238,212,${0.22 * glassA})` : `rgba(105,78,44,${0.38 * glassA})`;
  ctx.lineWidth = Math.max(1, S * 0.008); ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.stroke();
}

/** One frame. p = current numbers; o = { t, size, look, dpr, lean, hover, gaze, flash } */
export function drawOrb(ctx, p, o) {
  const S = o.size, P = PALETTES[o.look], t = o.t, dpr = o.dpr;
  const W = ctx.canvas.width / dpr, H = ctx.canvas.height / dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  const add = P.add ? "lighter" : "source-over";
  const life = 1 - p.dim * 0.72;
  const hover = o.hover, flash = o.flash;
  const gold = mix(P.line, GREY, p.desat);
  const warm = mix(mix(P.core, P.warm, 0.35 + p.warmth * 0.4), GREY, p.desat * 0.8);
  const L = (a) => rgba(gold, a * P.boost * life);
  const breath = Math.sin(t * p.breathSpeed * 1.5) * p.breathAmp;
  const voice = p.voice * (0.3 + 0.7 * Math.abs(Math.sin(t * 6.3) * 0.55 + Math.sin(t * 2.7 + 1) * 0.45));
  const syl = p.syllable * Math.max(0, Math.sin(t * 5.2) * 0.6 + Math.sin(t * 8.7 + 2) * 0.4);
  const cx = W / 2, cy = H * 0.46 + Math.sin(t * 1.05) * S * 0.01 * p.bob;
  const R = S * 0.36;

  // where it faces: the state, the drag, the mouse while you hover, and the gaze while observing
  let rot = p.rot + Math.sin(t * 0.29) * 0.06 + o.lean.x * 0.9;
  let tilt = p.tilt + Math.abs(o.lean.y) * 0.7 + Math.sin(t * 0.45) * 0.04 * (1 - p.flat);
  const gz = o.gaze, gLen = Math.hypot(gz.x, gz.y);
  const turn = Math.max(p.look, hover * 0.5);
  if (turn > 0.01 && gLen > 0.02) { rot += (Math.atan2(gz.y, gz.x) + Math.PI / 2 - rot) * turn * 0.85; tilt += Math.min(1, gLen) * 0.55 * turn; }
  // as a sphere, the rings wrap round the ball at an angle (Focus still lines them up, Sleeping still lays them flat)
  if (o.sphere) tilt += 0.55 * (1 - p.flat) * (1 - p.focusMarks * 0.8);
  tilt = tilt * (1 - p.flat) + 1.36 * p.flat;
  const coreX = cx, coreY = cy; // the light stays in the middle (Observing shows where it looks with the rings and the arc on the edge)

  // ground: soft light below (dark) or a soft shadow (light)
  const gy = cy + S * 0.47, gr = S * 0.3;
  let g = ctx.createRadialGradient(cx, gy, 0, cx, gy, gr);
  g.addColorStop(0, o.solid ? `rgba(0,0,0,${0.22 * (0.6 + life * 0.4)})` : rgba(P.ground, (P.add ? 0.14 : 0.22) * life * (0.6 + p.bright * 0.5)));
  g.addColorStop(1, rgba(P.ground, 0));
  ctx.save(); ctx.translate(cx, gy); ctx.scale(1, 0.12); ctx.translate(-cx, -gy);
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, gy, gr, 0, TAU); ctx.fill(); ctx.restore();

  // over your desktop (in Soleth) the sphere has a tinted body, so it reads on any background
  if (o.solid && o.sphere) sphereBody(ctx, P, cx, cy, R, life, warm, p.bright * life);
  else if (o.solid) {
    g = ctx.createRadialGradient(cx - R * 0.25, cy - R * 0.3, R * 0.1, cx, cy, R);
    if (P.add) { g.addColorStop(0, `rgba(46,44,48,${0.9 * (0.75 + life * 0.25)})`); g.addColorStop(1, `rgba(16,15,18,${0.94 * (0.75 + life * 0.25)})`); }
    else { g.addColorStop(0, "rgba(255,255,255,0.93)"); g.addColorStop(1, "rgba(236,233,226,0.93)"); }
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.fill();
  }
  // ring geometry (shared by the back and front halves)
  const geo = RINGS.map((rg, i) => {
    let r = R * rg.k * p.ringScale * (1 + p.open * (0.1 + i * 0.08)) * (1 + Math.sin(t * 1.05 - i * 0.8) * 0.01 * (1 - p.flat));
    r *= 1 + voice * 0.045 * (3 - i) / 3;
    const spread = o.sphere ? p.spread + 0.35 * (1 - p.focusMarks) * (1 - p.flat) : p.spread;
    const tl = tilt + rg.tiltOff * spread * 2 + Math.sin(t * rg.speed * 4 * p.spin + i * 2) * 0.12 * spread;
    const rr = rot + rg.rotOff * spread + t * rg.speed * p.spin * 2.2;
    return { rg, i, r, ry: Math.max(0.5, r * Math.abs(Math.cos(tl))), rr };
  });
  const ringA = (i) => (0.9 - i * 0.08) * p.ringAlpha * (1 + hover * 0.12) + flash * 0.35;
  function ring(gm, front) {
    const { rg, i, r, ry, rr } = gm, a0 = front ? 0 : Math.PI, a1 = front ? Math.PI : TAU;
    const a = ringA(i) * (front ? 1 : 0.32);
    ctx.save(); ctx.globalCompositeOperation = add;
    if (rg.kind === "band") {
      const w = S * 0.034;
      ctx.lineWidth = w; ctx.strokeStyle = L(0.1 * a);
      ctx.beginPath(); ctx.ellipse(cx, cy, r, ry, rr, a0, a1); ctx.stroke();
      ctx.lineWidth = Math.max(0.7, S * 0.005);
      for (const d of [-w / 2, w / 2]) { ctx.strokeStyle = L((d < 0 ? 0.42 : 0.62) * a); ctx.beginPath(); ctx.ellipse(cx, cy, r + d, Math.max(0.5, (r + d) * ry / r), rr, a0, a1); ctx.stroke(); }
    } else if (rg.kind === "metal") {
      ctx.lineWidth = Math.max(1, S * 0.011); ctx.strokeStyle = L(0.7 * a);
      ctx.beginPath(); ctx.ellipse(cx, cy, r, ry, rr, a0, a1); ctx.stroke();
      // a glint travels along the gold line
      const gA = (t * 0.9 * Math.max(0.2, p.spin * 3)) % TAU;
      if (front ? gA < Math.PI : gA >= Math.PI) {
        ctx.lineCap = "round"; ctx.lineWidth = Math.max(1.4, S * 0.014);
        ctx.strokeStyle = rgba(P.add ? P.hi : P.warm, 0.85 * a * life);
        ctx.beginPath(); ctx.ellipse(cx, cy, r, ry, rr, gA, gA + 0.32); ctx.stroke();
      }
    } else {
      ctx.setLineDash([Math.max(1, S * 0.008), Math.max(2, S * 0.02)]);
      ctx.lineDashOffset = -t * S * 0.05 * Math.max(0.1, p.spin * 3);
      ctx.lineWidth = Math.max(0.9, S * 0.009); ctx.strokeStyle = L(0.62 * a);
      ctx.beginPath(); ctx.ellipse(cx, cy, r, ry, rr, a0, a1); ctx.stroke();
    }
    ctx.restore();
  }
  for (const gm of geo) ring(gm, false); // back halves sit behind the glass

  // the glass body: clear in the middle, denser at the edge (like real glass)
  const glassA = p.glass * life * (1 + hover * 0.15);
  g = ctx.createRadialGradient(cx, cy, R * 0.45, cx, cy, R);
  if (P.add) { g.addColorStop(0, rgba(P.glass, 0.015 * glassA)); g.addColorStop(0.8, rgba(P.glass, 0.07 * glassA)); g.addColorStop(1, rgba(P.glass, 0.17 * glassA)); }
  else { g.addColorStop(0, rgba([255, 255, 255], 0.35 * glassA)); g.addColorStop(0.8, rgba(P.glass, 0.06 * glassA)); g.addColorStop(1, rgba(P.glass, 0.16 * glassA)); }
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.fill();
  // a darker lower half inside (the glass is thicker there)
  g = ctx.createLinearGradient(cx, cy - R, cx, cy + R);
  g.addColorStop(0.55, "rgba(0,0,0,0)"); g.addColorStop(1, `rgba(0,0,0,${(P.add ? 0.18 : 0.06) * glassA})`);
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.fill();

  // the core: a soft glow, then the light itself (its shape changes with the state)
  const cr = S * 0.08 * p.core * (1 + breath + voice * 0.3 + syl * 0.24 + flash * 0.3 + hover * 0.05);
  const bright = Math.min(1.25, p.bright + flash * 0.45 + hover * 0.08) * life;
  if (o.sphere) lightCore(ctx, P, coreX, coreY, cx, cy, R, S, cr, bright, warm, p, t);
  else {
  ctx.save(); ctx.globalCompositeOperation = add;
  const hr = cr * 3.4 * p.halo;
  g = ctx.createRadialGradient(coreX, coreY, 0, coreX, coreY, hr);
  g.addColorStop(0, rgba(warm, (P.add ? 0.75 : 0.42) * bright)); g.addColorStop(0.3, rgba(warm, (P.add ? 0.26 : 0.16) * bright)); g.addColorStop(1, rgba(warm, 0));
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(coreX, coreY, hr, 0, TAU); ctx.fill();
  ctx.restore();
  ctx.beginPath();
  for (let k = 0; k <= 56; k++) {
    const a = (k / 56) * TAU;
    const rr = cr * (1 + p.lobe * (0.55 * Math.sin(3 * a + t * 1.6) + 0.45 * Math.sin(2 * a - t * 1.1)));
    const x = coreX + Math.cos(a) * rr * p.sx, y = coreY + Math.sin(a) * rr * p.sy;
    k ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
  }
  g = ctx.createRadialGradient(coreX - cr * 0.25, coreY - cr * 0.3, 0, coreX, coreY, cr * 1.3 * Math.max(p.sx, p.sy));
  g.addColorStop(0, rgba(P.core, Math.min(1, bright + 0.15)));
  g.addColorStop(0.5, rgba(warm, 0.92 * bright));
  g.addColorStop(1, rgba(warm, 0.5 * bright));
  ctx.fillStyle = g; ctx.fill();
  if (!P.add) { ctx.strokeStyle = rgba(gold, 0.35 * life); ctx.lineWidth = Math.max(0.7, S * 0.005); ctx.stroke(); }
  // a tiny highlight on the core
  ctx.fillStyle = rgba([255, 255, 255], 0.55 * bright);
  ctx.beginPath(); ctx.arc(coreX - cr * 0.32 * p.sx, coreY - cr * 0.34 * p.sy, Math.max(0.6, cr * 0.18), 0, TAU); ctx.fill();
  }

  // dust inside the glass (slow); while thinking it gathers and swirls around the core
  if (p.dust > 0.02) {
    ctx.save(); ctx.globalCompositeOperation = add;
    for (const d of DUST) {
      const sp = d.sp * (1 + p.swirl * 4);
      const a = d.a + t * sp;
      const rr = R * (d.r * (1 - p.swirl * 0.55) + p.swirl * 0.12);
      const x = coreX + Math.cos(a) * rr, y = coreY + Math.sin(a) * rr * Math.max(0.25, Math.cos(tilt)) * 0.9 + d.h * R * 0.18 * (1 - p.swirl);
      const tw = 0.45 + 0.55 * Math.sin(t * 1.3 + d.ph);
      ctx.fillStyle = rgba(P.add ? P.core : gold, (0.25 + 0.4 * tw) * p.dust * life * P.boost);
      ctx.beginPath(); ctx.arc(x, y, Math.max(0.5, S * 0.0055 * d.s), 0, TAU); ctx.fill();
    }
    ctx.restore();
  }

  for (const gm of geo) ring(gm, true); // front halves over the core

  if (o.sphere) sphereSurface(ctx, P, cx, cy, R, S, glassA, warm, bright, flash);
  // the glass surface: rim light, a soft reflection, a sharp glint, and light bent into the lower edge
  if (!o.sphere) {
  ctx.save();
  const rim = ctx.createLinearGradient(cx - R, cy - R, cx + R, cy + R);
  rim.addColorStop(0, rgba(P.add ? P.hi : gold, (P.add ? 0.62 : 0.55) * glassA + flash * 0.3));
  rim.addColorStop(0.5, rgba(P.add ? P.hi : gold, (P.add ? 0.14 : 0.22) * glassA));
  rim.addColorStop(1, rgba(P.add ? warm : gold, (P.add ? 0.42 : 0.45) * glassA));
  ctx.strokeStyle = rim; ctx.lineWidth = Math.max(1, S * 0.011);
  ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.stroke();
  // soft reflection (a window light on the top left)
  ctx.translate(cx - R * 0.36, cy - R * 0.46); ctx.rotate(-0.62);
  g = ctx.createRadialGradient(0, 0, 0, 0, 0, R * 0.42);
  g.addColorStop(0, `rgba(255,255,255,${(P.add ? 0.24 : 0.8) * glassA})`); g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.scale(1, 0.48); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, R * 0.42, 0, TAU); ctx.fill();
  ctx.restore();
  ctx.fillStyle = `rgba(255,255,255,${(P.add ? 0.7 : 0.95) * glassA})`;
  ctx.beginPath(); ctx.arc(cx - R * 0.56, cy - R * 0.36, Math.max(0.8, S * 0.011), 0, TAU); ctx.fill();
  // refraction: the core's light bent into a thin crescent on the lower right
  ctx.save(); ctx.globalCompositeOperation = add;
  ctx.lineCap = "round"; ctx.lineWidth = Math.max(1, S * 0.018);
  ctx.strokeStyle = rgba(warm, (P.add ? 0.38 : 0.45) * bright * p.glass);
  ctx.beginPath(); ctx.arc(cx, cy, R * 0.87, 0.18 * Math.PI, 0.52 * Math.PI); ctx.stroke();
  ctx.lineWidth = Math.max(0.8, S * 0.008); ctx.strokeStyle = rgba(warm, 0.2 * bright * p.glass);
  ctx.beginPath(); ctx.arc(cx, cy, R * 0.8, 0.25 * Math.PI, 0.42 * Math.PI); ctx.stroke();
  ctx.restore();

  }
  if (o.sphere) sphereDetail(ctx, P, cx, cy, R, S, gold, life, p, t);
  // thinking: one wide orbit with a light travelling on it
  if (p.orbit > 0.02) {
    const rx = R * 1.32, ry = rx * Math.cos(1.16), rr = -0.45 + Math.sin(t * 0.2) * 0.1, head = t * 1.3;
    ctx.save(); ctx.globalCompositeOperation = add;
    ctx.lineWidth = Math.max(0.7, S * 0.006); ctx.strokeStyle = L(0.2 * p.orbit);
    ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, rr, 0, TAU); ctx.stroke();
    ctx.lineCap = "round"; ctx.lineWidth = Math.max(1.2, S * 0.013);
    for (let k = 0; k < 9; k++) { ctx.strokeStyle = L((0.85 - k * 0.09) * p.orbit); const a = head - k * 0.08; ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, rr, a - 0.08, a); ctx.stroke(); }
    ctx.restore();
  }
  // speaking: thin rings moving outward, in time with the words
  if (p.pulses > 0.02) {
    for (let k = 0; k < 2; k++) {
      const ph = (t * 0.6 + k * 0.5) % 1;
      ctx.strokeStyle = L((1 - ph) * 0.4 * p.pulses); ctx.lineWidth = Math.max(0.8, S * 0.007);
      ctx.beginPath(); ctx.arc(cx, cy, R * (1.04 + ph * 0.36), 0, TAU); ctx.stroke();
    }
  }
  // observing: a short arc on the rim points where it's looking
  if (p.scan > 0.02) {
    const a = Math.atan2(gz.y || 0.001, gz.x || 0.001);
    ctx.lineCap = "round"; ctx.lineWidth = Math.max(1, S * 0.011); ctx.strokeStyle = L(0.8 * p.scan);
    ctx.beginPath(); ctx.arc(cx, cy, R * 1.14, a - 0.32, a + 0.32); ctx.stroke();
    ctx.lineWidth = Math.max(0.7, S * 0.005); ctx.strokeStyle = L(0.25 * p.scan);
    ctx.beginPath(); ctx.arc(cx, cy, R * 1.14, a + 0.45, a + 0.45 + TAU - 0.9); ctx.stroke();
  }
  // focus: a fine outer ring with four marks, like a camera's focus guide
  if (p.focusMarks > 0.02) {
    const fr = R * 1.16;
    ctx.lineWidth = Math.max(0.7, S * 0.005); ctx.strokeStyle = L(0.35 * p.focusMarks);
    ctx.beginPath(); ctx.arc(cx, cy, fr, 0, TAU); ctx.stroke();
    ctx.lineWidth = Math.max(1, S * 0.01); ctx.strokeStyle = L(0.8 * p.focusMarks);
    for (let k = 0; k < 4; k++) { const a = k * Math.PI / 2 - Math.PI / 4; ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * fr, cy + Math.sin(a) * fr); ctx.lineTo(cx + Math.cos(a) * (fr + S * 0.04), cy + Math.sin(a) * (fr + S * 0.04)); ctx.stroke(); }
  }
  // working: one small light going round
  if (p.work > 0.02) {
    const a = t * 1.2, wr = R * 1.15;
    for (let k = 0; k < 10; k++) {
      ctx.fillStyle = rgba(P.add ? P.core : gold, (1 - k / 10) * 0.85 * p.work * life);
      const aa = a - k * 0.065;
      ctx.beginPath(); ctx.arc(cx + Math.cos(aa) * wr, cy + Math.sin(aa) * wr, Math.max(0.7, S * 0.014 * (1 - k / 14)), 0, TAU); ctx.fill();
    }
  }
  // attention: one ring going out
  if (flash > 0.01) {
    ctx.strokeStyle = rgba(P.add ? P.hi : gold, flash * 0.75); ctx.lineWidth = Math.max(1.2, S * 0.012);
    ctx.beginPath(); ctx.arc(cx, cy, R * (1 + (1 - flash) * 0.5), 0, TAU); ctx.stroke();
  }
}



/** A live orb on a canvas. It glides between states; a file over it, running projects, your mouse and dragging sit on top.
 *  Runs at 30 frames a second (12 while asleep) and stops completely when stopped. */
export function createOrb(canvas, { sphere = true } = {}) {
  const ctx = canvas.getContext("2d");
  const p = { ...BASE }, o = { t: Math.random() * 10, size: 123, look: "dark", dpr: 1, lean: { x: 0, y: 0 }, hover: 0, gaze: { x: 0, y: 0 }, flash: 0, solid: true, sphere };
  let state = "idle", over = null, working = false, target = { ...BASE }, rate = 3, rateUntil = 0;
  let running = false, raf = 0, last = 0, hovering = false, mouse = null, vel = { x: 0, y: 0 };
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  function compute() {
    const st = STATES[over || state] || {};
    target = { ...BASE }; for (const k in BASE) if (k in st) target[k] = st[k];
    if (working) target.work = 1;
  }
  function frame(now) {
    raf = requestAnimationFrame(frame);
    const fps = (over || state) === "sleeping" && o.hover < 0.05 && o.flash <= 0 ? 12 : 30;
    if (now - last < 1000 / fps - 2) return;
    const dt = Math.min(0.1, (now - last) / 1000); last = now;
    if (!reduce) o.t += dt;
    if (rateUntil && now > rateUntil) { rate = 3; rateUntil = 0; }
    const k = 1 - Math.exp(-dt * rate);
    for (const key in p) p[key] += (target[key] - p[key]) * k;
    o.hover += ((hovering ? 1 : 0) - o.hover) * (1 - Math.exp(-dt * 5));
    let gx = 0, gy = 0;
    const S = o.size;
    if (mouse && (hovering || p.look > 0.3)) { gx = mouse.x / (S * 1.2); gy = mouse.y / (S * 1.2); const l = Math.hypot(gx, gy); if (l > 1) { gx /= l; gy /= l; } }
    else if (p.look > 0.3) { gx = Math.sin(o.t * 0.37) * 0.8; gy = Math.sin(o.t * 0.23 + 1) * 0.4; }
    o.gaze.x += (gx - o.gaze.x) * (1 - Math.exp(-dt * 3)); o.gaze.y += (gy - o.gaze.y) * (1 - Math.exp(-dt * 3));
    const lx = Math.max(-0.6, Math.min(0.6, vel.x * 0.03)), ly = Math.max(-0.6, Math.min(0.6, vel.y * 0.03));
    o.lean.x += (lx - o.lean.x) * (1 - Math.exp(-dt * 8)); o.lean.y += (ly - o.lean.y) * (1 - Math.exp(-dt * 8));
    vel.x *= Math.exp(-dt * 10); vel.y *= Math.exp(-dt * 10);
    o.flash = Math.max(0, o.flash - dt * 0.85);
    drawOrb(ctx, p, o);
  }
  return {
    /** idle, listening, thinking, speaking, sleeping, observing, focus, limit, happy, low (attention = one pulse) */
    set(name, { slow = false } = {}) {
      if (STATES[name]?.flash) { o.flash = 1; return; }
      if (name === state || !STATES[name]) return;
      state = name; compute();
      if (slow) { rate = 0.55; rateUntil = performance.now() + 6000; } else if (!rateUntil) rate = 3;
    },
    receiving(on) { const v = on ? "receiving" : null; if (v !== over) { over = v; compute(); } },
    working(on) { if (!!on !== working) { working = !!on; compute(); } },
    flash() { o.flash = 1; },
    hover(on) { hovering = !!on; },
    mouse(x, y) { mouse = x == null ? null : { x, y }; }, // from the orb's centre, in CSS pixels
    nudge(dx, dy) { vel = { x: dx, y: dy }; },
    resize(w, h) {
      o.dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(w * o.dpr); canvas.height = Math.round(h * o.dpr);
      canvas.style.width = w + "px"; canvas.style.height = h + "px";
      o.size = Math.min(w, h) * 0.94;
    },
    look(l) { o.look = l === "light" ? "light" : "dark"; },
    start() { if (running) return; running = true; last = performance.now() - 100; raf = requestAnimationFrame(frame); },
    stop() { running = false; cancelAnimationFrame(raf); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, canvas.width, canvas.height); },
    get state() { return over || state; },
  };
}
