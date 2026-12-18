import { h, openModal, toast, busy, parseRange, yieldUI } from "./ui.js";
import { icon } from "./icons.js";
import { buildBytes, openForRender, renderPage } from "./pdfout.js";
import { store } from "./dialogs.js";

/* ---------------- Paper & layout ---------------- */

export const PAPERS = {
  a4: { label: "A4", w: 210, h: 297, name: "A4" },
  letter: { label: "Letter", w: 215.9, h: 279.4, name: "Letter" },
  legal: { label: "Legal", w: 215.9, h: 355.6, name: "Legal" },
  a3: { label: "A3", w: 297, h: 420, name: "A3" },
  a5: { label: "A5", w: 148, h: 210, name: "A5" },
  tabloid: { label: "Tabloid", w: 279.4, h: 431.8, name: "Tabloid" },
};
const MARGINS = { none: 0, small: 6.35, normal: 12.7 };
// [count along the long side, count along the short side]
const GRID = { 1: [1, 1], 2: [2, 1], 4: [2, 2], 6: [3, 2], 9: [3, 3], 16: [4, 4] };
const PT_TO_MM = 25.4 / 72;
const PRINT_DPI = 250;

/**
 * pageSizes: [{w, h}] in points as displayed (rotation applied); pages: 0-based indices to print.
 * Returns sheets with each page's placement in millimetres.
 */
export function layoutSheets(pageSizes, pages, s) {
  const paper = PAPERS[s.paper];
  const n = +s.perSheet;
  const first = pageSizes[pages[0]] || { w: 1, h: 1.4 };
  let landscape;
  if (s.orientation === "auto") {
    const pageLandscape = first.w > first.h;
    landscape = n === 2 || n === 6 ? !pageLandscape : pageLandscape;
  } else {
    landscape = s.orientation === "landscape";
  }
  const sheetW = landscape ? paper.h : paper.w;
  const sheetH = landscape ? paper.w : paper.h;
  const [along, across] = GRID[n];
  const cols = landscape ? along : across;
  const rows = landscape ? across : along;
  const m = MARGINS[s.margins];
  const gap = n > 1 ? 4 : 0;
  const cellW = (sheetW - 2 * m - gap * (cols - 1)) / cols;
  const cellH = (sheetH - 2 * m - gap * (rows - 1)) / rows;

  const sheets = [];
  pages.forEach((page, k) => {
    const slot = k % n;
    if (slot === 0) sheets.push({ cells: [] });
    const col = slot % cols, row = Math.floor(slot / cols);
    const cx = m + col * (cellW + gap), cy = m + row * (cellH + gap);
    const pw = pageSizes[page].w * PT_TO_MM, ph = pageSizes[page].h * PT_TO_MM;
    const k100 = s.scale === "fit" ? Math.min(cellW / pw, cellH / ph) : s.scale === "actual" ? 1 : (Math.max(10, Math.min(400, +s.customScale || 100)) / 100);
    const w = pw * k100, hh = ph * k100;
    sheets[sheets.length - 1].cells.push({ page, x: cx + (cellW - w) / 2, y: cy + (cellH - hh) / 2, w, h: hh, k: k100 });
  });
  return { sheets, sheetW, sheetH, landscape, paper };
}

/* ---------------- Dialog ---------------- */

const DEFAULTS = {
  printer: null, copies: 1, orientation: "auto", paper: navigator.language === "en-US" ? "letter" : "a4",
  color: "color", scale: "fit", customScale: 100, perSheet: 1, margins: "small", duplex: "simplex",
};

export async function printDialog(app, tab) {
  const s = { ...DEFAULTS, ...store.get("print", {}), copies: 1 };
  let pagesMode = "all";
  const current = (tab.viewer?.currentPageNumber || 1) - 1;

  // UI skeleton first, so the dialog opens instantly.
  const sheetBox = h("div", { class: "pp-sheet" });
  const sheetLabel = h("span", { class: "pp-count" }, "Preparing preview…");
  const prevBtn = h("button", { class: "btn-icon btn-xs", "data-tip": "Previous sheet", html: icon("chevronLeft", 16) });
  const nextBtn = h("button", { class: "btn-icon btn-xs", "data-tip": "Next sheet", html: icon("chevronRight", 16) });
  const summary = h("div", { class: "pp-summary" });
  const preview = h("div", { class: "pp-preview" },
    h("div", { class: "pp-stage" }, sheetBox),
    h("div", { class: "pp-nav" }, prevBtn, sheetLabel, nextBtn),
    summary);

  const printerSel = h("select", { class: "input select" }, h("option", {}, "Looking for printers…"));
  const printerNote = h("div", { class: "hint" });
  const copies = h("input", { class: "input pp-copies", type: "number", min: 1, max: 999, value: 1 });
  const range = h("input", { class: "input", placeholder: "e.g. 1-3, 5", hidden: true });
  const err = h("div", { class: "field-error" });
  const paperSel = h("select", { class: "input select" }, ...Object.entries(PAPERS).map(([k, p]) => h("option", { value: k, selected: k === s.paper }, `${p.label}  ·  ${fmtMm(p)}`)));
  const perSheetSel = h("select", { class: "input select" }, ...[1, 2, 4, 6, 9, 16].map((n) => h("option", { value: n, selected: +s.perSheet === n }, n === 1 ? "1 (normal)" : String(n))));
  const customScale = h("input", { class: "input pp-pct", type: "number", min: 10, max: 400, value: s.customScale, hidden: s.scale !== "custom" });

  const seg = (opts, key, onChange) => {
    const el = h("div", { class: "seg seg-full" });
    const draw = () => el.replaceChildren(...opts.map((o) =>
      h("button", { class: "seg-btn" + (s[key] === o.value ? " active" : ""), onClick: () => { s[key] = o.value; draw(); onChange?.(o.value); update(); } }, o.label)));
    draw();
    return el;
  };
  const pagesSeg = (() => {
    const el = h("div", { class: "seg seg-full" });
    const opts = [{ value: "all", label: "All" }, { value: "current", label: `Current (${current + 1})` }, { value: "custom", label: "Custom" }];
    const draw = () => el.replaceChildren(...opts.map((o) =>
      h("button", { class: "seg-btn" + (pagesMode === o.value ? " active" : ""), onClick: () => {
        pagesMode = o.value; draw(); range.hidden = pagesMode !== "custom";
        if (!range.hidden) range.focus();
        update();
      } }, o.label)));
    draw();
    return el;
  })();

  const row = (label, ...controls) => h("div", { class: "pp-row" }, h("label", { class: "label" }, label), ...controls);
  const more = h("div", { class: "pp-more", hidden: true },
    row("Scale", seg([{ value: "fit", label: "Fit to page" }, { value: "actual", label: "Actual size" }, { value: "custom", label: "Custom" }], "scale", (v) => { customScale.hidden = v !== "custom"; }), customScale),
    row("Pages per sheet", perSheetSel),
    row("Margins", seg([{ value: "none", label: "None" }, { value: "small", label: "Small" }, { value: "normal", label: "Normal" }], "margins")),
    row("Two-sided", seg([{ value: "simplex", label: "Off" }, { value: "longEdge", label: "Long edge" }, { value: "shortEdge", label: "Short edge" }], "duplex")),
  );
  const moreBtn = h("button", { class: "pp-more-btn" }, h("span", {}, "More settings"), h("span", { class: "pp-caret", html: icon("chevronDown", 15) }));
  moreBtn.addEventListener("click", () => { more.hidden = !more.hidden; moreBtn.classList.toggle("open", !more.hidden); });

  const settings = h("div", { class: "pp-settings" },
    row("Printer", printerSel, printerNote),
    row("Copies", h("div", { class: "stepper" },
      h("button", { class: "btn-icon btn-xs", "aria-label": "Fewer", html: icon("minus", 15), onClick: () => { copies.value = Math.max(1, (+copies.value || 1) - 1); update(); } }),
      copies,
      h("button", { class: "btn-icon btn-xs", "aria-label": "More", html: icon("plus", 15), onClick: () => { copies.value = Math.min(999, (+copies.value || 1) + 1); update(); } }))),
    row("Pages", pagesSeg, range),
    row("Orientation", seg([{ value: "auto", label: "Auto" }, { value: "portrait", label: "Portrait" }, { value: "landscape", label: "Landscape" }], "orientation")),
    row("Paper size", paperSel),
    row("Color", seg([{ value: "color", label: "Color" }, { value: "bw", label: "Black & white" }], "color")),
    moreBtn, more, err);

  const body = h("div", { class: "pp" }, preview, settings);
  const m = openModal({ title: "Print", body, width: 900, className: "modal-print", onClose: () => { closed = true; pdf?.loadingTask.destroy(); } });
  const systemLink = h("button", { class: "link-btn pp-system", onClick: () => doPrint(true) }, "Print using the system dialog…");
  m.el.querySelector(".modal-actions").prepend(systemLink);
  const setActions = (disabled) => {
    m.setActions([
      { label: "Cancel", onClick: () => m.close() },
      { label: "Print", primary: true, disabled, onClick: () => doPrint(false) },
    ]);
    m.el.querySelector(".modal-actions").prepend(systemLink);
  };
  setActions(true);
  setTimeout(() => document.activeElement?.blur?.(), 40); // no focus ring on open

  let closed = false;
  let pdf = null, sizes = [], layout = null, sheetIndex = 0;
  const thumbCache = new Map();

  copies.addEventListener("input", update);
  range.addEventListener("input", update);
  customScale.addEventListener("input", () => { s.customScale = +customScale.value || 100; update(); });
  paperSel.addEventListener("change", () => { s.paper = paperSel.value; update(); });
  perSheetSel.addEventListener("change", () => { s.perSheet = +perSheetSel.value; update(); });
  printerSel.addEventListener("change", () => { s.printer = printerSel.value; });
  prevBtn.addEventListener("click", () => { sheetIndex = Math.max(0, sheetIndex - 1); drawSheet(); });
  nextBtn.addEventListener("click", () => { sheetIndex = Math.min((layout?.sheets.length || 1) - 1, sheetIndex + 1); drawSheet(); });

  // Printers
  window.api.printers().then((list) => {
    if (closed) return;
    if (!list.length) {
      printerSel.replaceChildren(h("option", { value: "" }, "No printers found"));
      printerNote.textContent = "Connect a printer, or use the system dialog.";
      return;
    }
    const pick = list.find((p) => p.name === s.printer) || list.find((p) => p.isDefault) || list[0];
    s.printer = pick.name;
    printerSel.replaceChildren(...list.map((p) => h("option", { value: p.name, selected: p === pick }, p.displayName + (p.isDefault ? "  (default)" : "") + (p.offline ? "  · offline" : ""))));
    const note = () => {
      const p = list.find((x) => x.name === printerSel.value);
      printerNote.textContent = p?.offline ? "This printer is offline. Check that it's on and connected." : "";
    };
    printerSel.addEventListener("change", note);
    note();
  });

  // Document
  try {
    pdf = await openForRender(await buildBytes(tab), tab.password);
    for (let i = 1; i <= pdf.numPages; i++) {
      const vp = (await pdf.getPage(i)).getViewport({ scale: 1 });
      sizes.push({ w: vp.width, h: vp.height });
    }
  } catch (e) {
    err.textContent = "Couldn't prepare this document: " + e.message;
    return;
  }
  if (closed) return pdf.loadingTask.destroy();
  update();

  function selectedPages() {
    if (pagesMode === "all") return sizes.map((_, i) => i);
    if (pagesMode === "current") return [current];
    const v = range.value.trim();
    if (!v) throw new Error("Type the pages to print, e.g. 1-3, 5");
    return parseRange(v, sizes.length);
  }

  function update() {
    if (!sizes.length) return;
    let pages;
    try {
      pages = selectedPages();
      err.textContent = "";
      range.classList.remove("invalid");
    } catch (e) {
      err.textContent = e.message;
      range.classList.add("invalid");
      setActions(true);
      return;
    }
    layout = layoutSheets(sizes, pages, s);
    sheetIndex = Math.min(sheetIndex, layout.sheets.length - 1);
    const n = layout.sheets.length * Math.max(1, +copies.value || 1);
    summary.textContent = `${pages.length} page${pages.length === 1 ? "" : "s"} · ${n} sheet${n === 1 ? "" : "s"} of paper${s.duplex !== "simplex" ? " (two-sided)" : ""}`;
    setActions(false);
    drawSheet();
  }

  async function drawSheet() {
    const L = layout;
    if (!L) return;
    const sheet = L.sheets[sheetIndex];
    sheetLabel.textContent = `Sheet ${sheetIndex + 1} of ${L.sheets.length}`;
    prevBtn.disabled = sheetIndex === 0;
    nextBtn.disabled = sheetIndex >= L.sheets.length - 1;
    // Fit the sheet into the preview stage.
    const maxW = 380, maxH = 460;
    const px = Math.min(maxW / L.sheetW, maxH / L.sheetH);
    sheetBox.style.width = L.sheetW * px + "px";
    sheetBox.style.height = L.sheetH * px + "px";
    sheetBox.classList.toggle("bw", s.color === "bw");
    const m = MARGINS[s.margins];
    const marginGuide = m ? h("div", { class: "pp-margin", style: { inset: `${m * px}px` } }) : null;
    const cells = sheet.cells.map((c) => {
      const el = h("div", { class: "pp-cell", style: { left: c.x * px + "px", top: c.y * px + "px", width: c.w * px + "px", height: c.h * px + "px" } });
      const key = `${c.page}:${Math.round(c.w * px)}`;
      const cached = thumbCache.get(key);
      if (cached) el.append(cached);
      else {
        el.classList.add("loading");
        renderCanvas(pdf, c.page, c.w * px).then((cv) => {
          thumbCache.set(key, cv);
          el.classList.remove("loading");
          el.append(cv);
        }).catch(() => {});
      }
      return el;
    });
    sheetBox.replaceChildren(...[marginGuide, ...cells].filter(Boolean));
  }

  async function doPrint(system) {
    if (!layout) return;
    if (!system && !s.printer) return toast("No printer selected");
    store.set("print", { ...s, copies: 1 });
    const L = layout;
    m.close();
    const total = L.sheets.reduce((a, sh) => a + sh.cells.length, 0);
    const b = busy("Preparing to print…");
    try {
      const doc = await openForRender(await buildBytes(tab), tab.password);
      const sheets = [];
      let done = 0;
      for (const sh of L.sheets) {
        const cells = [];
        for (const c of sh.cells) {
          b.update(done / total, `Page ${c.page + 1} (${++done} of ${total})`);
          // Render at the printed size: PRINT_DPI at the final scale, capped for memory.
          let dpi = PRINT_DPI * c.k;
          const pxArea = (sizes[c.page].w / 72 * dpi) * (sizes[c.page].h / 72 * dpi);
          if (pxArea > 40e6) dpi *= Math.sqrt(40e6 / pxArea);
          const { blob } = await renderPage(doc, c.page, Math.max(96, dpi), { type: "image/jpeg", quality: 0.92 });
          cells.push({ file: new Uint8Array(await blob.arrayBuffer()), x: r2(c.x), y: r2(c.y), w: r2(c.w), h: r2(c.h) });
          await yieldUI();
        }
        sheets.push({ cells });
      }
      await doc.loadingTask.destroy();
      b.update(1, "Sending to printer…");
      const res = await window.api.printJob({
        sheets, sheetW: r2(L.sheetW), sheetH: r2(L.sheetH), paper: L.paper, landscape: L.landscape,
        grayscale: s.color === "bw", deviceName: s.printer, copies: Math.max(1, +copies.value || 1), duplex: s.duplex, system,
      });
      b.done();
      if (res.ok) toast(system ? "Sent to printer" : `Sent to ${printerSel.selectedOptions[0]?.textContent.split("  ")[0] || "printer"}`);
      else if (!/cancel/i.test(res.reason)) toast("Printing failed: " + res.reason, { type: "error", duration: 6000 });
    } catch (e) {
      b.done();
      toast("Printing failed: " + e.message, { type: "error" });
    }
  }
}

async function renderCanvas(pdf, index, cssWidth) {
  const page = await pdf.getPage(index + 1);
  const base = page.getViewport({ scale: 1 });
  const dpr = Math.min(2, devicePixelRatio || 1);
  const vp = page.getViewport({ scale: (cssWidth / base.width) * dpr });
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(vp.width));
  c.height = Math.max(1, Math.round(vp.height));
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: ctx, canvas: c, viewport: vp, annotationMode: 3 /* ENABLE_STORAGE: include form fields */ }).promise;
  return c;
}

const r2 = (n) => Math.round(n * 100) / 100;
const fmtMm = (p) => (p.name === "Letter" || p.name === "Legal" || p.name === "Tabloid" ? `${(p.w / 25.4).toFixed(1)} × ${(p.h / 25.4).toFixed(1)} in` : `${Math.round(p.w)} × ${Math.round(p.h)} mm`);
