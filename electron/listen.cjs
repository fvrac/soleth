// "Hey Jarvis" for Soleth: a small wake-word pack (about 6 MB, downloaded once) and the process that listens.
// The mic itself is opened in Soleth's window; its samples go straight to the listening process (a MessagePort),
// never through Soleth's main thread. Settings: settings.listen = { wake, phrase, sensitivity, button }.
const { app, ipcMain, utilityProcess, MessageChannelMain, BrowserWindow } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const crypto = require("node:crypto");
const { execFile } = require("node:child_process");

const KWS_URL = "https://github.com/k2-fsa/sherpa-onnx/releases/download/kws-models/sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01.tar.bz2";
const KWS_SHA = "f170013b4716e41b62b9bfd809687c207cef798ef9bc6534d524e17af9b6561a";
const KWS_NAME = "sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01";
const VAD_URL = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx";
const VAD_SHA = "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6";
const SIZE = 17626723 + 643854;

const root = () => process.env.GLANCE_LISTEN_DIR || path.join(app.getPath("userData"), "voice-models", "wake");
const kwsDir = () => path.join(root(), "kws");
const vadModel = () => path.join(root(), "silero_vad.onnx");
const FILES = ["encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt"];
const installed = () => FILES.every((f) => fs.existsSync(path.join(kwsDir(), f))) && fs.existsSync(vadModel());

let job = null, proc = null, procReady = null, getSettings = () => ({}), sendAll = () => {};
const status = () => ({ installed: installed(), downloading: job ? { done: job.done, total: job.total } : null, running: !!proc });

async function fetchTo(url, dest, sha) {
  const r = await fetch(url, { headers: { "User-Agent": "Soleth/2 (wake word download)" }, signal: job.abort.signal });
  if (!r.ok) throw new Error(`Download failed (${r.status})`);
  const hash = crypto.createHash("sha256"), out = fs.createWriteStream(dest);
  for await (const chunk of r.body) { hash.update(chunk); job.done += chunk.length; job.tick(); if (!out.write(chunk)) await new Promise((res) => out.once("drain", res)); }
  await new Promise((res, rej) => out.end((e) => (e ? rej(e) : res())));
  if (hash.digest("hex") !== sha) { await fsp.rm(dest, { force: true }); throw new Error("The download was damaged. Try again."); }
}
async function download(onProgress) {
  const tmp = path.join(os.tmpdir(), "glance-wake-" + Date.now());
  await fsp.mkdir(tmp, { recursive: true });
  try {
    job.total = SIZE;
    await fsp.mkdir(root(), { recursive: true });
    if (!fs.existsSync(vadModel())) await fetchTo(VAD_URL, vadModel() + ".partial", VAD_SHA).then(() => fsp.rename(vadModel() + ".partial", vadModel()));
    else job.done += 643854;
    if (!FILES.every((f) => fs.existsSync(path.join(kwsDir(), f)))) {
      const arc = path.join(tmp, "kws.tar.bz2");
      await fetchTo(KWS_URL, arc, KWS_SHA);
      // Windows' own tar unpacks it (only the small int8 files are kept)
      const want = ["encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx", "decoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx", "joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx", "tokens.txt"];
      const tar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
      await new Promise((res, rej) => execFile(tar, ["-xjf", arc, "-C", tmp, ...want.map((f) => KWS_NAME + "/" + f)], { windowsHide: true }, (e) => (e ? rej(new Error("Couldn't unpack the wake word pack.")) : res())));
      await fsp.mkdir(kwsDir(), { recursive: true });
      for (let i = 0; i < want.length; i++) await fsp.copyFile(path.join(tmp, KWS_NAME, want[i]), path.join(kwsDir(), FILES[i]));
    }
  } finally { fsp.rm(tmp, { recursive: true, force: true }).catch(() => {}); }
}

function cfg() {
  const l = getSettings().listen || {};
  return { kwsDir: kwsDir(), vadModel: vadModel(), tmpDir: app.getPath("temp"), phrase: (l.phrase || "hey jarvis").trim(), sensitivity: l.sensitivity || "normal" };
}
// The listening process starts when Soleth's window asks for it, and is set up again when the phrase changes.
function ensureProc() {
  if (procReady) return procReady;
  proc = utilityProcess.fork(path.join(__dirname, "listen-proc.cjs"), [], { serviceName: "Soleth listening", stdio: "ignore" });
  procReady = new Promise((res, rej) => {
    const onMsg = (m) => { if (m.type === "ready") res(proc); if (m.type === "error") rej(new Error(m.error)); };
    proc.on("message", onMsg);
    proc.once("exit", () => { proc = null; procReady = null; rej(new Error("The listening process stopped.")); });
    proc.postMessage({ type: "setup", cfg: cfg() });
  });
  procReady.catch(() => { try { proc?.kill(); } catch {} proc = null; procReady = null; });
  return procReady;
}
function stopProc() { try { proc?.kill(); } catch {} proc = null; procReady = null; }

function register({ settings, send }) {
  getSettings = settings; sendAll = send;
  ipcMain.handle("listen:status", () => status());
  ipcMain.handle("listen:download", async () => {
    if (job) return { ok: false, error: "busy" };
    job = { done: 0, total: SIZE, abort: new AbortController(), last: 0, tick() { const n = Date.now(); if (n - this.last > 200) { this.last = n; sendAll("listen:progress", status()); } } };
    try { await download(); return { ok: true }; }
    catch (e) { return { ok: false, error: job.abort.signal.aborted ? "cancelled" : e.message }; }
    finally { job = null; sendAll("listen:progress", status()); }
  });
  ipcMain.handle("listen:cancel", () => job?.abort.abort());
  // Soleth's window wants to hear: a fresh line to the listening process
  ipcMain.handle("listen:connect", async (e) => {
    if (!installed()) return { ok: false, error: "missing" };
    try {
      const p = await ensureProc();
      const { port1, port2 } = new MessageChannelMain();
      p.postMessage({ type: "port" }, [port1]);
      e.sender.postMessage("listen:port", null, [port2]);
      return { ok: true };
    } catch (err) { return { ok: false, error: err.message }; }
  });
  ipcMain.handle("listen:release", () => stopProc());
}
// the phrase or sensitivity changed: the next connect sets it up again
function settingsChanged(before, after) {
  const a = before || {}, b = after || {};
  if (a.phrase !== b.phrase || a.sensitivity !== b.sensitivity) { stopProc(); sendAll("listen:restart", {}); }
}
module.exports = { register, settingsChanged, status, stop: stopProc };
