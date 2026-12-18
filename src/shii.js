// Soleth, the little mushroom. Pixel data taken cell by cell from the reference picture (41 × 38 px).
const PALETTE = ["#4c3d31", "#9d6952", "#3f3229", "#5b4639", "#8e5f4b", "#9c938a", "#a5755c", "#a6886c", "#d2b899", "#bea284", "#f7f3ea", "#b4987c", "#765a48", "#c9af91", "#6a4f3f", "#988066", "#7d6954", "#8b725a", "#dbc5a8", "#a28b72", "#dcd4c6", "#cec6b7", "#705f4f", "#615443"];
const ROWS = ["...............cccaaaaaaaccc.............", "..............caaabbbbbbbaaacc...........", "...........c.cdbbbbbbbbbbbbeaac..........", "..........cdcebbbbbggbbbbbbbbeccc........", ".........cabhiibbbbbbbbbbbbbejjac........", "........caejiiiiibbbbbbbbbbbbbjbdc.......", "......ccabliiiiiibbbbbbbiiibbbbgedc......", ".....cambbiiiiiiibbbbbbiiiiibbbbbec......", "....cabbbbjiiiiibbbbbbbiiiiilbbbbbmc.....", "...cabbbbbbiiiibbbbbbbbliiiilbbbbbbbcc...", "..cabbbbbbbbbbbbbbbbbbbbiiiibbbbbbihgac..", "..cbjjhbbbbbbbbbbbbblbbbbbbbbbbbbiiihhc..", ".cbbnihbbgbbbbbbbbbbbbbbbbbbbbbbbbinjhcc.", "cdbbjgbbbbbbbbbbbbbbbbbbbbbbbbbbbbnnnleac", "abbbbbbbbbodadaaaaaaaddbbbbbbbbbbbbbibeac", "abbbbedadmppcllllllljlloaaaobbbbbbbbgbbmc", "cbbbdaqhhhropllllllljllljjlqaaddbbbbbbeec", "aemohlhqqqmallljjjjlllllllllhahhdabbbeeec", "cambhhhhhromjsjsssssnnnijllllammppddbeeec", "cdadehhhppmssaasssssssacsijllrcmmhltameoc", ".cccaacmmmmsspcsssssssaasssjllcrhpqhtrmac", "....cccddmtsssssssrsssssssssijappthheoaac", ".......ccoissssssssssssssssssipaaaaaaccc.", "........cdissssssssssssssssssslcccccc....", "........ctssssssssssssssssssssiac........", ".......casssssssssssssssssssssslac.......", ".......cassssssssssssssssssssssidc.......", ".......cdsnssssssssssssssssssssiac.......", ".......canisssssssssssssssssstsnac.......", "........cdnsssssssssssssssssslmlac.......", "........cqnsssssssssssssssssslqac........", "........cdqssssssssssssssssiilqc.........", ".........cclssssssssssssssiilpac.........", "..........caalisssssssssiijlpdc..........", "...........ccaalllinnitjjldccc...........", ".............cqjlaaaaaawnndc.............", "............cajilxcccccxniac.............", ".............ccaac.....cacc.............."];

export const W = 41, H = 38, PAD = 2; // 2 spare rows above (hop) and below (bob + ground shadow)
const INK = "#3a2e26", SKIN = "#dbc5a8", MOUTH = "#4a302b";
const EYES = [[13, 19], [22, 19]];
const MOUTH_AT = [19, 22];

const BASE = (() => {
  const chars = "abcdefghijklmnopqrstuvwxyz";
  const g = ROWS.map((r) => [...r].map((ch) => (ch === "." ? null : PALETTE[chars.indexOf(ch)])));
  for (const [x, y] of EYES) for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) g[y + dy][x + dx] = SKIN; // eyes are drawn per frame
  return g;
})();

const set = (g, pts, c) => pts.forEach(([x, y]) => { if (y >= 0 && x >= 0 && y < H && x < W) g[y][x] = c; });

/* Expressions: only eye and mouth pixels change, so Soleth always stays Soleth. */
const LID = "#b4987c"; // a heavy eyelid: slightly darker skin
export const EXPRESSIONS = ["neutral", "happy", "curious", "bored", "excited", "sarcastic", "surprised", "sad", "sleepy"];
const eye2 = (g, x, y) => set(g, [[x, y], [x + 1, y], [x, y + 1], [x + 1, y + 1]], INK);
// Quiet expressions: the eyes stay the same small 2×2 dots almost always; mostly the mouth changes.
const half = (dx = 0) => (g, x, y) => set(g, [[x + dx, y + 1], [x + 1 + dx, y + 1]], INK); // half-closed (2×1)
const EYE_STYLE = {
  neutral: eye2,
  happy: eye2,
  excited: eye2,
  surprised: eye2,
  curious: (g, x, y) => eye2(g, x, y - 1), // glancing up
  sad: (g, x, y) => eye2(g, x, y + 1), // looking down
  bored: half(0),
  sarcastic: half(1), // "unimpressed": half-closed, looking aside
  sleepy: half(0),
};
const MOUTH_STYLE = {
  happy: (g) => set(g, [[17, 22], [18, 23], [19, 23], [20, 22]], INK), // a small smile
  excited: (g) => set(g, [[18, 22], [19, 22], [18, 23], [19, 23]], MOUTH),
  surprised: (g) => set(g, [[18, 23], [19, 23]], MOUTH),
  curious: (g) => set(g, [[19, 23]], INK),
  bored: (g) => set(g, [[18, 23], [19, 23]], INK),
  sarcastic: (g) => set(g, [[19, 23], [20, 23]], INK),
  sad: (g) => set(g, [[17, 23], [18, 22], [19, 22], [20, 23]], INK), // a small frown
};

/**
 * Moods (what Soleth is doing): rest | listen | think | talk | sleep.
 * Expression (how it feels): see EXPRESSIONS. `f` is a frame counter (about 7 per second).
 */
function frame(mood, f, expr = "neutral") {
  const g = BASE.map((r) => r.slice());
  const blink = mood !== "sleep" && !["happy", "sleepy", "bored", "sarcastic"].includes(expr) && f % 34 >= 32;
  const closed = mood === "sleep" || blink;
  const ox = mood === "think" ? 1 : 0, oy = mood === "think" ? -1 : 0;
  EYES.forEach(([x, y], i) => {
    if (closed) { set(g, [[x, y + 1], [x + 1, y + 1]], INK); return; }
    const style = EYE_STYLE[expr] || eye2;
    style(g, x + ox, y + oy);
  });
  const [mx, my] = MOUTH_AT;
  if (mood === "talk") {
    if (f % 4 < 2) set(g, [[mx - 1, my], [mx, my], [mx - 1, my + 1], [mx, my + 1]], MOUTH);
  } else if (mood !== "sleep" && MOUTH_STYLE[expr]) {
    MOUTH_STYLE[expr](g);
  } else if (expr === "sleepy" && f % 60 >= 52) {
    set(g, [[mx - 1, my], [mx, my], [mx - 1, my + 1], [mx, my + 1]], MOUTH); // a slow yawn now and then
  }
  return g;
}
function bob(mood, f, expr) {
  if (mood === "walk") return f % 4 < 2 ? 0 : -1; // little steps
  if (mood === "listen" || expr === "excited") return f % 12 < 2 ? -2 : 0; // a small hop
  if (mood === "sleep" || expr === "sleepy") return Math.floor(f / 14) % 2; // very slow breathing
  if (expr === "sad" || expr === "bored") return Math.floor(f / 12) % 2;
  return Math.floor(f / 8) % 2; // calm bob
}

/** Everything that decides which pixels a frame has. If this hasn't changed, there's nothing to redraw. */
export function frameKey(mood, f, expr, flip) {
  const blink = mood !== "sleep" && !["happy", "sleepy", "bored", "sarcastic"].includes(expr) && f % 34 >= 32;
  const talk = mood === "talk" ? f % 4 < 2 : false;
  const yawn = expr === "sleepy" && f % 60 >= 52;
  return `${mood}|${expr}|${flip ? 1 : 0}|${bob(mood, f, expr)}|${blink ? 1 : 0}|${talk ? 1 : 0}|${yawn ? 1 : 0}`;
}

/** Draws Soleth into a canvas sized (W × scale) by ((H + 2·PAD) × scale). */
export function drawShii(canvas, mood, f, { shadow = true, expr = "neutral", flip = false } = {}) {
  const s = canvas.width / W;
  const ctx = canvas.getContext("2d");
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (flip) ctx.setTransform(-1, 0, 0, 1, canvas.width, 0); // facing the other way while walking
  const g = frame(mood, f, expr);
  const dy = bob(mood, f, expr);
  if (shadow) {
    ctx.fillStyle = "rgba(30,25,18,0.18)";
    const sw = Math.round(W * 0.45), sx = Math.round((W - sw) / 2);
    ctx.fillRect(sx * s, (H + PAD) * s, sw * s, s);
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const c = g[y][x];
    if (!c) continue;
    ctx.fillStyle = c;
    ctx.fillRect(x * s, (y + PAD + dy) * s, s, s);
  }
}
export const sizeFor = (scale) => ({ w: W * scale, h: (H + PAD * 2) * scale });

/* ---------------- Things Soleth finds (8 × 8 pixel sprites, same outline and palette feel) ---------------- */
const O = "#3a2e26";
export const ITEMS = {
  acorn: { name: "Acorn", weight: 20, colors: { b: "#7a5230", c: "#c98d4f" }, rows: ["..oooo..", ".obbbbo.", "obbbbbbo", "oooooooo", ".occcco.", ".occcco.", "..occo..", "...oo..."] },
  leaf: { name: "Leaf", weight: 20, colors: { g: "#7f9a5a", d: "#5f7a40" }, rows: ["......oo", "....oogo", "...oggdo", "..oggdo.", ".oggdo..", ".ogdo...", "o.oo....", "o......."] },
  pebble: { name: "Pebble", weight: 18, colors: { p: "#9a9ea2", q: "#c4c7ca" }, rows: ["........", "........", "..oooo..", ".oqqppo.", "oqpppppo", "oppppppo", ".oooooo.", "........"] },
  feather: { name: "Feather", weight: 12, colors: { w: "#e9e6df", v: "#c9c4b8" }, rows: ["......oo", ".....owo", "....owvo", "...owvo.", "..owvo..", ".owvo...", ".oo.....", "o......."] },
  mushroom: { name: "Tiny mushroom", weight: 10, colors: { r: "#a65a42", w: "#e2cfae", c: "#e4d5ba" }, rows: ["..oooo..", ".orrwro.", "orwrrrro", "oooooooo", "..occo..", "..occo..", "..occo..", "..oooo.."] },
  pinecone: { name: "Pinecone", weight: 10, colors: { b: "#6e4a2c", c: "#9c6b3f" }, rows: ["...oo...", "..obbo..", ".obcbco.", ".ocbcbo.", ".obcbco.", "..ocbo..", "..obbo..", "...oo..."] },
  shell: { name: "Snail shell", weight: 6, colors: { c: "#e2cfae", d: "#a5755c" }, rows: ["........", "..oooo..", ".occcco.", "occoocco", "ocoddoco", "occoocco", ".oooooo.", "........"] },
  clover: { name: "Four-leaf clover", weight: 2, rare: true, colors: { g: "#5f9a4a" }, rows: [".oo..oo.", "oggooggo", "oggggggo", ".oggggo.", "oggggggo", "oggooggo", ".oo.oo..", "....o..."] },
  bluefeather: { name: "Blue feather", weight: 2, rare: true, colors: { w: "#6f9fd8", v: "#4a78b4" }, rows: ["......oo", ".....owo", "....owvo", "...owvo.", "..owvo..", ".owvo...", ".oo.....", "o......."] },
  crystal: { name: "Crystal", weight: 1.5, rare: true, colors: { p: "#b59ad8", q: "#e3d6f5" }, rows: ["...oo...", "..oppo..", ".oppqpo.", ".opqppo.", ".oppppo.", "..oppo..", "...oo...", "........"] },
  key: { name: "Old key", weight: 0.5, rare: true, colors: { y: "#d6b04a" }, rows: ["........", ".ooo....", "oyyyo...", "oy.yoooo", "oyyyyyyo", ".ooo.oyo", ".....o.o", "........"] },
};
/* A small pixel heart (7 × 6) for when Soleth is petted. */
const HEART = [".oo.oo.", "orrorro", "orrrrro", ".orrro.", "..oro..", "...o..."];
export function drawHeart(canvas) {
  const s = canvas.width / 7, ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  HEART.forEach((row, y) => [...row].forEach((ch, x) => {
    if (ch === ".") return;
    ctx.fillStyle = ch === "o" ? O : "#c9665a";
    ctx.fillRect(x * s, y * s, s, s);
  }));
}
/* A little star (5 × 5) for when Soleth is dizzy from being flung around. */
const STAR = ["..o..", ".oyo.", "oyyyo", ".oyo.", "..o.."];
export function drawStar(canvas) {
  const s = canvas.width / 5, ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  STAR.forEach((row, y) => [...row].forEach((ch, x) => {
    if (ch === ".") return;
    ctx.fillStyle = ch === "o" ? O : "#f2d27a";
    ctx.fillRect(x * s, y * s, s, s);
  }));
}
/* A water drop (5 × 7) for watering Soleth. */
const DROP = ["..o..", ".obo.", ".obo.", "obbbo", "owbbo", "obbbo", ".ooo."];
export function drawDrop(canvas) {
  const s = canvas.width / 5, ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  DROP.forEach((row, y) => [...row].forEach((ch, x) => {
    if (ch === ".") return;
    ctx.fillStyle = ch === "o" ? O : ch === "w" ? "#dcefff" : "#6fa8dc";
    ctx.fillRect(x * s, y * s, s, s);
  }));
}
export function randomItem() {
  const all = Object.entries(ITEMS);
  let r = Math.random() * all.reduce((t, [, it]) => t + it.weight, 0);
  for (const [id, it] of all) { r -= it.weight; if (r <= 0) return id; }
  return "acorn";
}
export function drawItem(canvas, id) {
  const it = ITEMS[id];
  if (!it) return;
  const s = canvas.width / 8, ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  it.rows.forEach((row, y) => [...row.padEnd(8, ".").slice(0, 8)].forEach((ch, x) => {
    const c = ch === "o" ? O : it.colors[ch];
    if (!c) return;
    ctx.fillStyle = c;
    ctx.fillRect(x * s, y * s, s, s);
  }));
}
