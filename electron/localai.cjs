/* The AI on this PC, built into Soleth. llama.cpp's server ships with the app; the models don't: you pick one
   (or none) and it downloads from Hugging Face into Soleth's folder. One model runs at a time, only on this computer
   (127.0.0.1, with a random key), and it stops itself when it hasn't been used for a while so the graphics card rests.
   It speaks the same OpenAI-style API as LM Studio, so ai.cjs talks to it the same way ("builtin" as the address). */
const { app, ipcMain, BrowserWindow, net } = require("electron");
const { spawn, execFile } = require("node:child_process");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const netSock = require("node:net");

const HF = (process.env.GLANCE_MODEL_BASE || "https://huggingface.co").replace(/\/+$/, ""); // (the variable is for tests)
const GB = 1e9, GiB = 1024 ** 3;

// Small, medium, good, large: all can see pictures (the mmproj file), all Apache 2.0. Sizes are the exact bytes on Hugging Face.
const CATALOG = [
  { id: "gemma-4-e4b", tier: "Small", name: "Gemma 4 E4B", maker: "Google",
    blurb: "Quick everyday help: short questions, explanations, finding dates. Runs on most laptops.",
    repo: "lmstudio-community/gemma-4-E4B-it-GGUF", file: "gemma-4-E4B-it-Q4_K_M.gguf", size: 5335291936, mmproj: "mmproj-gemma-4-E4B-it-BF16.gguf", mmSize: 991551840 },
  { id: "qwen3.5-9b", tier: "Medium", name: "Qwen3.5 9B", maker: "Alibaba",
    blurb: "Fast and strong at reasoning. A good all-rounder for normal 16 GB laptops.",
    repo: "lmstudio-community/Qwen3.5-9B-GGUF", file: "Qwen3.5-9B-Q4_K_M.gguf", size: 5627044256, mmproj: "mmproj-Qwen3.5-9B-BF16.gguf", mmSize: 921704480 },
  { id: "gemma-4-12b", tier: "Good", name: "Gemma 4 12B", maker: "Google",
    blurb: "The best balance: documents, letters and natural writing in many languages.",
    repo: "lmstudio-community/gemma-4-12B-it-QAT-GGUF", file: "gemma-4-12B-it-QAT-Q4_0.gguf", size: 6975879008, mmproj: "mmproj-gemma-4-12B-it-QAT-BF16.gguf", mmSize: 175115328 },
  { id: "gemma-4-26b", tier: "Large", name: "Gemma 4 26B", maker: "Google", moe: true,
    blurb: "The smartest here, and quick for its size. For gaming laptops and strong PCs.",
    repo: "lmstudio-community/gemma-4-26B-A4B-it-QAT-GGUF", file: "gemma-4-26B-A4B-it-QAT-Q4_0.gguf", size: 14439363264, mmproj: "mmproj-gemma-4-26B-A4B-it-QAT-BF16.gguf", mmSize: 1194827840 },
];
if (process.env.GLANCE_TEST_CATALOG) CATALOG.splice(0, CATALOG.length, ...JSON.parse(fs.readFileSync(process.env.GLANCE_TEST_CATALOG, "utf8"))); // tests: tiny stand-in files
const CTX = 16384; // enough for a page or two of text, a picture and the chat so far
const byId = (id) => CATALOG.find((m) => m.id === id);
// The model picked here. While Soleth uses your own AI app instead, ai.model is that app's model and Soleth's pick waits in builtinModel.
const chosen = (ai) => (ai.baseUrl === "builtin" ? ai.model : ai.builtinModel) || "";
const choose = (ai, id) => (ai.baseUrl === "builtin" ? { ...ai, model: id } : { ...ai, builtinModel: id });

let getSettings = () => ({}), patchSettings = async () => {};
const modelsRoot = () => process.env.GLANCE_MODELS_DIR || path.join(app.getPath("userData"), "models");
const modelDir = (id) => path.join(modelsRoot(), id);
const engineExe = () => process.env.GLANCE_FAKE_LLAMA ? process.execPath
  : app.isPackaged ? path.join(process.resourcesPath, "llama", "llama-server.exe") : path.join(__dirname, "..", "vendor", "llama", "llama-server.exe");
const engineArgs = (args) => process.env.GLANCE_FAKE_LLAMA ? [process.env.GLANCE_FAKE_LLAMA, ...args] : args;
const engineEnv = () => process.env.GLANCE_FAKE_LLAMA ? { ...process.env, ELECTRON_RUN_AS_NODE: "1" } : process.env;

/* ---------- what this PC has ---------- */
const lmStudioDir = () => {
  try { const s = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".lmstudio", "settings.json"), "utf8")); if (s.downloadsFolder) return s.downloadsFolder; } catch {}
  return path.join(os.homedir(), ".lmstudio", "models");
};
const sizeOf = (p) => { try { return fs.statSync(p).size; } catch { return -1; } };
/** Where a model's two files are: Soleth's folder, or the same files LM Studio already downloaded (used where they are). */
function filesOf(m) {
  if (process.env.GLANCE_NO_LMSTUDIO !== "1") {
    const lm = path.join(lmStudioDir(), ...m.repo.split("/"));
    const a = path.join(lm, m.file), b = path.join(lm, m.mmproj);
    const near = (p, n) => { const x = sizeOf(p); return x > 0 && Math.abs(x - n) <= n * 0.01; }; // an earlier upload of the same model is fine
    if (near(a, m.size) && near(b, m.mmSize)) return { model: a, mmproj: b, source: "lmstudio" };
  }
  const a = path.join(modelDir(m.id), m.file), b = path.join(modelDir(m.id), m.mmproj);
  if (sizeOf(a) === m.size && sizeOf(b) === m.mmSize) return { model: a, mmproj: b, source: "app" };
  return null;
}
const installedIds = () => CATALOG.filter((m) => filesOf(m)).map((m) => m.id);

// Graphics cards that are part of the processor share its memory; a separate card has its own.
const integrated = (name) => !/NVIDIA|GeForce|RTX|GTX|Quadro|Radeon\s*RX|Radeon\s*Pro|Arc\(TM\)\s*[AB]\d|Arc\s+[AB]\d/i.test(name);
let hwCache = null, hwAt = 0;
async function hardware(force) {
  if (hwCache && !force && Date.now() - hwAt < 5 * 60000) return hwCache;
  if (process.env.GLANCE_FAKE_HW) { hwCache = JSON.parse(process.env.GLANCE_FAKE_HW); hwAt = Date.now(); return hwCache; }
  const gpus = await new Promise((resolve) => {
    if (!fs.existsSync(engineExe())) return resolve([]);
    execFile(engineExe(), engineArgs(["--list-devices"]), { timeout: 20000, windowsHide: true, env: engineEnv() }, (_err, out, errOut) => {
      const list = [];
      for (const line of String(out || "") .concat("\n", String(errOut || "")).split(/\r?\n/)) {
        const m = line.match(/^\s*(\w+\d+):\s*(.+?)\s*\((\d+)\s*MiB,\s*(\d+)\s*MiB free\)/);
        if (m) list.push({ dev: m[1], name: m[2], vram: +m[3] * 1048576, free: +m[4] * 1048576, integrated: integrated(m[2]) });
      }
      resolve(list);
    });
  });
  let disk = null;
  try { fs.mkdirSync(modelsRoot(), { recursive: true }); const st = await fsp.statfs(modelsRoot()); disk = st.bavail * st.bsize; } catch {}
  hwCache = { ram: os.totalmem(), gpus, disk, cpu: os.cpus()?.[0]?.model?.trim() || "" };
  hwAt = Date.now();
  return hwCache;
}
const bestGpu = (hw) => [...(hw.gpus || [])].filter((g) => !g.integrated).sort((a, b) => b.vram - a.vram)[0] || null;
const igpu = (hw) => (hw.gpus || []).find((g) => g.integrated) || null;

/** How well a model will run here: great / ok / slow / no, in words. */
function fit(m, hw) {
  const need = (m.size + m.mmSize) / GiB + 1.5; // the model, plus room for what it's reading
  const card = bestGpu(hw), vram = card ? card.vram / GiB : 0;
  const ram = hw.ram / GiB, spare = Math.max(0, ram - 5); // Windows and your other apps keep some
  const gb = (x) => `${Math.ceil(x)} GB`;
  if (hw.disk != null && !filesOf(m) && hw.disk < m.size + m.mmSize + 1 * GB) return { level: "no", text: `Not enough free disk space (needs ${gb((m.size + m.mmSize) / GB)})` };
  if (vram >= need) return { level: "great", text: "Runs smoothly on your graphics card" };
  if (vram && vram + spare >= need) return m.moe ? { level: "ok", text: "Works, with the graphics card and memory together" } : { level: "ok", text: "Works, partly on the processor, so a bit slower" };
  if (spare >= need) return igpu(hw) ? { level: "slow", text: "Works on the built-in graphics, but slowly" } : { level: "slow", text: "Works on the processor only, slowly" };
  return { level: "no", text: `Too big for this PC (needs about ${gb(need + 5)} of memory)` };
}
/** The model to suggest: the biggest one that runs fully on the graphics card, or else the smallest that works at all. */
function recommend(hw) {
  const fits = CATALOG.map((m) => ({ m, f: fit(m, hw) }));
  return (fits.filter((x) => x.f.level === "great").at(-1)
    || fits.filter((x) => x.f.level === "ok").at(0) || fits.filter((x) => x.f.level === "slow").at(0))?.m.id || null;
}

/* ---------- downloads ---------- */
const downloads = new Map(); // id -> { done, total, ctrl, error }
const failed = new Map(); // id -> last error, until the next try
let lastSent = 0, pendingTimer = null;
function changed(now) {
  if (now) { clearTimeout(pendingTimer); pendingTimer = null; lastSent = Date.now(); return broadcastInfo(); }
  if (pendingTimer) return;
  const wait = Math.max(0, 250 - (Date.now() - lastSent));
  pendingTimer = setTimeout(() => { pendingTimer = null; lastSent = Date.now(); broadcastInfo(); }, wait);
}
async function download(id) {
  const m = byId(id);
  if (!m) return { ok: false, error: "unknown" };
  if (downloads.has(id) || filesOf(m)) return { ok: true };
  const hw = await hardware();
  const dir = modelDir(id);
  fs.mkdirSync(dir, { recursive: true });
  const job = { done: 0, total: m.size + m.mmSize, ctrl: new AbortController() };
  if (hw.disk != null && hw.disk < job.total - partBytes(m) + 0.5 * GB) { failed.set(id, `Not enough free disk space: it needs ${(job.total / GB).toFixed(1)} GB.`); changed(true); return { ok: false, error: "disk" }; }
  downloads.set(id, job); failed.delete(id); changed(true);
  try {
    for (const [file, size] of [[m.mmproj, m.mmSize], [m.file, m.size]]) await fetchFile(`${HF}/${m.repo}/resolve/main/${file}?download=true`, path.join(dir, file), size, job);
    downloads.delete(id);
    hwCache = null; // less disk now
    const s = getSettings().ai || {};
    if (!byId(chosen(s)) || !filesOf(byId(chosen(s)))) await patchSettings({ ai: choose(s, id) }); // the first one becomes the one in use
    changed(true);
    // ready to use: start it now (it also measures its speed once), so the first question doesn't wait
    const ai = getSettings().ai || {};
    if (ai.baseUrl === "builtin" && ai.localOn !== false && chosen(ai) === id && !server && !getSettings().shii?.claude) start(id).catch(() => {});
    return { ok: true };
  } catch (e) {
    downloads.delete(id);
    if (job.ctrl.signal.aborted) { for (const f of [m.file, m.mmproj]) fs.rmSync(path.join(dir, f + ".part"), { force: true }); }
    else failed.set(id, /ENOSPC/.test(String(e.code || e.message)) ? "The disk is full." : /fetch|network|ERR_|ECONN|ETIMEDOUT|ENOTFOUND/i.test(String(e.message)) ? "The download stopped: no internet connection. Try again to continue where it stopped." : `The download didn't work (${String(e.message || e).slice(0, 120)}). Try again.`);
    changed(true);
    return { ok: false, error: job.ctrl.signal.aborted ? "cancelled" : "failed" };
  }
}
const partBytes = (m) => [m.file, m.mmproj].reduce((n, f) => n + Math.max(0, sizeOf(path.join(modelDir(m.id), f + ".part"))) + Math.max(0, sizeOf(path.join(modelDir(m.id), f))), 0);
async function fetchFile(url, dest, size, job) {
  if (sizeOf(dest) === size) { job.done += size; return; }
  const part = dest + ".part";
  let have = Math.max(0, sizeOf(part));
  if (have > size) { fs.rmSync(part, { force: true }); have = 0; }
  const res = await net.fetch(url, { headers: have ? { Range: `bytes=${have}-` } : {}, signal: job.ctrl.signal, redirect: "follow" });
  if (res.status === 200 && have) have = 0; // the server sent it all again: start over
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  job.done += have;
  const out = fs.createWriteStream(part, { flags: have ? "a" : "w" });
  try {
    for await (const chunk of res.body) {
      if (!out.write(chunk)) await new Promise((r) => out.once("drain", r));
      job.done += chunk.length;
      changed();
    }
  } finally { await new Promise((r) => out.end(r)); }
  if (sizeOf(part) !== size) { fs.rmSync(part, { force: true }); throw new Error("the file arrived incomplete"); }
  fs.renameSync(part, dest);
}
function cancel(id) { downloads.get(id)?.ctrl.abort(); return { ok: true }; }
async function remove(id) {
  const m = byId(id);
  if (!m) return { ok: false };
  const f = filesOf(m);
  if (f?.source === "lmstudio") return { ok: false, error: "lmstudio" }; // LM Studio's own copy: not ours to delete
  if (server?.id === id) await stop();
  fs.rmSync(modelDir(id), { recursive: true, force: true });
  failed.delete(id); hwCache = null;
  const s = getSettings().ai || {};
  if (chosen(s) === id) await patchSettings({ ai: choose(s, installedIds()[0] || "") });
  changed(true);
  return { ok: true };
}

/* ---------- the server ---------- */
let server = null; // { proc, port, key, id, ready, err }
let state = "off", lastError = "", lastUse = 0, inflight = 0;
const speeds = {}; // id -> words a second on this PC
const speedFile = () => path.join(modelsRoot(), "speeds.json");
try { Object.assign(speeds, JSON.parse(fs.readFileSync(speedFile(), "utf8"))); } catch {}
const freePort = () => new Promise((resolve, reject) => { const s = netSock.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); }); s.on("error", reject); });
const code = (c, detail) => Object.assign(new Error(detail || c), { code: c });

// One start at a time: switching the AI on and sending a message right after used to start two engines at once
// (the second never knew about the first while it was still getting ready), which failed or ran out of memory.
let starting = null; // { id, p }
function start(id) {
  if (server && server.id === id && state !== "error") return server.ready;
  if (starting && starting.id === id) return starting.p;
  const p = startNow(id).finally(() => { if (starting?.p === p) starting = null; });
  starting = { id, p };
  return p;
}
async function startNow(id) {
  if (starting && starting.id !== id) await starting.p.catch(() => {});
  if (server && server.id === id && state !== "error") return server.ready;
  await stop();
  const m = byId(id), files = m && filesOf(m);
  if (!files) throw code("local-none");
  if (!fs.existsSync(engineExe())) throw code("local-engine", "The AI engine is missing from Soleth's folder. Reinstall Soleth.");
  const hw = await hardware();
  const card = bestGpu(hw) || igpu(hw);
  const port = await freePort(), key = crypto.randomBytes(18).toString("hex");
  const args = ["-m", files.model, "--mmproj", files.mmproj, "--host", "127.0.0.1", "--port", String(port), "--api-key", key, "--no-webui",
    "-c", String(CTX), "-np", "1", "--jinja", "--reasoning-format", "deepseek", "--device", card ? card.dev : "none"];
  const proc = spawn(engineExe(), engineArgs(args), { cwd: path.dirname(engineExe()), windowsHide: true, env: engineEnv() });
  const s = { proc, port, key, id, err: "" };
  server = s; state = "loading"; lastError = ""; changed(true);
  proc.stderr?.setEncoding("utf8"); proc.stdout?.setEncoding("utf8");
  const tail = (d) => { s.err = (s.err + d).slice(-4000); };
  proc.stderr?.on("data", tail); proc.stdout?.on("data", tail);
  s.ready = new Promise((resolve, reject) => {
    let done = false;
    const fail = (why) => { if (done) return; done = true; clearInterval(poll); reject(code("local-engine", why)); };
    proc.on("exit", (c) => {
      if (server === s) { server = null; state = done ? "off" : "error"; if (!done) lastError = explain(s.err, c); changed(true); }
      fail(explain(s.err, c));
    });
    proc.on("error", (e) => fail(String(e.message || e)));
    const t0 = Date.now();
    const poll = setInterval(async () => {
      if (done) return;
      if (Date.now() - t0 > 240000) { fail("It took too long to load."); try { proc.kill(); } catch {} return; }
      try {
        const r = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1500) });
        if (r.ok) { done = true; clearInterval(poll); state = "on"; lastUse = Date.now(); changed(true); resolve(); if (!speeds[id]) measure(s).catch(() => {}); }
      } catch {}
    }, 400);
  });
  return s.ready;
}
function explain(err, exitCode) {
  const t = String(err || "");
  if (/out of memory|ErrorOutOfDeviceMemory|failed to allocate|cudaMalloc|bad_alloc/i.test(t)) return "Not enough memory for this model. Close other apps, or pick a smaller model.";
  if (/failed to load model|error loading model|invalid magic|gguf/i.test(t)) return "The model file couldn't be read. Remove it and download it again.";
  return `It stopped unexpectedly${exitCode != null ? ` (code ${exitCode})` : ""}.`;
}
async function stop() {
  const s = server;
  server = null;
  if (s) { try { s.proc.kill(); } catch {} }
  if (state !== "off") { state = "off"; changed(true); }
}
/** A short answer right after loading, to tell you how fast this model is on your PC. */
async function measure(s) {
  const r = await fetch(`http://127.0.0.1:${s.port}/v1/chat/completions`, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${s.key}` }, signal: AbortSignal.timeout(60000),
    body: JSON.stringify({ messages: [{ role: "user", content: "Write two short sentences about the sea." }], max_tokens: 60, temperature: 0.7, chat_template_kwargs: { enable_thinking: false } }),
  });
  const j = await r.json();
  const tps = j.timings?.predicted_per_second;
  if (tps) { speeds[s.id] = Math.max(1, Math.round(tps * 0.75)); try { fs.writeFileSync(speedFile(), JSON.stringify(speeds)); } catch {} changed(true); }
}

/** For ai.cjs: the address of the running model, starting it first if needed. send() can tell the chat it's waking up. */
async function ensure(send) {
  const ai = getSettings().ai || {};
  if (ai.localOn === false) throw code("local-off");
  const ids = installedIds();
  const id = ids.includes(chosen(ai)) ? chosen(ai) : ids[0];
  if (!id) throw code("local-none");
  if (!(server && server.id === id && state === "on")) { send?.({ activity: "Waking up the AI on this PC" }); await start(id); }
  lastUse = Date.now();
  return { base: `http://127.0.0.1:${server.port}/v1`, key: server.key, id };
}
/** For ai.cjs: the running model only (never starts one), e.g. for describing captures in the background. */
const running = () => (server && state === "on" ? { base: `http://127.0.0.1:${server.port}/v1`, key: server.key, id: server.id } : null);
const busy = (d) => { inflight = Math.max(0, inflight + d); lastUse = Date.now(); };
function models() {
  const ids = installedIds();
  // "loaded" = running right now (Soleth's spontaneous remarks never start it)
  return ids.map((id) => ({ id, name: byId(id).name, vision: true, loaded: server?.id === id && state === "on", builtin: true }));
}

// Rests the graphics card: after the chosen idle time the model is unloaded (it wakes up by itself when asked again).
setInterval(() => {
  const min = Number(getSettings().ai?.idleMin ?? 15);
  if (state === "on" && min > 0 && !inflight && Date.now() - lastUse > min * 60000) stop();
}, Number(process.env.GLANCE_IDLE_TICK_MS) || 30000).unref?.();

/* ---------- what the pages see ---------- */
async function info(force) {
  const hw = await hardware(force);
  const ai = getSettings().ai || {};
  const rec = recommend(hw);
  return {
    engine: fs.existsSync(engineExe()),
    hw: { ram: hw.ram, disk: hw.disk, gpu: bestGpu(hw) ? { name: bestGpu(hw).name, vram: bestGpu(hw).vram } : null, igpu: igpu(hw)?.name || null },
    on: ai.localOn !== false, active: chosen(ai), builtin: ai.baseUrl === "builtin", idleMin: Number(ai.idleMin ?? 15),
    state, error: lastError, running: server?.id || null,
    models: CATALOG.map((m) => {
      const f = filesOf(m), d = downloads.get(m.id);
      return { id: m.id, tier: m.tier, name: m.name, maker: m.maker, blurb: m.blurb, bytes: m.size + m.mmSize, fit: fit(m, hw), recommended: m.id === rec,
        installed: !!f, source: f?.source || null, downloading: d ? { done: d.done, total: d.total } : null, error: failed.get(m.id) || "", speed: speeds[m.id] || null };
    }),
  };
}
function broadcastInfo() {
  info().then((i) => { for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send("local:changed", i); }).catch(() => {});
}

async function power(on) {
  const ai = getSettings().ai || {};
  await patchSettings({ ai: { ...ai, localOn: !!on } });
  if (!on) await stop();
  else if (ai.baseUrl === "builtin") { const ids = installedIds(); const id = ids.includes(chosen(ai)) ? chosen(ai) : ids[0]; if (id) start(id).catch(() => {}); }
  changed(true);
  return info();
}
async function use(id) {
  if (!filesOf(byId(id) || {})) return info();
  const ai = getSettings().ai || {};
  await patchSettings({ ai: { ...ai, model: id, localOn: true, baseUrl: "builtin" } });
  start(id).catch(() => {});
  changed(true);
  return info();
}

function register(opts) {
  getSettings = opts.getSettings; patchSettings = opts.patchSettings;
  ipcMain.handle("local:info", (_e, force) => info(!!force));
  ipcMain.handle("local:download", (_e, id) => { download(id); return true; }); // progress comes as "local:changed"
  ipcMain.handle("local:cancel", (_e, id) => cancel(id));
  ipcMain.handle("local:remove", (_e, id) => remove(id));
  ipcMain.handle("local:use", (_e, id) => use(id));
  ipcMain.handle("local:power", (_e, on) => power(on));
  ipcMain.handle("local:idle", async (_e, min) => { await patchSettings({ ai: { ...(getSettings().ai || {}), idleMin: Number(min) } }); changed(true); return true; });
  app.on("will-quit", () => { try { server?.proc.kill(); } catch {} });
}

module.exports = { register, ensure, running, busy, models, stop, info, CATALOG };
