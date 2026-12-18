import { PDFDocument, PDFHexString, PDFString, StandardFonts, degrees, rgb } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import * as pdfjs from "pdfjs-dist";
import { yieldUI } from "./ui.js";
import { PDF_RESOURCES } from "./doc.js";

export function hexToRgb01(hex) {
  const n = parseInt(hex.replace("#", ""), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
const f = (n) => (Math.round(n * 1000) / 1000).toString();

export class EncryptedError extends Error {
  constructor() {
    super("This PDF is password-protected, so changes can't be written into it.");
  }
}

export async function loadLib(bytes) {
  try {
    return await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (e) {
    if (!/encrypted/i.test(e.message)) throw e;
    // Files with only permission restrictions (no open password) can be decrypted with an empty password.
    try {
      return await PDFDocument.load(await decryptBytes(bytes, ""), { updateMetadata: false });
    } catch {
      throw new EncryptedError();
    }
  }
}

/* ---------------- Passwords (AES-256) ---------------- */

export class WrongPasswordError extends Error {}

/** Returns an unencrypted copy. Throws WrongPasswordError if the password doesn't open it. */
export async function decryptBytes(bytes, password) {
  const { PDFDocument: SecureDoc, PDFName: N, PDFDict: D, PDFStream: S, PDFInvalidObject: Bad } = await import("@cantoo/pdf-lib");
  try {
    const doc = await SecureDoc.load(bytes, { password, updateMetadata: false });
    // Drop leftovers of the old encryption (stale xref streams and the security dictionary).
    for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
      if (Bad && obj instanceof Bad) { doc.context.delete(ref); continue; } // e.g. the old encrypted xref stream
      const dict = obj instanceof S ? obj.dict : obj instanceof D ? obj : null;
      if (!dict) continue;
      const type = dict.get(N.of("Type"));
      const isXref = type === N.of("XRef") || (dict.has(N.of("Root")) && dict.has(N.of("Size")));
      const isSecurity = dict.get(N.of("Filter")) === N.of("Standard") && dict.has(N.of("O")) && dict.has(N.of("U"));
      if (isXref || isSecurity) doc.context.delete(ref);
    }
    return await doc.save();
  } catch (e) {
    if (/password/i.test(e.message)) throw new WrongPasswordError(e.message);
    throw e;
  }
}

export async function encryptBytes(bytes, password) {
  const { PDFDocument: SecureDoc } = await import("@cantoo/pdf-lib");
  const doc = await SecureDoc.load(bytes, { updateMetadata: false });
  doc.encrypt({ userPassword: password, ownerPassword: password, algorithm: "AES-256" });
  return doc.save();
}

/* ---------------- Page numbers ---------------- */

/**
 * opts: { pages: number[] (0-based), position: "bl"|"bc"|"br"|"tl"|"tc"|"tr",
 *         format: "n"|"page-n"|"n-of"|"page-n-of", start: number, size: number }
 */
export async function addPageNumbers(bytes, opts) {
  const doc = await loadLib(bytes);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = doc.getPages();
  const last = opts.start + opts.pages.length - 1;
  const label = (n) => ({ n: `${n}`, "page-n": `Page ${n}`, "n-of": `${n} / ${last}`, "page-n-of": `Page ${n} of ${last}` })[opts.format];
  const margin = Math.max(18, opts.size * 2.2);
  opts.pages.forEach((pi, k) => {
    const page = pages[pi];
    if (!page) return;
    const text = label(opts.start + k);
    const tw = font.widthOfTextAtSize(text, opts.size);
    const { x: x0, y: y0, width: w, height: hgt } = page.getCropBox();
    const rot = ((page.getRotation().angle % 360) + 360) % 360;
    // Work in "display" space (what you see on screen), then map back to PDF space.
    const dw = rot % 180 ? hgt : w;
    const dh = rot % 180 ? w : hgt;
    const [vert, horiz] = opts.position;
    const sx = horiz === "l" ? margin : horiz === "r" ? dw - margin - tw : (dw - tw) / 2;
    const sy = vert === "t" ? margin + opts.size * 0.8 : dh - margin; // baseline
    let x, y;
    if (rot === 0) { x = x0 + sx; y = y0 + hgt - sy; }
    else if (rot === 90) { x = x0 + sy; y = y0 + sx; }
    else if (rot === 180) { x = x0 + w - sx; y = y0 + sy; }
    else { x = x0 + w - sy; y = y0 + hgt - sx; }
    page.drawText(text, { x, y, size: opts.size, font, color: rgb(0.27, 0.27, 0.3), rotate: degrees(rot) });
  });
  return doc.save();
}

function pdfDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return PDFString.of(`D:${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`);
}

function unionRect(rects, pad = 0) {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const r of rects) {
    x1 = Math.min(x1, r[0]); y1 = Math.min(y1, r[1]);
    x2 = Math.max(x2, r[2]); y2 = Math.max(y2, r[3]);
  }
  return [x1 - pad, y1 - pad, x2 + pad, y2 + pad];
}

function addAnnot(doc, page, dict, apContent, bbox, resources) {
  const ctx = doc.context;
  const ap = ctx.flateStream(apContent, {
    Type: "XObject",
    Subtype: "Form",
    BBox: bbox,
    Resources: resources || {},
  });
  const apRef = ctx.register(ap);
  const annot = ctx.obj({
    Type: "Annot",
    F: 4,
    Rect: bbox,
    M: pdfDate(),
    T: PDFHexString.fromText("Soleth"),
    AP: { N: apRef },
    ...dict,
  });
  const ref = ctx.register(annot);
  annot.set(ctx.obj("P"), page.ref);
  page.node.addAnnot(ref);
}

const sysFontBytes = {};
const STD = { r: StandardFonts.Helvetica, b: StandardFonts.HelveticaBold, i: StandardFonts.HelveticaOblique, z: StandardFonts.HelveticaBoldOblique };
/** style: "r" regular, "b" bold, "i" italic, "z" bold italic. Unicode text uses a Windows font (Segoe UI / Arial). */
async function getFonts(doc, needUnicode, style = "r") {
  const std = await doc.embedFont(STD[style]);
  if (!needUnicode) return std;
  if (!(style in sysFontBytes)) sysFontBytes[style] = await window.api.systemFont(style);
  if (!sysFontBytes[style]) return std;
  doc.registerFontkit(fontkit);
  return doc.embedFont(sysFontBytes[style], { subset: true });
}

function canEncode(font, text) {
  try {
    font.encodeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Writes in-app annotations into a pdf-lib document. */
export async function applyOverlay(doc, items) {
  const pages = doc.getPages();
  const fonts = {};
  for (const it of items) {
    const page = pages[it.page];
    if (!page) continue;
    if (it.type === "highlight" || it.type === "underline" || it.type === "strike") {
      const [r, g, b] = hexToRgb01(it.color);
      const bbox = unionRect(it.rects, 1);
      const quads = [];
      let ops = "";
      for (const [x1, y1, x2, y2] of it.rects) {
        quads.push(x1, y2, x2, y2, x1, y1, x2, y1);
        const hgt = y2 - y1;
        if (it.type === "highlight") {
          ops += `${f(x1)} ${f(y1)} ${f(x2 - x1)} ${f(hgt)} re f\n`;
        } else {
          const y = it.type === "underline" ? y1 + hgt * 0.1 : y1 + hgt * 0.45;
          const w = Math.max(0.6, hgt * 0.07);
          ops += `${f(w)} w ${f(x1)} ${f(y)} m ${f(x2)} ${f(y)} l S\n`;
        }
      }
      const subtype = { highlight: "Highlight", underline: "Underline", strike: "StrikeOut" }[it.type];
      const content =
        it.type === "highlight"
          ? `/GS0 gs ${f(r)} ${f(g)} ${f(b)} rg\n${ops}`
          : `${f(r)} ${f(g)} ${f(b)} RG 0 J\n${ops}`;
      addAnnot(
        doc, page,
        { Subtype: subtype, QuadPoints: quads, C: [r, g, b], CA: 1 },
        content, bbox,
        it.type === "highlight" ? { ExtGState: { GS0: { Type: "ExtGState", BM: "Multiply", ca: 1, CA: 1 } } } : {}
      );
    } else if (it.type === "ink") {
      const [r, g, b] = hexToRgb01(it.color);
      const pts = it.points;
      if (pts.length < 1) continue;
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      const pad = it.width;
      const bbox = [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) + pad, Math.max(...ys) + pad];
      let path = `${f(pts[0][0])} ${f(pts[0][1])} m `;
      if (pts.length === 1) path += `${f(pts[0][0] + 0.01)} ${f(pts[0][1])} l `;
      for (let i = 1; i < pts.length; i++) path += `${f(pts[i][0])} ${f(pts[i][1])} l `;
      const opacity = it.opacity ?? 1;
      addAnnot(
        doc, page,
        { Subtype: "Ink", InkList: [pts.flat()], C: [r, g, b], BS: { W: it.width }, CA: opacity },
        `${opacity < 1 ? "/GS0 gs " : ""}${f(r)} ${f(g)} ${f(b)} RG ${f(it.width)} w 1 J 1 j ${path}S`,
        bbox,
        opacity < 1 ? { ExtGState: { GS0: { Type: "ExtGState", CA: opacity, ca: opacity } } } : {}
      );
    } else if (it.type === "note") {
      const [r, g, b] = hexToRgb01(it.color);
      const s = 20;
      const rect = [it.x, it.y - s, it.x + s, it.y];
      const ctx = doc.context;
      const annot = ctx.obj({
        Type: "Annot", Subtype: "Text", Rect: rect, F: 28, Name: "Comment", Open: false,
        C: [r, g, b], M: pdfDate(), T: PDFHexString.fromText("Soleth"),
        Contents: PDFHexString.fromText(it.text || ""),
      });
      page.node.addAnnot(ctx.register(annot));
    } else if (it.type === "text") {
      if (!it.text.trim()) continue;
      const style = it.bold && it.italic ? "z" : it.bold ? "b" : it.italic ? "i" : "r";
      fonts["std" + style] ||= await getFonts(doc, false, style);
      let font = fonts["std" + style];
      if (!canEncode(font, it.text)) {
        fonts["uni" + style] ||= await getFonts(doc, true, style);
        font = fonts["uni" + style];
      }
      const [r, g, b] = hexToRgb01(it.color);
      const angle = (Math.atan2(it.u[1], it.u[0]) * 180) / Math.PI;
      it.text.split("\n").forEach((line, i) => {
        if (!line) return;
        const off = (0.97 + 1.25 * i) * it.size;
        const x = it.x + it.d[0] * off, y = it.y + it.d[1] * off;
        page.drawText(line, { x, y, size: it.size, font, color: rgb(r, g, b), rotate: degrees(angle) });
        if (it.underline) {
          const w = font.widthOfTextAtSize(line, it.size), gap = it.size * 0.12;
          const sx = x + it.d[0] * gap, sy = y + it.d[1] * gap;
          page.drawLine({ start: { x: sx, y: sy }, end: { x: sx + it.u[0] * w, y: sy + it.u[1] * w }, thickness: Math.max(0.5, it.size * 0.06), color: rgb(r, g, b) });
        }
      });
    } else if (it.type === "image") {
      const bytes = dataUrlToBytes(it.src);
      const img = it.src.startsWith("data:image/png") ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
      const angle = (Math.atan2(it.u[1], it.u[0]) * 180) / Math.PI;
      page.drawImage(img, {
        x: it.x + it.d[0] * it.h,
        y: it.y + it.d[1] * it.h,
        width: it.w, height: it.h, rotate: degrees(angle),
      });
    }
  }
}

export function dataUrlToBytes(url) {
  const b64 = url.slice(url.indexOf(",") + 1);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Final bytes of a tab: original + form values + annotations. */
export async function buildBytes(tab, { overlay = true, protect = false } = {}) {
  let bytes = tab.formsDirty ? await tab.pdfDoc.saveDocument() : tab.baseBytes.slice();
  if (overlay && tab.items.length) {
    const doc = await loadLib(bytes);
    await applyOverlay(doc, tab.items);
    bytes = await doc.save();
  }
  if (protect && tab.protectPassword) bytes = await encryptBytes(bytes, tab.protectPassword);
  return bytes;
}

/* ---------------- Page operations ---------------- */

/** order: array of {src: oldIndex, rotate: deltaDegrees}. Modifies in place to keep forms & bookmarks. */
export async function reorganize(bytes, order) {
  const doc = await loadLib(bytes);
  const pages = doc.getPages();
  for (let i = pages.length - 1; i >= 0; i--) doc.removePage(i);
  order.forEach((o, i) => {
    const p = pages[o.src];
    if (o.rotate) p.setRotation(degrees((((p.getRotation().angle + o.rotate) % 360) + 360) % 360));
    doc.insertPage(i, p);
  });
  return doc.save();
}

export async function extractPages(bytes, indices) {
  const src = await loadLib(bytes);
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, indices);
  copied.forEach((p) => out.addPage(p));
  return out.save();
}

export async function mergeFiles(list, onProgress) {
  const out = await PDFDocument.create();
  for (let i = 0; i < list.length; i++) {
    onProgress?.(i / list.length, list[i].name);
    const src = await loadLib(list[i].bytes);
    const copied = await out.copyPages(src, src.getPageIndices());
    copied.forEach((p) => out.addPage(p));
    await yieldUI();
  }
  return out.save();
}

const PAGE_SIZES = { a4: [595.28, 841.89], letter: [612, 792] };

/** images: [{bytes, type}] ; size: 'fit' | 'a4' | 'letter' */
export async function imagesToPdf(images, { size = "fit", margin = 0 } = {}, onProgress) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < images.length; i++) {
    onProgress?.(i / images.length);
    let { bytes, type } = images[i];
    let img;
    if (type === "jpg") img = await doc.embedJpg(bytes);
    else if (type === "png") img = await doc.embedPng(bytes);
    else {
      const bmp = await createImageBitmap(new Blob([bytes]));
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      c.getContext("2d").drawImage(bmp, 0, 0);
      const blob = await c.convertToBlob({ type: "image/png" });
      img = await doc.embedPng(new Uint8Array(await blob.arrayBuffer()));
    }
    const iw = img.width * 0.75, ih = img.height * 0.75; // 96 dpi → points
    if (size === "fit") {
      const page = doc.addPage([iw + margin * 2, ih + margin * 2]);
      page.drawImage(img, { x: margin, y: margin, width: iw, height: ih });
    } else {
      let [pw, ph] = PAGE_SIZES[size];
      if (iw > ih) [pw, ph] = [ph, pw];
      const page = doc.addPage([pw, ph]);
      const s = Math.min((pw - margin * 2) / iw, (ph - margin * 2) / ih, 1.5);
      const w = iw * s, hh = ih * s;
      page.drawImage(img, { x: (pw - w) / 2, y: (ph - hh) / 2, width: w, height: hh });
    }
    await yieldUI();
  }
  return doc.save();
}

/* ---------------- Rendering (export images / print / rasterize) ---------------- */

export async function openForRender(bytes, password) {
  return pdfjs.getDocument({ data: bytes.slice(), password, ...PDF_RESOURCES }).promise;
}

export async function renderPage(pdf, index, dpi, { type = "image/png", quality = 0.92, background = "#ffffff" } = {}) {
  const page = await pdf.getPage(index + 1);
  const vp = page.getViewport({ scale: dpi / 72 });
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(vp.width));
  canvas.height = Math.max(1, Math.floor(vp.height));
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, canvas, viewport: vp, annotationMode: pdfjs.AnnotationMode.ENABLE_STORAGE }).promise; // draw form fields + values into the image
  const blob = await new Promise((r) => canvas.toBlob(r, type, quality));
  const base = page.getViewport({ scale: 1 });
  page.cleanup();
  canvas.width = canvas.height = 0;
  return { blob, widthPt: base.width, heightPt: base.height };
}

export async function extractText(pdf, onProgress, indices) {
  const parts = [];
  const list = indices || Array.from({ length: pdf.numPages }, (_, k) => k);
  for (let n = 0; n < list.length; n++) {
    const i = list[n] + 1;
    onProgress?.((n + 1) / list.length);
    const page = await pdf.getPage(i);
    const tc = await page.getTextContent();
    let s = "";
    for (const it of tc.items) {
      if (!("str" in it)) continue;
      s += it.str;
      if (it.hasEOL) s += "\n";
    }
    parts.push(s.trim());
    if (i % 10 === 0) await yieldUI();
  }
  return parts.join("\n\n\f");
}

export function blobToDataUrl(blob) {
  return new Promise((res) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.readAsDataURL(blob);
  });
}
