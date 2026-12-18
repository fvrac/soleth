// Voice typing for Soleth: Whisper "small.en" (English), run on this computer (see src/voice-worker.js).
// The only network access here is the one-time model download, after you click "Download".
// Files come from Hugging Face (onnx-community/whisper-small.en) and are checked against their SHA-256.
const { app, ipcMain } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const crypto = require("node:crypto");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const REPO = "onnx-community/whisper-small.en"; // English-only: more accurate for English
const MODEL_ID = "whisper-small.en";
const HEADERS = { "User-Agent": "Soleth-Capture/1.0 (offline speech model download)" };
const COMMON = ["config.json", "generation_config.json", "preprocessor_config.json", "tokenizer.json", "tokenizer_config.json", "special_tokens_map.json", "added_tokens.json"];
// gpu = WebGPU (fast, fp16 encoder); cpu = fallback when there is no usable GPU
const VARIANTS = {
  gpu: ["onnx/encoder_model_fp16.onnx", "onnx/decoder_model_merged_q4.onnx"],
  cpu: ["onnx/encoder_model_quantized.onnx", "onnx/decoder_model_merged_quantized.onnx"],
};

const root = () => process.env.GLANCE_VOICE_DIR || path.join(app.getPath("userData"), "voice-models"); // env: tests only
const modelDir = () => path.join(root(), MODEL_ID);

function installed(variant) {
  return [...COMMON, ...VARIANTS[variant]].every((f) => fs.existsSync(path.join(modelDir(), f)));
}
function status() {
  let bytes = 0;
  const walk = (d) => { try { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (!e.name.endsWith(".partial")) bytes += fs.statSync(p).size; } } catch {} };
  walk(modelDir());
  return { gpu: installed("gpu"), cpu: installed("cpu"), bytes, downloading: job ? { variant: job.variant, done: job.done, total: job.total } : null };
}

let job = null;
async function download(variant, onProgress) {
  const res = await fetch(`https://huggingface.co/api/models/${REPO}/tree/main?recursive=true`, { headers: HEADERS });
  if (!res.ok) throw new Error(`Hugging Face answered ${res.status}`);
  const tree = new Map((await res.json()).map((f) => [f.path, f]));
  const want = [...COMMON, ...VARIANTS[variant]].filter((f) => !fs.existsSync(path.join(modelDir(), f)));
  const meta = want.map((f) => { const t = tree.get(f); if (!t) throw new Error(`Missing ${f} on the server`); return { f, size: t.lfs?.size ?? t.size, sha: t.lfs?.oid || null }; });
  job.total = meta.reduce((a, m) => a + m.size, 0);
  for (const m of meta) {
    if (job.abort.signal.aborted) throw new Error("cancelled");
    const dest = path.join(modelDir(), m.f), tmp = dest + ".partial";
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    const r = await fetch(`https://huggingface.co/${REPO}/resolve/main/${m.f}`, { headers: HEADERS, signal: job.abort.signal });
    if (!r.ok) throw new Error(`Download failed (${r.status})`);
    const hash = crypto.createHash("sha256");
    const counter = new (require("node:stream").Transform)({ transform(chunk, _e, cb) { hash.update(chunk); job.done += chunk.length; onProgress(); cb(null, chunk); } });
    await pipeline(Readable.fromWeb(r.body), counter, fs.createWriteStream(tmp));
    if (m.sha && hash.digest("hex") !== m.sha) { await fsp.rm(tmp, { force: true }); throw new Error(`Checksum mismatch for ${m.f}`); }
    await fsp.rename(tmp, dest);
  }
}

function register(getWins) {
  const send = (ch, v) => { for (const w of getWins()) if (w && !w.isDestroyed()) w.webContents.send(ch, v); };
  ipcMain.handle("voice:status", () => status());
  ipcMain.handle("voice:download", async (_e, variant = "gpu") => {
    if (!VARIANTS[variant]) return { ok: false, error: "unknown" };
    if (job) return { ok: false, error: "busy" };
    job = { variant, done: 0, total: 0, abort: new AbortController() };
    let last = 0;
    const progress = () => { const now = Date.now(); if (now - last > 200) { last = now; send("voice:progress", status()); } };
    try { await download(variant, progress); return { ok: true }; }
    catch (err) { return { ok: false, error: job.abort.signal.aborted ? "cancelled" : String(err.message || err) }; }
    finally { job = null; send("voice:progress", status()); }
  });
  ipcMain.handle("voice:cancel", () => { job?.abort.abort(); });
  ipcMain.handle("voice:remove", async () => { job?.abort.abort(); await fsp.rm(modelDir(), { recursive: true, force: true }); send("voice:progress", status()); return status(); });
}

// app://glance/voice-models/whisper-small/<file>  →  the downloaded file (read-only)
function resolveFile(pathname) {
  const rel = decodeURIComponent(pathname.replace(/^\/voice-models\//, ""));
  const file = path.normalize(path.join(root(), rel));
  return file.startsWith(root() + path.sep) && fs.existsSync(file) ? file : null;
}

module.exports = { register, resolveFile, MODEL_ID };
