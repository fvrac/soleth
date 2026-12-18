// The PDF reader's (Folio's) window: the same functions Folio always had, now answered inside Soleth.
// Folio's own requests are named "folio:…" so they never mix with Soleth's; the local AI is shared.
const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("api", {
  openDialog: (opts) => ipcRenderer.invoke("folio:dialog:open", opts),
  saveDialog: (opts) => ipcRenderer.invoke("folio:dialog:save", opts),
  folderDialog: () => ipcRenderer.invoke("folio:dialog:folder"),
  readFile: (p) => ipcRenderer.invoke("folio:fs:read", p),
  writeFile: (p, data) => ipcRenderer.invoke("folio:fs:write", p, data),
  writeMany: (dir, files) => ipcRenderer.invoke("folio:fs:writeMany", dir, files),
  stat: (p) => ipcRenderer.invoke("folio:fs:stat", p),
  systemFont: (style) => ipcRenderer.invoke("folio:font:system", style),
  showItem: (p) => ipcRenderer.invoke("folio:shell:showItem", p),
  setTitlebar: (mode) => ipcRenderer.invoke("folio:theme:titlebar", mode),
  printers: () => ipcRenderer.invoke("folio:print:printers"),
  printJob: (job) => ipcRenderer.invoke("folio:print:job", job),
  closeApp: () => ipcRenderer.invoke("folio:close"),
  closeCancelled: () => ipcRenderer.invoke("folio:closeCancelled"),
  ai: {
    models: (baseUrl) => ipcRenderer.invoke("ai:models", baseUrl),
    chat: (id, baseUrl, body) => ipcRenderer.invoke("ai:chat", id, baseUrl, body),
    stop: (id) => ipcRenderer.invoke("ai:stop", id),
    onChunk: (cb) => ipcRenderer.on("ai:chunk", (_e, c) => cb(c)),
  },
  // Soleth reads the PDF you're on (read-only): Soleth asks, the window answers.
  shii: {
    onRequest: (cb) => ipcRenderer.on("folio:shii:req", (_e, r) => cb(r)),
    respond: (id, result) => ipcRenderer.send("folio:shii:res", { id, result }),
    event: (ev) => ipcRenderer.send("folio:shii:event", ev),
  },
  // Inside Soleth's Desk: each open PDF is a tab up in Soleth's title bar
  docs: (info) => ipcRenderer.send("folio:docs", info),
  onActivateDoc: (cb) => ipcRenderer.on("folio:activateDoc", (_e, uid, seq) => cb(uid, seq)), // seq: which switch this is
  onCloseDoc: (cb) => ipcRenderer.on("folio:closeDoc", (_e, uid) => cb(uid)),
  // merge / compress / images-to-PDF started from Soleth's home, and "its dialog is closed"
  onTool: (cb) => ipcRenderer.on("folio:tool", (_e, req) => cb(req)),
  toolDone: () => ipcRenderer.send("folio:toolDone"),
  openGlanceSettings: (section) => ipcRenderer.invoke("folio:openSettings", section), // the look is set in Soleth's Settings
  onGlanceTheme: (cb) => ipcRenderer.on("folio:theme", (_e, t) => cb(t)),
  pathForFile: (file) => webUtils.getPathForFile(file),
  onOpenFiles: (cb) => ipcRenderer.on("open-files", (_e, files) => cb(files)),
  onCloseRequest: (cb) => ipcRenderer.on("close-request", () => cb()),
});
