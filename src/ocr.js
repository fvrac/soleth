// Offline text recognition for captures.
// 1) Windows' built-in OCR (made for screen text; English/German here, more via Windows language packs).
// 2) Tesseract (bundled) for languages Windows doesn't have, with screenshot-friendly preprocessing.
import { createWorker, PSM } from "tesseract.js";

const local = (p) => new URL(`./ocr/${p}`, location.href).href;
export const OCR_LANGS = [
  { code: "eng", label: "English" },
  { code: "rus", label: "Russian" },
  { code: "tur", label: "Turkish" },
  { code: "deu", label: "German" },
];

let worker = null, workerLangs = "", queue = Promise.resolve();

async function getWorker(langs) {
  const key = langs.join("+");
  if (worker && workerLangs === key) return worker;
  if (worker) { await worker.terminate().catch(() => {}); worker = null; }
  worker = await createWorker(key, 1, {
    workerPath: local("worker.min.js"),
    corePath: local(""),
    langPath: local("lang"),
    workerBlobURL: false,
    cacheMethod: "none",
    gzip: true,
  });
  // Screenshots are scattered UI text, not book pages: find text anywhere, keep spacing.
  await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT, preserve_interword_spaces: "1" });
  workerLangs = key;
  return worker;
}

async function toBitmap(src) {
  return createImageBitmap(src instanceof Blob ? src : await (await fetch(src)).blob());
}

/** Upscales small text, and for Tesseract also makes it dark-on-light grayscale (what it was trained on). */
async function prepare(img, { forTesseract }) {
  const maxSide = Math.max(img.width, img.height);
  const k = maxSide < 1000 ? 3 : maxSide < 2200 ? 2 : 1;
  const c = new OffscreenCanvas(img.width * k, img.height * k);
  const ctx = c.getContext("2d", { willReadFrequently: forTesseract });
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, c.width, c.height);
  if (forTesseract) {
    const d = ctx.getImageData(0, 0, c.width, c.height);
    const px = d.data;
    let sum = 0;
    for (let i = 0; i < px.length; i += 4) {
      const y = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
      px[i] = px[i + 1] = px[i + 2] = y;
      sum += y;
    }
    // Dark theme screenshots: flip to dark text on a light background.
    if (sum / (px.length / 4) < 128) for (let i = 0; i < px.length; i += 4) px[i] = px[i + 1] = px[i + 2] = 255 - px[i];
    ctx.putImageData(d, 0, 0);
  }
  return { blob: await c.convertToBlob({ type: "image/png" }), scale: k };
}

const cleanLine = (t) => {
  const letters = (t.match(/[\p{L}\p{N}]/gu) || []).length;
  return t && letters >= 1 && letters / t.replace(/\s/g, "").length >= 0.4;
};

async function tesseractOCR(img, langs) {
  const { blob, scale } = await prepare(img, { forTesseract: true });
  const w = await getWorker(langs.length ? langs : ["eng"]);
  const { data } = await w.recognize(blob, {}, { text: true, blocks: true });
  const lines = [];
  for (const b of data.blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) {
    const words = (l.words || []).filter((x) => x.confidence >= 45 && /[\p{L}\p{N}]/u.test(x.text));
    const t = words.map((x) => x.text).join(" ").trim();
    if (!cleanLine(t)) continue;
    lines.push({ text: t, bbox: { x0: l.bbox.x0 / scale, y0: l.bbox.y0 / scale, x1: l.bbox.x1 / scale, y1: l.bbox.y1 / scale } });
  }
  return { lines, engine: "tesseract" };
}

async function toPngBytes(source) {
  const blob = source instanceof Blob ? source : await (await fetch(source)).blob();
  if (blob.type === "image/png") return new Uint8Array(await blob.arrayBuffer());
  const img = await createImageBitmap(blob);
  const c = new OffscreenCanvas(img.width, img.height);
  c.getContext("2d").drawImage(img, 0, 0);
  img.close();
  return new Uint8Array(await (await c.convertToBlob({ type: "image/png" })).arrayBuffer());
}

/**
 * Returns { text, lines: [{text, bbox:{x0,y0,x1,y1}}], engine } in the image's own pixels.
 * Done by Soleth's background service: Windows OCR first, Tesseract for other languages.
 */
export async function recognize(source, langs = ["eng"]) {
  return window.api.ocrImage(await toPngBytes(source), langs);
}

/** Tesseract only: used by the hidden worker window (and by tests for comparison). */
export async function recognizeTesseract(source, langs = ["eng"]) {
  const img = await toBitmap(source);
  try { const r = await tesseractOCR(img, langs); r.text = r.lines.map((l) => l.text).join("\n"); return r; } finally { img.close(); }
}