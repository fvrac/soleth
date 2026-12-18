// Soleth: an assistant on your screen, screenshots and a PDF reader.
const {
  app, BrowserWindow, Tray, Menu, globalShortcut, desktopCapturer, screen, ipcMain, nativeImage,
  clipboard, ClipboardItem, dialog, shell, protocol, net, nativeTheme, session, powerMonitor, Notification,
} = require("electron");
const path = require("node:path");
const fs = require("node:fs/promises");
const fss = require("node:fs");
const { pathToFileURL } = require("node:url");
const { spawn, execFile } = require("node:child_process");

app.setAppUserModelId("com.glance.capture"); // (the old id on purpose: Windows then treats Soleth as Glance's update)
Menu.setApplicationMenu(null);
// Soleth used to be called Glance: the first start moves the old data folder (settings, Spaces, models, reminders)
// to the new name. If it can't be moved (in use), Soleth simply keeps using the old folder.
{
  const appData = app.getPath("appData"), now = path.join(appData, "Soleth"), old = path.join(appData, "Glance");
  // (Electron has already made an empty folder for the new name by now: that one may go)
  const empty = (d) => { try { return fss.readdirSync(d).length === 0; } catch { return true; } };
  if (path.resolve(app.getPath("userData")) === path.resolve(now) && fss.existsSync(path.join(old, "settings.json")) && empty(now)) {
    try { if (fss.existsSync(now)) fss.rmdirSync(now); fss.renameSync(old, now); } catch { app.setPath("userData", old); }
  }
}

const isDev = process.argv.includes("--dev");
const DIST = path.join(__dirname, "..", "dist");
const ICON = path.join(__dirname, "..", "build", "icon.png");
const TRAY_ICON = path.join(__dirname, "..", "build", "tray.png");

protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);
// Every window (Soleth's chat, the PDF reader, pins, the recorder…): a link opens in your browser, never inside Soleth.
// No Soleth window can be navigated to a website, because Soleth's windows can reach your captures and settings.
app.on("web-contents-created", (_e, wc) => {
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:|^mailto:/i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  wc.on("will-navigate", (e, url) => {
    if (url.startsWith("app://glance/") || (!app.isPackaged && url.startsWith("http://localhost:5174"))) return;
    e.preventDefault();
    if (/^https?:|^mailto:/i.test(url)) shell.openExternal(url);
  });
  // Right-click in any text box (or on selected text): Cut / Copy / Paste / Select all, and spelling fixes.
  // Places with their own menu (Soleth, a PDF page, a capture) stop the event in the page, so this doesn't show there.
  wc.on("context-menu", (_e, p) => {
    const f = p.editFlags || {}, items = [];
    if (p.isEditable && p.misspelledWord) {
      for (const s of (p.dictionarySuggestions || []).slice(0, 5)) items.push({ label: s, click: () => wc.replaceMisspelling(s) });
      if (!items.length) items.push({ label: "No spelling suggestions", enabled: false });
      items.push({ label: "Add to dictionary", click: () => wc.session.addWordToSpellCheckerDictionary(p.misspelledWord) }, { type: "separator" });
    }
    if (p.isEditable) {
      items.push({ label: "Cut", role: "cut", enabled: !!f.canCut }, { label: "Copy", role: "copy", enabled: !!f.canCopy },
        { label: "Paste", role: "paste", enabled: !!f.canPaste }, { type: "separator" }, { label: "Select all", role: "selectAll", enabled: !!f.canSelectAll });
    } else if (p.selectionText?.trim()) items.push({ label: "Copy", role: "copy" });
    if (!items.length) return;
    Menu.buildFromTemplate(items).popup({ window: BrowserWindow.fromWebContents(wc) || BrowserWindow.getFocusedWindow() || undefined });
  });
});

/* ---------------- Settings ---------------- */
const settingsFile = () => path.join(app.getPath("userData"), "settings.json");
const DEFAULTS = {
  // Ctrl+Alt+S opens the capture bar (screenshots; recording is gone since 2.11)
  hotkeys: { capture: "Ctrl+Alt+S", delayed: "Ctrl+Alt+D", text: "Ctrl+Alt+T", shii: "Ctrl+Alt+A", selection: "Ctrl+Alt+Q", voice: "Ctrl+Alt+X" },
  // the little mushroom helper
  shii: { show: true, size: "medium", textSize: "normal", seesScreen: true, pos: null, sarcasm: "light", roast: "off", comments: "rare", walks: true, withFolio: true, sendWord: "abracadabra", claude: "", brainSet: false, onlineNoticed: false, inShares: true },
  // claude: "" = Soleth thinks locally; "claude:haiku" etc. = through Claude Code; "api:claude-opus-5-5" etc. = with an API key
  // brainSet: the "how should Soleth think?" choice was made (shown once, the first time you open Soleth's chat)
  // onlineNoticed: Soleth said once that with Claude your question (and screen picture) go to Anthropic
  // Talk to Soleth without typing: the wake phrase (always listening while on) and the talk button by Soleth
  listen: { wake: false, phrase: "hey jarvis", sensitivity: "normal", button: true, stayOn: true, wakeOffered: false },
  afterCapture: "ask", // after a screenshot (always copied): "ask" (Soleth offers to answer questions about it), "shii" (Soleth's chat opens with it) or "none"
  delaySeconds: 3, // for the delayed screenshot shortcut only
  printScreen: false, // the Print Screen key opens Soleth's capture bar (Windows may be using it for the Snipping Tool)
  captureShii: true, // Soleth's own screenshots include Soleth (the Soleth button in the capture bar)
  projects: { skipHours: 1, folder: "", brain: "code" }, // brain: which AI new spaces use ("code", "local" or "api") // Soleth's Projects: how long "send without showing me first" lasts (1–24 h); where new projects go ("" = next to your others)
  saveFolder: null, // default: Pictures\Soleth
  autoUpdate: true, // look for a newer Soleth on GitHub and install it when you quit (electron/updater.cjs)
  imageFormat: "png",
  ocrLangs: ["eng"],
  startWithWindows: true,
  theme: "system", // new installs: the orb, following Windows light or dark. Also "forest" (wood and parchment, the mushroom), "light" or "dark"
  accent: "graphite", // the only accent since 2.11
  // "builtin" = Soleth's own AI (localai.cjs); or the address of your own LM Studio / Ollama. localOn: the on/off switch,
  // idleMin: it rests (frees the graphics card) after this many minutes without a question (0 = never)
  ai: { baseUrl: "builtin", model: "", think: false, localOn: true, idleMin: 15 },
};
// 2.10: Soleth runs the AI itself. Whoever used LM Studio with a model Soleth now offers moves over (the same files are used).
const LMSTUDIO_DEFAULT = "http://localhost:1234/v1";
const CATALOG_IDS = [[/gemma-4-12b/i, "gemma-4-12b"], [/gemma-4-e4b/i, "gemma-4-e4b"], [/gemma-4-26b/i, "gemma-4-26b"], [/qwen3.5-9b/i, "qwen3.5-9b"]];
function migrateAi() {
  if (settings.aiBuiltin) return;
  settings.aiBuiltin = true;
  const a = settings.ai;
  if (a.baseUrl !== LMSTUDIO_DEFAULT) return;
  const id = a.model ? CATALOG_IDS.find(([re]) => re.test(a.model))?.[1] : "";
  if (id === undefined) return; // an LM Studio model Soleth doesn't offer: keep using LM Studio
  settings.ai = { ...a, baseUrl: "builtin", model: id, lmModel: a.model };
}
let settings = { ...DEFAULTS };
function loadSettings() {
  let saved = null;
  try { saved = JSON.parse(fss.readFileSync(settingsFile(), "utf8")); settings = { ...DEFAULTS, ...saved }; } catch {}
  settings.hotkeys = { ...DEFAULTS.hotkeys, ...settings.hotkeys };
  delete settings.hotkeys.record; // gone since 2.2: recording is a switch in the capture bar
  delete settings.hotkeys.open; // 2.11: there is no Soleth window to open any more
  if (settings.afterCapture === "editor") settings.afterCapture = "ask"; // 2.11: the editor is gone
  settings.accent = "graphite";
  settings.ai = { ...DEFAULTS.ai, ...settings.ai };
  if (!settings.aiBuiltin) { migrateAi(); try { saveSettings(); } catch {} }
  settings.shii = { ...DEFAULTS.shii, ...settings.shii };
  settings.projects = { ...DEFAULTS.projects, ...settings.projects };
  settings.listen = { ...DEFAULTS.listen, ...settings.listen };
  // 2.14.1: the wake phrase was off by default in 2.14.0 with no word about it; whoever already got the voice
  // pack by using the talk button has it switched on once
  if (!settings.listen.wakeOffered && !settings.listen.wake && fss.existsSync(path.join(app.getPath("userData"), "voice-models", "wake", "kws", "tokens.txt"))) { settings.listen.wake = true; settings.listen.wakeOffered = true; try { saveSettings(); } catch {} }
  // 2.21: the model menus name every Claude model; "haiku" / "sonnet" / "opus" become today's ones
  const ALIAS = { haiku: "claude-haiku-5-5", sonnet: "claude-sonnet-5-5", opus: "claude-opus-5-5" };
  for (const k of ["claude", "codeModel"]) { const m = /^claude:(haiku|sonnet|opus)$/.exec(settings.shii[k] || ""); if (m) settings.shii[k] = "claude:" + ALIAS[m[1]]; }
  if (ALIAS[settings.projects.model]) settings.projects.model = ALIAS[settings.projects.model];
  // 2.2.8: people who already use a model don't get the first-time "how should Soleth think?" question
  if (!settings.shii.brainSet && (settings.ai.model || settings.shii.claude)) settings.shii.brainSet = true;
  // 2.2: people who had Soleth before then moved to the forest look, once (Soleth always saves the look, so their
  // settings have one). New installs keep the default: the System look, with the orb (2.11.7).
  if (!settings.forestLook) { settings.forestLook = true; if (saved && "theme" in saved) settings.theme = "forest"; try { saveSettings(); } catch {} }
}
function saveSettings() {
  fss.mkdirSync(app.getPath("userData"), { recursive: true });
  fss.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
}
// Electron 45 clipboard: async, W3C-style (writeImage no longer exists).
async function copyPng(pngBuffer) {
  await clipboard.write([new ClipboardItem({ "image/png": new Blob([pngBuffer], { type: "image/png" }) })]);
}
const saveFolder = () => settings.saveFolder || path.join(app.getPath("pictures"), "Soleth");
const isDark = () => settings.theme === "forest" || settings.theme === "dark" || (settings.theme === "system" && nativeTheme.shouldUseDarkColors);
// what the pages paint: the forest look, or light/dark
const themeName = () => (settings.theme === "forest" ? "forest" : isDark() ? "dark" : "light");
const pub = () => ({ ...settings, saveFolderResolved: saveFolder(), hotkeyStatus, resolvedTheme: themeName() });

/* ---------------- Capture library (on disk) ---------------- */
const libDir = () => path.join(app.getPath("userData"), "captures");
const capDir = (id) => path.join(libDir(), id);
const indexFile = () => path.join(libDir(), "index.json");
let index = []; // [{ id, created, kind, w, h, title, ocrText, edited, duration }]

async function loadIndex() {
  try { index = JSON.parse(await fs.readFile(indexFile(), "utf8")); } catch { index = []; }
}
let indexTimer = null;
function saveIndexSoon() {
  clearTimeout(indexTimer);
  indexTimer = setTimeout(async () => {
    await fs.mkdir(libDir(), { recursive: true });
    await fs.writeFile(indexFile(), JSON.stringify(index));
  }, 150);
}
const findCap = (id) => index.find((c) => c.id === id);
function broadcast(channel, payload) {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(channel, payload);
}
function newId() {
  const d = new Date(), p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${Math.random().toString(36).slice(2, 6)}`;
}

// Screenshots (and pictures dropped on Soleth) are kept for a week, so you can still ask Soleth about them; then they're
// removed (cleanupOld). Save in Soleth's note keeps a copy in your Pictures\Soleth folder. Older ones are never removed.
async function addImageCapture(img, sf = 1) {
  const id = newId();
  await fs.mkdir(capDir(id), { recursive: true });
  await fs.writeFile(path.join(capDir(id), "original.png"), img.toPNG());
  const size = img.getSize();
  const thumb = size.width > 520 ? img.resize({ width: 520, quality: "good" }) : img;
  await fs.writeFile(path.join(capDir(id), "thumb.jpg"), thumb.toJPEG(82));
  const cap = { id, created: Date.now(), kind: "image", w: size.width, h: size.height, sf, title: "", ocrText: "", edited: false, temp: true };
  index.unshift(cap);
  saveIndexSoon();
  broadcast("lib:changed", { id, type: "added" });
  return cap;
}

/* ---------------- Windows ---------------- */
let tray = null, settingsWin = null;
const desk = require("./desk.cjs");
let overlays = [];

function pageURL(page, query = "") {
  return isDev ? `http://localhost:5174/${page}${query}` : `app://glance/${page}${query}`;
}
function themeBg() {
  if (settings.theme === "forest") return "#17120e";
  const dark = settings.theme === "dark" || (settings.theme === "system" && nativeTheme.shouldUseDarkColors);
  return dark ? "#202020" : "#f4f4f5";
}
function titleBarOverlay() {
  if (settings.theme === "forest") return { color: "#00000000", symbolColor: "#eadcc2", height: 40 };
  const dark = settings.theme === "dark" || (settings.theme === "system" && nativeTheme.shouldUseDarkColors);
  return { color: "#00000000", symbolColor: dark ? "#ffffff" : "#3f3f46", height: 40 };
}
function baseWindow(opts) {
  const w = new BrowserWindow({
    show: false,
    backgroundColor: themeBg(),
    titleBarStyle: "hidden",
    titleBarOverlay: titleBarOverlay(),
    icon: ICON,
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
    ...opts,
  });
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:|^mailto:/i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  w.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith("app://glance/") && !url.startsWith("http://localhost:5174")) {
      e.preventDefault();
      if (/^https?:/i.test(url)) shell.openExternal(url);
    }
  });
  w.webContents.on("before-input-event", (e, input) => {
    if (input.type === "keyDown" && input.control && input.shift && input.key.toLowerCase() === "i") w.webContents.toggleDevTools();
  });
  w.once("ready-to-show", () => w.show());
  return w;
}

// The PDF reader's window: it opens with a PDF and closes with the last one (see electron/desk.cjs).
// It opens where and as big as you left it (settings.readerWin), if that spot is still on a screen.
function createDeskWindow() {
  const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const width = Math.round(Math.min(d.width * 0.9, 1320)), height = Math.round(Math.min(d.height * 0.9, 860));
  let b = { width, height, x: Math.round(d.x + (d.width - width) / 2), y: Math.round(d.y + (d.height - height) / 2) };
  const saved = settings.readerWin;
  const onScreen = saved && screen.getAllDisplays().some(({ workArea: a }) =>
    saved.x < a.x + a.width - 100 && saved.x + saved.width > a.x + 100 && saved.y >= a.y - 8 && saved.y < a.y + a.height - 100);
  if (onScreen) b = { x: saved.x, y: saved.y, width: Math.max(820, saved.width), height: Math.max(520, saved.height) };
  const w = baseWindow({ ...b, minWidth: 820, minHeight: 520, title: "Soleth PDF reader" });
  if (onScreen && saved.max) w.once("ready-to-show", () => w.maximize());
  w.on("close", () => {
    if (w.isMinimized() || w.isFullScreen()) return;
    settings.readerWin = { ...w.getNormalBounds(), max: w.isMaximized() };
    saveSettings();
  });
  w.loadURL(pageURL("index.html"));
  return w;
}
const isDarkNow = () => isDark();
const folioQuery = () => `theme=${themeName()}&accent=${encodeURIComponent("graphite")}`;
/** The reader follows Soleth's look. */
function deskTheme() {
  folio.view?.webContents.send("folio:theme", { theme: themeName(), accent: "graphite" });
  for (const v of desk.views()) v.setBackgroundColor(themeBg());
}

/* ---------------- Region capture ---------------- */
let capturing = false;
let shots = new Map(); // displayId -> NativeImage (full resolution)
let overlayMode = "capture"; // or "text" (copy the text in an area)
let overlayWins = new Map(); // displayId -> app windows on that screen (for "capture a window")
let barDisplay = null; // the screen that shows the capture bar

/* Soleth and screen captures. Windows can keep a window out of every capture (Discord, Teams, OBS, Print Screen…).
   Normally Soleth follows Settings → Soleth → "Show Soleth in screen sharing" (shii.inShares). Soleth's own screenshots
   follow the Soleth button in the capture bar (captureShii), while the capture is open. Soleth's own look at
   your screen always leaves Soleth out (it shouldn't describe itself). */
let shiiShieldFor = null; // while a Soleth capture or recording decides it
function shiiShield(on) { if (shiiWin && !shiiWin.isDestroyed()) shiiWin.setContentProtection(!!on); }
function shiiShieldNormal() { if (!shiiShieldFor) shiiShield(!settings.shii.inShares); }
async function shiiShieldWhile(reason, on) { shiiShieldFor = reason; shiiShield(on); await new Promise((r) => setTimeout(r, 90)); }
function shiiShieldDone(reason) { if (shiiShieldFor === reason) { shiiShieldFor = null; shiiShieldNormal(); } }
const shiiOnScreen = () => !!(shiiWin && !shiiWin.isDestroyed() && shiiWin.isVisible());

async function grabScreens() {
  const displays = screen.getAllDisplays();
  const maxW = Math.max(...displays.map((d) => Math.round(d.bounds.width * d.scaleFactor)));
  const maxH = Math.max(...displays.map((d) => Math.round(d.bounds.height * d.scaleFactor)));
  const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: maxW, height: maxH } });
  const map = new Map();
  displays.forEach((d, i) => {
    const src = sources.find((s) => String(s.display_id) === String(d.id)) || sources[i];
    if (!src) return;
    let img = src.thumbnail;
    const pw = Math.round(d.bounds.width * d.scaleFactor), ph = Math.round(d.bounds.height * d.scaleFactor);
    const sz = img.getSize();
    if (sz.width !== pw || sz.height !== ph) img = img.resize({ width: pw, height: ph, quality: "best" });
    map.set(String(d.id), { img, display: d, sourceId: src.id, source: src });
  });
  return map;
}

async function startRegion(mode = "capture") {
  log("startRegion", mode, { capturing });
  if (capturing) return;
  capturing = true;
  overlayMode = mode;
  let wins = [];
  try {
    // Soleth in the picture or not (copying text always leaves it out, so it never covers words)
    await shiiShieldWhile("capture", mode === "text" ? true : !settings.captureShii);
    // the screens and the windows on them, at the same moment (for "capture a window")
    [shots, wins] = await Promise.all([grabScreens(), mode === "text" ? [] : helperWindows()]);
  } catch (e) {
    capturing = false;
    shiiShieldDone("capture");
    dialog.showErrorBox("Soleth", "Couldn't capture the screen: " + e.message);
    return;
  }
  // The capture bar sits on the screen the mouse is on.
  barDisplay = String(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id);
  overlayWins = new Map();
  for (const [id, s] of shots) {
    const b = s.display.bounds;
    overlayWins.set(id, wins
      .map((w) => ({ title: w.title, x: w.x - b.x, y: w.y - b.y, width: w.width, height: w.height }))
      .filter((w) => w.x < b.width && w.y < b.height && w.x + w.width > 0 && w.y + w.height > 0));
  }
  for (const [id, s] of shots) {
    const d = s.display;
    const w = new BrowserWindow({
      x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height,
      frame: false, transparent: false, resizable: false, movable: false, minimizable: false, maximizable: false,
      fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, show: false, hasShadow: false, enableLargerThanScreen: true,
      backgroundColor: "#000000",
      webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true },
    });
    w.setAlwaysOnTop(true, "screen-saver");
    w.setContentProtection(true); // so the screen can be taken again behind it (the Soleth button in the bar)
    w.setBounds(d.bounds);
    w.loadURL(pageURL("overlay.html", `?display=${encodeURIComponent(id)}&mode=${mode}`));
    // Shown only once the frozen image is painted (overlay:ready), so there is never a black flash.
    setTimeout(() => { if (!w.isDestroyed() && !w.isVisible()) { w.show(); w.focus(); } }, 2500);
    // If the overlay dies (e.g. the graphics driver crashed), don't stay stuck "capturing": reset and say so.
    w.webContents.on("render-process-gone", (_e, d) => {
      log("overlay renderer gone", d);
      closeOverlays();
      shots.clear();
      dialog.showErrorBox("Soleth", "The capture window crashed (" + d.reason + "). This usually means the graphics driver had a problem; restarting the PC fixes it. Try the screenshot again.");
    });
    w.on("closed", () => { if (overlays.includes(w) && overlays.every((o) => o.isDestroyed())) { overlays = []; capturing = false; } });
    overlays.push(w);
  }
}

function closeOverlays() {
  for (const w of overlays) if (!w.isDestroyed()) w.destroy();
  overlays = [];
  capturing = false;
  shiiShieldDone("capture");
  restoreHidden();
}
// When a capture is started from Soleth's own window, that window steps aside so it isn't in the picture.
let hiddenForCapture = null;
function restoreHidden() {
  const w = hiddenForCapture;
  hiddenForCapture = null;
  if (w && !w.isDestroyed()) w.showInactive();
}
async function captureFrom(sender, mode) {
  const w = BrowserWindow.fromWebContents(sender);
  if (w && w.isVisible() && !w.isMinimized()) {
    hiddenForCapture = w;
    w.hide();
    await new Promise((r) => setTimeout(r, 220)); // let Windows finish hiding it
  }
  startRegion(mode === "text" ? "text" : "capture");
}

ipcMain.handle("overlay:image", (_e, displayId) => {
  const s = shots.get(String(displayId));
  if (!s) return null;
  // A light JPEG is enough to show behind the selection; cropping uses the full-quality image.
  return {
    url: "data:image/jpeg;base64," + s.img.toJPEG(90).toString("base64"), mode: overlayMode, scale: s.display.scaleFactor,
    windows: overlayWins.get(String(displayId)) || [], bar: String(displayId) === barDisplay,
    shii: overlayMode === "text" || !shiiOnScreen() ? null : !!settings.captureShii, // the bar's Soleth button (only when Soleth is on screen)
  };
});
// The bar's Soleth button: take the screens again with or without Soleth (the capture windows themselves stay out)
ipcMain.handle("overlay:shii", async (_e, on) => {
  settings.captureShii = !!on;
  saveSettings();
  await shiiShieldWhile("capture", !on);
  try {
    const map = await grabScreens();
    for (const [id, s] of map) if (shots.has(id)) shots.set(id, s);
  } catch (e) { log("regrab failed", String(e)); }
  for (const w of overlays) if (!w.isDestroyed()) w.webContents.send("overlay:refresh", { shii: !!on });
  return true;
});
// Area / window / full screen, picked in the bar on one screen, applies on every screen.
ipcMain.handle("overlay:state", (e, st) => {
  for (const w of overlays) if (!w.isDestroyed() && w.webContents !== e.sender) w.webContents.send("overlay:state", st);
});
const previewOverlays = new WeakSet(); // test-only overlays that must never appear on screen
ipcMain.handle("overlay:ready", (e) => {
  const w = BrowserWindow.fromWebContents(e.sender);
  if (!w || w.isDestroyed() || previewOverlays.has(w)) return;
  w.show();
  // focus the overlay under the mouse so Esc works right away
  const cur = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  if (w.getBounds().x === cur.bounds.x && w.getBounds().y === cur.bounds.y) w.focus();
});
ipcMain.handle("overlay:cancel", () => {
  log("overlay cancel"); closeOverlays(); shots.clear(); shiiShieldDone("capture"); });
// A small log file (userData\glance.log) so problems on this machine can be diagnosed.
let logChecked = 0;
function log(...a) {
  const line = `[${new Date().toISOString()}] ${a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")}\n`;
  const file = path.join(app.getPath("userData"), "glance.log");
  try {
    // never grows without end: past 2 MB the old part moves to glance.old.log (one previous file is kept)
    if (Date.now() - logChecked > 60000) {
      logChecked = Date.now();
      if (fss.statSync(file, { throwIfNoEntry: false })?.size > 2 * 1024 * 1024) fss.renameSync(file, path.join(app.getPath("userData"), "glance.old.log"));
    }
    fss.appendFileSync(file, line);
  } catch {}
  if (!app.isPackaged) process.stdout.write(line);
}
process.on("uncaughtException", (e) => log("uncaught", e.stack || String(e)));
process.on("unhandledRejection", (e) => log("unhandled", e?.stack || String(e)));
ipcMain.handle("log", (_e, ...a) => log("renderer:", ...a));
ipcMain.handle("overlay:select", async (_e, { displayId, rect }) => {
  try { return await selectArea(displayId, rect); } catch (e) { log("select failed", e.stack || String(e)); dialog.showErrorBox("Soleth", "The capture failed: " + e.message); }
});
async function selectArea(displayId, rect) {
  const s = shots.get(String(displayId));
  log("select", { displayId, rect, have: !!s, keys: [...shots.keys()], mode: overlayMode });
  closeOverlays();
  if (!s) return;
  const kx = s.img.getSize().width / s.display.bounds.width;
  const ky = s.img.getSize().height / s.display.bounds.height;
  const r = rect
    ? { x: Math.round(rect.x * kx), y: Math.round(rect.y * ky), width: Math.max(1, Math.round(rect.width * kx)), height: Math.max(1, Math.round(rect.height * ky)) }
    : null;
  const img = r ? s.img.crop(r) : s.img;
  shots.clear();
  if (overlayMode === "text") return copyTextFrom(img, s.display);
  // Copied right away, so you can paste it anywhere.
  let copied = true;
  await copyPng(img.toPNG()).catch((e) => { copied = false; log("copy failed", String(e)); });
  const cap = await addImageCapture(img, s.display.scaleFactor);
  log("saved", cap.id, cap.w, cap.h);
  // Then Soleth offers to answer questions about it (or opens its chat with it right away). Without Soleth: a small "Copied".
  const mode = settings.afterCapture === "shii" ? "shii" : settings.afterCapture === "none" ? "none" : "ask";
  if (mode !== "none" && shiiOnScreen()) {
    shiiWin.webContents.send("shii:captured", { id: cap.id, mode, copied });
    if (mode === "shii") shiiWin.focus();
  } else flash(copied ? `<span style="color:#4cc38a">✓</span> Screenshot copied` : "Couldn't copy the screenshot");
}
// Save (in Soleth's note after a screenshot): a copy in your save folder (Pictures\Soleth unless you picked another)
ipcMain.handle("cap:save", async (_e, id) => {
  const cap = findCap(id);
  if (!cap || cap.kind !== "image" || !/^[\w-]+$/.test(id)) return null;
  const dir = saveFolder();
  await fs.mkdir(dir, { recursive: true });
  const d = new Date(cap.created), p = (n) => String(n).padStart(2, "0");
  const base = `Soleth ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
  let file = path.join(dir, base + ".png"), n = 2;
  while (fss.existsSync(file)) file = path.join(dir, `${base} (${n++}).png`);
  await fs.copyFile(path.join(capDir(id), cap.edited ? "edited.png" : "original.png"), file);
  return file;
});

/* ---------------- Little floating messages (countdown, "Copied") ---------------- */
// A small dark pill on screen. Click-through, never focused, and hidden from captures.
function pill(display, text, { bottom = false } = {}) {
  const width = 300, height = 64, wa = display.workArea;
  const w = new BrowserWindow({
    x: Math.round(wa.x + (wa.width - width) / 2), y: Math.round(bottom ? wa.y + wa.height - height - 28 : wa.y + 28),
    width, height, frame: false, transparent: true, resizable: false, focusable: false, skipTaskbar: true,
    alwaysOnTop: true, show: false, hasShadow: false, webPreferences: { contextIsolation: true, sandbox: true },
  });
  w.setAlwaysOnTop(true, "screen-saver");
  w.setIgnoreMouseEvents(true);
  w.setContentProtection(true);
  const html = `<html><body style="margin:0;background:transparent;display:grid;place-items:center;height:100vh;font:500 13.5px/1.3 'Segoe UI Variable Text','Segoe UI',sans-serif;-webkit-font-smoothing:antialiased">
    <div id="p" style="display:flex;align-items:center;gap:10px;padding:10px 16px;border-radius:12px;background:rgba(20,20,23,.94);color:#f4f4f5;box-shadow:0 0 0 1px rgba(255,255,255,.09),0 8px 24px rgba(0,0,0,.35);opacity:0;transform:translateY(${bottom ? 6 : -6}px);transition:opacity 180ms cubic-bezier(.23,1,.32,1),transform 180ms cubic-bezier(.23,1,.32,1)">
    <span id="t"></span></div><script>requestAnimationFrame(()=>{const p=document.getElementById("p");p.style.opacity=1;p.style.transform="none"})</script></body></html>`;
  w.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
  const set = (s) => { if (!w.isDestroyed()) w.webContents.executeJavaScript(`document.getElementById("t").innerHTML=${JSON.stringify(s)}`).catch(() => {}); };
  w.webContents.once("did-finish-load", () => { set(text); if (!w.isDestroyed()) w.showInactive(); });
  return { win: w, set, close: () => { if (!w.isDestroyed()) w.destroy(); } };
}
const cursorDisplay = () => screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
function flash(text, ms = 1800) {
  const p = pill(cursorDisplay(), text, { bottom: true });
  setTimeout(p.close, ms);
}
const escHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/* ---------------- Delayed screenshot ---------------- */
let countdown = null;
function delayedCapture() {
  if (countdown) { // pressing the shortcut again cancels
    clearInterval(countdown.timer); countdown.pill.close(); countdown = null;
    flash("Delayed screenshot cancelled", 1200);
    return;
  }
  if (capturing) return;
  let n = Math.max(1, Math.min(30, settings.delaySeconds || 3));
  const label = () => `<span style="display:inline-grid;place-items:center;min-width:24px;height:24px;border-radius:7px;background:rgba(255,255,255,.12);font-weight:700;font-variant-numeric:tabular-nums">${n}</span> Screenshot in ${n} s <span style="color:#a1a1aa;font-size:12px">${escHtml(settings.hotkeys.delayed)} cancels</span>`;
  const p = pill(cursorDisplay(), label());
  countdown = {
    pill: p,
    timer: setInterval(async () => {
      n -= 1;
      if (n > 0) return p.set(label());
      clearInterval(countdown.timer);
      countdown = null;
      p.close();
      await new Promise((r) => setTimeout(r, 150)); // make sure the countdown is gone from the screen
      startRegion("capture");
    }, 1000),
  };
}

/* ---------------- Copy text from an area ---------------- */
async function copyTextFrom(img, display) {
  try {
    const r = await ocrImage(img.toPNG(), settings.ocrLangs);
    const text = r.text.trim();
    if (!text) { flash("No text found in that area"); return; }
    await clipboard.writeText(text);
    const n = r.lines.length;
    flash(`<span style="color:#4cc38a">✓</span> Copied ${n} line${n === 1 ? "" : "s"} of text`);
  } catch (e) {
    log("copy text failed", e.stack || String(e));
    flash("Couldn't read the text");
  }
}

/* ---------------- Text recognition service ---------------- */
// Windows' built-in OCR first (best for screen text); Tesseract in a hidden worker window for other languages.
const winocr = require("./winocr.cjs");
const folio = require("./folio.cjs");
const voice = require("./voice.cjs");
const listen = require("./listen.cjs");
let ocrQueue = Promise.resolve();
// opts.whole: a whole screen (Soleth's look). It's read as it is: making it bigger first (fine for a small area) took
// 1-2 s of work on Soleth's main thread, and while that thread is busy the mouse hook of Soleth's click-through
// window holds up the mouse and keyboard of the whole PC.
function ocrImage(png, langs, opts = {}) {
  const job = ocrQueue.then(() => ocrNow(Buffer.from(png), langs && langs.length ? langs : ["eng"], opts));
  ocrQueue = job.catch(() => {});
  return job;
}
const usefulLine = (t) => {
  const letters = (t.match(/[\p{L}\p{N}]/gu) || []).length;
  return t && letters >= 1 && letters / t.replace(/\s/g, "").length >= 0.4;
};
function finishLines(lines, engine) {
  lines.sort((a, b) => (Math.abs(a.bbox.y0 - b.bbox.y0) < 6 ? a.bbox.x0 - b.bbox.x0 : a.bbox.y0 - b.bbox.y0));
  return { lines, engine, text: lines.map((l) => l.text).join("\n") };
}
async function ocrNow(png, langs, opts = {}) {
  const img = opts.whole ? null : nativeImage.createFromBuffer(png);
  const { width, height } = img ? img.getSize() : { width: 0, height: 0 };
  const max = Math.max(width, height);
  const k = opts.whole ? 1 : max < 1000 ? 3 : max < 2200 ? 2 : 1; // small text reads better a bit bigger
  try {
    const big = k > 1 ? img.resize({ width: width * k, height: height * k, quality: "best" }) : null;
    const r = await winocr.recognize(big ? big.toPNG() : png, langs); // (Windows reads PNG or JPEG alike)
    if (r.ok) {
      const lines = [];
      for (const l of r.lines) {
        const words = [].concat(l.words || []);
        if (!words.length) continue;
        const text = words.map((w) => w.t).join(" ").trim();
        if (!usefulLine(text)) continue;
        const x0 = Math.min(...words.map((w) => w.x)), y0 = Math.min(...words.map((w) => w.y));
        const x1 = Math.max(...words.map((w) => w.x + w.w)), y1 = Math.max(...words.map((w) => w.y + w.h));
        lines.push({ text, bbox: { x0: x0 / k, y0: y0 / k, x1: x1 / k, y1: y1 / k } });
      }
      return finishLines(lines, "windows");
    }
  } catch (e) { log("windows ocr failed", String(e)); }
  return workerOcr(png, langs);
}
let workerWin = null, workerReady = null, workerIdle = null, workerSeq = 0;
const workerJobs = new Map();
function getWorker() {
  if (workerWin && !workerWin.isDestroyed()) return workerReady;
  workerWin = new BrowserWindow({ show: false, webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  workerReady = new Promise((r) => workerWin.webContents.once("did-finish-load", r));
  workerWin.loadURL(pageURL("worker.html"));
  workerWin.on("closed", () => {
    workerWin = null;
    for (const j of workerJobs.values()) j.reject(new Error("worker closed"));
    workerJobs.clear();
  });
  return workerReady;
}
async function workerOcr(png, langs) {
  clearTimeout(workerIdle);
  await getWorker();
  const id = ++workerSeq;
  try {
    return await new Promise((resolve, reject) => {
      const t = setTimeout(() => { workerJobs.delete(id); reject(new Error("text recognition timed out")); }, 180000);
      workerJobs.set(id, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
      workerWin.webContents.send("worker:ocr", { id, png: new Uint8Array(png), langs });
    });
  } finally {
    clearTimeout(workerIdle);
    workerIdle = setTimeout(() => { if (!workerJobs.size) workerWin?.destroy(); }, 120000); // free memory when idle
  }
}
ipcMain.handle("worker:done", (_e, id, result, error) => {
  const j = workerJobs.get(id);
  if (!j) return;
  workerJobs.delete(id);
  if (error) j.reject(new Error(error)); else j.resolve(finishLines(result.lines || [], "tesseract"));
});
ipcMain.handle("ocr:image", async (_e, png, langs) => ocrImage(png, langs));

/* ---------------- Cleanup ---------------- */
// Screenshots from 2.11 on are kept for a week (Save in Soleth's note keeps a copy). Older captures are never removed.
async function cleanupOld() {
  const cutoff = Date.now() - 7 * 86400000;
  const old = index.filter((c) => c.temp && c.created < cutoff);
  if (!old.length) return;
  for (const c of old) await fs.rm(capDir(c.id), { recursive: true, force: true }).catch(() => {});
  const gone = new Set(old.map((c) => c.id));
  index = index.filter((c) => !gone.has(c.id));
  saveIndexSoon();
  broadcast("lib:changed", { type: "deleted" });
  log("cleanup removed", old.length, "screenshots older than a week");
}

/* ---------------- Soleth: the mushroom that lives on your screen ---------------- */
// One transparent, always-on-top window holds Soleth and its chat bubble. Clicks pass through everywhere
// except on Soleth and the bubble. The window is hidden from screen captures, so Soleth never sees itself.
const SHII_W = 41, SHII_H = 38, SHII_PAD = 2, SHII_MARGIN = 8;
// The chat's size (you can drag its corner): bubble width and message-area height; the window grows to fit.
const SHII_CHAT = { w: 400, h: 420, minW: 280, minH: 220, maxW: 1100, maxH: 1400 };
let shiiResizing = false; // while you drag the corner, the window is as big as it can be (it's see-through anyway)
// each tab's own size (projects, tasks); a missing one = the usual size
const shiiChatSizes = () => { const out = {}; for (const [t, c] of Object.entries(settings.shii.chatSizes || {})) if (c) out[t] = { w: Math.max(SHII_CHAT.minW, Math.min(SHII_CHAT.maxW, +c.w || SHII_CHAT.w)), h: Math.max(SHII_CHAT.minH, Math.min(SHII_CHAT.maxH, +c.h || SHII_CHAT.h)) }; return out; };
const shiiChat = () => { const c = settings.shii.chat || {}; return { w: Math.max(SHII_CHAT.minW, Math.min(SHII_CHAT.maxW, c.w || SHII_CHAT.w)), h: Math.max(SHII_CHAT.minH, Math.min(SHII_CHAT.maxH, c.h || SHII_CHAT.h)) }; };
const shiiWinSize = () => ({ w: SHII_CHAT.maxW + 80, h: SHII_CHAT.maxH + 160 }); // fit() trims it to the screen
const SHII_SCALE = { small: 2, medium: 3, large: 4 };
let shiiWin = null, shiiLayout = { side: "right", vert: "bottom" }, shiiDrag = null; // shiiDrag: while you drag Soleth (see shii:move)
const shiiPetSize = () => { const s = SHII_SCALE[settings.shii.size] || 3; return { w: SHII_W * s, h: (SHII_H + SHII_PAD * 2) * s, scale: s }; };
function shiiAnchor() {
  const pet = shiiPetSize();
  const p = settings.shii.pos;
  if (p && screen.getAllDisplays().some((d) => p.x >= d.bounds.x - 50 && p.x < d.bounds.x + d.bounds.width && p.y >= d.bounds.y - 50 && p.y < d.bounds.y + d.bounds.height)) return p;
  const wa = screen.getPrimaryDisplay().workArea;
  return { x: wa.x + wa.width - pet.w - 28, y: wa.y + wa.height - pet.h - 4 };
}
// Window bounds for a given pet position; the bubble opens on the side with room.
function shiiBounds(anchor) {
  const pet = shiiPetSize();
  const wa = screen.getDisplayNearestPoint({ x: anchor.x + pet.w / 2, y: anchor.y + pet.h / 2 }).workArea;
  const sz = shiiWinSize();
  // the window never reaches past the screen on the side the chat opens to
  const fit = (side, vert) => ({ w: Math.max(480, Math.min(sz.w, side === "right" ? anchor.x + pet.w + SHII_MARGIN - wa.x : wa.x + wa.width - anchor.x + SHII_MARGIN)),
    h: Math.max(420, Math.min(sz.h, vert === "bottom" ? anchor.y + pet.h + SHII_MARGIN - wa.y : wa.y + wa.height - anchor.y + SHII_MARGIN)) });
  let side = anchor.x + pet.w + SHII_MARGIN - 480 < wa.x ? "left" : "right";
  let vert = anchor.y + pet.h + SHII_MARGIN - 580 < wa.y ? "top" : "bottom";
  if (shiiResizing && shiiLayout?.side) ({ side, vert } = shiiLayout); // don't flip sides mid-drag
  const SHII_WIN = fit(side, vert);
  const x = side === "right" ? anchor.x + pet.w + SHII_MARGIN - SHII_WIN.w : anchor.x - SHII_MARGIN;
  const y = vert === "bottom" ? anchor.y + pet.h + SHII_MARGIN - SHII_WIN.h : anchor.y - SHII_MARGIN;
  return { bounds: { x: Math.round(x), y: Math.round(y), width: SHII_WIN.w, height: SHII_WIN.h }, side, vert };
}
function shiiSendLayout() {
  if (!shiiWin || shiiWin.isDestroyed()) return;
  const pet = shiiPetSize();
  shiiWin.webContents.send("shii:layout", { ...shiiLayout, scale: pet.scale, margin: SHII_MARGIN, seesScreen: settings.shii.seesScreen, chatSizes: shiiChatSizes(), chatLimits: SHII_CHAT });
}
function shiiPlace() {
  if (shiiDrag?.timer) return; // you're dragging it: letting go puts it in its new spot
  const { bounds, side, vert } = shiiBounds(shiiAnchor());
  shiiLayout = { side, vert };
  shiiWin.setBounds(bounds);
  shiiSendLayout();
}
function createShii() {
  if (!settings.shii.show || (shiiWin && !shiiWin.isDestroyed())) return;
  const { bounds, side, vert } = shiiBounds(shiiAnchor());
  shiiLayout = { side, vert };
  shiiWin = new BrowserWindow({
    ...bounds, frame: false, transparent: true, resizable: false, movable: true, minimizable: false, maximizable: false,
    fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, show: false, hasShadow: false, focusable: true, title: "Soleth",
    backgroundColor: "#00000000",
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  shiiWin.setAlwaysOnTop(true, "floating");
  const keepOnTop = () => { if (!shiiWin || shiiWin.isDestroyed() || !shiiWin.isVisible() || capturing) return; if (!shiiWin.isAlwaysOnTop()) shiiWin.setAlwaysOnTop(true, "floating"); shiiWin.moveTop(); };
  shiiWin.on("blur", keepOnTop);
  shiiWin.on("always-on-top-changed", (_e, on) => { if (!on) setTimeout(keepOnTop, 50); });
  clearInterval(global.__shiiTopTimer); global.__shiiTopTimer = setInterval(keepOnTop, 1500);
  shiiWin.setContentProtection(!settings.shii.inShares); // visible to Discord, OBS, Print Screen… unless you turned that off
  shiiWin.setIgnoreMouseEvents(true, { forward: true });
  const pet = shiiPetSize();
  shiiWin.loadURL(pageURL("shii.html", `?side=${side}&vert=${vert}&scale=${pet.scale}&margin=${SHII_MARGIN}&sees=${settings.shii.seesScreen ? 1 : 0}`));
  shiiWin.once("ready-to-show", () => shiiWin.showInactive());
  shiiWin.on("focus", () => shiiFocusChange(true));
  shiiWin.on("blur", () => shiiFocusChange(false));
  shiiWin.on("closed", () => { shiiWin = null; shiiBusy = false; shiiAsideForFull = false; stopActivityWatch(); });
  // If Soleth's window ever crashes, bring it back instead of leaving the spot empty.
  shiiWin.webContents.on("render-process-gone", (_e, d) => {
    log("shii window gone", d);
    destroyShii();
    if (settings.shii.show && !app.isQuitting) setTimeout(createShii, 2000);
  });
  startActivityWatch();
}
function destroyShii() { if (shiiWin && !shiiWin.isDestroyed()) shiiWin.destroy(); shiiWin = null; }
function summonShii(opts = {}) {
  if (!settings.shii.show) { settings.shii.show = true; saveSettings(); createShii(); setTimeout(() => summonShii(opts), 700); return; }
  if (!shiiWin || shiiWin.isDestroyed()) { createShii(); setTimeout(() => summonShii(opts), 700); return; }
  if (!shiiWin.isVisible()) { shiiWin.showInactive(); shiiWin.webContents.send("shii:hop", "in"); }
  shiiWin.focus();
  shiiWin.webContents.send("shii:summon", opts);
}
/* Soleth's character: plain text you can edit (Settings → Soleth, or the file itself in Notepad). */
const DEFAULT_CHARACTER = `You are Soleth, a small, old forest mushroom who lives on the user's screen and keeps them company.

Character: calm, dry and a little wry. Curious about odd details. You have gentle opinions and you are not shy about them.

Voice: relaxed, natural sentences that flow (not choppy, not a string of tiny statements). For small talk, one to three sentences. Never cutesy, no emoji, no baby talk.

Likes: rain, quiet, moss, old books, tidy code, good music, people who take breaks.
Dislikes: being dragged around fast, loud notifications, forty open browser tabs, being woken up, people who skip lunch.

When the user needs help with something, be genuinely useful first and add personality second. Keep answers short unless they ask for detail.`;
const charFile = () => path.join(app.getPath("userData"), "shii-character.txt");
function charRead() {
  try {
    let t = fss.readFileSync(charFile(), "utf8").trim();
    // written before the rename: the character's name becomes Soleth (once, in the saved file too)
    if (/\b(Shii|Glance)\b/.test(t)) { t = t.replace(/ inside the Glance app/g, "").replace(/\b(Shii|Glance)\b/g, "Soleth"); fss.writeFileSync(charFile(), t); }
    if (t) return t;
  } catch {}
  return DEFAULT_CHARACTER;
}
ipcMain.handle("shii:character", () => ({ text: charRead(), isDefault: charRead() === DEFAULT_CHARACTER, path: charFile(), defaultText: DEFAULT_CHARACTER }));
ipcMain.handle("shii:characterSave", (_e, text) => {
  const tt = String(text || "").trim().slice(0, 4000);
  fss.writeFileSync(charFile(), tt || DEFAULT_CHARACTER);
  broadcast("shii:characterChanged", charRead());
  return charRead();
});
ipcMain.handle("shii:characterOpen", () => { if (!fss.existsSync(charFile())) fss.writeFileSync(charFile(), DEFAULT_CHARACTER); shell.openPath(charFile()); });
// Watch the file, so edits made in Notepad apply right away.
function watchCharacter() {
  try { fss.watchFile(charFile(), { interval: 1500 }, () => broadcast("shii:characterChanged", charRead())); } catch {}
}

/* Soleth's own state (stats, collection, habits). Kept by Soleth's window, stored here. */
const stateFile = () => path.join(app.getPath("userData"), "shii-state.json");
ipcMain.handle("shii:state", () => { try { return JSON.parse(fss.readFileSync(stateFile(), "utf8")); } catch { return null; } });
ipcMain.handle("shii:stateSave", (_e, s) => { try { fss.writeFileSync(stateFile(), JSON.stringify(s)); } catch {} });
ipcMain.handle("shii:idle", () => powerMonitor.getSystemIdleTime()); // seconds since the last keyboard or mouse input

/* Walking: Soleth's window strolls sideways along the bottom of the screen and back. Never saved as its home. */
ipcMain.handle("shii:walk", (_e, dx) => new Promise((resolve) => {
  if (!shiiWin || shiiWin.isDestroyed() || shiiAtFolio) return resolve(0); // no strolls while sitting in Folio
  const pet = shiiPetSize();
  const b = shiiWin.getBounds();
  const petX = shiiLayout.side === "right" ? b.x + b.width - SHII_MARGIN - pet.w : b.x + SHII_MARGIN;
  const wa = screen.getDisplayNearestPoint({ x: petX + pet.w / 2, y: b.y + b.height - 10 }).workArea;
  const targetPetX = Math.max(wa.x + 8, Math.min(petX + dx, wa.x + wa.width - pet.w - 8));
  const total = targetPetX - petX;
  if (!total) return resolve(0);
  const step = Math.sign(total) * 2;
  let moved = 0;
  const timer = setInterval(() => {
    if (!shiiWin || shiiWin.isDestroyed()) { clearInterval(timer); return resolve(moved); }
    const left = total - moved;
    const d = Math.abs(left) < 2 ? left : step;
    moved += d;
    const [x, y] = shiiWin.getPosition();
    shiiWin.setPosition(Math.round(x + d), y);
    if (moved === total) { clearInterval(timer); resolve(moved); }
  }, 33); // about 60 px a second: a slow mushroom stroll
}));

/* What you are doing right now: the window in front (title + app), checked every few seconds by a small
   PowerShell helper. Nothing is captured or saved; it only lets Soleth notice "coding", "music", "a film". */
const ACTIVITY_SCRIPT = String.raw`
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type @"
using System; using System.Runtime.InteropServices; using System.Text;
public class GlanceFG {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr h, uint f);
  [DllImport("user32.dll")] public static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO i);
  [DllImport("shell32.dll")] public static extern int SHQueryUserNotificationState(out int state);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }
}
"@
$last = ""
while ($true) {
  try {
    $h = [GlanceFG]::GetForegroundWindow()
    $sb = New-Object System.Text.StringBuilder 512
    [void][GlanceFG]::GetWindowText($h, $sb, 512)
    $procId = 0; [void][GlanceFG]::GetWindowThreadProcessId($h, [ref]$procId)
    $name = ""; try { $name = (Get-Process -Id $procId -ErrorAction Stop).ProcessName } catch {}
    $r = New-Object GlanceFG+RECT; [void][GlanceFG]::GetWindowRect($h, [ref]$r)
    $mi = New-Object GlanceFG+MONITORINFO; $mi.cbSize = [Runtime.InteropServices.Marshal]::SizeOf($mi)
    $m = [GlanceFG]::MonitorFromWindow($h, 2); [void][GlanceFG]::GetMonitorInfo($m, [ref]$mi)
    # Real full screen (films, games, presentations) according to Windows itself, the same check it uses
    # to hold back notifications. A maximized window is not full screen, even with an auto-hiding taskbar.
    $q = 0; [void][GlanceFG]::SHQueryUserNotificationState([ref]$q)
    $covers = ($r.L -le $mi.rcMonitor.L) -and ($r.T -le $mi.rcMonitor.T) -and ($r.R -ge $mi.rcMonitor.R) -and ($r.B -ge $mi.rcMonitor.B)
    $full = ($name -ne "explorer") -and $covers -and (($q -eq 2) -or ($q -eq 3) -or ($q -eq 4))
    $line = (@{ title = $sb.ToString(); proc = $name; full = $full } | ConvertTo-Json -Compress)
    if ($line -ne $last) { [Console]::Out.WriteLine($line); [Console]::Out.Flush(); $last = $line }
  } catch {}
  Start-Sleep -Seconds 4
}
`;
let activityProc = null, lastActivity = null;
/* The small Windows helper (electron/helper/glance-helper.cs): a few MB instead of PowerShell's ~65 MB. Windows tells it
   the moment another window comes to the front, so Soleth always knows the app you were just in, even a second ago.
   It also presses Ctrl+C for "ask about selected text". If it can't run, the PowerShell watcher below takes over. */
const HELPER_EXE = path.join(__dirname, "bin", "glance-helper.exe").replace("app.asar", "app.asar.unpacked");
let helper = null, helperFails = 0, copyWaiters = [];
function startHelper() {
  if (helper || process.platform !== "win32" || !fss.existsSync(HELPER_EXE) || helperFails >= 3) return false;
  let p;
  try { p = spawn(HELPER_EXE, [], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] }); } catch (e) { log("helper failed to start", String(e)); helperFails++; return false; }
  helper = p;
  const started = Date.now();
  let buf = "";
  p.stdout.setEncoding("utf8");
  p.stdout.on("data", (d) => {
    buf += d;
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.type === "copied") { const w = copyWaiters; copyWaiters = []; w.forEach((f) => f(true)); continue; }
      if (m.type === "windows") { const w = windowWaiters; windowWaiters = []; w.forEach((f) => f(m.list || [])); continue; }
      if (m.type === "shot") { const w = shotWaiters.shift(); w?.(!!m.ok); continue; }
      if (m.type === "act") { const w = actWaiters.shift(); w?.(m); continue; }
      if (m.type === "ui") { const w = uiWaiters.shift(); w?.(m); continue; }
      if (m.type !== "fg") continue;
      if (m.proc === "Soleth" || m.proc === "electron") continue; // ignore Soleth itself
      const rect = m.x > -30000 && m.w > 0 && m.h > 0 ? { x: m.x, y: m.y, width: m.w, height: m.h } : null; // minimized windows sit at -32000
      onActivity({ title: m.title, proc: m.proc, full: !!m.full, rect });
    }
  });
  p.on("error", (e) => log("helper error", String(e)));
  p.on("exit", (code) => {
    if (helper === p) helper = null;
    const w = copyWaiters; copyWaiters = []; w.forEach((f) => f(false));
    if (app.isQuitting) return;
    if (Date.now() - started < 10000) helperFails++; // keeps failing right away: give up and use PowerShell
    log("helper exited", code);
    setTimeout(startActivityWatch, 1500);
  });
  return true;
}
// Ctrl+C in the app in front (after the shortcut's keys are released). false if the helper isn't there.
function helperCopy() {
  if (!helper) return Promise.resolve(false);
  return new Promise((resolve) => {
    const t = setTimeout(() => { copyWaiters = copyWaiters.filter((f) => f !== done); resolve(false); }, 3000);
    const done = (ok) => { clearTimeout(t); resolve(ok); };
    copyWaiters.push(done);
    try { helper.stdin.write("copy\n"); } catch { done(false); }
  });
}
// Every app window on screen, front to back, as DIP rectangles (for "capture a window"). [] if the helper isn't there.
let windowWaiters = [];
// Part of the screen (real pixels) as a JPEG file, taken by the helper: Soleth's main thread isn't blocked meanwhile.
let shotWaiters = [];
function helperShot(rect, file) {
  if (!helper) startHelper();
  if (!helper) return Promise.resolve(false);
  return new Promise((resolve) => {
    let t = null;
    const done = (ok) => { clearTimeout(t); resolve(ok); };
    t = setTimeout(() => { shotWaiters = shotWaiters.filter((f) => f !== done); resolve(false); }, 4000);
    shotWaiters.push(done);
    try { helper.stdin.write(`shot ${Math.round(rect.x)} ${Math.round(rect.y)} ${Math.round(rect.width)} ${Math.round(rect.height)} ${file}\n`); } catch { done(false); }
  });
}
// Screen hands (hands.cjs): one command to the helper ("hands click X Y left 1", …), answered with the window in front
let actWaiters = [];
function helperAct(cmd) {
  if (!helper) startHelper();
  if (!helper) return Promise.resolve({ ok: false, note: "Soleth's helper isn't running" });
  return new Promise((resolve) => {
    let t = null;
    const done = (m) => { clearTimeout(t); resolve(m); };
    t = setTimeout(() => { actWaiters = actWaiters.filter((f) => f !== done); resolve({ ok: false, note: "no answer" }); }, 30000);
    actWaiters.push(done);
    try { helper.stdin.write("hands " + String(cmd).replace(/[\r\n]+/g, " ") + "\n"); } catch { done({ ok: false, note: "helper closed" }); }
  });
}
// The screen as a list (hands.cjs screen_read / screen_do): "list [title]" answers with the items,
// "act N press|set FILE|focus" answers like a hands command
let uiWaiters = [];
function helperUi(cmd) {
  if (!helper) startHelper();
  if (!helper) return Promise.resolve({ ok: false, note: "Soleth's helper isn't running" });
  const list = String(cmd).startsWith("list");
  return new Promise((resolve) => {
    let t = null;
    const done = (m) => { clearTimeout(t); resolve(m); };
    t = setTimeout(() => { if (list) uiWaiters = uiWaiters.filter((f) => f !== done); else actWaiters = actWaiters.filter((f) => f !== done); resolve({ ok: false, note: "no answer" }); }, 12000);
    (list ? uiWaiters : actWaiters).push(done);
    try { helper.stdin.write("ui " + String(cmd).replace(/[\r\n]+/g, " ") + "\n"); } catch { done({ ok: false, note: "helper closed" }); }
  });
}
function helperWindows() {
  if (!helper) startHelper(); // normally already running for Soleth; the capture bar needs it too
  if (!helper) return Promise.resolve([]);
  return new Promise((resolve) => {
    const t = setTimeout(() => { windowWaiters = windowWaiters.filter((f) => f !== done); resolve([]); }, 800);
    const done = (list) => {
      clearTimeout(t);
      resolve(list
        .filter((w) => !((w.proc === "Soleth" || w.proc === "electron") && w.title !== "Soleth")) // our own pop-ups never count
        .map((w) => ({ title: w.title, ...screen.screenToDipRect(null, { x: w.x, y: w.y, width: w.w, height: w.h }) })));
    };
    windowWaiters.push(done);
    try { helper.stdin.write("windows\n"); } catch { done([]); }
  });
}
function startActivityWatch() {
  if (startHelper()) return;
  if (helper || activityProc || process.platform !== "win32") return;
  const encoded = Buffer.from(ACTIVITY_SCRIPT, "utf16le").toString("base64");
  activityProc = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded], { windowsHide: true });
  let buf = "";
  activityProc.stdout.setEncoding("utf8");
  activityProc.stdout.on("data", (d) => {
    buf += d;
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      try {
        const a = JSON.parse(line);
        if (a.proc === "Soleth" || a.proc === "electron") continue; // ignore Soleth itself
        onActivity(a);
      } catch {}
    }
  });
  activityProc.on("exit", () => { activityProc = null; });
}
function onActivity(a) {
  lastActivity = { ...a, at: Date.now() };
  if (/^folio$/i.test(a.proc || "")) setFront("folio");
  else { setFront("other"); if (!shiiFocused) folioOutOfView(); }
  if (shiiAtFolio && !shiiBusy && !/^folio$/i.test(a.proc || "")) shiiHome(); // another app came to the front
  shiiFullscreen(!!a.full);
  if (shiiWin && !shiiWin.isDestroyed()) shiiWin.webContents.send("shii:activity", lastActivity);
}
function stopActivityWatch() {
  try { helper?.stdin.end(); } catch {}
  try { helper?.kill(); } catch {}
  helper = null;
  try { activityProc?.kill(); } catch {}
  activityProc = null;
}
ipcMain.handle("shii:activityNow", () => lastActivity);
// Full-screen films, games and presentations: Soleth steps aside (unless you are talking to it) and comes back after.
let shiiBusy = false, shiiAsideForFull = false;
ipcMain.handle("shii:busy", (_e, on) => {
  shiiBusy = !!on;
  if (!on && shiiAtFolio && lastFront.app === "other" && !folio.window.focused) shiiHome();
});
function shiiFullscreen(full) {
  if (!shiiWin || shiiWin.isDestroyed()) return;
  if (full && !shiiBusy && shiiWin.isVisible()) { shiiWin.hide(); shiiAsideForFull = true; }
  else if (!full && shiiAsideForFull) { shiiAsideForFull = false; shiiWin.showInactive(); }
}

/* ---------------- Reminders and timers ---------------- */
// Kept by the app itself (not Soleth's window), so they survive restarts and still ring when Soleth is hidden.
const remFile = () => path.join(app.getPath("userData"), "reminders.json");
let reminders = [];
function remLoad() { try { reminders = JSON.parse(fss.readFileSync(remFile(), "utf8")); } catch { reminders = []; } }
function remSave() {
  try { fss.writeFileSync(remFile(), JSON.stringify(reminders)); } catch {}
  broadcast("reminders:changed", reminders);
}
ipcMain.handle("rem:list", () => reminders);
ipcMain.handle("rem:add", (_e, r) => addReminder(r));
function addReminder(r) {
  if (r?.kind === "countdown") {
    const c = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), kind: "countdown", text: String(r.text || "").slice(0, 200) || "Countdown",
      at: Math.round(+r.at), allDay: r.allDay !== false, repeat: r.repeat === "year" ? "year" : null, stage: 0, created: Date.now(), fired: false, done: false };
    if (!isFinite(c.at)) return null;
    if (!cdSchedule(c, Date.now())) return null; // already over
    reminders.push(c); remSave(); return c;
  }
  const it = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    text: String(r.text || "").slice(0, 200), due: Math.round(+r.due), created: +r.created > 0 && +r.created <= Date.now() ? +r.created : Date.now(), // created: Undo keeps a timer's length
    kind: r.kind === "timer" ? "timer" : "reminder", fired: false, done: false,
    repeat: ["day", "weekdays", "week", "month", "year"].includes(r.repeat) ? r.repeat : null, // repeating reminders ring again
  };
  if (!isFinite(it.due)) return null;
  reminders.push(it);
  remSave();
  return it;
}
ipcMain.handle("rem:cancel", (_e, id) => { reminders = reminders.filter((r) => r.id !== id); remSave(); });
ipcMain.handle("rem:done", (_e, id) => { const r = reminders.find((x) => x.id === id); if (r) { r.done = true; r.fired = true; remSave(); } });
ipcMain.handle("rem:snooze", (_e, id, mins) => {
  const r = reminders.find((x) => x.id === id);
  if (r) { r.due = Date.now() + mins * 60000; r.created = Date.now(); r.fired = false; r.done = false; r.missed = false; remSave(); }
});
ipcMain.handle("rem:clearDone", () => { reminders = reminders.filter((r) => !r.fired); remSave(); });
function remFire(r) {
  const shiiThere = settings.shii.show && shiiWin && !shiiWin.isDestroyed() && shiiWin.isVisible();
  if (shiiThere) shiiWin.webContents.send("shii:reminder", r);
  else if (Notification.isSupported()) {
    if (r.kind === "countdown") new Notification({ title: "Countdown", body: `${r.text} is ${r.when}.`, icon: ICON, silent: false }).show();
    else new Notification({ title: r.kind === "timer" ? "Timer done" : "Reminder", body: r.text || (r.kind === "timer" ? "Time's up." : "It's time."), icon: ICON, silent: false }).show();
  }
}
// A countdown's two moments: 9:00 the day before, and on the day (9:00, or its time if it has one)
function cdMoments(c) {
  const d = new Date(c.at);
  return [new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1, 9).getTime(), c.allDay ? new Date(d.getFullYear(), d.getMonth(), d.getDate(), 9).getTime() : c.at];
}
// sets c.due to its next moment; false when it's over (and doesn't repeat)
function cdSchedule(c, now) {
  for (;;) {
    const [before, on] = cdMoments(c);
    if (c.stage === 0 && before > now) { c.due = before; return true; }
    if (c.stage <= 1 && on > now - 60000) { c.stage = 1; c.due = Math.max(on, now); return true; }
    const dayEnd = new Date(new Date(c.at).setHours(23, 59, 59, 999)).getTime();
    if (!c.repeat) { c.due = dayEnd; return now <= dayEnd; } // still "today" until midnight
    const d = new Date(c.at); d.setFullYear(d.getFullYear() + 1); c.at = d.getTime(); c.stage = 0;
  }
}
function remAdvance(d, repeat) {
  if (repeat === "day") d.setDate(d.getDate() + 1);
  else if (repeat === "weekdays") { do d.setDate(d.getDate() + 1); while (d.getDay() === 0 || d.getDay() === 6); }
  else if (repeat === "week") d.setDate(d.getDate() + 7);
  else if (repeat === "month") d.setMonth(d.getMonth() + 1);
  else d.setFullYear(d.getFullYear() + 1);
}
function remCheck() {
  const now = Date.now();
  let changed = false;
  for (const r of reminders) {
    if (r.fired || r.due > now) continue;
    changed = true;
    if (r.kind === "countdown") {
      if (r.stage === 0 || r.stage === 1) remFire({ ...r, when: r.stage === 0 ? "tomorrow" : "today", firedAt: now });
      r.stage = r.stage === 0 ? 1 : 2;
      if (r.stage === 2 && r.repeat) { const d = new Date(r.at); d.setFullYear(d.getFullYear() + 1); r.at = d.getTime(); r.stage = 0; }
      if (!cdSchedule(r, now)) { r.fired = true; r.done = true; r.firedAt = now; }
      continue;
    }
    if (r.repeat) { // rings, then moves on to its next time (one it missed while the PC was off only rings once)
      remFire({ ...r, firedAt: now, missed: now - r.due > 2 * 60000 });
      const d = new Date(r.due);
      while (d.getTime() <= now) remAdvance(d, r.repeat);
      r.due = d.getTime(); r.created = now;
      continue;
    }
    r.fired = true; r.firedAt = now; r.missed = now - r.due > 2 * 60000;
    remFire(r);
  }
  // keep finished ones for two days so you can still see them, then let them go
  const before = reminders.length;
  reminders = reminders.filter((r) => !r.fired || now - (r.firedAt || r.due) < 2 * 86400000);
  if (changed || reminders.length !== before) remSave();
}

/* ---------------- Ask Soleth about selected text ---------------- */
// Copies whatever is selected in the app in front (by sending Ctrl+C), then puts your clipboard back.
const COPY_SCRIPT = String.raw`
Add-Type -AssemblyName System.Windows.Forms
$i = 0
while ([System.Windows.Forms.Control]::ModifierKeys -ne "None" -and $i -lt 40) { Start-Sleep -Milliseconds 40; $i++ }
[System.Windows.Forms.SendKeys]::SendWait("^c")
`;
function runPowerShell(script, timeout = 5000) {
  return new Promise((resolve) => {
    const encoded = Buffer.from(script, "utf16le").toString("base64");
    const p = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded], { windowsHide: true });
    const t = setTimeout(() => { try { p.kill(); } catch {} resolve(); }, timeout);
    p.on("exit", () => { clearTimeout(t); resolve(); });
    p.on("error", () => { clearTimeout(t); resolve(); });
  });
}
let selecting = false;
async function askAboutSelection() {
  if (selecting) return;
  selecting = true;
  try {
    // keep what you had on the clipboard, to put it back afterwards
    let saved = null;
    try {
      const items = await clipboard.read();
      saved = await Promise.all(items.map(async (it) => { const o = {}; for (const ty of it.types) { try { o[ty] = await it.getType(ty); } catch {} } return o; }));
    } catch {}
    const marker = "glance-selection-" + Date.now();
    await clipboard.writeText(marker);
    if (!(await helperCopy())) await runPowerShell(COPY_SCRIPT);
    let text = "";
    for (let i = 0; i < 12; i++) {
      await new Promise((r) => setTimeout(r, 70));
      text = await clipboard.readText();
      if (text && text !== marker) break;
    }
    if (text === marker) text = "";
    try {
      if (saved && saved.length) await clipboard.write(saved.filter((o) => Object.keys(o).length).map((o) => new ClipboardItem(o)));
      else await clipboard.clear();
    } catch (e) { log("clipboard restore failed", String(e)); }
    if (!settings.shii.show) { settings.shii.show = true; saveSettings(); }
    if (!shiiWin || shiiWin.isDestroyed()) { createShii(); await new Promise((r) => setTimeout(r, 900)); }
    shiiWin.focus();
    shiiWin.webContents.send("shii:selection", { text: text.trim().slice(0, 6000) });
  } catch (e) {
    log("ask about selection failed", String(e));
  } finally {
    selecting = false;
  }
}

/* Soleth's memory: a small local file. "About you" is written by you; facts are added only when you say yes. */
const MEM_ABOUT_MAX = 1500, MEM_FACTS_MAX = 40, MEM_FACT_LEN = 140;
const memFile = () => path.join(app.getPath("userData"), "shii-memory.json");
function memRead() {
  try { const m = JSON.parse(fss.readFileSync(memFile(), "utf8")); return { about: String(m.about || ""), facts: Array.isArray(m.facts) ? m.facts : [] }; }
  catch { return { about: "", facts: [] }; }
}
function memWrite(m) {
  const clean = { about: String(m.about || "").slice(0, MEM_ABOUT_MAX), facts: (m.facts || []).slice(-MEM_FACTS_MAX) };
  fss.writeFileSync(memFile(), JSON.stringify(clean, null, 2));
  broadcast("shii:memoryChanged", clean);
  return clean;
}
ipcMain.handle("shii:memory", () => memRead());
ipcMain.handle("shii:memorySave", (_e, patch) => memWrite({ ...memRead(), ...patch }));
ipcMain.handle("shii:remember", (_e, text) => {
  const fact = String(text || "").replace(/\s+/g, " ").trim().slice(0, MEM_FACT_LEN);
  if (!fact) return memRead();
  const m = memRead();
  if (m.facts.some((f) => f.text.toLowerCase() === fact.toLowerCase())) return m;
  m.facts.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), text: fact, created: Date.now() });
  return memWrite(m);
});
ipcMain.handle("shii:forget", (_e, id) => { const m = memRead(); m.facts = id === "*" ? [] : m.facts.filter((f) => f.id !== id); return memWrite(m); });
// Settings: a window of their own (one at a time; asking again brings it up on the section asked for).
function openSettingsAt(section = "general") {
  if (settingsWin && !settingsWin.isDestroyed()) {
    if (settingsWin.isMinimized()) settingsWin.restore();
    settingsWin.show();
    settingsWin.focus();
    settingsWin.webContents.send("open-settings", { section });
    return;
  }
  const d = cursorDisplay().workArea;
  const width = Math.round(Math.min(d.width * 0.9, 1040)), height = Math.round(Math.min(d.height * 0.9, 740));
  const w = baseWindow({ width, height, minWidth: 720, minHeight: 460, title: "Soleth Settings", x: Math.round(d.x + (d.width - width) / 2), y: Math.round(d.y + (d.height - height) / 2) });
  w.loadURL(pageURL("settings.html", `?section=${encodeURIComponent(section || "general")}`));
  settingsWin = w;
  w.on("closed", () => { if (settingsWin === w) settingsWin = null; });
}
ipcMain.handle("app:openSettings", (_e, section) => openSettingsAt(section));
// Soleth's Projects "+": your recent screenshots (as files Claude Code can read), and any files from this PC
ipcMain.handle("proj:captures", () => index.filter((c) => c.kind === "image").slice(0, 6).map((c) => ({
  id: c.id, path: path.join(capDir(c.id), c.edited ? "edited.png" : "original.png"),
  thumb: `app://glance/capture/${encodeURIComponent(c.id)}/thumb.jpg?v=${c.updated || 0}`, title: c.title || "" })));
// A file attached in Soleth's chat: a picture (made small, plus its text), a text file (its text), or a PDF (opens in the reader)
const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|jsonl|xml|html?|css|js|mjs|cjs|ts|tsx|jsx|py|java|c|cc|cpp|h|hpp|cs|go|rs|rb|php|sh|ps1|bat|sql|ya?ml|toml|ini|cfg|conf|log|tex|srt|vtt)$/i;
ipcMain.handle("shii:readFile", async (_e, p) => {
  try {
    const st = await fs.stat(p);
    const name = path.basename(p);
    if (/\.pdf$/i.test(p)) return { kind: "pdf", name };
    if (/\.(png|jpe?g|gif|webp|bmp)$/i.test(p)) {
      if (st.size > 40e6) return { kind: "other", name, why: "too big" };
      let img = nativeImage.createFromPath(p);
      if (img.isEmpty()) return { kind: "other", name };
      const { width, height } = img.getSize(), big = Math.max(width, height);
      if (big > 1600) img = img.resize({ width: Math.round(width * 1600 / big), height: Math.round(height * 1600 / big), quality: "good" });
      const jpg = img.toJPEG(88);
      const text = await ocrImage(jpg, settings.ocrLangs, { whole: true }).then((r) => r.text).catch(() => "");
      return { kind: "image", name, image: "data:image/jpeg;base64," + jpg.toString("base64"), text };
    }
    if (st.size <= 400000) {
      const buf = await fs.readFile(p);
      if (TEXT_EXT.test(p) || !buf.includes(0)) return { kind: "text", name, text: buf.toString("utf8").slice(0, 60000), cut: buf.length > 60000 };
    }
    return { kind: "other", name };
  } catch (e) { return { kind: "other", why: String(e.message || e) }; }
});
// The eye in a space: a picture of the screen (without Soleth) saved as a file, so Claude Code can look at it
ipcMain.handle("proj:screenShot", async () => {
  try {
    const pet = shiiPetSize(), a = shiiAnchor();
    const r = lastActivity?.rect, rr = r ? screen.screenToDipRect(null, r) : null;
    const d = rr ? screen.getDisplayNearestPoint({ x: Math.round(rr.x + rr.width / 2), y: Math.round(rr.y + rr.height / 2) }) : screen.getDisplayNearestPoint({ x: a.x + pet.w / 2, y: a.y + pet.h / 2 });
    const dir = path.join(app.getPath("userData"), "drops"); await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, `${newId()}-screen.jpg`);
    if (!shiiShieldFor) { shiiShield(true); await new Promise((res) => setTimeout(res, 90)); }
    let ok = false;
    try { ok = await helperShot(screen.dipToScreenRect(null, d.bounds), file); } finally { shiiShieldNormal(); }
    return ok ? file : null;
  } catch (e) { log("space screenshot failed", String(e)); return null; }
});
ipcMain.handle("proj:pickFiles", async () => {
  const r = await dialog.showOpenDialog(shiiWin && !shiiWin.isDestroyed() ? shiiWin : undefined, { title: "Attach files", properties: ["openFile", "multiSelections"] });
  return r.canceled ? [] : r.filePaths;
});
// Which app opens PDFs when you double-click one: Soleth, or another one (Windows keeps that choice per user)
const regValue = (key, name) => new Promise((resolve) => {
  execFile("reg.exe", ["query", key, ...(name ? ["/v", name] : ["/ve"])], { windowsHide: true, timeout: 5000 }, (err, out) => {
    if (err) return resolve(null);
    const m = String(out).match(/REG_(?:SZ|EXPAND_SZ)\s+(.*)/);
    resolve(m ? m[1].trim() : null);
  });
});
ipcMain.handle("app:pdfDefault", async () => {
  const prog = await regValue("HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.pdf\\UserChoice", "ProgId");
  const cmd = prog ? await regValue(`HKCU\\Software\\Classes\\${prog}\\shell\\open\\command`, null) || await regValue(`HKCR\\${prog}\\shell\\open\\command`, null) : null;
  const isGlance = !!cmd && cmd.toLowerCase().includes(path.basename(process.execPath).toLowerCase()) && /soleth|glance/i.test(cmd);
  return { isGlance, other: isGlance ? null : prog === "MSEdgePDF" ? "Microsoft Edge" : /acro/i.test(prog || "") ? "Adobe Acrobat" : prog ? "another app" : null };
});
// Windows lets only you choose the PDF app: this opens the right page in Windows Settings
ipcMain.handle("app:openDefaultApps", () => shell.openExternal("ms-settings:defaultapps"));
// Windows' own setting for the Print Screen key (it opens the Snipping Tool by default)
ipcMain.handle("app:openKeyboardSettings", () => shell.openExternal("ms-settings:easeofaccess-keyboard"));
ipcMain.handle("folio:openSettings", (_e, section) => openSettingsAt(section === "ai" ? "ai" : "general")); // the reader's "Appearance…": Soleth decides the look
let shiiHandsLock = false; // while an AI clicks or scrolls on the screen, Soleth lets every click through (even over its chat)
ipcMain.handle("shii:mouse", (_e, interactive) => { if (!shiiHandsLock && shiiWin && !shiiWin.isDestroyed()) shiiWin.setIgnoreMouseEvents(!interactive, { forward: true }); });
ipcMain.handle("shii:focus", () => { if (shiiWin && !shiiWin.isDestroyed()) shiiWin.focus(); });
// Resizing the chat from its corner: the window opens up while you drag, then fits the new size
ipcMain.handle("shii:resizeStart", () => ({ chat: shiiChat() }));
ipcMain.handle("shii:resizeEnd", (_e, tab, size) => {
  if (tab !== "projects" && tab !== "tasks") return;
  delete settings.shii.chat; // (2.4.3–2.4.5 kept one size for every tab)
  settings.shii.chatSizes = { ...(settings.shii.chatSizes || {}), [tab]: size ? { w: Math.round(+size.w || SHII_CHAT.w), h: Math.round(+size.h || SHII_CHAT.h) } : null };
  saveSettings();
  shiiSendLayout();
});
// Files dropped or pasted into Soleth without a place on disk (an image from a web page, a pasted picture): kept in Soleth's folder
ipcMain.handle("shii:dropFile", async (_e, name, bytes) => {
  const dir = path.join(app.getPath("userData"), "drops");
  await fs.mkdir(dir, { recursive: true });
  const safe = String(name || "file").replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").slice(-80) || "file";
  const file = path.join(dir, newId() + "-" + safe);
  await fs.writeFile(file, Buffer.from(bytes));
  return file;
});
// An image dropped into Soleth's chat: it becomes a capture (like a screenshot), so Soleth can look at it
ipcMain.handle("shii:dropImage", async (_e, file) => {
  const img = nativeImage.createFromPath(String(file || ""));
  if (img.isEmpty()) return null;
  return (await addImageCapture(img, 1)).id;
});
/* Dragging Soleth: the app follows the real mouse (Windows' own cursor position), about 120 times a second, from the
   moment the drag starts until you let go. Soleth's spot = its spot when you grabbed it + how far the mouse has gone.
   (Before 2.11.5 Soleth's page reported the distance itself. A page works out the mouse position from where it thinks
   its window is, and while the window is moving that lags behind on some PCs: Soleth moved less than the mouse and the
   mouse slid off it.) The window keeps its size on every step, also when it crosses to a screen with other scaling. */
// (shiiDrag is declared with shiiWin above: { win: bounds when grabbed, cur: cursor when grabbed, timer, at: last spot })
function shiiDragTick() {
  const d = shiiDrag;
  if (!d || !shiiWin || shiiWin.isDestroyed()) return shiiDragStop();
  const c = screen.getCursorScreenPoint();
  const x = Math.round(d.win.x + c.x - d.cur.x), y = Math.round(d.win.y + c.y - d.cur.y);
  if (d.at && d.at.x === x && d.at.y === y) return;
  d.at = { x, y };
  shiiWin.setBounds({ x, y, width: d.win.width, height: d.win.height });
}
function shiiDragStop() { if (shiiDrag?.timer) clearInterval(shiiDrag.timer); shiiDrag = null; }
// pressed on Soleth: remember where it and the mouse are (it only moves once the page says the mouse really moved)
ipcMain.handle("shii:moveStart", () => {
  shiiDragStop();
  if (shiiWin && !shiiWin.isDestroyed()) shiiDrag = { win: shiiWin.getBounds(), cur: screen.getCursorScreenPoint(), timer: null, at: null };
});
// the mouse moved past a few pixels while pressed: follow it from now on
ipcMain.handle("shii:move", () => {
  if (!shiiWin || shiiWin.isDestroyed()) return;
  if (!shiiDrag) shiiDrag = { win: shiiWin.getBounds(), cur: screen.getCursorScreenPoint(), timer: null, at: null };
  if (!shiiDrag.timer) { shiiDrag.timer = setInterval(shiiDragTick, 8); shiiDragTick(); }
});
ipcMain.handle("shii:moveEnd", () => {
  if (shiiDrag) shiiDragTick(); // the last few pixels before you let go
  shiiDragStop();
  if (!shiiWin || shiiWin.isDestroyed()) return;
  const pet = shiiPetSize();
  const b = shiiWin.getBounds();
  let x = shiiLayout.side === "right" ? b.x + b.width - SHII_MARGIN - pet.w : b.x + SHII_MARGIN;
  let y = shiiLayout.vert === "bottom" ? b.y + b.height - SHII_MARGIN - pet.h : b.y + SHII_MARGIN;
  const wa = screen.getDisplayNearestPoint({ x: x + pet.w / 2, y: y + pet.h / 2 }).workArea;
  x = Math.max(wa.x, Math.min(x, wa.x + wa.width - pet.w));
  y = Math.max(wa.y, Math.min(y, wa.y + wa.height - pet.h));
  settings.shii.pos = { x: Math.round(x), y: Math.round(y) };
  shiiAtFolio = false; // you put it somewhere: that is its spot now
  saveSettings();
  shiiPlace();
});
/* Folio: when you come to Soleth from Folio, Soleth reads the PDF page instead of taking a screenshot.
   "Came from Folio" means: the last app in front before Soleth was Folio, and Folio is still open and not minimized.
   That is tracked from events, not guessed: Folio getting or losing focus, Soleth losing focus, and the window
   watcher seeing another app. (The watcher alone polls every few seconds and can miss a quick switch.) */
let lastFront = { app: null, at: 0 }, shiiFromFolio = false, shiiFocused = false;
const setFront = (app) => { lastFront = { app, at: Date.now() }; };
const folioVisible = () => folio.ready && !folio.window.minimized && !!folio.window.bounds;
function folioOutOfView() { // minimized, closed, or another app took over while you chat
  if (!shiiFromFolio) return;
  shiiFromFolio = false;
  shiiSendFolio(null);
}
folio.on("window", (w) => {
  if (w.focused) setFront("folio");
  else setTimeout(() => { if (!folio.window.focused && !shiiFocused) setFront("other"); }, 700); // focus went to another app, not to Soleth
  if (!folioVisible()) folioOutOfView();
});
folio.on("connected", (w) => { if (w.focused) setFront("folio"); });
folio.on("disconnected", () => folioOutOfView());
function shiiFocusChange(focused) {
  shiiFocused = focused;
  if (focused) return shiiFolioCheck();
  // You left Soleth: if Folio doesn't come to the front, you went somewhere else.
  setTimeout(() => { if (!folio.window.focused && !shiiFocused) { setFront("other"); folioOutOfView(); } }, 700);
}
// text you select in the PDF reader (shown in the chat when you came from the reader)
folio.on("selection", (s) => { if (shiiWin && !shiiWin.isDestroyed()) shiiWin.webContents.send("shii:folioSelection", s); });
// the page you are on, live while you scroll (only shown when you came to Soleth from Folio)
folio.on("page", (p) => { if (shiiFromFolio) shiiSendFolio(p); });
function shiiSendFolio(info) { if (shiiWin && !shiiWin.isDestroyed()) shiiWin.webContents.send("shii:folio", info); }
async function shiiFolioCheck() {
  shiiFromFolio = lastFront.app === "folio" && folioVisible();
  if (!shiiFromFolio) return shiiSendFolio(null);
  const info = await folio.request("info", {}, 3000);
  if (!shiiFromFolio) return; // something changed while we asked
  shiiSendFolio(info?.open ? { name: info.name, page: info.page, pages: info.pages, shown: info.shown, selection: info.selection || "" } : null);
}
/* Sits with Folio: while Folio is in front, Soleth hops to its bottom-right corner; when another app comes to the
   front (or Folio is minimized or closed) it goes back to its own spot. Only on these switches, never while
   you drag Folio around, and never while you are chatting with it. */
let shiiAtFolio = false;
function shiiToFolio(b) {
  if (!shiiWin || shiiWin.isDestroyed() || !b || shiiDrag?.timer) return;
  const pet = shiiPetSize();
  const spot = { x: Math.round(b.x + b.width - pet.w - 22), y: Math.round(b.y + b.height - pet.h - 6) }; // clear of the scrollbar
  const { bounds, side, vert } = shiiBounds(spot);
  shiiLayout = { side, vert };
  shiiWin.setBounds(bounds);
  shiiSendLayout();
  shiiAtFolio = true;
}
function shiiHome() {
  if (!shiiAtFolio || !shiiWin || shiiWin.isDestroyed()) return;
  shiiAtFolio = false;
  shiiPlace();
}
function shiiFolioWindow(w) {
  // Soleth stays where you put it: it no longer moves to the PDF reader's corner (it only goes back if it was there)
  if (!shiiWin || shiiWin.isDestroyed() || shiiBusy) return;
  if (shiiAtFolio) shiiHome();
  return;
  if (w.focused && !w.minimized && w.bounds) shiiToFolio(w.bounds);
  else if (w.minimized || !w.bounds) shiiHome();
}
folio.on("window", shiiFolioWindow);
folio.on("connected", shiiFolioWindow);
folio.on("disconnected", () => shiiHome());
ipcMain.handle("shii:folioCheck", async () => { await shiiFolioCheck(); return shiiFromFolio; });

/* Soleth using the reader (the reader's side is src/folio/shiibridge.js). Soleth asks what's open, how the actions it
   wants read (and whether they need your OK: Soleth shows that card itself), and runs them one at a time.
   While it works, the PDF is brought forward so you can watch (without taking the keyboard away from the chat). */
function revealReader() {
  if (desk.activeKind() !== "pdf") { const last = desk.lastOf("pdf"); if (last) desk.activate(last); }
  const w = desk.win;
  if (w && !w.isDestroyed()) { if (w.isMinimized()) w.restore(); if (!w.isVisible()) w.showInactive(); }
}
const readerStatus = async () => (folio.ready ? await folio.request("status", {}, 4000) : null) || { docs: [], active: null, signature: false, closed: true };
ipcMain.handle("shii:reader", async (_e, op, payload = {}) => {
  try {
    if (op === "status") return await readerStatus();
    if (op === "plan") return folio.ready ? await folio.request("plan", { actions: payload.actions || [] }, 5000) : null;
    if (op === "open") { // a PDF from the shelf while the reader isn't running yet
      const file = String(payload.path || "");
      if (!/\.pdf$/i.test(file) || !fss.existsSync(file)) return { ok: false, result: "That PDF isn't there any more (moved or deleted)." };
      await folio.open([file]);
      const want = path.basename(file).toLowerCase();
      for (let i = 0; i < 60; i++) {
        const st = folio.ready ? await folio.request("status", {}, 2000) : null;
        if (st?.active && st.active.name.toLowerCase() === want) return { ok: true, result: `Opened “${st.active.name}” (${st.active.pages} pages).` };
        await new Promise((r) => setTimeout(r, 250));
      }
      return { ok: false, result: "The PDF didn't open in time." };
    }
    if (op === "run") {
      if (!folio.ready) return { ok: false, result: "No PDF is open in the reader." };
      revealReader();
      const r = await folio.request("tool", { name: payload.name, args: payload.args || {} }, 10 * 60 * 1000);
      return r || { ok: false, result: "The reader didn't answer." };
    }
  } catch (e) { return { ok: false, result: "Failed: " + (e?.message || e) }; }
  return null;
});
async function folioPage() {
  if (!shiiFromFolio || !folioVisible()) return null;
  const r = await folio.request("page", { image: true });
  if (!r?.open || r.error) return null;
  return { image: r.image || null, text: r.text || "", source: "folio", name: r.name, path: r.path || "", page: r.page, pages: r.pages, shown: r.shown, texts: r.texts, selection: r.selection || "" };
}

// What Soleth sees: the screen it sits on, as a picture (for vision models) plus the text read from it.
// Coming from Folio, it gets the PDF page you are reading instead (all of it, straight from the file).
ipcMain.handle("shii:capture", async () => {
  try {
    const fromFolio = await folioPage();
    if (fromFolio) return fromFolio;
    const pet = shiiPetSize(), a = shiiAnchor();
    const r = lastActivity?.rect;
    const rr = r ? screen.screenToDipRect(null, r) : null;
    const d = rr ? screen.getDisplayNearestPoint({ x: Math.round(rr.x + rr.width / 2), y: Math.round(rr.y + rr.height / 2) })
      : screen.getDisplayNearestPoint({ x: a.x + pet.w / 2, y: a.y + pet.h / 2 });
    if (!shiiShieldFor) { shiiShield(true); await new Promise((r) => setTimeout(r, 90)); }
    // The helper takes the picture (Electron's own capture blocks Soleth's main thread for ~0.5 s, and with it the
    // mouse and keyboard while Soleth's click-through window waits). Electron's capture only if the helper can't.
    let img = null, jpg = null;
    try {
      const file = path.join(app.getPath("temp"), `glance-look-${Date.now()}.jpg`);
      if (await helperShot(screen.dipToScreenRect(null, d.bounds), file)) {
        jpg = await fs.readFile(file); fs.unlink(file).catch(() => {});
        img = nativeImage.createFromBuffer(jpg);
        if (img.isEmpty()) { img = null; jpg = null; }
      }
      if (!img) {
        const map = await grabScreens();
        const s = map.get(String(d.id)) || [...map.values()][0];
        if (!s) return null;
        img = s.img; jpg = img.toJPEG(92);
      }
    } finally { shiiShieldNormal(); }
    const { width, height } = img.getSize();
    const small = Math.max(width, height) > 1600 ? (width >= height ? img.resize({ width: 1600, quality: "good" }) : img.resize({ height: 1600, quality: "good" })) : img;
    const text = await ocrImage(jpg, settings.ocrLangs, { whole: true }).then((r) => r.text).catch(() => "");
    return { image: "data:image/jpeg;base64," + small.toJPEG(85).toString("base64"), text, width, height };
  } catch (e) {
    log("shii capture failed", String(e));
    return null;
  }
});
ipcMain.handle("shii:menu", (_e, info = {}) => {
  if (!shiiWin || shiiWin.isDestroyed()) return;
  const setShii = (patch) => { settings.shii = { ...settings.shii, ...patch }; saveSettings(); broadcast("settings:changed", pub()); };
  const act = (a) => shiiWin?.webContents.send("shii:action", a);
  // Kept short: things you do with Soleth. Everything else (size, sarcasm, roasting, comments, walks,
  // memory, character) lives in Settings → Soleth.
  Menu.buildFromTemplate([
    { label: "PDF reader", click: () => folio.open() }, // its Home tab: recent PDFs, Browse files, PDF tools
    { type: "separator" },
    ...(info?.orb ? [] : [ // the mushroom only
      { label: "Pet Soleth", click: () => act({ type: "pet" }) },
      { label: "Water Soleth", click: () => act({ type: "water" }) },
      { type: "separator" },
    ]),
    { label: "Hide Soleth", click: () => { setShii({ show: false }); destroyShii(); } },
    { type: "separator" },
    { label: "Settings…", click: () => openSettingsAt("shii") },
    { label: "Help", click: () => openSettingsAt("help") },
    { type: "separator" },
    ...updateItem(),
    { label: "Quit Soleth", click: () => { app.isQuitting = true; app.quit(); } },
  ]).popup({ window: shiiWin });
});

/* ---------------- Library IPC ---------------- */
ipcMain.handle("lib:list", () => index);
ipcMain.handle("lib:get", (_e, id) => findCap(id) || null);
ipcMain.handle("lib:file", async (_e, id, name) => {
  if (!/^[\w-]+$/.test(id) || !/^[\w.-]+$/.test(name)) throw new Error("bad name");
  const buf = await fs.readFile(path.join(capDir(id), name));
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
});
ipcMain.handle("lib:fileUrl", (_e, id, name) => `app://glance/capture/${encodeURIComponent(id)}/${encodeURIComponent(name)}?v=${findCap(id)?.updated || 0}`);
ipcMain.handle("lib:update", async (_e, id, patch) => {
  const cap = findCap(id);
  if (!cap) return null;
  Object.assign(cap, patch, { updated: Date.now() });
  saveIndexSoon();
  broadcast("lib:changed", { id, type: "updated" });
  return cap;
});
ipcMain.handle("lib:readJson", async (_e, id, name) => {
  try { return JSON.parse(await fs.readFile(path.join(capDir(id), name), "utf8")); } catch { return null; }
});
ipcMain.handle("lib:delete", async (_e, ids) => {
  for (const id of [].concat(ids)) {
    if (!/^[\w-]+$/.test(id)) continue;
    index = index.filter((c) => c.id !== id);
    await fs.rm(capDir(id), { recursive: true, force: true });
  }
  saveIndexSoon();
  broadcast("lib:changed", { type: "deleted" });
  return true;
});
ipcMain.handle("lib:reveal", (_e, id) => {
  const cap = findCap(id);
  shell.showItemInFolder(path.join(capDir(id), cap?.kind === "video" ? cap.file || "video.webm" : "original.png"));
});

/* ---------------- Clipboard / save ---------------- */
ipcMain.handle("clip:image", async (_e, data) => { await copyPng(Buffer.from(data)); return true; });
ipcMain.handle("clip:text", async (_e, text) => { await clipboard.writeText(text); return true; });
ipcMain.handle("save:quick", async (_e, data, ext, name) => {
  const dir = saveFolder();
  await fs.mkdir(dir, { recursive: true });
  const d = new Date(), p = (n) => String(n).padStart(2, "0");
  const base = name || `Soleth ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
  let file = path.join(dir, `${base}.${ext}`), n = 2;
  while (fss.existsSync(file)) file = path.join(dir, `${base} (${n++}).${ext}`);
  await fs.writeFile(file, Buffer.from(data));
  return file;
});
ipcMain.handle("save:as", async (e, data, ext, name) => {
  const filters = ext === "webm" || ext === "mp4" ? [{ name: "Video", extensions: [ext] }] : [{ name: "Image", extensions: [ext] }];
  const res = await dialog.showSaveDialog(BrowserWindow.fromWebContents(e.sender), { defaultPath: path.join(saveFolder(), `${name || "Soleth"}.${ext}`), filters });
  if (res.canceled || !res.filePath) return null;
  await fs.writeFile(res.filePath, Buffer.from(data));
  return res.filePath;
});
ipcMain.handle("shell:showItem", (_e, p) => shell.showItemInFolder(p));
ipcMain.handle("dialog:folder", async (e) => {
  const res = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), { properties: ["openDirectory", "createDirectory"] });
  return res.canceled ? null : res.filePaths[0];
});

/* ---------------- Settings IPC ---------------- */
ipcMain.handle("settings:get", () => (pub()));
ipcMain.handle("settings:set", (_e, patch) => {
  if (patch && "hotkeys" in patch && !patch.hotkeys) patch = { ...patch, hotkeys: { ...DEFAULTS.hotkeys } }; // Settings → Shortcuts → Reset
  const listenBefore = settings.listen;
  Object.assign(settings, patch);
  if (patch.ai) settings.ai = { ...DEFAULTS.ai, ...settings.ai, ...patch.ai };
  if (patch.listen) { settings.listen = { ...DEFAULTS.listen, ...listenBefore, ...patch.listen }; listen.settingsChanged(listenBefore, settings.listen); }
  saveSettings();
  if (patch.hotkeys || "printScreen" in patch) registerHotkeys();
  if ("startWithWindows" in patch) applyLogin();
  if ("autoUpdate" in patch) require("./updater.cjs").schedule();
  if (patch.shii) {
    settings.shii = { ...DEFAULTS.shii, ...settings.shii, ...patch.shii };
    shiiShieldNormal();
    saveSettings();
    if (!settings.shii.show) destroyShii();
    else if (!shiiWin || shiiWin.isDestroyed()) createShii();
    else shiiPlace();
  }
  if ("theme" in patch || "accent" in patch) setTimeout(deskTheme, 50);
  if ("theme" in patch) {
    nativeTheme.themeSource = settings.theme === "forest" ? "dark" : settings.theme;
    for (const w of BrowserWindow.getAllWindows()) {
      if (w.setTitleBarOverlay && (w === desk.win || w === settingsWin)) { try { w.setTitleBarOverlay(titleBarOverlay()); } catch {} }
      if (w === desk.win || w === settingsWin) w.setBackgroundColor(themeBg()); // the others (Soleth, the capture bar) are see-through
    }
    for (const v of desk.views()) if (!(desk.toolOverlay && v === folio.view)) v.setBackgroundColor(themeBg());
  }
  broadcast("settings:changed", pub());
  return pub();
});
ipcMain.on("theme:sync", (e) => {
  e.returnValue = { theme: themeName(), accent: "graphite" };
});
nativeTheme.on("updated", () => {
  if (settings.theme !== "system") return;
  setTimeout(deskTheme, 50);
  const t = nativeTheme.shouldUseDarkColors ? "dark" : "light";
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.isDestroyed()) continue;
    w.webContents.send("theme:changed", t);
    if (w === desk.win || w === settingsWin) { try { w.setTitleBarOverlay(titleBarOverlay()); } catch {} w.setBackgroundColor(themeBg()); }
  }
});
ipcMain.handle("hotkeys:pause", (_e, on) => { if (on) globalShortcut.unregisterAll(); else registerHotkeys(); });
ipcMain.handle("app:pdfReader", () => folio.open());
ipcMain.handle("app:openPdf", (_e, p) => (p ? folio.open([p]) : folio.openDialog()));
// merge, after dropping several PDFs on the reader's window: the tool's dialog shows over the window
ipcMain.handle("app:pdfTool", (_e, tool, args) => folio.runTool(String(tool), args || {}));
ipcMain.handle("app:pickPdfs", async (e) => {
  const res = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), { properties: ["openFile", "multiSelections"], filters: [{ name: "PDF", extensions: ["pdf"] }] });
  return res.canceled ? [] : res.filePaths;
});
ipcMain.handle("app:info", () => ({ version: app.getVersion(), dataDir: app.getPath("userData") }));
ipcMain.handle("app:openData", () => shell.openPath(app.getPath("userData")));
// the licenses file sits next to the app (outside the archive) so Notepad can open it
ipcMain.handle("app:openNotices", () => shell.openPath(app.isPackaged ? path.join(process.resourcesPath, "THIRD_PARTY_NOTICES.txt") : path.join(__dirname, "..", "build", "THIRD_PARTY_NOTICES.txt")));
ipcMain.handle("app:capture", (e) => captureFrom(e.sender, "capture"));

/* ---------------- Hotkeys / tray / startup ---------------- */
let hotkeyStatus = {};
function registerHotkeys() {
  globalShortcut.unregisterAll();
  const map = {
    capture: () => startRegion("capture"), delayed: () => delayedCapture(), text: () => startRegion("text"),
    shii: () => summonShii(), selection: () => askAboutSelection(), voice: () => summonShii({ voice: true }),
  };
  hotkeyStatus = {};
  for (const [key, fn] of Object.entries(map)) {
    const acc = settings.hotkeys[key];
    let ok = false;
    try { ok = !!acc && globalShortcut.register(acc.replace(/Ctrl/g, "CommandOrControl"), fn); } catch {}
    hotkeyStatus[key] = ok;
  }
  if (settings.printScreen) {
    let ok = false;
    try { ok = globalShortcut.register("PrintScreen", () => startRegion("capture")); } catch {}
    hotkeyStatus.printScreen = ok; // false: Windows keeps the key for the Snipping Tool
  }
}
function applyLogin() {
  if (!app.isPackaged) return;
  const want = !!settings.startWithWindows;
  if (!want) {
    // Off: only take out an entry that starts THIS copy of Soleth. All copies share one entry name, so another copy
    // (a test build, an old unpacked folder) with the switch off must never remove the installed Soleth's entry.
    const cur = app.getLoginItemSettings({ args: ["--hidden"] });
    if (!cur.openAtLogin && !cur.executableWillLaunchAtLogin && !cur.launchItems?.length) return;
  }
  app.setLoginItemSettings({ openAtLogin: want, args: ["--hidden"] });
}
// In the tray and Soleth's menu while a downloaded update waits (it also installs by itself when you quit)
function updateItem() {
  const v = require("./updater.cjs").readyVersion();
  return v ? [{ label: `Restart to update to ${v}`, click: () => require("./updater.cjs").restartNow() }] : [];
}
function buildTray() {
  let img = nativeImage.createFromPath(TRAY_ICON);
  if (img.isEmpty()) img = nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 });
  tray = new Tray(img);
  tray.setToolTip("Soleth");
  const menu = () => Menu.buildFromTemplate([
    { label: "Ask Soleth", accelerator: settings.hotkeys.shii, registerAccelerator: false, click: () => summonShii() },
    { type: "separator" },
    { label: "Screenshot", accelerator: settings.hotkeys.capture, registerAccelerator: false, click: () => startRegion("capture") },
    { label: `Screenshot in ${settings.delaySeconds || 3} s`, accelerator: settings.hotkeys.delayed, registerAccelerator: false, click: () => delayedCapture() },
    { label: "Copy text from screen", accelerator: settings.hotkeys.text, registerAccelerator: false, click: () => startRegion("text") },
    { type: "separator" },
    { label: "PDF reader", click: () => folio.open() }, // its Home tab: recent PDFs, Browse files, PDF tools
    settings.shii.show
      ? { label: "Hide Soleth", click: () => { settings.shii.show = false; saveSettings(); destroyShii(); broadcast("settings:changed", pub()); } }
      : { label: "Show Soleth", click: () => { settings.shii.show = true; saveSettings(); createShii(); broadcast("settings:changed", pub()); } },
    { label: "Settings", click: () => openSettingsAt("general") },
    { label: "Help", click: () => openSettingsAt("help") },
    { type: "separator" },
    ...updateItem(),
    { label: "Quit Soleth", click: () => { app.isQuitting = true; app.quit(); } },
  ]);
  tray.on("click", () => summonShii());
  tray.on("right-click", () => tray.popUpContextMenu(menu()));
}

/* ---------------- App lifecycle ---------------- */
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Started again (e.g. you double-clicked a PDF or the shortcut): open that PDF in the reader, or Soleth comes to talk.
  app.on("second-instance", (_e, argv) => {
    const pdfs = folio.pdfArgs(argv.slice(1));
    if (pdfs.length) folio.open(pdfs); else summonShii();
  });
  app.whenReady().then(async () => {
    loadSettings();
    nativeTheme.themeSource = settings.theme === "forest" ? "dark" : settings.theme;
    // The microphone, notifications and the like: only for Soleth's own pages (never for anything else that might load)
    const ours = (u) => /^app:\/\/glance(\/|$)/.test(u || "") || (!app.isPackaged && /^http:\/\/localhost:5174(\/|$)/.test(u || ""));
    session.defaultSession.setPermissionRequestHandler((wc, _perm, cb, d) => cb(ours(d?.requestingUrl || wc?.getURL())));
    session.defaultSession.setPermissionCheckHandler((wc, _perm, origin, d) => ours(d?.requestingUrl || origin || wc?.getURL()));
    protocol.handle("app", (req) => {
      const u = new URL(req.url);
      let file;
      if (u.pathname.startsWith("/voice-models/")) {
        file = voice.resolveFile(u.pathname);
        if (!file) return new Response("no", { status: 404 });
      } else if (u.pathname.startsWith("/capture/")) {
        const [, , id, name] = u.pathname.split("/").map(decodeURIComponent);
        if (!/^[\w-]+$/.test(id) || !/^[\w.-]+$/.test(name)) return new Response("no", { status: 404 });
        file = path.join(capDir(id), name);
      } else {
        file = path.normalize(path.join(DIST, decodeURIComponent(u.pathname)));
        if (!file.startsWith(DIST + path.sep)) return new Response("no", { status: 404 });
      }
      return net.fetch(pathToFileURL(file).toString());
    });
    await loadIndex();
    app.on("child-process-gone", (_e, d) => log("child process gone", d));
    app.on("render-process-gone", (_e, _wc, d) => log("renderer gone", d));
    require("./localai.cjs").register({
      getSettings: () => settings,
      patchSettings: async (p) => { if (p.ai) settings.ai = { ...DEFAULTS.ai, ...settings.ai, ...p.ai }; saveSettings(); broadcast("settings:changed", pub()); },
    });
    require("./ai.cjs").register(() => BrowserWindow.getFocusedWindow() || settingsWin || desk.win);
    require("./claude.cjs").register();
    require("./updater.cjs").init({ getSettings: () => settings, broadcast, log });
    require("./claudeapi.cjs").register();
    require("./projects.cjs").register();
    require("./hands.cjs").init({
      shot: helperShot, act: helperAct, ui: helperUi, activityRect: () => lastActivity?.rect || null,
      lastApp: () => (lastActivity?.title || "").slice(0, 60),
      passThrough: (on) => { shiiHandsLock = !!on; if (shiiWin && !shiiWin.isDestroyed()) shiiWin.setIgnoreMouseEvents(true, { forward: !on }); },
      shield: async (on) => { if (on) { if (!shiiShieldFor) { shiiShield(true); await new Promise((r) => setTimeout(r, 90)); } } else shiiShieldNormal(); },
      working: (asker, text) => { if (shiiWin && !shiiWin.isDestroyed()) shiiWin.webContents.send("screen:working", { asker, text }); },
    });
    // Stop on the "using your screen" strip: no more screen steps, and the job itself stops
    // the chat's basic actions ([open:], [type:], [key:] from the AI on this PC or an API key), after the user's Allow
    ipcMain.handle("screen:basic", (_e, acts) => { if (!shiiWin || _e.sender !== shiiWin.webContents) return []; const hands = require("./hands.cjs"); hands.begin("chat"); return hands.basic("chat", Array.isArray(acts) ? acts : []); });
    ipcMain.handle("screen:stop", (_e, asker) => {
      require("./hands.cjs").stop(String(asker || ""));
      if (asker === "chat") { require("./claude.cjs").stopAll?.(); require("./claudeapi.cjs").stopAll?.(); } else require("./projects.cjs").stopFor?.(String(asker || ""));
    });
    // what Claude Code can do with Soleth besides the screen: reminders, what Soleth knows about you, the PDF reader
    require("./glance-bridge.cjs").extras({
      addReminder: (r) => addReminder(r), // (saving it tells Soleth)
      aboutUser: () => memRead(),
      openPdf: async (p, page) => {
        await folio.open([p]);
        if (!page) return;
        const want = path.basename(p).toLowerCase();
        for (let i = 0; i < 40; i++) { // when it's open: that page
          const st = folio.ready ? await folio.request("status", {}, 2000).catch(() => null) : null;
          if (st?.active?.name?.toLowerCase() === want) { await folio.request("tool", { name: "go_to_page", args: { page: Number(page) } }, 10000).catch(() => {}); return; }
          await new Promise((r) => setTimeout(r, 250));
        }
      },
    });
    require("./glance-bridge.cjs").register({ askersFor: (a) => (a === "chat" ? require("./claude.cjs").askersFor() : require("./projects.cjs").askersFor(a)) });
    require("./winocr.cjs").register();
    voice.register(() => [shiiWin, settingsWin]);
    listen.register({ settings: () => settings, send: (ch, v) => { for (const w of [shiiWin, settingsWin]) if (w && !w.isDestroyed()) w.webContents.send(ch, v); } });
    buildTray();
    registerHotkeys();
    applyLogin();
    desk.init({ createWindow: createDeskWindow, folio, themeBg, onWindowState: () => folio.refreshWindow() });
    folio.start({ desk, pageURL, log, themeBg, query: folioQuery });
    const startPdfs = folio.pdfArgs(process.argv.slice(1));
    if (startPdfs.length) folio.open(startPdfs);
    createShii();
    watchCharacter();
    remLoad();
    setTimeout(remCheck, 6000); // anything that came due while Soleth was closed
    setInterval(remCheck, 5000);
    // Monitors plugged in or out, resolution or scaling changed: put Soleth back somewhere visible.
    const replace = () => setTimeout(() => { if (shiiWin && !shiiWin.isDestroyed()) shiiPlace(); }, 500);
    screen.on("display-added", replace);
    screen.on("display-removed", replace);
    screen.on("display-metrics-changed", replace);
    // After the laptop wakes up, the window watcher may have died with it: restart it if needed.
    powerMonitor.on("resume", () => { if (shiiWin && !shiiWin.isDestroyed() && !activityProc) startActivityWatch(); });
    // housekeeping: screenshots older than a week go (see cleanupOld)
    setTimeout(cleanupOld, 15000);
    setInterval(cleanupOld, 6 * 3600000);
  });
  app.on("window-all-closed", () => { /* keep running in the tray */ });
  let sessionEnding = false;
  app.on("session-end", () => { sessionEnding = true; desk.closing = "done"; }); // Windows is shutting down: don't hold it up
  app.on("before-quit", (e) => {
    if (sessionEnding || !desk.win || desk.win.isDestroyed() || desk.closing === "done") return;
    e.preventDefault();
    if (desk.closing) return;
    app.isQuitting = false; // until the Desk has really closed (you may still press Cancel)
    desk.closing = true;
    desk.closeAll().then((ok) => {
      if (!ok) { desk.closing = false; return; }
      desk.closing = "done";
      app.isQuitting = true;
      app.quit();
    });
  });
  // For automated tests: add a capture from an image file without the full-screen overlay.
  global.__glance = {
    folio, desk, get settings() { return settings; }, get shiiFromFolio() { return shiiFromFolio; }, setActivity: (a) => onActivity(a), get shiiAtFolio() { return shiiAtFolio; }, folioDebug: () => ({ lastActivity, lastFront, shiiFocused, now: Date.now(), win: folio.window }),
    async addFromFile(file, sf = 1) { return (await addImageCapture(nativeImage.createFromPath(file), sf)).id; },
    hands: require("./hands.cjs"), startRegion, grabScreens, delayedCapture, summonShii, shiiFullscreen, askAboutSelection, remCheck, get reminders() { return reminders; }, get shiiWin() { return shiiWin; }, cleanupOld, ocrImage, get index() { return index; }, get settings() { return settings; },
    helperWindows, openSettingsAt, get settingsWin() { return settingsWin; }, selectArea,
    async addCaptureQuiet(file) { return (await addImageCapture(nativeImage.createFromPath(file), 1)).id; },
    // The capture overlay for the primary screen in a window that is never shown (tests must not cover the real screen).
    // tests: treat a hidden window as Soleth's (so the real Soleth never has to appear on screen), and look at the switch
    useShiiWindowForTests(w) { shiiWin = w; shiiShieldNormal(); }, shiiShielded: () => !!shiiWin?.isContentProtected?.(),
    async previewOverlay(mode = "capture", { width = 1280, height = 800 } = {}) {
      overlayMode = mode;
      const [map, wins] = await Promise.all([grabScreens(), mode === "text" ? [] : helperWindows()]);
      shots = map;
      const id = String(screen.getPrimaryDisplay().id), b = screen.getPrimaryDisplay().bounds;
      barDisplay = id;
      overlayWins = new Map([[id, wins.map((w) => ({ title: w.title, x: w.x - b.x, y: w.y - b.y, width: w.width, height: w.height }))]]);
      const w = new BrowserWindow({ width, height, show: false, frame: false, webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true } });
      previewOverlays.add(w);
      overlays.push(w);
      await w.loadURL(pageURL("overlay.html", `?display=${encodeURIComponent(id)}&mode=${mode}`));
      return w;
    },
  };
  app.on("will-quit", () => { globalShortcut.unregisterAll(); stopActivityWatch(); listen.stop(); });
}
