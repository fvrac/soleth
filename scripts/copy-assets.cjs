// Bundles the PDF engine's resources and the OCR engine + languages, so none of them ever needs the internet.
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const nm = (...p) => path.join(root, "node_modules", ...p);

// PDF.js runtime resources for the PDF reader (fonts, cmaps, image decoders, icons)
const pdfjs = path.join(root, "public", "pdfjs");
fs.rmSync(pdfjs, { recursive: true, force: true });
for (const [from, to] of Object.entries({ cmaps: "cmaps", standard_fonts: "standard_fonts", wasm: "wasm", iccs: "iccs", "web/images": "images" })) {
  const s = nm("pdfjs-dist", from);
  if (fs.existsSync(s)) fs.cpSync(s, path.join(pdfjs, to), { recursive: true });
}
console.log("Copied PDF.js resources to public/pdfjs");

const ocr = path.join(root, "public", "ocr");
fs.rmSync(ocr, { recursive: true, force: true });
fs.mkdirSync(path.join(ocr, "lang"), { recursive: true });
fs.copyFileSync(nm("tesseract.js", "dist", "worker.min.js"), path.join(ocr, "worker.min.js"));
for (const f of ["tesseract-core-lstm.wasm.js", "tesseract-core-simd-lstm.wasm.js", "tesseract-core-relaxedsimd-lstm.wasm.js"]) {
  fs.copyFileSync(nm("tesseract.js-core", f), path.join(ocr, f));
}
for (const lang of ["eng", "rus", "tur", "deu"]) {
  fs.copyFileSync(nm("@tesseract.js-data", lang, "4.0.0_best_int", `${lang}.traineddata.gz`), path.join(ocr, "lang", `${lang}.traineddata.gz`));
}
console.log("Copied OCR engine + languages to public/ocr");

// (No translation engine since 2.11: remove an old copy.)
fs.rmSync(path.join(root, "public", "bergamot"), { recursive: true, force: true });

// (The speech engine runtime is bundled by Vite from onnxruntime-web; nothing to copy. Remove an old copy.)
fs.rmSync(path.join(root, "public", "ort"), { recursive: true, force: true });
