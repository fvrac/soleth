// Draws Soleth's icons (Indigo rounded square, white lens mark) straight to PNG, no tools needed.
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) { raw[y * (size * 4 + 1)] = 0; rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4); }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

function draw(size, { pad = 0.04 } = {}) {
  const ss = 4, out = Buffer.alloc(size * size * 4);
  const bg = [79, 70, 229]; // Indigo, Folio's accent
  const r0 = 0.5 - pad, rad = 0.23;
  const inRoundRect = (x, y) => {
    const dx = Math.max(Math.abs(x - 0.5) - (r0 - rad), 0), dy = Math.max(Math.abs(y - 0.5) - (r0 - rad), 0);
    return dx * dx + dy * dy <= rad * rad;
  };
  const inMark = (x, y) => {
    const d = Math.hypot(x - 0.5, y - 0.5);
    if (d <= 0.285 && d >= 0.195) return true; // ring
    if (d <= 0.085) return true; // center dot
    // a small glint at the top right of the ring, like a lens catching light
    const g = Math.hypot(x - 0.66, y - 0.34);
    return g <= 0.035;
  };
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let a = 0, w = 0;
    for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
      const u = (x + (sx + 0.5) / ss) / size, v = (y + (sy + 0.5) / ss) / size;
      if (inRoundRect(u, v)) { a++; if (inMark(u, v)) w++; }
    }
    const n = ss * ss, i = (y * size + x) * 4;
    const alpha = a / n, white = a ? w / a : 0;
    // subtle top-to-bottom light on the background
    const lift = 1 + 0.08 * (0.5 - y / size);
    for (let c = 0; c < 3; c++) out[i + c] = Math.round(Math.min(255, bg[c] * lift) * (1 - white) + 255 * white);
    out[i + 3] = Math.round(alpha * 255);
  }
  return png(size, out);
}

const dir = path.join(__dirname, "..", "build");
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, "icon.png"), draw(512));
fs.writeFileSync(path.join(dir, "tray.png"), draw(32, { pad: 0.02 }));
console.log("Icons written to build/");
