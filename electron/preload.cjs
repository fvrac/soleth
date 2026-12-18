const { contextBridge, ipcRenderer, webUtils } = require("electron");

// Theme before first paint (no flash); public/theme-init.js applies it. Graphite is the only accent.
let theme = "light", accent = "graphite";
try { ({ theme, accent } = ipcRenderer.sendSync("theme:sync")); } catch {}

const on = (ch) => (cb) => {
  const fn = (_e, p) => cb(p);
  ipcRenderer.on(ch, fn);
  return () => ipcRenderer.removeListener(ch, fn);
};

// The line to the listening process arrives as a MessagePort; the page picks it up with a window message.
ipcRenderer.on("listen:port", (e) => window.postMessage({ glanceListenPort: true }, "*", e.ports));

contextBridge.exposeInMainWorld("api", {
  theme,
  accent,
  openPdfReader: () => ipcRenderer.invoke("app:pdfReader"),
  openPdf: (path) => ipcRenderer.invoke("app:openPdf", path), // no path: pick one
  // one PDF tool, its dialog over the reader's window: "merge" ({ paths }), "compress" ({ path }), "images"
  pdfTool: (tool, args) => ipcRenderer.invoke("app:pdfTool", tool, args),
  pickPdfs: () => ipcRenderer.invoke("app:pickPdfs"), // paths only (for merging); nothing is opened
  // the reader's window: a tab for each open PDF, and the Home tab
  desk: {
    state: () => ipcRenderer.invoke("desk:state"),
    activate: (key) => ipcRenderer.invoke("desk:activate", key),
    close: (key) => ipcRenderer.invoke("desk:close", key),
    home: () => ipcRenderer.invoke("desk:home"), // + : the Home tab (recent PDFs, Browse files)
    onTabs: on("desk:tabs"),
  },
  pathForFile: (file) => webUtils.getPathForFile(file), // a PDF dropped onto the reader's window
  appInfo: () => ipcRenderer.invoke("app:info"),
  update: { // { status: idle|checking|current|downloading|ready|error, version, percent, error, checkedAt, current, can }
    state: () => ipcRenderer.invoke("update:state"), check: () => ipcRenderer.invoke("update:check"), restart: () => ipcRenderer.invoke("update:restart"),
    onState: on("update:state"),
  },
  openDataFolder: () => ipcRenderer.invoke("app:openData"),
  openNotices: () => ipcRenderer.invoke("app:openNotices"),
  openSettings: (section) => ipcRenderer.invoke("app:openSettings", section), // the Settings window
  pdfDefault: () => ipcRenderer.invoke("app:pdfDefault"),
  openDefaultApps: () => ipcRenderer.invoke("app:openDefaultApps"),
  openKeyboardSettings: () => ipcRenderer.invoke("app:openKeyboardSettings"),
  onOpenSettings: on("open-settings"), // { section }: the Settings window is already open, show this section
  // capture overlay
  overlayImage: (displayId) => ipcRenderer.invoke("overlay:image", displayId),
  overlayShii: (on) => ipcRenderer.invoke("overlay:shii", on), // the bar's Soleth button
  onOverlayRefresh: (cb) => ipcRenderer.on("overlay:refresh", (_e, st) => cb(st)),
  overlaySelect: (displayId, rect) => ipcRenderer.invoke("overlay:select", { displayId, rect }),
  // the capture bar's choice (area, window, full screen), kept the same on every screen
  overlayState: (st) => ipcRenderer.invoke("overlay:state", st),
  onOverlayState: (cb) => ipcRenderer.on("overlay:state", (_e, st) => cb(st)),
  overlayCancel: () => ipcRenderer.invoke("overlay:cancel"),
  overlayReady: () => ipcRenderer.invoke("overlay:ready"),
  log: (...a) => ipcRenderer.invoke("log", ...a),
  winOcr: (png, langs) => ipcRenderer.invoke("ocr:windows", png, langs),
  ocrImage: (png, langs) => ipcRenderer.invoke("ocr:image", png, langs),
  onWorkerOcr: on("worker:ocr"),
  workerDone: (id, result, error) => ipcRenderer.invoke("worker:done", id, result, error),
  // an AI working on the screen (Soleth's screen tools): what it's doing, and Stop
  screen: {
    onWorking: (cb) => ipcRenderer.on("screen:working", (_e, w) => cb(w)),
    stop: (asker) => ipcRenderer.invoke("screen:stop", asker),
    basic: (acts) => ipcRenderer.invoke("screen:basic", acts), // [{ kind: "open"|"type"|"key", arg }]
  },
  shii: {
    mouse: (interactive) => ipcRenderer.invoke("shii:mouse", interactive),
    focus: () => ipcRenderer.invoke("shii:focus"),
    moveStart: () => ipcRenderer.invoke("shii:moveStart"),
    move: () => ipcRenderer.invoke("shii:move"), // the drag started: the app follows the mouse until moveEnd
    moveEnd: () => ipcRenderer.invoke("shii:moveEnd"),
    resizeStart: () => ipcRenderer.invoke("shii:resizeStart"),
    resizeEnd: (tab, size) => ipcRenderer.invoke("shii:resizeEnd", tab, size), // size null = back to the usual size
    pathForFile: (file) => { try { return webUtils.getPathForFile(file) || ""; } catch { return ""; } },
    dropFile: (name, bytes) => ipcRenderer.invoke("shii:dropFile", name, bytes),
    dropImage: (file) => ipcRenderer.invoke("shii:dropImage", file),
    capture: () => ipcRenderer.invoke("shii:capture"),
    menu: (info) => ipcRenderer.invoke("shii:menu", info),
    character: () => ipcRenderer.invoke("shii:character"),
    readFile: (p) => ipcRenderer.invoke("shii:readFile", p), // a file attached in the chat
    characterSave: (text) => ipcRenderer.invoke("shii:characterSave", text),
    characterOpen: () => ipcRenderer.invoke("shii:characterOpen"),
    onCharacter: on("shii:characterChanged"),
    state: () => ipcRenderer.invoke("shii:state"),
    stateSave: (s) => ipcRenderer.invoke("shii:stateSave", s),
    idle: () => ipcRenderer.invoke("shii:idle"),
    walk: (dx) => ipcRenderer.invoke("shii:walk", dx),
    busy: (on) => ipcRenderer.invoke("shii:busy", on),
    activityNow: () => ipcRenderer.invoke("shii:activityNow"),
    onActivity: on("shii:activity"),
    onAction: on("shii:action"),
    onCaptured: on("shii:captured"),
    onReminder: on("shii:reminder"),
    onSelection: on("shii:selection"),
    memory: () => ipcRenderer.invoke("shii:memory"),
    memorySave: (patch) => ipcRenderer.invoke("shii:memorySave", patch),
    remember: (text) => ipcRenderer.invoke("shii:remember", text),
    forget: (id) => ipcRenderer.invoke("shii:forget", id),
    onMemory: on("shii:memoryChanged"),
    onLayout: on("shii:layout"),
    onSummon: on("shii:summon"),
    onHop: on("shii:hop"), // "in": Soleth hops back onto its spot
    onFolio: on("shii:folio"),
    onFolioSelection: on("shii:folioSelection"),
    folioCheck: () => ipcRenderer.invoke("shii:folioCheck"),
    reader: (op, payload) => ipcRenderer.invoke("shii:reader", op, payload), // "status" | "plan" | "open" | "run"
  },
  rem: {
    list: () => ipcRenderer.invoke("rem:list"),
    add: (r) => ipcRenderer.invoke("rem:add", r),
    cancel: (id) => ipcRenderer.invoke("rem:cancel", id),
    done: (id) => ipcRenderer.invoke("rem:done", id),
    snooze: (id, mins) => ipcRenderer.invoke("rem:snooze", id, mins),
    clearDone: () => ipcRenderer.invoke("rem:clearDone"),
    onChanged: on("reminders:changed"),
  },
  winOcrLangs: () => ipcRenderer.invoke("ocr:windowsLangs"),
  // screenshots (kept a week so Soleth can look at them; save() puts a copy in your save folder)
  lib: {
    list: () => ipcRenderer.invoke("lib:list"),
    get: (id) => ipcRenderer.invoke("lib:get", id),
    file: (id, name) => ipcRenderer.invoke("lib:file", id, name),
    fileUrl: (id, name) => ipcRenderer.invoke("lib:fileUrl", id, name),
    update: (id, patch) => ipcRenderer.invoke("lib:update", id, patch),
    readJson: (id, name) => ipcRenderer.invoke("lib:readJson", id, name),
    remove: (ids) => ipcRenderer.invoke("lib:delete", ids),
    save: (id) => ipcRenderer.invoke("cap:save", id),
    reveal: (id) => ipcRenderer.invoke("lib:reveal", id),
    onChanged: on("lib:changed"),
  },
  copyImage: (data) => ipcRenderer.invoke("clip:image", data),
  copyText: (text) => ipcRenderer.invoke("clip:text", text),
  saveQuick: (data, ext, name) => ipcRenderer.invoke("save:quick", data, ext, name),
  saveAs: (data, ext, name) => ipcRenderer.invoke("save:as", data, ext, name),
  showItem: (p) => ipcRenderer.invoke("shell:showItem", p),
  folderDialog: () => ipcRenderer.invoke("dialog:folder"),
  settings: () => ipcRenderer.invoke("settings:get"),
  setSettings: (patch) => ipcRenderer.invoke("settings:set", patch),
  onSettings: on("settings:changed"),
  onTheme: on("theme:changed"),
  pauseHotkeys: (on) => ipcRenderer.invoke("hotkeys:pause", on),
  capture: () => ipcRenderer.invoke("app:capture"),
  // the wake phrase and the talk button (see electron/listen.cjs)
  listen: {
    status: () => ipcRenderer.invoke("listen:status"),
    download: () => ipcRenderer.invoke("listen:download"),
    cancel: () => ipcRenderer.invoke("listen:cancel"),
    connect: () => ipcRenderer.invoke("listen:connect"),
    release: () => ipcRenderer.invoke("listen:release"),
    onProgress: on("listen:progress"),
    onRestart: on("listen:restart"),
  },
  voice: {
    status: () => ipcRenderer.invoke("voice:status"),
    download: (variant) => ipcRenderer.invoke("voice:download", variant),
    cancel: () => ipcRenderer.invoke("voice:cancel"),
    remove: () => ipcRenderer.invoke("voice:remove"),
    onProgress: on("voice:progress"),
  },
  ai: {
    models: (baseUrl) => ipcRenderer.invoke("ai:models", baseUrl),
    detect: (current) => ipcRenderer.invoke("ai:detect", current), // finds LM Studio / Ollama on this PC
    check: (baseUrl) => ipcRenderer.invoke("ai:check", baseUrl),
    chat: (id, baseUrl, body) => ipcRenderer.invoke("ai:chat", id, baseUrl, body),
    stop: (id) => ipcRenderer.invoke("ai:stop", id),
    complete: (baseUrl, body) => ipcRenderer.invoke("ai:complete", baseUrl, body),
    onChunk: (cb) => ipcRenderer.on("ai:chunk", (_e, c) => cb(c)),
  },
  // Soleth's own AI on this PC: the models it offers, downloads, on/off
  local: {
    info: (force) => ipcRenderer.invoke("local:info", force),
    download: (id) => ipcRenderer.invoke("local:download", id),
    cancel: (id) => ipcRenderer.invoke("local:cancel", id),
    remove: (id) => ipcRenderer.invoke("local:remove", id),
    use: (id) => ipcRenderer.invoke("local:use", id),
    power: (on) => ipcRenderer.invoke("local:power", on),
    idle: (min) => ipcRenderer.invoke("local:idle", min),
    onChange: (cb) => ipcRenderer.on("local:changed", (_e, i) => cb(i)),
  },
  claude: {
    status: (force) => ipcRenderer.invoke("claude:status", force),
    chat: (id, body, chat) => ipcRenderer.invoke("claude:chat", id, body, chat),
    stop: (id) => ipcRenderer.invoke("claude:stop", id),
    end: () => ipcRenderer.invoke("claude:end"),
    permit: (rid, decision, chat) => ipcRenderer.invoke("claude:permit", rid, decision, chat),
    signIn: () => ipcRenderer.invoke("claude:signIn"),
    once: (system, text, model) => ipcRenderer.invoke("claude:once", system, text, model),
  },
  // Claude with your own API key (the key itself never comes back to the page, only a short hint)
  claudeApi: {
    status: () => ipcRenderer.invoke("capi:status"),
    setKey: (key) => ipcRenderer.invoke("capi:setKey", key),
    test: () => ipcRenderer.invoke("capi:test"),
    removeKey: () => ipcRenderer.invoke("capi:removeKey"),
    chat: (id, body) => ipcRenderer.invoke("capi:chat", id, body),
    stop: (id) => ipcRenderer.invoke("capi:stop", id),
    once: (model, system, text) => ipcRenderer.invoke("capi:once", model, system, text),
  },
  // Soleth's Projects: your Claude Code projects and chats, and talking to them
  projects: {
    list: () => ipcRenderer.invoke("proj:list"),
    send: (req) => ipcRenderer.invoke("proj:send", req),
    add: (req) => ipcRenderer.invoke("proj:add", req), // a message while it works
    stop: (cwd) => ipcRenderer.invoke("proj:stop", cwd),
    permit: (rid, ok) => ipcRenderer.invoke("proj:permit", rid, ok), // ok: true, false or "always" (always in this space)
    allows: (space) => ipcRenderer.invoke("proj:allows", space), // what this space may do without asking
    allow: (space, kind) => ipcRenderer.invoke("proj:allow", space, kind),
    spaceInfo: (cwd) => ipcRenderer.invoke("proj:spaceInfo", cwd), // a space with another AI: its CLAUDE.md and files
    readFiles: (cwd, list) => ipcRenderer.invoke("proj:readFiles", cwd, list),
    writeFiles: (cwd, files) => ipcRenderer.invoke("proj:writeFiles", cwd, files),
    unallow: (space, kind) => ipcRenderer.invoke("proj:unallow", space, kind),
    create: (name, folder) => ipcRenderer.invoke("proj:new", name, folder),
    fromChat: (name, folder, md) => ipcRenderer.invoke("proj:fromChat", name, folder, md), // Keep as space
    onEvent: (cb) => ipcRenderer.on("proj:event", (_e, ev) => cb(ev)),
    captures: () => ipcRenderer.invoke("proj:captures"),
    pickFiles: () => ipcRenderer.invoke("proj:pickFiles"),
    screenShot: () => ipcRenderer.invoke("proj:screenShot"), // the eye in a space: a picture of the screen, as a file
    remove: (cwd) => ipcRenderer.invoke("proj:remove", cwd), // deletes the folder and its chats (to the Recycle Bin)
    removeInfo: (cwd) => ipcRenderer.invoke("proj:removeInfo", cwd),
  },
});
