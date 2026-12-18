import { PDFDocument, PDFName, PDFRawStream, PDFArray, PDFDict, PDFRef, PDFStream, PDFString, PDFHexString, PDFNumber } from "pdf-lib";
import { inflate, deflate } from "pako";
import { JpegImage, JpxImage } from "pdfjs-dist/image_decoders/pdf.image_decoders.mjs";
import { loadLib, openForRender, renderPage } from "./pdfout.js";
import { yieldUI } from "./ui.js";

JpxImage.setOptions({ useWasm: true, useWorkerFetch: true, wasmUrl: new URL("./pdfjs/wasm/", location.href).href });

export const LEVELS = [
  {
    id: "light", title: "Light", hint: "Same look, a bit smaller",
    desc: "Lossless clean-up plus high-quality re-saving of very large photos. Nothing visibly changes.",
    maxDim: 3000, quality: 0.85, minGain: 0.9,
  },
  {
    id: "balanced", title: "Balanced", hint: "Good for email",
    desc: "Shrinks images to screen resolution. Text stays sharp and selectable.",
    maxDim: 1700, quality: 0.72, minGain: 0.95,
  },
  {
    id: "strong", title: "Strong", hint: "Much smaller",
    desc: "Lower image quality and resolution. Text stays sharp and selectable.",
    maxDim: 1100, quality: 0.5, minGain: 0.98,
  },
  {
    id: "tiny", title: "Smallest", hint: "Pages become images",
    desc: "Turns every page into a low-resolution image. Text can no longer be selected or searched.",
    rasterize: true, dpi: 80, quality: 0.45,
  },
];

const N = (s) => PDFName.of(s);

/* ======================= Stream filters ======================= */

function filterList(dict) {
  const v = dict.lookup(N("Filter"));
  if (!v) return [];
  if (v instanceof PDFName) return [v.asString()];
  if (v instanceof PDFArray) return v.asArray().map((x) => x.toString());
  return null;
}
function parmsList(dict, count) {
  const v = dict.lookup(N("DecodeParms"));
  if (!v) return new Array(count).fill(null);
  if (v instanceof PDFArray) return v.asArray().map((x) => { const d = dict.context.lookup(x); return d instanceof PDFDict ? d : null; });
  return [v instanceof PDFDict ? v : null];
}
const num = (d, k, def) => (d?.lookup(N(k))?.asNumber?.() ?? def);

function asciiHex(data) {
  const out = [];
  let hi = -1;
  for (const c of data) {
    if (c === 0x3e) break; // '>'
    let v;
    if (c >= 0x30 && c <= 0x39) v = c - 0x30;
    else if (c >= 0x41 && c <= 0x46) v = c - 0x37;
    else if (c >= 0x61 && c <= 0x66) v = c - 0x57;
    else continue;
    if (hi < 0) hi = v; else { out.push((hi << 4) | v); hi = -1; }
  }
  if (hi >= 0) out.push(hi << 4);
  return Uint8Array.from(out);
}

function ascii85(data) {
  const out = [];
  let tuple = 0, count = 0;
  let i = 0;
  if (data[0] === 0x3c && data[1] === 0x7e) i = 2; // optional '<~'
  for (; i < data.length; i++) {
    const c = data[i];
    if (c === 0x7e) break; // '~>'
    if (c <= 0x20) continue;
    if (c === 0x7a && count === 0) { out.push(0, 0, 0, 0); continue; } // 'z'
    if (c < 0x21 || c > 0x75) continue;
    tuple = tuple * 85 + (c - 33);
    if (++count === 5) {
      out.push((tuple >>> 24) & 255, (tuple >>> 16) & 255, (tuple >>> 8) & 255, tuple & 255);
      tuple = 0; count = 0;
    }
  }
  if (count > 1) {
    for (let k = count; k < 5; k++) tuple = tuple * 85 + 84;
    const bytes = [(tuple >>> 24) & 255, (tuple >>> 16) & 255, (tuple >>> 8) & 255, tuple & 255];
    out.push(...bytes.slice(0, count - 1));
  }
  return Uint8Array.from(out);
}

function lzw(data, earlyChange = 1) {
  const out = [];
  let dict = [], codeLen = 9, prev = null;
  const reset = () => { dict = []; for (let i = 0; i < 256; i++) dict.push([i]); dict.push(null, null); codeLen = 9; prev = null; };
  reset();
  let bitBuf = 0, bitCnt = 0;
  for (let i = 0; i < data.length; i++) {
    bitBuf = ((bitBuf << 8) | data[i]) >>> 0;
    bitCnt += 8;
    while (bitCnt >= codeLen) {
      const code = (bitBuf >>> (bitCnt - codeLen)) & ((1 << codeLen) - 1);
      bitCnt -= codeLen;
      if (code === 256) { reset(); continue; }
      if (code === 257) return Uint8Array.from(out);
      let entry;
      if (code < dict.length && dict[code]) entry = dict[code];
      else if (prev) entry = prev.concat(prev[0]);
      else return Uint8Array.from(out);
      for (const b of entry) out.push(b);
      if (prev) dict.push(prev.concat(entry[0]));
      prev = entry;
      const n = dict.length + earlyChange;
      if (n >= 512 && codeLen === 9) codeLen = 10;
      else if (n >= 1024 && codeLen === 10) codeLen = 11;
      else if (n >= 2048 && codeLen === 11) codeLen = 12;
    }
    bitBuf &= (1 << bitCnt) - 1;
  }
  return Uint8Array.from(out);
}

function runLength(data) {
  const out = [];
  for (let i = 0; i < data.length;) {
    const n = data[i++];
    if (n === 128) break;
    if (n < 128) { for (let k = 0; k <= n; k++) out.push(data[i++]); }
    else { const b = data[i++]; for (let k = 0; k < 257 - n; k++) out.push(b); }
  }
  return Uint8Array.from(out);
}

/** PNG / TIFF predictors (applied after Flate/LZW). */
function unpredict(data, parms) {
  const pred = num(parms, "Predictor", 1);
  if (pred === 1) return data;
  const colors = num(parms, "Colors", 1), bpc = num(parms, "BitsPerComponent", 8), columns = num(parms, "Columns", 1);
  const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
  const rowLen = Math.ceil((colors * bpc * columns) / 8);
  if (pred === 2) {
    if (bpc !== 8) throw new Error("tiff-predictor-bpc");
    const out = Uint8Array.from(data);
    for (let r = 0; r < out.length; r += rowLen) for (let i = bpp; i < rowLen; i++) out[r + i] = (out[r + i] + out[r + i - bpp]) & 255;
    return out;
  }
  const rows = Math.floor(data.length / (rowLen + 1));
  const out = new Uint8Array(rows * rowLen);
  let prev = new Uint8Array(rowLen), p = 0;
  for (let y = 0; y < rows; y++) {
    const type = data[p++];
    const row = out.subarray(y * rowLen, (y + 1) * rowLen);
    for (let i = 0; i < rowLen; i++) {
      const raw = data[p++];
      const a = i >= bpp ? row[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      let v;
      switch (type) {
        case 1: v = raw + a; break;
        case 2: v = raw + b; break;
        case 3: v = raw + ((a + b) >> 1); break;
        case 4: { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v = raw + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); break; }
        default: v = raw;
      }
      row[i] = v & 255;
    }
    prev = row;
  }
  return out;
}

const GENERIC = new Set(["/FlateDecode", "/Fl", "/LZWDecode", "/LZW", "/ASCIIHexDecode", "/AHx", "/ASCII85Decode", "/A85", "/RunLengthDecode", "/RL"]);
const ASCII = new Set(["/ASCIIHexDecode", "/AHx", "/ASCII85Decode", "/A85"]);

/** Decode the leading generic filters. Returns { data, rest: [remaining filters] }. */
function decodeGeneric(stream) {
  const filters = filterList(stream.dict);
  if (!filters) return null;
  const parms = parmsList(stream.dict, filters.length);
  let data = stream.contents;
  let i = 0;
  for (; i < filters.length && GENERIC.has(filters[i]); i++) {
    const f = filters[i], p = parms[i];
    if (f === "/FlateDecode" || f === "/Fl") data = unpredict(inflate(data), p);
    else if (f === "/LZWDecode" || f === "/LZW") data = unpredict(lzw(data, num(p, "EarlyChange", 1)), p);
    else if (f === "/ASCIIHexDecode" || f === "/AHx") data = asciiHex(data);
    else if (f === "/ASCII85Decode" || f === "/A85") data = ascii85(data);
    else data = runLength(data);
  }
  return { data, rest: filters.slice(i) };
}

/* ======================= Lossless pass ======================= */

/** Re-compress every non-image stream with maximum Flate (and strip ASCII/LZW layers). */
async function optimizeStreams(ctx, stats, onProgress) {
  const all = ctx.enumerateIndirectObjects();
  let k = 0;
  for (const [ref, obj] of all) {
    if (++k % 50 === 0) { onProgress?.(k / all.length); await yieldUI(); }
    if (!(obj instanceof PDFRawStream)) continue;
    const dict = obj.dict;
    if (dict.lookup(N("Subtype")) === N("Image")) {
      // Images: only peel ASCII wrappers off in front of a codec (e.g. ASCII85 + DCT).
      const f = filterList(dict);
      if (!f || f.length < 2 || !ASCII.has(f[0])) continue;
      try {
        const data = f[0] === "/ASCIIHexDecode" || f[0] === "/AHx" ? asciiHex(obj.contents) : ascii85(obj.contents);
        const d2 = dict.clone(ctx);
        const rest = f.slice(1);
        d2.set(N("Filter"), rest.length === 1 ? N(rest[0].slice(1)) : ctx.obj(rest.map((x) => x.slice(1))));
        const parms = dict.lookup(N("DecodeParms"));
        if (parms instanceof PDFArray) d2.set(N("DecodeParms"), ctx.obj(parms.asArray().slice(1)));
        d2.delete(N("Length"));
        ctx.assign(ref, PDFRawStream.of(d2, data));
        stats.lossless += obj.contents.length - data.length;
      } catch {}
      continue;
    }
    if (dict.lookup(N("Type")) === N("XRef")) continue;
    try {
      const dec = decodeGeneric(obj);
      if (!dec || dec.rest.length) continue; // has a special filter (Crypt, JBIG2…): leave it
      const packed = deflate(dec.data, { level: 9 });
      if (packed.length >= obj.contents.length * 0.97) continue;
      const d2 = dict.clone(ctx);
      d2.set(N("Filter"), N("FlateDecode"));
      d2.delete(N("DecodeParms"));
      d2.delete(N("Length"));
      ctx.assign(ref, PDFRawStream.of(d2, packed));
      stats.lossless += obj.contents.length - packed.length;
    } catch {}
  }
}

/* ======================= Images ======================= */

function colorSpaceInfo(ctx, csRaw) {
  const cs = csRaw instanceof PDFRef ? ctx.lookup(csRaw) : csRaw;
  if (cs instanceof PDFName) {
    const n = cs.asString();
    if (n === "/DeviceRGB" || n === "/RGB") return { comps: 3, model: "rgb" };
    if (n === "/DeviceGray" || n === "/G") return { comps: 1, model: "gray" };
    if (n === "/DeviceCMYK" || n === "/CMYK") return { comps: 4, model: "cmyk" };
    return null;
  }
  if (cs instanceof PDFArray) {
    const kind = cs.get(0)?.toString();
    if (kind === "/ICCBased") {
      const n = cs.lookup(1)?.dict?.lookup(N("N"))?.asNumber?.();
      if (n === 3) return { comps: 3, model: "rgb", keep: csRaw };
      if (n === 1) return { comps: 1, model: "gray" };
      if (n === 4) return { comps: 4, model: "cmyk" };
    }
    if (kind === "/CalRGB") return { comps: 3, model: "rgb" };
    if (kind === "/CalGray") return { comps: 1, model: "gray" };
    if (kind === "/Indexed" || kind === "/I") {
      const base = colorSpaceInfo(ctx, cs.get(1));
      if (!base || base.model === "indexed") return null;
      const hival = cs.lookup(2)?.asNumber?.() ?? 255;
      const lut = cs.lookup(3);
      let table;
      if (lut instanceof PDFString || lut instanceof PDFHexString) table = lut.asBytes();
      else if (lut instanceof PDFRawStream) table = decodeGeneric(lut)?.data;
      if (!table) return null;
      return { comps: 1, model: "indexed", base, hival, table };
    }
  }
  return null;
}

function unpackBits(data, w, h, comps, bpc) {
  if (bpc === 8) return data;
  const out = new Uint8Array(w * h * comps);
  if (bpc === 16) {
    for (let i = 0; i < out.length; i++) out[i] = data[i * 2];
    return out;
  }
  const rowBytes = Math.ceil((w * comps * bpc) / 8);
  const max = (1 << bpc) - 1;
  for (let y = 0; y < h; y++) {
    let bit = y * rowBytes * 8;
    for (let x = 0; x < w * comps; x++, bit += bpc) {
      out[y * w * comps + x] = (data[bit >> 3] >> (8 - bpc - (bit & 7))) & max;
    }
  }
  return out;
}

function cmykToRgb(c, m, y, k) {
  const K = 1 - k / 255;
  return [255 * (1 - c / 255) * K, 255 * (1 - m / 255) * K, 255 * (1 - y / 255) * K];
}

/** Turn raw samples into RGBA, honoring the color space. */
function toRGBA(samples, w, h, info, bpc, decode) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  const scale = info.model === "indexed" || bpc >= 8 ? 1 : 255 / ((1 << bpc) - 1);
  const invert = decode && decode.length >= 2 && decode[0] > decode[1];
  for (let i = 0; i < w * h; i++) {
    const k = i * 4;
    if (info.model === "indexed") {
      const b = info.base;
      const t = Math.min(samples[i], info.hival) * b.comps;
      const tb = info.table;
      if (b.model === "rgb") { rgba[k] = tb[t]; rgba[k + 1] = tb[t + 1]; rgba[k + 2] = tb[t + 2]; }
      else if (b.model === "gray") { rgba[k] = rgba[k + 1] = rgba[k + 2] = tb[t]; }
      else { const [r, g, bb] = cmykToRgb(tb[t], tb[t + 1], tb[t + 2], tb[t + 3]); rgba[k] = r; rgba[k + 1] = g; rgba[k + 2] = bb; }
    } else if (info.model === "rgb") {
      const j = i * 3;
      rgba[k] = samples[j] * scale; rgba[k + 1] = samples[j + 1] * scale; rgba[k + 2] = samples[j + 2] * scale;
    } else if (info.model === "gray") {
      let v = samples[i] * scale;
      if (invert) v = 255 - v;
      rgba[k] = rgba[k + 1] = rgba[k + 2] = v;
    } else {
      const j = i * 4;
      let c = samples[j] * scale, m = samples[j + 1] * scale, y = samples[j + 2] * scale, kk = samples[j + 3] * scale;
      if (invert) { c = 255 - c; m = 255 - m; y = 255 - y; kk = 255 - kk; }
      const [r, g, b] = cmykToRgb(c, m, y, kk);
      rgba[k] = r; rgba[k + 1] = g; rgba[k + 2] = b;
    }
    rgba[k + 3] = 255;
  }
  return rgba;
}

function jpegComponents(jpeg) {
  for (let i = 2; i < Math.min(jpeg.length - 10, 1 << 20); i++) {
    if (jpeg[i] === 0xff && (jpeg[i + 1] === 0xc0 || jpeg[i + 1] === 0xc1 || jpeg[i + 1] === 0xc2)) return jpeg[i + 9];
  }
  return 0;
}
function rgbToBitmap(rgb, w, h) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0, j = 0; i < w * h; i++, j += 3) { rgba[i * 4] = rgb[j]; rgba[i * 4 + 1] = rgb[j + 1]; rgba[i * 4 + 2] = rgb[j + 2]; rgba[i * 4 + 3] = 255; }
  return createImageBitmap(new ImageData(rgba, w, h));
}

/** Decodes any supported image into an ImageBitmap. Returns { bmp, photo, info } or a skip-reason string. */
async function decodeImage(ctx, stream) {
  const dict = stream.dict;
  const w = num(dict, "Width", 0), h = num(dict, "Height", 0);
  if (!w || !h) return "no-size";
  if (dict.lookup(N("ImageMask"))?.toString() === "true") return "stencil-mask";
  const filters = filterList(dict);
  if (!filters) return "bad-filter";
  const codec = filters.find((f) => !GENERIC.has(f));
  const decodeArr = dict.lookup(N("Decode"))?.asArray?.().map((x) => x.asNumber());
  const csRaw = dict.get(N("ColorSpace"));
  const info = csRaw ? colorSpaceInfo(ctx, csRaw) : null;

  if (codec === "/DCTDecode" || codec === "/DCT") {
    const jpeg = decodeGeneric(stream).data;
    const comps = jpegComponents(jpeg);
    if (comps !== 4 && !decodeArr) {
      try { return { bmp: await createImageBitmap(new Blob([jpeg], { type: "image/jpeg" })), photo: true, info }; } catch {}
    }
    // CMYK / Adobe / inverted JPEGs: decode with PDF.js's decoder (handles the color transforms correctly).
    const img = new JpegImage(decodeArr ? { decodeTransform: decodeArr.map((v, i) => (i % 2 ? v : v)) } : undefined);
    img.parse(jpeg);
    const rgb = img.getData({ width: img.width, height: img.height, forceRGB: true, isSourcePDF: true });
    return { bmp: await rgbToBitmap(rgb, img.width, img.height), photo: true, info: info?.model === "rgb" ? info : null };
  }
  if (codec === "/JPXDecode") {
    const data = await JpxImage.instance.decode(decodeGeneric(stream).data, { numComponents: 3 });
    if (data.length < w * h * 3) return "jpx-layout";
    return { bmp: await rgbToBitmap(data, w, h), photo: true, info: null };
  }
  if (codec) return codec.slice(1); // JBIG2 / CCITT fax: already very compact black & white
  if (!info) return "colorspace";
  const bpc = num(dict, "BitsPerComponent", 8);
  if (bpc === 1 && info.model !== "indexed") return "1-bit"; // line art: lossless is already ideal
  const samples = unpackBits(decodeGeneric(stream).data, w, h, info.comps, bpc);
  if (samples.length < w * h * info.comps) return "short-data";
  const rgba = toRGBA(samples, w, h, info, bpc, decodeArr);
  // A very high deflate ratio means flat graphics (diagrams, screenshots, logos): keep those lossless.
  const ratio = (w * h * info.comps * (bpc / 8)) / Math.max(1, stream.contents.length);
  const photo = info.model !== "indexed" && ratio < 6;
  return { bmp: await createImageBitmap(new ImageData(rgba, w, h)), photo, info };
}

/** Downscale a soft mask (8-bit gray) together with its image. */
function shrinkMask(ctx, ref, maxDim) {
  const s = ctx.lookup(ref);
  if (!(s instanceof PDFRawStream)) return 0;
  const w = num(s.dict, "Width", 0), h = num(s.dict, "Height", 0);
  if (!w || !h || num(s.dict, "BitsPerComponent", 8) !== 8 || Math.max(w, h) <= maxDim) return 0;
  const dec = decodeGeneric(s);
  if (!dec || dec.rest.length || dec.data.length < w * h) return 0;
  const k = maxDim / Math.max(w, h);
  const nw = Math.max(1, Math.round(w * k)), nh = Math.max(1, Math.round(h * k));
  const out = new Uint8Array(nw * nh);
  for (let y = 0; y < nh; y++) {
    const sy = Math.min(h - 1, Math.floor((y + 0.5) / k));
    for (let x = 0; x < nw; x++) out[y * nw + x] = dec.data[sy * w + Math.min(w - 1, Math.floor((x + 0.5) / k))];
  }
  const packed = deflate(out, { level: 9 });
  const d2 = s.dict.clone(ctx);
  d2.set(N("Width"), PDFNumber.of(nw));
  d2.set(N("Height"), PDFNumber.of(nh));
  d2.set(N("Filter"), N("FlateDecode"));
  d2.delete(N("DecodeParms"));
  d2.delete(N("Length"));
  ctx.assign(ref, PDFRawStream.of(d2, packed));
  return s.contents.length - packed.length;
}

/* ======================= Clean-up ======================= */

function removeUnreachable(ctx) {
  const seen = new Set();
  const stack = [];
  const ti = ctx.trailerInfo;
  for (const k of ["Root", "Info", "Encrypt"]) if (ti[k]) stack.push(ti[k]);
  while (stack.length) {
    const v = stack.pop();
    if (v instanceof PDFRef) {
      const key = v.toString();
      if (seen.has(key)) continue;
      seen.add(key);
      const o = ctx.lookup(v);
      if (o) stack.push(o);
    } else if (v instanceof PDFDict) {
      for (const [, val] of v.entries()) stack.push(val);
    } else if (v instanceof PDFArray) {
      for (const val of v.asArray()) stack.push(val);
    } else if (v instanceof PDFStream) {
      stack.push(v.dict);
    }
  }
  for (const [ref] of ctx.enumerateIndirectObjects()) {
    if (!seen.has(ref.toString())) ctx.delete(ref);
  }
}

/** Strip page thumbnails and private editor data (Illustrator/Photoshop "PieceInfo" can be huge). */
function stripExtras(doc) {
  for (const page of doc.getPages()) {
    page.node.delete(N("Thumb"));
    page.node.delete(N("PieceInfo"));
  }
  doc.catalog.delete(N("PieceInfo"));
}

/* ======================= Main ======================= */

async function rasterize(bytes, level, password, onProgress) {
  const pdf = await openForRender(bytes, password);
  const out = await PDFDocument.create();
  for (let i = 0; i < pdf.numPages; i++) {
    onProgress?.(i / pdf.numPages, `Page ${i + 1} of ${pdf.numPages}`);
    const { blob, widthPt, heightPt } = await renderPage(pdf, i, level.dpi, { type: "image/jpeg", quality: level.quality });
    const img = await out.embedJpg(new Uint8Array(await blob.arrayBuffer()));
    const page = out.addPage([widthPt, heightPt]);
    page.drawImage(img, { x: 0, y: 0, width: widthPt, height: heightPt });
  }
  await pdf.loadingTask.destroy();
  return out.save({ useObjectStreams: true });
}

export async function compressPdf(bytes, levelId, { password, onProgress, stats = {} } = {}) {
  Object.assign(stats, { skipped: {}, changed: 0, images: 0, lossless: 0 });
  const level = LEVELS.find((l) => l.id === levelId);
  if (level.rasterize) return rasterize(bytes, level, password, onProgress);
  const skip = (why) => { stats.skipped[why] = (stats.skipped[why] || 0) + 1; };

  const doc = await loadLib(bytes);
  const ctx = doc.context;
  stripExtras(doc);
  removeUnreachable(ctx);

  const isMask = new Set();
  for (const [, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFStream)) continue;
    for (const key of ["SMask", "Mask"]) {
      const v = obj.dict.get(N(key));
      if (v instanceof PDFRef) isMask.add(v.toString());
    }
  }

  const images = [];
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (obj instanceof PDFRawStream && obj.dict.lookup(N("Subtype")) === N("Image")) images.push([ref, obj]);
  }
  stats.images = images.length;

  let done = 0;
  for (const [ref, stream] of images) {
    done++;
    onProgress?.((done / Math.max(1, images.length)) * 0.8, `Image ${done} of ${images.length}`);
    await yieldUI();
    if (isMask.has(ref.toString())) continue; // shrunk together with its image
    if (stream.contents.length < 12_000) { skip("tiny"); continue; }
    try {
      const dict = stream.dict;
      const w = num(dict, "Width", 0), hgt = num(dict, "Height", 0);
      const s = Math.min(1, level.maxDim / Math.max(w, hgt));
      const dec = await decodeImage(ctx, stream);
      if (typeof dec === "string") { skip(dec); continue; }
      const { bmp, photo, info } = dec;
      if (!photo && s === 1) { bmp.close(); skip("graphic"); continue; }
      const nw = Math.max(1, Math.round(w * s)), nh = Math.max(1, Math.round(hgt * s));
      const canvas = new OffscreenCanvas(nw, nh);
      const c2d = canvas.getContext("2d");
      c2d.imageSmoothingQuality = "high";
      c2d.drawImage(bmp, 0, 0, nw, nh);
      bmp.close();

      let newBytes, newDict;
      const base = { Type: "XObject", Subtype: "Image", Width: nw, Height: nh, BitsPerComponent: 8 };
      if (photo) {
        const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: level.quality });
        newBytes = new Uint8Array(await blob.arrayBuffer());
        newDict = ctx.obj({ ...base, ColorSpace: "DeviceRGB", Filter: "DCTDecode" });
        if (info?.keep) newDict.set(N("ColorSpace"), info.keep);
      } else {
        const px = c2d.getImageData(0, 0, nw, nh).data;
        const gray = info?.model === "gray";
        const raw = new Uint8Array(nw * nh * (gray ? 1 : 3));
        for (let i = 0, j = 0; i < nw * nh; i++) {
          if (gray) raw[j++] = px[i * 4];
          else { raw[j++] = px[i * 4]; raw[j++] = px[i * 4 + 1]; raw[j++] = px[i * 4 + 2]; }
        }
        newBytes = deflate(raw, { level: 9 });
        newDict = ctx.obj({ ...base, ColorSpace: gray ? "DeviceGray" : "DeviceRGB", Filter: "FlateDecode" });
      }
      if (newBytes.length >= stream.contents.length * level.minGain) { skip("no-gain"); continue; }
      for (const key of ["SMask", "Mask", "Intent", "Interpolate", "Alternates"]) {
        const v = dict.get(N(key));
        if (v) newDict.set(N(key), v);
      }
      ctx.assign(ref, PDFRawStream.of(newDict, newBytes));
      stats.changed++;
      const sm = dict.get(N("SMask"));
      if (sm instanceof PDFRef && s < 1) stats.lossless += shrinkMask(ctx, sm, level.maxDim);
    } catch (e) {
      console.warn("Skipped image", e);
      skip("error");
    }
  }

  onProgress?.(0.85, "Optimizing text and drawings…");
  await optimizeStreams(ctx, stats, (f) => onProgress?.(0.85 + f * 0.1, "Optimizing text and drawings…"));
  onProgress?.(0.97, "Writing file…");
  await yieldUI();
  return doc.save({ useObjectStreams: true, objectsPerTick: 100 });
}

/** Where the bytes in a PDF go (rough): images, fonts, everything else. */
export async function analyzePdf(bytes) {
  const doc = await loadLib(bytes);
  const ctx = doc.context;
  const fontFiles = new Set();
  for (const [, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict) || obj.lookup(N("Type")) !== N("FontDescriptor")) continue;
    for (const k of ["FontFile", "FontFile2", "FontFile3"]) {
      const r = obj.get(N(k));
      if (r instanceof PDFRef) fontFiles.add(r.toString());
    }
  }
  const out = { total: bytes.length, images: 0, fonts: 0, other: 0, imageCount: 0, fontCount: fontFiles.size };
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const len = obj.contents.length;
    if (obj.dict.lookup(N("Subtype")) === N("Image")) { out.images += len; out.imageCount++; }
    else if (fontFiles.has(ref.toString())) out.fonts += len;
    else out.other += len;
  }
  return out;
}
