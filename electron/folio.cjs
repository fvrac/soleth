/* The PDF reader (Folio), in its own window (desk.cjs): it opens with a PDF and closes with the last one.
   One reader page holds every open PDF; the Desk shows each PDF as its own tab and tells the reader which one to show.
   To the rest of Soleth this module looks like it always did: `ready`, `window` ({ focused, minimized, bounds }),
   `request(what, args)` and the events "connected", "disconnected", "window", "page" and "selection". */
const { app, BrowserWindow, WebContentsView, ipcMain, dialog, shell } = require("electron");
const { EventEmitter } = require("node:events");
const { execFile } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs/promises");

const pdfFilter = [{ name: "PDF", extensions: ["pdf"] }];
const REQ_TIMEOUT = 10000;

class Folio extends EventEmitter {
  constructor() {
    super();
    this.view = null;
    this.ready = false; // the reader page has loaded
    this.window = { focused: false, minimized: false, bounds: null };
    this.pending = new Map();
    this.seq = 0;
    this.pendingFiles = [];
    this.closeWaiters = [];
  }

  /** opts: { desk, pageURL(page), log, themeBg() } */
  start(opts) {
    this.opts = opts;
    this.registerIpc();
  }
  get desk() { return this.opts.desk; }

  /** Opens the reader with these PDFs (each becomes a tab). Without files: the reader on its Home tab
      (recent PDFs, Browse files, PDF tools). */
  async open(files = []) {
    files = files.filter((f) => /\.pdf$/i.test(f));
    if (!files.length) return this.desk.openHome();
    this.desk.show();
    this.ensureView();
    if (this.ready) this.view.webContents.send("open-files", files);
    else this.pendingFiles.push(...files);
  }
  async openDialog() {
    // the window only opens once you've picked a PDF
    const win = this.desk.win && !this.desk.win.isDestroyed() && this.desk.win.isVisible() ? this.desk.win : null;
    const opts = { title: "Open a PDF", properties: ["openFile", "multiSelections"], filters: pdfFilter };
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (!res.canceled && res.filePaths.length) this.open(res.filePaths);
  }

  ensureView() {
    if (this.view && !this.view.webContents.isDestroyed()) return this.view;
    const v = new WebContentsView({ webPreferences: { preload: path.join(__dirname, "folio-preload.cjs"), contextIsolation: true, sandbox: true, spellcheck: false } });
    v.setBackgroundColor(this.opts.themeBg?.() || "#f4f4f5");
    this.view = v;
    this.ready = false;
    const wc = v.webContents;
    wc.on("before-input-event", (e, input) => {
      if (input.type === "keyDown" && input.control && input.shift && input.key.toLowerCase() === "i") wc.toggleDevTools();
      else this.desk.keys(e, input); // Ctrl+T, Ctrl+Tab, Ctrl+W on Home
    });
    wc.on("did-finish-load", () => {
      this.ready = true;
      if (this.pendingFiles.length) wc.send("open-files", this.pendingFiles.splice(0));
      this.refreshWindow();
      this.emit("connected", this.window);
    });
    wc.on("render-process-gone", (_e, d) => { this.opts.log?.("reader page gone", d); this.detach(); });
    this.desk.addView(v);
    wc.loadURL(this.opts.pageURL("folio.html", "?embedded=1&" + (this.opts.query?.() || "")));
    return v;
  }
  /** The reader page went away (closed, or the Desk window closed). */
  detach() {
    const v = this.view;
    if (!v) return;
    this.view = null;
    this.ready = false;
    this.desk.removeView(v);
    if (!v.webContents.isDestroyed()) v.webContents.close();
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.resolve(null); }
    this.pending.clear();
    this.desk.setPdfDocs([]);
    this.refreshWindow();
    this.emit("disconnected");
  }

  /** Merge (PDFs dropped on the window), compress or images-to-PDF: the tool's dialog appears over the window. */
  async runTool(tool, args = {}) {
    this.desk.show();
    this.ensureView();
    if (!this.ready) await new Promise((r) => { const t = setTimeout(r, 15000); this.once("connected", () => { clearTimeout(t); r(); }); });
    if (!this.ready) return;
    this.desk.setToolOverlay(true);
    this.view.webContents.send("folio:tool", { tool, args });
    this.view.webContents.focus();
  }
  /** Shows this PDF (null = the start page). Numbered, so a late "which PDF is in front" report from before it is ignored. */
  activateDoc(uid) { if (!this.ready) return; this.actSeq = (this.actSeq || 0) + 1; this.view.webContents.send("folio:activateDoc", uid, this.actSeq); }
  closeDoc(uid) { if (this.ready) this.view.webContents.send("folio:closeDoc", uid); }
  /** Asks the reader to close (it asks about unsaved PDFs). Resolves true when it closed, false if you pressed Cancel. */
  requestClose() {
    if (!this.view) return Promise.resolve(true);
    if (!this.ready) { this.detach(); return Promise.resolve(true); }
    return new Promise((resolve) => {
      this.closeWaiters.push(resolve);
      this.view.webContents.send("close-request");
    });
  }
  settleClose(ok) { const w = this.closeWaiters; this.closeWaiters = []; w.forEach((f) => f(ok)); }

  /** Where the reader is, for Soleth: in front only while its window shows a PDF. */
  state() {
    const w = this.desk.win;
    const showing = !!this.view && this.desk.activeKind() === "pdf" && w && !w.isDestroyed();
    if (!showing) return { focused: false, minimized: !!this.view, bounds: this.view && w && !w.isDestroyed() ? this.desk.contentBounds() : null };
    return { focused: w.isFocused(), minimized: w.isMinimized() || !w.isVisible(), bounds: this.desk.contentBounds() };
  }
  refreshWindow() {
    const s = this.state();
    if (JSON.stringify(s) === JSON.stringify(this.window)) return;
    this.window = s;
    this.emit("window", s);
  }

  /** Ask the reader something ("info", "page", "window"). Resolves to null if it isn't open or doesn't answer. */
  request(what, args = {}, timeout = REQ_TIMEOUT) {
    if (what === "window") return Promise.resolve(this.state());
    const wc = this.view?.webContents;
    if (!this.ready || !wc || wc.isDestroyed() || wc.isLoading()) return Promise.resolve(null);
    const id = ++this.seq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.pending.delete(id); resolve(null); }, timeout);
      this.pending.set(id, { resolve, timer });
      wc.send("folio:shii:req", { id, what, args });
    });
  }

  registerIpc() {
    const parent = () => this.desk.win || BrowserWindow.getFocusedWindow();
    // which PDFs are open (each one is a tab in the Desk)
    ipcMain.on("folio:docs", (_e, { docs = [], focus = null, seq = null } = {}) => this.desk.setPdfDocs(docs, focus, seq != null && seq < (this.actSeq || 0)));
    ipcMain.on("folio:toolDone", () => this.desk.setToolOverlay(false));
    // Soleth's questions answered by the page, and the things it tells Soleth on its own (page changes, selections)
    ipcMain.on("folio:shii:res", (_e, { id, result } = {}) => {
      const p = this.pending.get(id);
      if (p) { this.pending.delete(id); clearTimeout(p.timer); p.resolve(result); }
    });
    ipcMain.on("folio:shii:event", (_e, ev) => {
      if (!ev || typeof ev.type !== "string") return;
      if (ev.type === "page") this.emit("page", ev.open ? { name: ev.name, path: ev.path || "", page: ev.page, pages: ev.pages, shown: ev.shown } : null);
      else if (ev.type === "selection") this.emit("selection", { text: String(ev.text || ""), name: ev.name || "", page: ev.page || 0 });
    });

    // The reader shows PDFs from anywhere, so it may only write where you said: a file or folder you picked in a
    // Save / Open / folder dialog, or a PDF that's open in it (saving it again). Never anywhere else on the PC.
    const writable = new Set(), folders = new Set();
    const key = (p) => path.resolve(String(p || "")).toLowerCase();
    ipcMain.handle("folio:dialog:open", async (_e, opts = {}) => {
      const res = await dialog.showOpenDialog(parent(), { properties: ["openFile", "multiSelections"], filters: opts.filters || pdfFilter });
      if (!res.canceled) for (const p of res.filePaths) writable.add(key(p));
      return res.canceled ? [] : res.filePaths;
    });
    ipcMain.handle("folio:dialog:save", async (_e, { defaultPath, filters } = {}) => {
      const res = await dialog.showSaveDialog(parent(), { defaultPath, filters: filters || pdfFilter });
      if (!res.canceled && res.filePath) writable.add(key(res.filePath));
      return res.canceled ? null : res.filePath;
    });
    ipcMain.handle("folio:dialog:folder", async () => {
      const res = await dialog.showOpenDialog(parent(), { properties: ["openDirectory", "createDirectory"] });
      if (!res.canceled && res.filePaths[0]) folders.add(key(res.filePaths[0]));
      return res.canceled ? null : res.filePaths[0];
    });
    ipcMain.handle("folio:fs:read", async (_e, p) => {
      const buf = await fs.readFile(p);
      if (/\.pdf$/i.test(String(p))) writable.add(key(p)); // an open PDF can be saved again
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    });
    ipcMain.handle("folio:fs:write", async (_e, p, data) => {
      if (!writable.has(key(p))) throw new Error("Soleth only saves where you chose (use Save as).");
      await fs.writeFile(p, Buffer.from(data)); return true;
    });
    ipcMain.handle("folio:fs:writeMany", async (_e, dir, files) => {
      if (!folders.has(key(dir))) throw new Error("Soleth only saves into a folder you chose.");
      for (const f of files) {
        const name = path.basename(String(f.name)); // only into the folder you picked
        await fs.writeFile(path.join(dir, name), Buffer.from(f.data));
      }
      return true;
    });
    ipcMain.handle("folio:fs:stat", async (_e, p) => { try { const s = await fs.stat(p); return { size: s.size }; } catch { return null; } });
    ipcMain.handle("folio:font:system", async (_e, style = "r") => {
      const dir = path.join(process.env.WINDIR || "C:\\Windows", "Fonts");
      const files = { r: ["segoeui.ttf", "arial.ttf"], b: ["segoeuib.ttf", "arialbd.ttf"], i: ["segoeuii.ttf", "ariali.ttf"], z: ["segoeuiz.ttf", "arialbi.ttf"] }[style] || ["segoeui.ttf", "arial.ttf"];
      for (const name of files) {
        try { const buf = await fs.readFile(path.join(dir, name)); return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength); } catch {}
      }
      return null;
    });
    ipcMain.handle("folio:shell:showItem", (_e, p) => shell.showItemInFolder(p));
    ipcMain.handle("folio:theme:titlebar", () => {}); // the Desk's title bar follows Soleth's theme
    // the reader closed itself (after asking about unsaved PDFs)
    ipcMain.handle("folio:close", () => { this.detach(); this.settleClose(true); });
    ipcMain.handle("folio:closeCancelled", () => this.settleClose(false));

    // Printing: Electron doesn't report the default printer on Windows, so ask Windows (read-only query).
    const windowsPrinterInfo = () => new Promise((resolve) => {
      execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
        "Get-CimInstance Win32_Printer | Select-Object Name,Default,WorkOffline | ConvertTo-Json -Compress"],
      { timeout: 8000, windowsHide: true }, (err, stdout) => {
        if (err) return resolve([]);
        try { const j = JSON.parse(stdout); resolve(Array.isArray(j) ? j : [j]); } catch { resolve([]); }
      });
    });
    ipcMain.handle("folio:print:printers", async (e) => {
      try {
        const [list, info] = await Promise.all([e.sender.getPrintersAsync(), windowsPrinterInfo()]);
        const byName = new Map(info.map((p) => [p.Name, p]));
        return list.map((p) => ({
          name: p.name, displayName: p.displayName || p.name, description: p.description || "",
          isDefault: !!byName.get(p.name)?.Default, offline: !!byName.get(p.name)?.WorkOffline,
        }));
      } catch { return []; }
    });
    // job = { sheets: [{ cells: [{ file: jpeg bytes, x, y, w, h }] }] (mm), sheetW, sheetH, paper: { w, h, name },
    //         landscape, grayscale, deviceName, copies, duplex, system }
    ipcMain.handle("folio:print:job", async (_e, job) => {
      const dir = path.join(app.getPath("temp"), `folio-print-${Date.now()}`);
      await fs.mkdir(dir, { recursive: true });
      try {
        let n = 0;
        const sheetsHtml = [];
        for (const sheet of job.sheets) {
          const cells = [];
          for (const c of sheet.cells) {
            const file = `p${n++}.jpg`;
            await fs.writeFile(path.join(dir, file), Buffer.from(c.file));
            cells.push(`<img src="${file}" style="left:${+c.x}mm;top:${+c.y}mm;width:${+c.w}mm;height:${+c.h}mm">`);
          }
          sheetsHtml.push(`<div class="sheet">${cells.join("")}</div>`);
        }
        const html = `<!doctype html><html><head><meta charset="utf-8"><style>
          @page { size: ${+job.sheetW}mm ${+job.sheetH}mm; margin: 0 }
          html, body { margin: 0; padding: 0; }
          .sheet { position: relative; width: ${+job.sheetW}mm; height: ${+job.sheetH}mm; overflow: hidden; break-after: page; }
          .sheet:last-child { break-after: auto; }
          img { position: absolute; display: block; ${job.grayscale ? "filter: grayscale(1);" : ""} }
        </style></head><body>${sheetsHtml.join("")}</body></html>`;
        const htmlPath = path.join(dir, "job.html");
        await fs.writeFile(htmlPath, html, "utf8");
        const printWin = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
        await printWin.loadFile(htmlPath);
        const opts = {
          silent: !job.system, printBackground: true, margins: { marginType: "none" }, landscape: !!job.landscape,
          color: !job.grayscale, copies: Math.max(1, job.copies | 0), collate: true,
          pageSize: job.paper.name || { width: Math.round(job.paper.w * 1000), height: Math.round(job.paper.h * 1000) },
        };
        if (process.env.FOLIO_PRINT_TEST_PDF) { // tests: capture the exact job as a PDF instead of printing
          const pdf = await printWin.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true, margins: { marginType: "none" } });
          await fs.writeFile(process.env.FOLIO_PRINT_TEST_PDF, pdf);
          printWin.destroy();
          return { ok: true, reason: "" };
        }
        if (job.deviceName && !job.system) opts.deviceName = job.deviceName;
        if (job.duplex && job.duplex !== "simplex") opts.duplexMode = job.duplex;
        return await new Promise((resolve) => {
          printWin.webContents.print(opts, (ok, reason) => { printWin.destroy(); resolve({ ok, reason: reason || "" }); });
        });
      } finally {
        setTimeout(() => fs.rm(dir, { recursive: true, force: true }).catch(() => {}), 60_000);
      }
    });
  }
}

/** The PDF paths in a command line (double-clicked files, "Open with", drag onto the icon). */
Folio.pdfArgs = (argv) => argv.filter((a) => /\.pdf$/i.test(a) && !a.startsWith("--"));

module.exports = new Folio();
module.exports.pdfArgs = Folio.pdfArgs;
