import * as pdfjs from "pdfjs-dist";
import { EventBus, PDFLinkService, PDFFindController, PDFViewer, LinkTarget, ScrollMode, SpreadMode } from "pdfjs-dist/web/pdf_viewer.mjs";
import { h, promptDialog } from "./ui.js";
import { Overlay } from "./overlay.js";
import { decryptBytes } from "./pdfout.js";

const l10nStub = {
  getLanguage: () => "en-US",
  getDirection: () => "ltr",
  get: async () => "",
  translate: async () => {},
  translateOnce: async () => {},
  pause() {},
  resume() {},
  destroy: async () => {},
};

let tabSeq = 0;

/**
 * Dark pages invert the whole page. Photos get inverted a second time (CSS backdrop-filter on
 * PDF.js's image placeholders) so they keep their real colors. Images covering most of the page
 * are treated as scanned paper and stay inverted.
 */
function markPhotos(pageDiv) {
  if (!pageDiv) return;
  for (const el of pageDiv.querySelectorAll(".textLayerImagePlaceholder")) {
    const w = parseFloat(el.style.width) / 100;
    const hh = parseFloat(el.style.height) / 100;
    el.classList.toggle("is-photo", w * hh < 0.7);
  }
}

const res = (p) => new URL(`./pdfjs/${p}/`, location.href).href;
export const PDF_RESOURCES = {
  cMapUrl: res("cmaps"),
  cMapPacked: true,
  standardFontDataUrl: res("standard_fonts"),
  wasmUrl: res("wasm"),
  iccUrl: res("iccs"),
  isEvalSupported: false,
};

export class Tab {
  constructor(app, { path = null, name, bytes, password = null }) {
    this.app = app;
    this.id = ++tabSeq;
    this.path = path;
    this.name = name;
    this.baseBytes = bytes;
    this.password = password;
    this.items = [];
    this.undoStack = [];
    this.redoStack = [];
    this.dirty = !path; // new (unsaved) documents start dirty
    this.formsDirty = false;
    this.pdfDoc = null;
    this.overlay = new Overlay(this);
    this.thumbs = new Map();
    this.outline = undefined;
    this.findState = { query: "", current: 0, total: 0 };

    this.root = h("div", { class: "doc-view" });
    this.container = h("div", { class: "viewer-container", tabindex: "-1" });
    this.viewerEl = h("div", { class: "pdfViewer" });
    this.container.append(this.viewerEl);
    this.root.append(this.container);
  }

  async load(restorePage) {
    const eventBus = new EventBus();
    this.eventBus = eventBus;
    this.linkService = new PDFLinkService({ eventBus, externalLinkTarget: LinkTarget.BLANK });
    this.findController = new PDFFindController({ eventBus, linkService: this.linkService });
    this.viewer = new PDFViewer({
      container: this.container,
      viewer: this.viewerEl,
      eventBus,
      linkService: this.linkService,
      findController: this.findController,
      removePageBorders: true,
      annotationMode: pdfjs.AnnotationMode.ENABLE_FORMS,
      annotationEditorMode: pdfjs.AnnotationEditorType.DISABLE,
      imageResourcesPath: "./pdfjs/images/",
      l10n: l10nStub,
      enableAutoLinking: true,
      imagesRightClickMinSize: 24, // gives us image positions, used to keep photos natural in dark pages
    });
    this.linkService.setViewer(this.viewer);

    const task = pdfjs.getDocument({
      data: this.baseBytes.slice(),
      password: this.password || undefined,
      enableXfa: true,
      ...PDF_RESOURCES,
    });
    task.onPassword = async (update, reason) => {
      const pw = await promptDialog(this.name, {
        label: reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD ? "That password didn't work. Try again." : "This PDF is protected. Enter its password.",
        type: "password",
        okLabel: "Unlock",
      });
      if (pw == null) {
        task.destroy();
        return;
      }
      this.password = pw;
      update(pw);
    };
    this.pdfDoc = await task.promise;
    this.encrypted = !!this.password;
    if (this.password) {
      // Work on a decrypted copy so every tool works; the password is re-applied on save.
      try {
        const plain = await decryptBytes(this.baseBytes, this.password);
        await task.destroy();
        this.baseBytes = plain;
        this.protectPassword = this.password;
        this.password = null;
        this.encrypted = false;
        this.pdfDoc = await pdfjs.getDocument({ data: plain.slice(), enableXfa: true, ...PDF_RESOURCES }).promise;
      } catch (e) {
        console.warn("Could not decrypt; staying read-only", e);
      }
    }
    this.numPages = this.pdfDoc.numPages;

    const s = this.app.settings;
    eventBus.on("pagesinit", () => {
      this.viewer.scrollMode = s.layout === "single" ? ScrollMode.PAGE : ScrollMode.VERTICAL;
      this.viewer.spreadMode = s.layout === "two" ? SpreadMode.ODD : s.layout === "two-even" ? SpreadMode.EVEN : SpreadMode.NONE;
      const rv = this.restoreView; // set by reload(): keep the exact zoom and position
      this.viewer.currentScaleValue = rv ? (isNaN(+rv.value) ? rv.value : rv.scale) : "auto";
      const page = restorePage ?? this.app.lastPageFor(this.path);
      if (page && page > 1 && page <= this.numPages) this.viewer.currentPageNumber = page;
      requestAnimationFrame(() => {
        const c = this.container;
        if (rv) { c.scrollTop = rv.top; c.scrollLeft = rv.left; }
        else if (c.scrollWidth > c.clientWidth) c.scrollLeft = (c.scrollWidth - c.clientWidth) / 2;
      });
    });
    // Large documents finish laying out later: check once more that nothing changed the zoom.
    eventBus.on("pagesloaded", () => {
      const rv = this.restoreView;
      if (!rv) return;
      this.restoreView = null;
      const fixed = !isNaN(+rv.value);
      if (fixed && Math.abs(this.viewer.currentScale - rv.scale) > 0.005) this.viewer.currentScaleValue = rv.scale;
      requestAnimationFrame(() => { this.container.scrollTop = rv.top; this.container.scrollLeft = rv.left; });
    });
    eventBus.on("pagerendered", ({ pageNumber }) => this.overlay.attach(pageNumber - 1));
    eventBus.on("annotationlayerrendered", ({ pageNumber }) => this.overlay.attach(pageNumber - 1));
    eventBus.on("textlayerrendered", ({ source }) => markPhotos(source?.div));
    eventBus.on("pagechanging", ({ pageNumber }) => {
      this.app.rememberPage(this.path, pageNumber);
      if (this.app.active === this) this.app.onPageChange(pageNumber);
    });
    eventBus.on("scalechanging", () => {
      this.overlay.updateScale();
      if (this.app.active === this) this.app.updateZoomLabel();
    });
    eventBus.on("updatefindmatchescount", ({ matchesCount }) => {
      this.findState.current = matchesCount.current;
      this.findState.total = matchesCount.total;
      if (this.app.active === this) this.app.updateFindCount();
    });
    eventBus.on("updatefindcontrolstate", ({ state, matchesCount }) => {
      this.findState.current = matchesCount.current;
      this.findState.total = matchesCount.total;
      this.findState.state = state;
      if (this.app.active === this) this.app.updateFindCount();
    });

    this.pdfDoc.annotationStorage.onSetModified = () => {
      this.formsDirty = true;
      this.markDirty();
    };

    this.viewer.setDocument(this.pdfDoc);
    this.linkService.setDocument(this.pdfDoc, null);

    // Ctrl + wheel / trackpad pinch zoom around the pointer.
    this.container.addEventListener(
      "wheel",
      (e) => {
        if (!e.ctrlKey) return;
        e.preventDefault();
        const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0025));
        this.viewer.updateScale({ drawingDelay: 300, scaleFactor: factor, origin: [e.clientX, e.clientY] });
      },
      { passive: false }
    );
  }

  /** Replace the document bytes (after page operations) while keeping annotations and position. */
  async reload(bytes, { keepScroll = true } = {}) {
    const page = this.viewer.currentPageNumber;
    this.restoreView = {
      value: String(this.viewer.currentScaleValue),
      scale: this.viewer.currentScale,
      top: this.container.scrollTop,
      left: this.container.scrollLeft,
    };
    const oldDoc = this.pdfDoc;
    this.baseBytes = bytes;
    this.formsDirty = false;
    this.thumbs.clear();
    this.outline = undefined;
    this.overlay.layers.clear();
    this.viewer.setDocument(null);
    this.linkService.setDocument(null);
    this.viewerEl.replaceChildren();
    await oldDoc.loadingTask.destroy();
    // Recreate the viewer on the same container.
    const fresh = h("div", { class: "viewer-container", tabindex: "-1" });
    this.viewerEl = h("div", { class: "pdfViewer" });
    fresh.append(this.viewerEl);
    this.container.replaceWith(fresh);
    this.container = fresh;
    await this.load(keepScroll ? Math.min(page, 9999) : 1);
  }

  /* ---------- Undo ---------- */
  snapshot() {
    return JSON.stringify(this.items);
  }
  pushHistory() {
    this.undoStack.push(this.snapshot());
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack.length = 0;
  }
  dropHistory() {
    this.undoStack.pop();
  }
  restore(snap) {
    const pages = new Set(this.items.map((i) => i.page));
    this.items = JSON.parse(snap);
    this.items.forEach((i) => pages.add(i.page));
    this.overlay.selectedId = null;
    pages.forEach((p) => this.overlay.renderPage(p));
    this.markDirty();
    this.app.onSelectionChanged(null);
  }
  undo() {
    if (!this.undoStack.length) return false;
    this.redoStack.push(this.snapshot());
    this.restore(this.undoStack.pop());
    return true;
  }
  redo() {
    if (!this.redoStack.length) return false;
    this.undoStack.push(this.snapshot());
    this.restore(this.redoStack.pop());
    return true;
  }

  markDirty() {
    if (!this.dirty) {
      this.dirty = true;
      this.app.renderTabs();
    }
    this.app.updateSaveState();
  }

  markSaved(path) {
    this.dirty = false;
    if (path) {
      this.path = path;
      this.name = path.split(/[\\/]/).pop();
    }
    this.app.renderTabs();
    this.app.updateSaveState();
  }

  get canEditFile() {
    return !this.encrypted;
  }

  async getOutline() {
    if (this.outline === undefined) this.outline = await this.pdfDoc.getOutline();
    return this.outline;
  }

  async destroy() {
    try {
      this.viewer?.setDocument(null);
      await this.pdfDoc?.loadingTask.destroy();
    } catch {}
    this.root.remove();
  }
}
