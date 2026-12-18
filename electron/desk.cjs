/* The PDF reader's window, like a normal reader:
   - Its own page (index.html, src/desk.js) is the title bar: a tab for each open PDF, a Home tab, and + for a new Home tab.
   - One reader page (folio.cjs) holds every open PDF; it sits below the 40 px title bar and shows the active tab's PDF.
     The Home tab is that same page's start page (recent PDFs, Browse files, PDF tools).
   - A PDF opened while Home is in front takes Home's place (like a browser's new tab). Closing the last PDF shows Home;
     closing Home when it's the only tab closes the window. */
const { ipcMain } = require("electron");

const TOP = 40; // the title bar with the tabs

class Desk {
  constructor() {
    this.win = null;
    this.tabs = []; // { key, kind: "pdf" | "home", title, uid, view }
    this.active = null;
    this.closing = false; // the window's X was pressed and we're tidying up first
    this.toolOverlay = false;
  }

  /** opts: { createWindow(), folio, themeBg(), onWindowState() } */
  init(opts) {
    this.opts = opts;
    ipcMain.handle("desk:state", () => this.state());
    ipcMain.handle("desk:activate", (_e, key) => this.activate(key));
    ipcMain.handle("desk:close", (_e, key) => this.close(key));
    ipcMain.handle("desk:home", () => this.openHome());
  }

  /** The Home tab (one at most), in front. Opens the window if needed. */
  openHome() {
    this.show();
    const view = this.opts.folio.ensureView();
    let t = this.tabs.find((x) => x.kind === "home");
    if (!t) { t = { key: "home", kind: "home", title: "Home" }; this.tabs.push(t); }
    t.view = view;
    this.activate("home");
  }
  /** Shortcuts that work wherever the focus is (title bar or reader): Ctrl+T new Home tab, Ctrl+Tab / Ctrl+Shift+Tab
      next / previous tab, Ctrl+W on Home closes it (in a PDF the reader handles Ctrl+W: it asks about unsaved changes). */
  keys(e, input) {
    if (input.type !== "keyDown" || !input.control || input.alt || input.meta) return;
    const k = String(input.key).toLowerCase();
    if (k === "t" && !input.shift) { e.preventDefault(); this.openHome(); }
    else if (k === "w" && !input.shift && this.activeKind() === "home") { e.preventDefault(); this.close("home"); }
    else if (k === "tab" && this.tabs.length > 1) {
      e.preventDefault();
      const i = Math.max(0, this.tabs.findIndex((t) => t.key === this.active));
      this.activate(this.tabs[(i + (input.shift ? -1 : 1) + this.tabs.length) % this.tabs.length].key);
    }
  }

  /** The window (created if needed), shown and focused. */
  show() {
    const w = this.ensure();
    if (w.isMinimized()) w.restore();
    w.show();
    w.focus();
    return w;
  }
  ensure() {
    if (this.win && !this.win.isDestroyed()) return this.win;
    const w = this.opts.createWindow();
    this.win = w;
    this.closing = false;
    const relayout = () => { this.layout(); this.opts.onWindowState?.(); };
    w.on("resize", relayout);
    w.on("maximize", relayout);
    w.on("unmaximize", relayout);
    w.on("restore", relayout);
    for (const ev of ["focus", "blur", "minimize", "show", "hide", "move"]) w.on(ev, () => this.opts.onWindowState?.());
    w.webContents.on("before-input-event", (e, input) => this.keys(e, input));
    // Closing: the reader may hold unsaved PDFs (it asks first); then the window goes.
    w.on("close", (e) => {
      if (this.closing === "done") return;
      e.preventDefault();
      if (this.closing) return;
      this.closing = true;
      this.closeAll().then((ok) => {
        if (!ok) { this.closing = false; return; }
        this.closing = "done";
        if (!w.isDestroyed()) w.close();
      });
    });
    // Closed: the tab list is reset FIRST (a page that's already gone can throw when touched).
    w.on("closed", () => {
      const tabs = this.tabs;
      this.tabs = [];
      this.active = null;
      this.toolOverlay = false;
      if (this.win === w) this.win = null;
      for (const t of tabs) { try { if (t.view && !t.view.webContents.isDestroyed()) t.view.webContents.close(); } catch {} }
      try { this.opts.folio.detach(); } catch {}
      this.opts.onWindowState?.();
    });
    return w;
  }
  /** No tab left (Home closed after the last PDF) and no PDF tool busy: the window goes. */
  closeIfEmpty() {
    if (this.tabs.length || this.toolOverlay || !this.win || this.win.isDestroyed() || this.closing) return;
    this.win.close();
  }

  state() {
    return { active: this.active, tabs: this.tabs.map(({ key, kind, title, dirty }) => ({ key, kind, title, dirty: !!dirty })) };
  }
  send() {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send("desk:tabs", this.state());
  }
  activeTab() { return this.tabs.find((t) => t.key === this.active) || null; }
  activeKind() { return this.activeTab()?.kind || "none"; }

  /** Puts the reader page under the title bar while a PDF is in front (or a PDF tool's dialog is up). */
  layout() {
    const w = this.win;
    if (!w || w.isDestroyed()) return;
    const [width, height] = w.getContentSize();
    const shown = (this.toolOverlay && this.opts.folio.view) || this.activeTab()?.view || null;
    for (const v of w.contentView.children) {
      v.setBounds({ x: 0, y: TOP, width, height: Math.max(0, height - TOP) });
      v.setVisible(v === shown);
    }
  }
  views() {
    const set = new Set(this.tabs.map((t) => t.view).filter(Boolean));
    return [...set];
  }
  /** Screen rectangle of the reader page (for Soleth's "sits with the reader"). */
  contentBounds() {
    const w = this.win;
    if (!w || w.isDestroyed()) return null;
    const b = w.getContentBounds();
    return { x: b.x, y: b.y + TOP, width: b.width, height: Math.max(0, b.height - TOP) };
  }

  addView(view) {
    const w = this.ensure();
    w.contentView.addChildView(view);
    view.setVisible(false);
    this.layout();
  }
  removeView(view) {
    if (this.win && !this.win.isDestroyed()) { try { this.win.contentView.removeChildView(view); } catch {} }
  }

  activate(key) {
    if (!this.tabs.some((t) => t.key === key)) key = this.lastOf("pdf") || this.lastOf("home");
    this.active = key;
    const t = this.activeTab();
    if (t) this.opts.folio.activateDoc(t.kind === "home" ? null : t.uid); // null = the reader's start page
    this.layout();
    this.send();
    if (t?.view && this.win?.isFocused()) t.view.webContents.focus();
    this.opts.onWindowState?.();
  }

  /* ---------- The reader tells us which PDFs it has open ---------- */
  /** stale: the report was sent before the reader saw our last tab switch, so its "in front" is out of date. */
  setPdfDocs(docs, focusUid, stale = false) {
    const view = this.opts.folio.view;
    const want = new Map(docs.map((d) => [`pdf:${d.uid}`, d]));
    const hadPdf = this.tabs.some((t) => t.kind === "pdf");
    const before = new Set(this.tabs.map((t) => t.key));
    // drop PDFs that were closed, update names and unsaved marks
    this.tabs = this.tabs.filter((t) => t.kind !== "pdf" || want.has(t.key));
    for (const t of this.tabs) {
      if (view) t.view = view;
      if (t.kind === "pdf") { const d = want.get(t.key); Object.assign(t, { title: d.name, dirty: d.dirty }); }
    }
    // new PDFs: opened while Home is in front, they take its place; otherwise they go at the end
    const fresh = [...want].filter(([key]) => !before.has(key)).map(([key, d]) => ({ key, kind: "pdf", uid: d.uid, title: d.name, dirty: d.dirty, view }));
    const homeAt = this.tabs.findIndex((t) => t.kind === "home");
    if (fresh.length && homeAt >= 0 && this.active === "home") this.tabs.splice(homeAt, 1, ...fresh);
    else this.tabs.push(...fresh);
    if (focusUid != null && want.has(`pdf:${focusUid}`) && (!stale || !before.has(`pdf:${focusUid}`))) this.active = `pdf:${focusUid}`;
    // the last PDF closed: Home (the window stays, like a normal reader)
    if (hadPdf && !this.tabs.length && !this.closing && this.win && !this.win.isDestroyed()) this.tabs.push({ key: "home", kind: "home", title: "Home", view });
    if (!this.tabs.some((t) => t.key === this.active)) this.activate(null);
    else { this.layout(); this.send(); this.opts.onWindowState?.(); }
  }
  /** While a PDF tool's dialog is up (merge after dropping PDFs), the reader page is shown see-through over the window. */
  setToolOverlay(on) {
    on = !!on;
    if (this.toolOverlay === on) return;
    this.toolOverlay = on;
    const v = this.opts.folio.view;
    if (v && !v.webContents.isDestroyed()) v.setBackgroundColor(on ? "#00000000" : this.opts.themeBg?.() || "#f4f4f5");
    this.layout();
    if (!on && this.win?.isFocused()) (this.activeTab()?.view?.webContents || this.win.webContents).focus();
    this.opts.onWindowState?.();
    if (!on) this.closeIfEmpty();
  }
  lastOf(kind) { const t = [...this.tabs].reverse().find((x) => x.kind === kind); return t?.key || null; }

  close(key) {
    const t = this.tabs.find((x) => x.key === key);
    if (!t) return;
    if (t.kind === "pdf") return this.opts.folio.closeDoc(t.uid); // the reader asks about unsaved changes, then tells us
    this.tabs = this.tabs.filter((x) => x !== t); // Home
    if (!this.tabs.length) { this.send(); return this.closeIfEmpty(); }
    this.activate(this.active === key ? null : this.active);
  }

  /** Before the window closes: the reader asks about unsaved PDFs. false = you pressed Cancel. */
  async closeAll() {
    if (this.opts.folio.view) {
      const dirty = this.tabs.find((t) => t.kind === "pdf" && t.dirty);
      if (dirty) { this.show(); this.activate(dirty.key); } // you'll be asked about it
      const ok = await this.opts.folio.requestClose();
      if (!ok) return false;
    }
    return true;
  }
}

module.exports = new Desk();
module.exports.TOP = TOP;
