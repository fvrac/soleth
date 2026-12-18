// Hidden helper window: runs Tesseract for languages Windows' OCR doesn't have.
import { recognizeTesseract } from "./ocr.js";

let queue = Promise.resolve();
window.api.onWorkerOcr(({ id, png, langs }) => {
  queue = queue.then(async () => {
    try {
      const r = await recognizeTesseract(new Blob([png], { type: "image/png" }), langs);
      await window.api.workerDone(id, { lines: r.lines }, null);
    } catch (e) {
      await window.api.workerDone(id, null, String(e?.message || e));
    }
  });
});
