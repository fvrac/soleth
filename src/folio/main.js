import "pdfjs-dist/web/pdf_viewer.css";
import "./styles.css";
import "../theme-forest.css"; // Soleth's forest look, when that is the theme
import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { h, iconBtn, toast, menu, popover, closePopover, initTooltips, confirmDialog, topModal, baseName, stripExt } from "./ui.js";
import { icon } from "./icons.js";
import { Tab } from "./doc.js";
import { Sidebar } from "./sidebar.js";
import { HIGHLIGHT_COLORS, INK_COLORS } from "./overlay.js";
import { buildBytes, EncryptedError } from "./pdfout.js";
import { ScrollMode, SpreadMode } from "pdfjs-dist/web/pdf_viewer.mjs";
import {
  signatureDialog, compressDialog, splitDialog, exportImagesDialog, exportText,
  imagesToPdfDialog, mergeDialog, organizeView, store, pageNumbersDialog, passwordDialog, ocrDialog,
} from "./dialogs.js";
import { looksScanned } from "./ocr.js";
import { startShiiBridge } from "./shiibridge.js";
import { printDialog } from "./print.js";
import { installCommentFix, selectionInComment } from "./comments.js";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const TOOLS = [
  { id: "select", icon: "pointer", tip: "Select", kbd: "V" },
  { id: "highlight", icon: "highlighter", tip: "Highlight", kbd: "H" },
  { id: "underline", icon: "underline", tip: "Underline", kbd: "U" },
  { id: "strike", icon: "strike", tip: "Strikethrough", kbd: "K" },
  { id: "pen", icon: "pen", tip: "Draw", kbd: "D" },
  { id: "text", icon: "text", tip: "Add text", kbd: "T" },
  { id: "note", icon: "note", tip: "Sticky note", kbd: "N" },
  { id: "sign", icon: "sign", tip: "Sign", kbd: "S" },
];
const MARKUP_TOOLS = new Set(["highlight", "underline", "strike"]);

const DEFAULTS = {
  theme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
  darkPages: true, // in dark mode, pages turn dark too
  accent: "graphite",
  layout: "continuous",
  sidebar: false,
  sidebarWidth: 184,
  highlightColor: HIGHLIGHT_COLORS[0],
  underlineColor: "#2459d6",
  strikeColor: "#d7362a",
  penColor: INK_COLORS[0],
  penWidth: 2,
  penOpacity: 1,
  textColor: INK_COLORS[0],
  textSize: 12,
};

class App {
  constructor() {
    this.tabs = [];
    this.active = null;
    this.tool = "select";
    this.settings = { ...DEFAULTS, ...store.get("settings", {}) };
    // Inside Soleth's Desk: light/dark and the accent color follow Soleth's settings (and change with them).
    this.embedded = new URLSearchParams(location.search).has("embedded");
    if (this.embedded) {
      const q = new URLSearchParams(location.search);
      this.settings.theme = q.get("theme") || this.settings.theme;
      this.settings.accent = q.get("accent") || this.settings.accent;
      window.api.onGlanceTheme?.(({ theme, accent }) => { this.settings.theme = theme; this.settings.accent = accent; this.applyTheme(); });
    }
    this.pendingSignature = null;
    this.buildShell();
    this.applyTheme();
    initTooltips();
    this.bindGlobal();
    this.showHome();
    window.api.onOpenFiles((files) => files.forEach((f) => this.openPath(f)));
    window.api.onCloseRequest(() => this.requestQuit());
    // Inside Soleth's Desk: the tabs live up in Soleth's title bar, which tells us which PDF to show or close.
    window.api.onActivateDoc?.((uid, seq) => {
      if (seq) this.deskSeq = seq; // reports after this one carry it, so Soleth knows they're not from before
      if (uid == null) { // the Home tab: the start page, with no PDF in front
        if (this.active) { this.active.overlay.deselect(); this.active.root.hidden = true; this.active = null; this.closeFind(); this.applySidebar(); }
        return this.showHome();
      }
      const t = this.tabs.find((x) => x.uid === uid);
      if (t) this.activate(t);
    });
    window.api.onCloseDoc?.((uid) => { const t = this.tabs.find((x) => x.uid === uid); if (t) this.closeTab(t); });
    // Merge, compress or images-to-PDF started from Soleth's home: only the tool's dialog shows, over the forest.
    window.api.onTool?.(async ({ tool, args = {} } = {}) => {
      const html = document.documentElement;
      html.classList.add("tool-only");
      try {
        if (tool === "merge") await mergeDialog(this, null, { paths: args.paths });
        else if (tool === "compress") await compressDialog(this, null, { path: args.path });
        else if (tool === "images") await imagesToPdfDialog(this);
      } catch (e) { console.error(e); }
      // the dialog (and the progress box after it) may still be up: wait until all of it is gone
      await new Promise((resolve) => {
        let calm = 0;
        const t = setInterval(() => { if (document.querySelector(".modal-backdrop")) calm = 0; else if (++calm >= 3) { clearInterval(t); resolve(); } }, 120);
      });
      html.classList.remove("tool-only");
      window.api.toolDone?.();
    });
  }

  /** Tells Soleth's Desk which PDFs are open (each is a tab there), which one is in front, and which have unsaved changes. */
  reportDocs() {
    window.api.docs?.({ docs: this.tabs.map((t) => ({ uid: t.uid, name: stripExt(t.name), dirty: !!t.dirty })), focus: this.active?.uid ?? null, seq: this.deskSeq || 0 });
  }

  /** A small picture of page 1 and the page count, for the PDF shelf on Soleth's Desk. */
  async rememberCover(tab) {
    if (!tab.path || !tab.pdfDoc) return;
    try {
      const page = await tab.pdfDoc.getPage(1);
      const vp0 = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: 240 / vp0.width });
      const c = document.createElement("canvas");
      c.width = Math.round(vp.width); c.height = Math.round(vp.height);
      await page.render({ canvasContext: c.getContext("2d"), canvas: c, viewport: vp }).promise;
      const covers = store.get("covers", {});
      delete covers[tab.path.toLowerCase()]; // re-added at the end: the oldest ones are dropped first
      covers[tab.path.toLowerCase()] = { img: c.toDataURL("image/jpeg", 0.72), pages: tab.numPages };
      const keys = Object.keys(covers);
      for (const k of keys.slice(0, Math.max(0, keys.length - 16))) delete covers[k]; // only the recent ones
      store.set("covers", covers);
    } catch {}
  }

  get sidebarOpen() {
    return this.settings.sidebar && !!this.active;
  }

  saveSettings() {
    store.set("settings", this.settings);
  }

  /* ======================= Shell ======================= */

  buildShell() {
    const root = document.getElementById("app");

    this.tabsEl = h("div", { class: "tabs" });
    this.themeBtn = iconBtn("moon", "Toggle dark mode", () => this.toggleTheme(), { class: "theme-btn", size: 17 });
    const titlebar = h("header", { class: "titlebar" },
      h("div", { class: "brand", html: `<svg width="18" height="18" viewBox="0 0 24 24"><path d="M6 2.75h8.2L19.25 7.8V20a1.25 1.25 0 0 1-1.25 1.25H6A1.25 1.25 0 0 1 4.75 20V4A1.25 1.25 0 0 1 6 2.75Z" fill="var(--accent)"/><path d="M14 2.75V7a1 1 0 0 0 1 1h4.25" fill="none" stroke="var(--accent-ink)" stroke-width="1.5" stroke-linejoin="round" opacity=".55"/><path d="M8.5 12.5h7M8.5 16h4.5" stroke="var(--accent-ink)" stroke-width="1.6" stroke-linecap="round"/></svg>` }),
      this.tabsEl,
      h("button", { class: "tab-new", "data-tip": "Open file", "data-kbd": "Ctrl O", html: icon("plus", 16), onClick: () => this.openDialog() }),
      h("div", { class: "drag-fill" }),
      this.themeBtn
    );

    // ----- Toolbar -----
    this.pageInput = h("input", { class: "page-input", value: "1", "aria-label": "Page number" });
    this.pageTotal = h("span", { class: "page-total" }, "/ 1");
    this.pageInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        const n = parseInt(this.pageInput.value);
        if (this.active && n >= 1 && n <= this.active.numPages) this.active.viewer.currentPageNumber = n;
        else this.pageInput.value = this.active?.viewer.currentPageNumber || 1;
        this.pageInput.blur();
        this.active?.container.focus({ preventScroll: true });
      }
      e.stopPropagation();
    });
    this.pageInput.addEventListener("focus", () => this.pageInput.select());

    this.undoBtn = iconBtn("undo", "Undo", () => this.undo(), { attrs: { "data-kbd": "Ctrl Z" } });
    this.redoBtn = iconBtn("redo", "Redo", () => this.redo(), { attrs: { "data-kbd": "Ctrl Y" } });

    this.toolBtns = {};
    const toolGroup = h("div", { class: "tool-group" });
    for (const t of TOOLS) {
      const b = h("button", { class: "tool", "data-tip": t.tip, "data-kbd": t.kbd, "aria-label": t.tip, html: icon(t.icon, 18), onClick: () => this.pickTool(t.id) });
      this.toolBtns[t.id] = b;
      toolGroup.append(b);
    }
    this.toolOpt = h("button", { class: "tool-opt", "data-tip": "Color & size", onClick: (e) => this.openToolOptions(e.currentTarget) }, h("span", { class: "tool-swatch" }), h("span", { html: icon("chevronDown", 13) }));
    toolGroup.append(this.toolOpt);

    this.zoomLabel = h("button", { class: "zoom-label", "data-tip": "Zoom", onClick: (e) => this.openZoomMenu(e.currentTarget) }, "100%");
    this.saveBtn = h("button", { class: "btn btn-primary btn-sm save-btn", hidden: true, onClick: () => this.save(this.active) }, "Save");

    this.toolbar = h("div", { class: "toolbar" },
      h("div", { class: "tb-left" },
        iconBtn("panel", "Sidebar", () => this.toggleSidebar(), { attrs: { "data-kbd": "F4" } }),
        h("div", { class: "page-nav" }, this.pageInput, this.pageTotal),
        h("div", { class: "vsep" }),
        this.undoBtn, this.redoBtn
      ),
      h("div", { class: "tb-center" }, toolGroup),
      h("div", { class: "tb-right" },
        this.saveBtn,
        h("div", { class: "zoom" },
          iconBtn("minus", "Zoom out", () => this.zoomBy(-1), { attrs: { "data-kbd": "Ctrl −" } }),
          this.zoomLabel,
          iconBtn("plus", "Zoom in", () => this.zoomBy(1), { attrs: { "data-kbd": "Ctrl +" } })
        ),
        iconBtn("search", "Find", () => this.openFind(), { attrs: { "data-kbd": "Ctrl F" } }),
        iconBtn("printer", "Print", () => this.active && printDialog(this, this.active), { attrs: { "data-kbd": "Ctrl P" } }),
        iconBtn("book", "View", (e) => this.openViewMenu(e.currentTarget)),
        iconBtn("grid", "Tools", (e) => this.openToolsMenu(e.currentTarget))
      )
    );

    // ----- Stage -----
    this.sidebar = new Sidebar(this);
    this.stage = h("div", { class: "stage" });
    this.homeEl = h("div", { class: "home" });

    this.findInput = h("input", { class: "find-input", placeholder: "Find in document", spellcheck: "false" });
    this.findCount = h("span", { class: "find-count" });
    this.findCase = h("button", { class: "btn-icon btn-xs find-case", "data-tip": "Match case", onClick: () => { this.findCase.classList.toggle("on"); this.runFind(""); } }, "Aa");
    this.findBar = h("div", { class: "findbar", hidden: true },
      h("span", { class: "find-icon", html: icon("search", 15) }),
      this.findInput, this.findCount, this.findCase,
      iconBtn("chevronUp", "Previous", () => this.runFind("again", true), { class: "btn-xs" }),
      iconBtn("chevronDown", "Next", () => this.runFind("again", false), { class: "btn-xs" }),
      iconBtn("x", "Close", () => this.closeFind(), { class: "btn-xs" })
    );
    let findTimer;
    this.findInput.addEventListener("input", () => { clearTimeout(findTimer); findTimer = setTimeout(() => this.runFind(""), 120); });
    this.findInput.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") this.runFind("again", e.shiftKey);
      if (e.key === "Escape") this.closeFind();
    });

    this.selBar = h("div", { class: "floatbar selbar", hidden: true });
    this.itemBar = h("div", { class: "floatbar itembar", hidden: true });
    this.stage.append(this.homeEl, this.findBar, this.selBar, this.itemBar);

    this.workspace = h("main", { class: "workspace" }, this.sidebar.el, this.stage);
    this.dropHint = h("div", { class: "drop-hint" }, h("div", { class: "drop-hint-inner" }, h("span", { html: icon("file", 28) }), "Drop to open"));
    root.append(titlebar, this.toolbar, this.workspace, this.dropHint);
    this.updateToolUI();
  }

  /* ======================= Home ======================= */

  /** The start page (Soleth's Home tab): open a PDF, the ones you read lately, and the PDF tools. */
  showHome() {
    const recent = store.get("recent", []);
    const covers = store.get("covers", {});
    const FEW = 5;
    const action = (ic, label, fn) => h("button", { class: "home-action", onClick: fn }, h("span", { class: "home-action-icon", html: icon(ic, 18) }), h("span", {}, label));
    const forget = (path) => { store.set("recent", store.get("recent", []).filter((x) => x.path !== path)); this.showHome(); };
    const row = (r) => {
      const cover = covers[r.path.toLowerCase()];
      const time = h("span", { class: "recent-time" }, timeAgo(r.time));
      const el = h("div", { class: "recent-row", role: "button", tabindex: "0", title: r.path,
        onClick: () => this.openPath(r.path), onKeydown: (e) => { if (e.key === "Enter" && e.target === el) this.openPath(r.path); } },
        cover?.img ? h("img", { class: "recent-cover", src: cover.img, alt: "" }) : h("span", { class: "recent-cover none", html: icon("file", 16) }),
        h("span", { class: "recent-text" },
          h("span", { class: "recent-name ellipsis" }, stripExt(r.name)),
          h("span", { class: "recent-path ellipsis" }, r.path.replace(/\\[^\\]+$/, "") + (cover?.pages ? `, ${cover.pages} page${cover.pages === 1 ? "" : "s"}` : ""))),
        h("span", { class: "recent-end" }, time, // on hover the time makes room for two small buttons
          h("span", { class: "recent-tools" },
            iconBtn("folder", "Show in folder", (e) => { e.stopPropagation(); window.api.showItem(r.path); }, { size: 15 }),
            iconBtn("x", "Remove from this list", (e) => { e.stopPropagation(); forget(r.path); }, { size: 15 }))));
      // a PDF that was moved or deleted stays greyed (opening it says so and takes it off the list)
      window.api.stat?.(r.path).then((s) => { if (!s) { el.classList.add("missing"); time.textContent = "Not found"; } }).catch(() => {});
      return el;
    };
    const list = h("div", { class: "recent-list" });
    let all = false;
    const more = h("button", { class: "link-btn", hidden: recent.length <= FEW, onClick: () => { all = !all; draw(); } });
    const draw = () => {
      list.replaceChildren(...recent.slice(0, all ? recent.length : FEW).map(row));
      more.textContent = all ? "Show less" : `Show all (${recent.length})`;
    };
    draw();
    this.homeEl.replaceChildren(
      h("div", { class: "home-inner" },
        h("div", { class: "home-hero" },
          h("h1", {}, "Open a PDF"),
          h("p", { class: "muted" }, "Drop one here, or find it on your PC."),
          h("button", { class: "btn btn-primary btn-lg", onClick: () => this.openDialog() }, h("span", { html: icon("folder", 17) }), "Browse files")
        ),
        recent.length
          ? h("section", { class: "recent" },
              h("div", { class: "recent-head" }, h("span", {}, "Recent"),
                h("span", { class: "recent-head-btns" }, more, h("button", { class: "link-btn", onClick: () => { store.set("recent", []); this.showHome(); } }, "Clear"))),
              list)
          : null,
        h("section", { class: "home-tools" },
          h("div", { class: "recent-head" }, h("span", {}, "PDF tools")),
          h("div", { class: "home-actions" },
            action("layers", "Merge PDFs", () => mergeDialog(this, null)),
            action("shrink", "Compress", () => compressDialog(this, null)),
            action("fileImage", "Images to PDF", () => imagesToPdfDialog(this))))
      )
    );
    this.homeEl.hidden = false;
    document.body.classList.add("is-home");
    document.title = "Soleth PDF reader";
  }

  /* ======================= Open / tabs ======================= */

  async openDialog() {
    const files = await window.api.openDialog();
    for (const f of files) await this.openPath(f);
  }

  async openPath(path) {
    const existing = this.tabs.find((t) => t.path && t.path.toLowerCase() === path.toLowerCase());
    if (existing) return this.activate(existing);
    let bytes;
    try {
      bytes = await window.api.readFile(path);
    } catch {
      toast(`Couldn't open ${baseName(path)}. It may have been moved or deleted.`, { type: "error" });
      store.set("recent", store.get("recent", []).filter((r) => r.path !== path));
      if (!this.tabs.length) this.showHome();
      return;
    }
    const tab = new Tab(this, { path, name: baseName(path), bytes });
    tab.dirty = false;
    await this.addTab(tab);
    this.addRecent(path);
  }

  async openBytes(bytes, name, { protectPassword } = {}) {
    const tab = new Tab(this, { name, bytes });
    tab.protectPassword = protectPassword || null;
    await this.addTab(tab);
  }

  async addTab(tab) {
    this.stage.prepend(tab.root);
    tab.root.hidden = true;
    tab.uid = this.uidSeq = (this.uidSeq || 0) + 1; // stable id for the Desk tab
    this.tabs.push(tab);
    try {
      this.activate(tab);
      await tab.load();
      if (this.active === tab) this.activate(tab, true);
      this.rememberCover(tab);
      looksScanned(tab.pdfDoc).then((scan) => {
        if (scan && this.tabs.includes(tab)) toast("This looks like a scan, so its text can't be selected yet.", { duration: 8000, action: { label: "Recognize text", onClick: () => ocrDialog(this, tab) } });
      }).catch(() => {});
    } catch (e) {
      console.error(e);
      this.tabs.splice(this.tabs.indexOf(tab), 1);
      tab.root.remove();
      if (e?.name !== "PasswordException" && !/destroyed|cancel/i.test(e?.message || "")) {
        toast(`${tab.name} couldn't be opened. It may be damaged or not a PDF.`, { type: "error" });
      }
      const next = this.tabs[this.tabs.length - 1];
      next ? this.activate(next) : this.showHome();
      this.renderTabs();
    }
  }

  activate(tab, force = false) {
    if (this.active === tab && !force) return;
    if (this.active && this.active !== tab) {
      this.active.overlay.deselect();
      this.active.root.hidden = true;
    }
    this.active = tab;
    tab.root.hidden = false;
    this.homeEl.hidden = true;
    document.body.classList.remove("is-home");
    document.title = tab.name + " — Soleth";
    this.renderTabs();
    this.hideSelBar();
    this.onSelectionChanged(null);
    if (tab.viewer?.pdfDocument) {
      this.pageTotal.textContent = "/ " + tab.numPages;
      this.onPageChange(tab.viewer.currentPageNumber);
      this.updateZoomLabel();
      requestAnimationFrame(() => {
        const v = tab.viewer.currentScaleValue;
        if (typeof v === "string" && isNaN(+v)) tab.viewer.currentScaleValue = v;
        tab.viewer.update();
      });
      this.sidebar.render();
      if (!this.findBar.hidden && this.findInput.value) this.runFind("");
      this.updateFindCount();
    }
    this.updateSaveState();
    this.applySidebar();
    tab.container.focus({ preventScroll: true });
  }

  afterReload(tab) {
    if (this.active !== tab) return;
    this.pageTotal.textContent = "/ " + tab.numPages;
    this.sidebar.render();
  }

  renderTabs() {
    this.reportDocs();
    this.tabsEl.replaceChildren(
      ...this.tabs.map((t) => {
        const el = h("div", { class: "tab" + (t === this.active ? " active" : "") + (t.dirty ? " dirty" : ""), title: t.path || t.name },
          t.protectPassword ? h("span", { class: "tab-lock", title: "Password protected", html: icon("lock", 12) }) : null,
          h("span", { class: "tab-name" }, stripExt(t.name)),
          h("button", { class: "tab-close", "aria-label": "Close tab", html: icon("x", 13), onClick: (e) => { e.stopPropagation(); this.closeTab(t); } })
        );
        el.addEventListener("pointerdown", (e) => {
          if (e.button === 1) { e.preventDefault(); this.closeTab(t); }
          else if (e.button === 0 && !e.target.closest(".tab-close")) this.activate(t);
        });
        return el;
      })
    );
  }

  async closeTab(tab) {
    if (tab.dirty) {
      this.activate(tab);
      const r = await confirmDialog(`Save changes to “${tab.name}”?`, "Your changes will be lost if you don't save them.", [
        { label: "Cancel", value: "cancel" },
        { label: "Don't save", value: "discard" },
        { label: "Save", value: "save", primary: true },
      ]);
      if (r === "cancel" || r == null) return false;
      if (r === "save" && !(await this.save(tab))) return false;
    }
    const i = this.tabs.indexOf(tab);
    this.tabs.splice(i, 1);
    await tab.destroy();
    if (this.active === tab) {
      this.active = null;
      const next = this.tabs[Math.min(i, this.tabs.length - 1)];
      if (next) this.activate(next);
      else {
        document.title = "Soleth";
        this.onSelectionChanged(null);
        this.sidebar.render();
        this.applySidebar();
        this.closeFind();
        this.showHome();
      }
    }
    this.renderTabs();
    return true;
  }

  async requestQuit() {
    const dirty = this.tabs.filter((t) => t.dirty);
    if (dirty.length) {
      const r = await confirmDialog(
        dirty.length === 1 ? `Save changes to “${dirty[0].name}”?` : `Save changes to ${dirty.length} documents?`,
        "Your changes will be lost if you don't save them.",
        [{ label: "Cancel", value: "cancel" }, { label: "Don't save", value: "discard" }, { label: dirty.length > 1 ? "Save all" : "Save", value: "save", primary: true }]
      );
      if (r === "cancel" || r == null) return window.api.closeCancelled?.(); // stay open (and keep Soleth running)
      if (r === "save") {
        for (const t of dirty) {
          this.activate(t);
          if (!(await this.save(t))) return window.api.closeCancelled?.();
        }
      }
    }
    window.api.closeApp();
  }

  addRecent(path) {
    const list = store.get("recent", []).filter((r) => r.path.toLowerCase() !== path.toLowerCase());
    list.unshift({ path, name: baseName(path), time: Date.now() });
    store.set("recent", list.slice(0, 10)); // Soleth's shelf shows these: the last 10 you opened, newest first
  }

  lastPageFor(path) {
    return path ? store.get("pages", {})[path.toLowerCase()] : null;
  }

  rememberPage(path, n) {
    if (!path) return;
    clearTimeout(this._pageTimer);
    this._pageTimer = setTimeout(() => {
      const pages = store.get("pages", {});
      pages[path.toLowerCase()] = n;
      const keys = Object.keys(pages);
      if (keys.length > 300) delete pages[keys[0]];
      store.set("pages", pages);
    }, 400);
  }

  /* ======================= Save ======================= */

  async save(tab, saveAs = false, { quiet = false } = {}) {
    if (!tab) return false;
    if (document.activeElement?.classList.contains("editing")) document.activeElement.blur();
    let path = tab.path;
    if (!path || saveAs) {
      path = await window.api.saveDialog({ defaultPath: tab.path || tab.name });
      if (!path) return false;
    }
    try {
      if (tab.encrypted && tab.items.length) throw new EncryptedError();
      const bytes = await buildBytes(tab, { protect: true });
      await window.api.writeFile(path, bytes);
      tab.markSaved(path);
      this.addRecent(path);
      document.title = tab.name + " — Soleth";
      if (!quiet) toast("Saved");
      return true;
    } catch (e) {
      console.error(e);
      toast(e instanceof EncryptedError ? e.message : "Couldn't save: " + e.message, { type: "error", duration: 5000 });
      return false;
    }
  }

  updateSaveState() {
    const t = this.active;
    this.saveBtn.hidden = !(t && t.dirty);
    this.undoBtn.disabled = !t?.undoStack.length;
    this.redoBtn.disabled = !t?.redoStack.length;
  }

  undo() {
    if (this.active?.undo()) this.updateSaveState();
  }
  redo() {
    if (this.active?.redo()) this.updateSaveState();
  }

  /* ======================= Tools ======================= */

  pickTool(id) {
    if (id === "sign") {
      signatureDialog((sig) => {
        this.pendingSignature = sig;
        this.setTool("sign");
        toast("Click where you want to place it");
      });
      return;
    }
    // If text is already selected, a markup tool applies straight away.
    if (MARKUP_TOOLS.has(id) && this.active?.overlay.markupFromSelection(id, this.colorFor(id))) {
      this.hideSelBar();
      return;
    }
    this.setTool(this.tool === id && id !== "select" ? "select" : id);
  }

  setTool(id) {
    this.tool = id;
    if (id !== "select") this.active?.overlay.deselect();
    this.hideSelBar();
    this.updateToolUI();
  }

  colorFor(tool) {
    const s = this.settings;
    return { highlight: s.highlightColor, underline: s.underlineColor, strike: s.strikeColor, pen: s.penColor, text: s.textColor }[tool];
  }

  updateToolUI() {
    for (const [id, b] of Object.entries(this.toolBtns)) b.classList.toggle("active", id === this.tool);
    this.stage.dataset.tool = this.tool;
    const c = this.colorFor(this.tool);
    this.toolOpt.hidden = !c;
    if (c) this.toolOpt.querySelector(".tool-swatch").style.setProperty("--c", c);
  }

  openToolOptions(anchor) {
    const t = this.tool;
    const s = this.settings;
    const key = { highlight: "highlightColor", underline: "underlineColor", strike: "strikeColor", pen: "penColor", text: "textColor" }[t];
    if (!key) return;
    const palette = t === "highlight" ? HIGHLIGHT_COLORS : [...INK_COLORS, "#ffd84d"];
    const body = h("div", { class: "opts" });
    const draw = () => {
      body.replaceChildren(...[
        h("div", { class: "swatches" }, ...palette.map((c) =>
          h("button", { class: "swatch" + (s[key] === c ? " active" : ""), style: { "--c": c }, onClick: () => { s[key] = c; this.saveSettings(); this.updateToolUI(); draw(); } })
        )),
        t === "pen" ? h("div", { class: "opt-row" }, h("span", { class: "label" }, "Thickness"),
          h("div", { class: "seg seg-sm" }, ...[1, 2, 4, 8].map((w) =>
            h("button", { class: "seg-btn" + (s.penWidth === w ? " active" : ""), onClick: () => { s.penWidth = w; this.saveSettings(); draw(); } },
              h("span", { class: "dot", style: { width: 2 + w + "px", height: 2 + w + "px" } }))))) : null,
        t === "pen" ? h("div", { class: "opt-row" }, h("span", { class: "label" }, "Marker"),
          h("div", { class: "seg seg-sm" },
            h("button", { class: "seg-btn" + (s.penOpacity === 1 ? " active" : ""), onClick: () => { s.penOpacity = 1; this.saveSettings(); draw(); } }, "Pen"),
            h("button", { class: "seg-btn" + (s.penOpacity < 1 ? " active" : ""), onClick: () => { s.penOpacity = 0.4; if (s.penWidth < 8) s.penWidth = 8; this.saveSettings(); draw(); } }, "Marker"))) : null,
        t === "text" ? h("div", { class: "opt-row" }, h("span", { class: "label" }, "Size"),
          h("div", { class: "seg seg-sm" }, ...[9, 12, 16, 24].map((z) =>
            h("button", { class: "seg-btn" + (s.textSize === z ? " active" : ""), onClick: () => { s.textSize = z; this.saveSettings(); draw(); } }, String(z))))) : null,
      ].filter(Boolean));
    };
    draw();
    popover(anchor, body, { align: "center" });
  }

  /* ----- Selection bar (text selected) ----- */

  maybeShowSelBar() {
    const tab = this.active;
    const sel = getSelection();
    if (!tab || this.tool !== "select" || !sel || sel.isCollapsed || !sel.rangeCount) return this.hideSelBar();
    const range = sel.getRangeAt(0);
    if (!tab.container.contains(range.commonAncestorContainer)) return this.hideSelBar();
    const rects = [...range.getClientRects()].filter((r) => r.width > 1);
    if (!rects.length) return this.hideSelBar();
    const first = rects[0];
    const s = this.settings;
    const btn = (ic, tip, fn, color) => {
      const b = h("button", { class: "fb-btn", "data-tip": tip, html: icon(ic, 17), onPointerdown: (e) => e.preventDefault(), onClick: fn });
      if (color) b.style.setProperty("--c", color);
      return b;
    };
    this.selBar.replaceChildren(
      btn("highlighter", "Highlight", () => { tab.overlay.markupFromSelection("highlight", s.highlightColor); this.hideSelBar(); }, s.highlightColor),
      btn("underline", "Underline", () => { tab.overlay.markupFromSelection("underline", s.underlineColor); this.hideSelBar(); }),
      btn("strike", "Strikethrough", () => { tab.overlay.markupFromSelection("strike", s.strikeColor); this.hideSelBar(); }),
      h("div", { class: "fb-sep" }),
      btn("copy", "Copy", () => { navigator.clipboard.writeText(sel.toString()); toast("Copied"); this.hideSelBar(); })
    );
    this.selBar.firstChild.classList.add("fb-hl");
    this.placeFloat(this.selBar, first, true);
  }

  hideSelBar() {
    this.selBar.hidden = true;
  }

  placeFloat(el, rect, above) {
    el.hidden = false;
    const st = this.stage.getBoundingClientRect();
    const w = el.offsetWidth, hh = el.offsetHeight;
    let x = rect.left + rect.width / 2 - w / 2 - st.left;
    let y = above ? rect.top - hh - 10 - st.top : rect.bottom + 10 - st.top;
    if (y < 8) y = rect.bottom + 10 - st.top;
    x = Math.max(8, Math.min(x, st.width - w - 8));
    el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  /* ----- Item bar (annotation selected) ----- */

  onSelectionChanged(item) {
    this.updateSaveState();
    // a note has its own card (opened on click) with everything in it, so no toolbar above it
    if (!item || this.tool !== "select" || item.type === "note") {
      this.itemBar.hidden = true;
      return;
    }
    const tab = this.active;
    const ov = tab.overlay;
    const parts = [];
    const colorKey = item.type === "image" || item.type === "note" ? null : "color";
    if (colorKey) {
      const palette = item.type === "highlight" ? HIGHLIGHT_COLORS : INK_COLORS;
      parts.push(...palette.map((c) =>
        h("button", { class: "swatch swatch-sm" + (item.color === c ? " active" : ""), style: { "--c": c }, onPointerdown: (e) => e.preventDefault(), onClick: () => ov.update(item.id, { color: c }) })
      ));
      parts.push(h("div", { class: "fb-sep" }));
    }
    if (item.type === "text") {
      parts.push(
        h("button", { class: "fb-btn", "data-tip": "Smaller", onPointerdown: (e) => e.preventDefault(), onClick: () => ov.update(item.id, { size: Math.max(6, item.size - 2) }), html: icon("minus", 15) }),
        h("span", { class: "fb-num" }, String(item.size)),
        h("button", { class: "fb-btn", "data-tip": "Larger", onPointerdown: (e) => e.preventDefault(), onClick: () => ov.update(item.id, { size: Math.min(96, item.size + 2) }), html: icon("plus", 15) }),
        h("div", { class: "fb-sep" }),
        ...[["bold", "Bold", "Ctrl B"], ["italic", "Italic", "Ctrl I"], ["underline", "Underline", "Ctrl U"]].map(([key, tip, kbd]) =>
          h("button", { class: "fb-btn" + (item[key] ? " on" : ""), "data-tip": tip, "data-kbd": kbd, "aria-pressed": item[key] ? "true" : "false",
            onPointerdown: (e) => e.preventDefault(), onClick: () => ov.update(item.id, { [key]: !item[key] }), html: icon(key === "bold" ? "bold" : key === "italic" ? "italic" : "underline", 15) })),
        h("div", { class: "fb-sep" })
      );
    }
    parts.push(h("button", { class: "fb-btn fb-danger", "data-tip": "Delete", "data-kbd": "Del", onClick: () => ov.remove(item.id), html: icon("trash", 16) }));
    this.itemBar.replaceChildren(...parts);
    const el = ov.selectedEl();
    if (!el) { this.itemBar.hidden = true; return; }
    this.placeFloat(this.itemBar, el.getBoundingClientRect(), true);
  }

  /* ======================= View ======================= */

  zoomBy(dir) {
    const v = this.active?.viewer;
    if (!v) return;
    dir > 0 ? v.increaseScale() : v.decreaseScale();
  }

  updateZoomLabel() {
    const v = this.active?.viewer;
    if (v) this.zoomLabel.textContent = Math.round(v.currentScale * 100) + "%";
  }

  openZoomMenu(anchor) {
    const v = this.active?.viewer;
    if (!v) return;
    const cur = v.currentScaleValue;
    menu(anchor, [
      { label: "Fit width", icon: "fitWidth", active: cur === "page-width", onClick: () => (v.currentScaleValue = "page-width") },
      { label: "Fit page", icon: "fitPage", active: cur === "page-fit", onClick: () => (v.currentScaleValue = "page-fit") },
      { label: "Automatic", active: cur === "auto", onClick: () => (v.currentScaleValue = "auto") },
      "-",
      ...[50, 75, 100, 125, 150, 200, 300].map((z) => ({ label: z + "%", active: Math.abs(v.currentScale * 100 - z) < 0.5 && !isNaN(+cur), onClick: () => (v.currentScaleValue = String(z / 100)) })),
    ], { align: "center" });
  }

  openViewMenu(anchor) {
    const s = this.settings;
    menu(anchor, [
      { heading: "Layout" },
      { label: "Continuous", icon: "scroll", active: s.layout === "continuous", onClick: () => this.setLayout("continuous") },
      { label: "Single page", icon: "file", active: s.layout === "single", onClick: () => this.setLayout("single") },
      { label: "Two pages, odd start (1–2, 3–4)", icon: "book", active: s.layout === "two", onClick: () => this.setLayout("two") },
      { label: "Two pages, even start (2–3, 4–5)", icon: "book", active: s.layout === "two-even", onClick: () => this.setLayout("two-even") },
      "-",
      ...(this.embedded
        // Inside Soleth the look (Forest, Light, Dark) is Soleth's own setting. "Dark pages" only darkens the PDF pages
        // for reading at night; it never changes the look of anything else.
        ? [
            { label: "Dark pages (for reading at night)", icon: "contrast", active: this.pagesDark(), onClick: () => this.togglePagesDark() },
            { label: "Appearance…", icon: "sun", onClick: () => window.api.openGlanceSettings?.() },
          ]
        : [
            { label: "Dark mode", icon: "moon", active: s.theme === "dark", onClick: () => this.toggleTheme() },
            { label: "Dark pages in dark mode", icon: "contrast", active: s.darkPages, onClick: () => { s.darkPages = !s.darkPages; this.saveSettings(); this.applyTheme(); } },
          ]),
    ], { align: "end" });
  }

  setLayout(layout) {
    this.settings.layout = layout;
    this.saveSettings();
    for (const t of this.tabs) {
      if (!t.viewer?.pdfDocument) continue;
      const page = t.viewer.currentPageNumber;
      t.viewer.scrollMode = layout === "single" ? ScrollMode.PAGE : ScrollMode.VERTICAL;
      t.viewer.spreadMode = layout === "two" ? SpreadMode.ODD : layout === "two-even" ? SpreadMode.EVEN : SpreadMode.NONE;
      const sv = t.viewer.currentScaleValue;
      if (isNaN(+sv)) t.viewer.currentScaleValue = sv;
      t.viewer.currentPageNumber = page;
    }
  }

  openToolsMenu(anchor) {
    const t = this.active;
    menu(anchor, [
      { label: "Save", icon: "save", kbd: "Ctrl S", disabled: !t, onClick: () => this.save(t) },
      { label: "Save as…", icon: "download", kbd: "Ctrl ⇧ S", disabled: !t, onClick: () => this.save(t, true) },
      { label: "Print", icon: "printer", kbd: "Ctrl P", disabled: !t, onClick: () => printDialog(this, t) },
      { label: "Show in folder", icon: "folder", disabled: !t?.path, onClick: () => window.api.showItem(t.path) },
      "-",
      { heading: "Pages" },
      { label: "Organize pages", icon: "grid", disabled: !t, onClick: () => organizeView(this, t) },
      { label: "Merge PDFs", icon: "layers", onClick: () => mergeDialog(this, t) },
      { label: "Split or extract", icon: "scissors", disabled: !t, onClick: () => splitDialog(this, t) },
      { label: "Page numbers", icon: "hash", disabled: !t, onClick: () => pageNumbersDialog(this, t) },
      { label: "Save a smaller copy…", icon: "shrink", onClick: () => compressDialog(this, t) },
      "-",
      { heading: "Security" },
      { label: t?.protectPassword ? "Change or remove password" : "Protect with password", icon: t?.protectPassword ? "unlock" : "lock", disabled: !t || t.encrypted, onClick: () => passwordDialog(this, t) },
      "-",
      { heading: "Convert" },
      { label: "Make scanned text selectable", icon: "scanText", disabled: !t, onClick: () => ocrDialog(this, t) },
      { label: "Export as images", icon: "image", disabled: !t, onClick: () => exportImagesDialog(this, t) },
      { label: "Export as text", icon: "fileText", disabled: !t, onClick: () => exportText(this, t) },
      { label: "Images to PDF", icon: "fileImage", onClick: () => imagesToPdfDialog(this) },
    ], { align: "end" });
  }

  toggleSidebar() {
    this.settings.sidebar = !this.settings.sidebar;
    this.saveSettings();
    this.applySidebar();
    if (this.settings.sidebar) this.sidebar.render();
  }

  /** Re-fit "fit width / fit page" zoom after the page area changes size. */
  refit() {
    clearTimeout(this._refitTimer);
    this._refitTimer = setTimeout(() => {
      const v = this.active?.viewer;
      if (v?.pdfDocument && isNaN(+v.currentScaleValue)) v.currentScaleValue = v.currentScaleValue;
    }, 240);
  }

  applySidebar() {
    const open = this.sidebarOpen;
    this.workspace.classList.toggle("with-sidebar", open);
    // Re-fit after the sidebar animates.
    setTimeout(() => {
      const v = this.active?.viewer;
      if (v?.pdfDocument && isNaN(+v.currentScaleValue)) v.currentScaleValue = v.currentScaleValue;
    }, 220);
  }

  onPageChange(n) {
    if (document.activeElement !== this.pageInput) this.pageInput.value = n;
    this.sidebar.setActivePage(n);
  }

  /* ======================= Theme ======================= */

  toggleTheme() {
    if (this.embedded) return; // inside Soleth the look is Soleth's setting
    this.settings.theme = this.settings.theme === "dark" ? "light" : "dark";
    this.saveSettings();
    this.applyTheme();
  }

  /** Dark PDF pages: in Soleth's Forest look they're off unless you turn them on; in Dark, on unless you turn them off. */
  pagesDark() {
    const s = this.settings;
    if (s.theme === "light") return !!s.lightDarkPages;
    if (s.theme === "forest") return !!s.forestDarkPages;
    return s.darkPages !== false;
  }
  togglePagesDark() {
    const s = this.settings, key = s.theme === "light" ? "lightDarkPages" : s.theme === "forest" ? "forestDarkPages" : "darkPages";
    s[key] = !this.pagesDark();
    this.saveSettings();
    this.applyTheme();
  }
  applyTheme() {
    const s = this.settings;
    document.documentElement.dataset.theme = s.theme;
    document.documentElement.dataset.accent = "graphite";
    document.documentElement.dataset.invert = (this.embedded ? this.pagesDark() : s.theme === "dark" && s.darkPages) ? "1" : "0";
    this.themeBtn.innerHTML = icon(s.theme === "dark" ? "sun" : "moon", 18);
    window.api.setTitlebar(s.theme);
  }

  /* ======================= Find ======================= */

  openFind() {
    if (!this.active) return;
    this.findBar.hidden = false;
    const sel = getSelection()?.toString().trim();
    if (sel && sel.length < 80 && !sel.includes("\n")) this.findInput.value = sel;
    this.findInput.focus();
    this.findInput.select();
    if (this.findInput.value) this.runFind("");
  }

  closeFind() {
    this.findBar.hidden = true;
    this.active?.eventBus.dispatch("findbarclose", { source: this });
    this.active?.container.focus({ preventScroll: true });
  }

  runFind(type, previous = false) {
    const t = this.active;
    if (!t) return;
    const query = this.findInput.value;
    t.findState.query = query;
    t.eventBus.dispatch("find", {
      source: this, type, query,
      caseSensitive: this.findCase.classList.contains("on"),
      entireWord: false, highlightAll: true, findPrevious: previous, matchDiacritics: false,
    });
    if (!query) { t.findState.total = 0; this.updateFindCount(); }
  }

  updateFindCount() {
    const fs = this.active?.findState;
    if (!fs || !this.findInput.value) { this.findCount.textContent = ""; this.findBar.classList.remove("nomatch"); return; }
    this.findCount.textContent = fs.total ? `${fs.current} of ${fs.total}` : "No results";
    this.findBar.classList.toggle("nomatch", !fs.total && fs.state !== 3);
  }

  /* ======================= Global events ======================= */

  bindGlobal() {
    installCommentFix(); // PDF comment pop-ups stay open to select and copy
    // Keyboard shortcuts
    document.addEventListener("keydown", (e) => {
      const tgt = e.target;
      const typing = tgt.closest?.("input, textarea, select, [contenteditable=''], [contenteditable='true'], [contenteditable='plaintext-only'], .annotationLayer");
      const ctrl = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      const t = this.active;

      if (ctrl && k === "o") { e.preventDefault(); return this.openDialog(); }
      if (topModal() && !ctrl) return;
      if (ctrl && k === "s") { e.preventDefault(); return this.save(t, e.shiftKey); }
      if (ctrl && k === "w") { e.preventDefault(); return t && this.closeTab(t); }
      if (ctrl && k === "p") { e.preventDefault(); return t && printDialog(this, t); }
      if (ctrl && k === "f") { e.preventDefault(); return this.openFind(); }
      if (ctrl && e.key === "Tab") {
        e.preventDefault();
        if (this.tabs.length > 1) {
          const i = this.tabs.indexOf(t);
          this.activate(this.tabs[(i + (e.shiftKey ? -1 : 1) + this.tabs.length) % this.tabs.length]);
        }
        return;
      }
      if (ctrl && (k === "=" || k === "+")) { e.preventDefault(); return this.zoomBy(1); }
      if (ctrl && k === "-") { e.preventDefault(); return this.zoomBy(-1); }
      if (ctrl && k === "0") { e.preventDefault(); if (t) t.viewer.currentScaleValue = "page-width"; return; }
      if (e.key === "F4") { e.preventDefault(); return this.toggleSidebar(); }
      if (typing) return;
      if (ctrl && k === "z" && !e.shiftKey) { e.preventDefault(); return this.undo(); }
      if (ctrl && (k === "y" || (k === "z" && e.shiftKey))) { e.preventDefault(); return this.redo(); }
      if (!t) return;
      if (e.key === "Escape") {
        if (!this.findBar.hidden) return this.closeFind();
        if (t.overlay.selectedId) return t.overlay.deselect();
        if (this.tool !== "select") return this.setTool("select");
        getSelection()?.removeAllRanges();
        this.hideSelBar();
        return;
      }
      if ((e.key === "Delete" || e.key === "Backspace") && t.overlay.selectedId) {
        e.preventDefault();
        return t.overlay.remove(t.overlay.selectedId);
      }
      if (!ctrl && !e.altKey) {
        const tool = TOOLS.find((x) => x.kbd.toLowerCase() === k);
        if (tool) { e.preventDefault(); return this.pickTool(tool.id); }
        if (e.key === "Home") { e.preventDefault(); t.viewer.currentPageNumber = 1; return; }
        if (e.key === "End") { e.preventDefault(); t.viewer.currentPageNumber = t.numPages; return; }
        if (this.settings.layout !== "continuous") {
          if (e.key === "ArrowRight" || e.key === "PageDown") { e.preventDefault(); t.viewer.nextPage(); return; }
          if (e.key === "ArrowLeft" || e.key === "PageUp") { e.preventDefault(); t.viewer.previousPage(); return; }
        }
      }
    });

    // Click anywhere else → finish typing in a text box and close its pop-up.
    document.addEventListener("pointerdown", (e) => {
      const t = this.active;
      if (!t || e.button !== 0) return;
      const target = e.target;
      if (target.closest?.(".itembar, .popover, .modal-backdrop, .tooltip")) return;
      if (this.tool === "text" && target.closest?.(".ov")) return; // the Text tool handles its own clicks
      const ed = document.activeElement;
      if (ed?.classList?.contains("editing") && !ed.contains(target)) ed.blur(); // keeps what was typed
      if (t.overlay.selectedId && !target.closest?.(".ov-item")) t.overlay.deselect();
    }, true);

    // Prevent browser zoom; our viewer handles Ctrl+wheel.
    window.addEventListener("wheel", (e) => { if (e.ctrlKey) e.preventDefault(); }, { passive: false });

    // Text selection → markup tools / selection bar
    document.addEventListener("pointerup", (e) => {
      const t = this.active;
      if (e.button !== 0 || !t || !t.container.contains(e.target)) return; // right-click has its own menu
      if (e.target.closest?.(".popupAnnotation")) return; // text in a comment: just select and copy
      setTimeout(() => {
        if (MARKUP_TOOLS.has(this.tool)) t.overlay.markupFromSelection(this.tool, this.colorFor(this.tool));
        else this.maybeShowSelBar();
      }, 0);
    });
    // Right-click on selected page text → Copy / Highlight / Underline / Strikethrough
    this.stage.addEventListener("contextmenu", (e) => {
      const t = this.active;
      const sel = getSelection();
      const text = sel?.toString() || "";
      if (!t || !text.trim() || !sel.rangeCount || !t.container.contains(sel.getRangeAt(0).commonAncestorContainer)) return;
      if (selectionInComment()) return; // the app menu offers Copy
      e.preventDefault();
      this.hideSelBar();
      const anchor = h("div", { style: { position: "fixed", left: e.clientX + "px", top: e.clientY + "px", width: "1px", height: "1px" } });
      document.body.append(anchor);
      const s = this.settings;
      const mark = (type, color) => { t.overlay.markupFromSelection(type, color); };
      menu(anchor, [
        { label: "Copy", icon: "copy", kbd: "Ctrl C", onClick: () => { navigator.clipboard.writeText(text); toast("Copied"); } },
        "-",
        { label: "Highlight", icon: "highlighter", onClick: () => mark("highlight", s.highlightColor) },
        { label: "Underline", icon: "underline", onClick: () => mark("underline", s.underlineColor) },
        { label: "Strikethrough", icon: "strike", onClick: () => mark("strike", s.strikeColor) },
        "-",
        { label: "Find in document", icon: "search", onClick: () => { this.findInput.value = text.trim().slice(0, 80); this.openFind(); } },
      ], { onClose: () => anchor.remove() });
    });

    document.addEventListener("selectionchange", () => {
      if (!this.selBar.hidden && getSelection()?.isCollapsed) this.hideSelBar();
    });

    // Keep floating bars attached while scrolling
    this.stage.addEventListener("scroll", () => this.reflowFloats(), true);
    window.addEventListener("resize", () => {
      this.reflowFloats();
      const v = this.active?.viewer;
      if (v?.pdfDocument && isNaN(+v.currentScaleValue)) v.currentScaleValue = v.currentScaleValue;
    });

    // Drag & drop files
    // the sign stays steady while you move around; it only goes a moment after you really leave
    let dropHide = 0;
    const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
    const dragIn = (e) => { if (!hasFiles(e)) return; e.preventDefault(); clearTimeout(dropHide); document.body.classList.add("dragging-file"); };
    window.addEventListener("dragenter", dragIn);
    window.addEventListener("dragover", dragIn);
    window.addEventListener("dragleave", () => { clearTimeout(dropHide); dropHide = setTimeout(() => document.body.classList.remove("dragging-file"), 180); });
    window.addEventListener("drop", async (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      clearTimeout(dropHide);
      document.body.classList.remove("dragging-file");
      const files = [...e.dataTransfer.files];
      const pdfs = files.filter((f) => /\.pdf$/i.test(f.name));
      if (!pdfs.length) return toast("Only PDF files can be opened");
      for (const f of pdfs) await this.openPath(window.api.pathForFile(f));
    });
  }

  reflowFloats() {
    if (!this.itemBar.hidden) {
      const el = this.active?.overlay.selectedEl();
      if (el) this.placeFloat(this.itemBar, el.getBoundingClientRect(), true);
      else this.itemBar.hidden = true;
    }
    if (!this.selBar.hidden) {
      const sel = getSelection();
      const r = sel?.rangeCount ? [...sel.getRangeAt(0).getClientRects()].find((x) => x.width > 1) : null;
      if (r) this.placeFloat(this.selBar, r, true);
      else this.hideSelBar();
    }
  }
}

function timeAgo(t) {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return Math.floor(s / 60) + "m ago";
  if (s < 86400) return Math.floor(s / 3600) + "h ago";
  if (s < 86400 * 7) return Math.floor(s / 86400) + "d ago";
  return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

window.app = new App();
startShiiBridge(window.app);
window.folioDebug = { buildBytes, store, compress: () => import("./compress.js") };
