import { createWorker } from "tesseract.js";
import {
  StandardFonts, TextRenderingMode, beginText, endText, setFontAndSize, setTextMatrix,
  setCharacterSqueeze, setTextRenderingMode, showText, pushGraphicsState, popGraphicsState,
} from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import * as pdfjs from "pdfjs-dist";
import { loadLib, openForRender } from "./pdfout.js";
import { yieldUI } from "./ui.js";

// Everything is served from inside the app (public/ocr) — no CDN, no network.
const local = (p) => new URL(`./ocr/${p}`, location.href).href;

export const OCR_LANGS = [
  { id: "eng", label: "English" },
  { id: "rus", label: "Russian" },
  { id: "tur", label: "Turkish" },
  { id: "deu", label: "German" },
];

const OCR_DPI = 300;

export class OcrCancelled extends Error {}

/** True if the page already has real (selectable) text. */
export async function pageHasText(pdf, index) {
  const page = await pdf.getPage(index + 1);
  const tc = await page.getTextContent();
  const chars = tc.items.reduce((n, it) => n + (it.str ? it.str.trim().length : 0), 0);
  return chars > 15;
}

/** Quick check used when a file opens: does it look like a scan (no text on the first pages)? */
export async function looksScanned(pdf) {
  const n = Math.min(pdf.numPages, 3);
  for (let i = 0; i < n; i++) if (await pageHasText(pdf, i)) return false;
  return true;
}

async function renderForOcr(pdf, index) {
  const page = await pdf.getPage(index + 1);
  let scale = OCR_DPI / 72;
  const base = page.getViewport({ scale: 1 });
  const maxPx = 24e6; // keep memory sane on huge pages
  if (base.width * base.height * scale * scale > maxPx) scale = Math.sqrt(maxPx / (base.width * base.height));
  const vp = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(vp.width);
  canvas.height = Math.round(vp.height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, canvas, viewport: vp, annotationMode: pdfjs.AnnotationMode.ENABLE_STORAGE }).promise;
  return { canvas, vp };
}

function* wordsOf(data) {
  for (const block of data.blocks || []) {
    for (const para of block.paragraphs || []) {
      for (const line of para.lines || []) {
        const words = line.words || [];
        for (let i = 0; i < words.length; i++) yield { word: words[i], line, last: i === words.length - 1 };
      }
    }
  }
}

/**
 * Adds an invisible, selectable text layer to scanned pages.
 * opts: { pages: number[], langs: string[], skipText: boolean, password, onProgress(frac, msg), signal: { cancelled } }
 */
export async function ocrPdf(bytes, opts) {
  const { pages, langs, skipText = true, password, onProgress, signal = {} } = opts;
  const stats = { recognized: 0, skipped: 0, words: 0 };
  const pdf = await openForRender(bytes, password);
  const doc = await loadLib(bytes);

  // A Unicode font so Cyrillic, Turkish and German characters copy correctly.
  let font;
  const sys = await window.api.systemFont();
  if (sys) {
    doc.registerFontkit(fontkit);
    font = await doc.embedFont(sys, { subset: true });
  } else {
    font = await doc.embedFont(StandardFonts.Helvetica);
  }

  onProgress?.(0, "Starting the text recognizer…");
  const total = pages.length;
  let current = 0;
  const worker = await createWorker(langs.join("+"), 1 /* LSTM only */, {
    workerPath: local("worker.min.js"),
    corePath: local(""),
    langPath: local("lang"),
    workerBlobURL: false,
    cacheMethod: "none",
    gzip: true,
    logger: (m) => {
      if (m.status === "recognizing text") onProgress?.((current + m.progress) / total, `Page ${pages[current] + 1} · reading text ${Math.round(m.progress * 100)}%`);
    },
  });

  try {
    const docPages = doc.getPages();
    for (current = 0; current < total; current++) {
      if (signal.cancelled) throw new OcrCancelled();
      const index = pages[current];
      onProgress?.(current / total, `Page ${index + 1} of ${pdf.numPages}`);
      if (skipText && (await pageHasText(pdf, index))) { stats.skipped++; continue; }

      const { canvas, vp } = await renderForOcr(pdf, index);
      const { data } = await worker.recognize(canvas, {}, { blocks: true });
      canvas.width = canvas.height = 0;
      if (signal.cancelled) throw new OcrCancelled();

      const page = docPages[index];
      const key = page.node.newFontDictionary(font.name, font.ref);
      const ops = [pushGraphicsState(), beginText(), setTextRenderingMode(TextRenderingMode.Invisible), setFontAndSize(key, 1)];
      let count = 0;
      for (const { word, line, last } of wordsOf(data)) {
        const text = (word.text || "").trim();
        if (!text || word.confidence < 20) continue;
        const { x0, y0, x1, y1 } = word.bbox;
        // Baseline at this word (Tesseract gives one per line); fall back to the box bottom.
        let by = y1;
        const bl = line.baseline;
        if (bl && bl.x1 !== bl.x0) by = bl.y0 + ((bl.y1 - bl.y0) * (x0 - bl.x0)) / (bl.x1 - bl.x0);
        if (by < y0 || by > y1 + (y1 - y0)) by = y1;
        const p0 = vp.convertToPdfPoint(x0, by);
        const p1 = vp.convertToPdfPoint(x1, by);
        const pt = vp.convertToPdfPoint(x0, y0);
        const dx = p1[0] - p0[0], dy = p1[1] - p0[1];
        const len = Math.hypot(dx, dy);
        if (len < 0.5) continue;
        const ux = dx / len, uy = dy / len;
        // Height from baseline to top of the word ≈ 0.72 em for typical fonts.
        const capH = Math.abs((pt[0] - p0[0]) * -uy + (pt[1] - p0[1]) * ux);
        const size = Math.max(2, capH / 0.72);
        const shown = last ? text : text + " ";
        let encoded;
        try { encoded = font.encodeText(shown); } catch { continue; }
        const natural = font.widthOfTextAtSize(text, size);
        const squeeze = natural > 0 ? Math.max(10, Math.min(400, (len / natural) * 100)) : 100;
        ops.push(
          setTextMatrix(ux * size, uy * size, -uy * size, ux * size, p0[0], p0[1]),
          setCharacterSqueeze(squeeze),
          showText(encoded)
        );
        count++;
      }
      ops.push(endText(), popGraphicsState());
      if (count) page.pushOperators(...ops);
      stats.words += count;
      stats.recognized++;
      await yieldUI();
    }
  } finally {
    await worker.terminate().catch(() => {});
    await pdf.loadingTask.destroy();
  }
  onProgress?.(1, "Saving…");
  return { bytes: await doc.save(), stats };
}
