import { h, popover, closePopover } from "./ui.js";
import { icon } from "./icons.js";

const NOTE_COLORS = ["#f5b82e", "#7cc576", "#6aa9f0", "#f08bb4"]; // sticky notes: yellow, green, blue, pink

const SVGNS = "http://www.w3.org/2000/svg";
let uid = 1;
const newId = () => "a" + Date.now().toString(36) + (uid++).toString(36);

export const HIGHLIGHT_COLORS = ["#ffd84d", "#8ee08a", "#86c8ff", "#ff9ccf", "#ffb066"];
export const INK_COLORS = ["#1c1c1f", "#d7362a", "#2459d6", "#1d8a4c", "#8a3ffc"];

/**
 * Handles the in-app annotation layer for a single document tab.
 * Items are stored in PDF user-space coordinates so they survive zoom and page reorders.
 */
export class Overlay {
  constructor(tab) {
    this.tab = tab;
    this.selectedId = null;
    this.drawing = null;
    this.layers = new Map(); // pageIndex -> layer div
  }

  get app() { return this.tab.app; }
  get items() { return this.tab.items; }

  pageView(index) {
    return this.tab.viewer.getPageView(index);
  }

  baseVp(index) {
    const pv = this.pageView(index);
    return pv?.viewport?.clone({ scale: 1 });
  }

  /* ---------- Layer lifecycle ---------- */

  attach(pageIndex) {
    const pv = this.pageView(pageIndex);
    if (!pv?.div) return;
    let layer = pv.div.querySelector(":scope > .ov");
    if (!layer) {
      layer = h("div", { class: "ov" });
      layer.dataset.page = pageIndex;
      layer.addEventListener("pointerdown", (e) => this.onLayerDown(e, pageIndex));
      pv.div.append(layer);
    }
    this.layers.set(pageIndex, layer);
    this.renderPage(pageIndex);
  }

  updateScale() {
    for (const [i, layer] of this.layers) {
      const pv = this.pageView(i);
      if (pv && layer.isConnected) layer.style.setProperty("--s", pv.viewport.scale);
    }
  }

  renderAll() {
    for (const i of this.layers.keys()) this.renderPage(i);
  }

  renderPage(pageIndex) {
    const layer = this.layers.get(pageIndex);
    const pv = this.pageView(pageIndex);
    if (!layer || !pv || !layer.isConnected) return;
    const vp = pv.viewport.clone({ scale: 1 });
    const W = vp.width, H = vp.height;
    layer.style.setProperty("--s", pv.viewport.scale);
    layer.replaceChildren();
    const svg = document.createElementNS(SVGNS, "svg");
    svg.setAttribute("class", "ov-svg");
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.setAttribute("preserveAspectRatio", "none");
    layer.append(svg);
    const pct = (x, y) => ({ left: (x / W) * 100 + "%", top: (y / H) * 100 + "%" });

    for (const it of this.items) {
      if (it.page !== pageIndex) continue;
      const sel = it.id === this.selectedId;
      if (it.type === "highlight" || it.type === "underline" || it.type === "strike") {
        const g = document.createElementNS(SVGNS, "g");
        g.setAttribute("class", `ov-item ov-markup ov-${it.type}${sel ? " selected" : ""}`);
        g.dataset.id = it.id;
        for (const [x1, y1, x2, y2] of it.rects) {
          const [a, b] = vp.convertToViewportPoint(x1, y1);
          const [c, d] = vp.convertToViewportPoint(x2, y2);
          const rx = Math.min(a, c), ry = Math.min(b, d), rw = Math.abs(c - a), rh = Math.abs(d - b);
          const hit = document.createElementNS(SVGNS, "rect");
          hit.setAttribute("x", rx); hit.setAttribute("y", ry);
          hit.setAttribute("width", rw); hit.setAttribute("height", rh);
          if (it.type === "highlight") {
            hit.setAttribute("fill", it.color);
            hit.setAttribute("class", "ov-hl");
            g.append(hit);
          } else {
            hit.setAttribute("fill", "transparent");
            g.append(hit);
            const hgt = y2 - y1;
            const yy = it.type === "underline" ? y1 + hgt * 0.1 : y1 + hgt * 0.45;
            const [p1x, p1y] = vp.convertToViewportPoint(x1, yy);
            const [p2x, p2y] = vp.convertToViewportPoint(x2, yy);
            const line = document.createElementNS(SVGNS, "line");
            line.setAttribute("x1", p1x); line.setAttribute("y1", p1y);
            line.setAttribute("x2", p2x); line.setAttribute("y2", p2y);
            line.setAttribute("stroke", it.color);
            line.setAttribute("stroke-width", Math.max(0.6, hgt * 0.07));
            g.append(line);
          }
        }
        this.bindItem(g, it);
        svg.append(g);
      } else if (it.type === "ink") {
        const pl = document.createElementNS(SVGNS, "polyline");
        pl.setAttribute("points", it.points.map(([x, y]) => vp.convertToViewportPoint(x, y).join(",")).join(" "));
        pl.setAttribute("class", "ov-item ov-ink" + (sel ? " selected" : ""));
        pl.setAttribute("stroke", it.color);
        pl.setAttribute("stroke-width", it.width);
        pl.setAttribute("stroke-opacity", it.opacity ?? 1);
        pl.dataset.id = it.id;
        this.bindItem(pl, it);
        svg.append(pl);
      } else {
        const [bx, by] = vp.convertToViewportPoint(it.x, it.y);
        let el;
        if (it.type === "note") {
          el = h("div", { class: "ov-item ov-note" + (sel ? " selected" : ""), style: { ...pct(bx, by), "--c": it.color }, html: icon("note", 15) });
          if (it.text) el.dataset.tip = it.text.length > 80 ? it.text.slice(0, 80) + "…" : it.text;
        } else {
          const [ux, uy] = vp.convertToViewportPoint(it.x + it.u[0], it.y + it.u[1]);
          const ang = (Math.atan2(uy - by, ux - bx) * 180) / Math.PI;
          if (it.type === "text") {
            el = h("div", {
              class: "ov-item ov-text" + (sel ? " selected" : ""),
              style: { ...pct(bx, by), transform: `rotate(${ang}deg)` },
            });
            styleText(el, it);
            el.textContent = it.text;
          } else if (it.type === "image") {
            el = h("div", {
              class: "ov-item ov-image" + (sel ? " selected" : ""),
              style: { ...pct(bx, by), width: `calc(var(--s) * ${it.w}px)`, height: `calc(var(--s) * ${it.h}px)`, transform: `rotate(${ang}deg)` },
            }, h("img", { src: it.src, draggable: "false" }));
            if (sel) {
              const handle = h("div", { class: "ov-resize" });
              handle.addEventListener("pointerdown", (e) => this.startResize(e, it, pageIndex));
              el.append(handle);
            }
          }
        }
        el.dataset.id = it.id;
        this.bindItem(el, it);
        layer.append(el);
      }
    }
    if (this.drawing && this.drawing.page === pageIndex) {
      svg.append(this.drawing.el);
    }
    // "Here it is": a passage Soleth points at glows for a moment (not part of the PDF)
    const f = this.flashing;
    if (f && f.page === pageIndex && Date.now() < f.until) {
      const g = document.createElementNS(SVGNS, "g");
      g.setAttribute("class", "ov-flash");
      g.style.animationDelay = `-${Date.now() - f.at}ms`;
      for (const [x1, y1, x2, y2] of f.rects) {
        const [a, b] = vp.convertToViewportPoint(x1, y1), [c, d] = vp.convertToViewportPoint(x2, y2);
        const pad = 1.5, r = document.createElementNS(SVGNS, "rect");
        r.setAttribute("x", Math.min(a, c) - pad); r.setAttribute("y", Math.min(b, d) - pad);
        r.setAttribute("width", Math.abs(c - a) + pad * 2); r.setAttribute("height", Math.abs(d - b) + pad * 2);
        r.setAttribute("rx", 2);
        g.append(r);
      }
      svg.append(g);
    }
  }

  /** Makes a passage glow for a few seconds (rects in PDF coordinates). */
  flash(pageIndex, rects, ms = 3200) {
    const prev = this.flashing;
    this.flashing = { page: pageIndex, rects, at: Date.now(), until: Date.now() + ms };
    if (prev && prev.page !== pageIndex) this.renderPage(prev.page);
    if (!this.layers.has(pageIndex)) this.attach(pageIndex);
    this.renderPage(pageIndex);
    clearTimeout(this._flashT);
    this._flashT = setTimeout(() => { const f = this.flashing; this.flashing = null; if (f) this.renderPage(f.page); }, ms + 50);
  }

  /* ---------- Item interaction ---------- */

  bindItem(el, it) {
    el.addEventListener("pointerdown", (e) => {
      const tool = this.app.tool;
      if (tool === "pen") return; // let the layer handle drawing
      if (tool === "text" && it.type === "text") {
        e.stopPropagation();
        e.preventDefault();
        this.editText(it);
        return;
      }
      if (tool !== "select") return;
      e.stopPropagation();
      e.preventDefault();
      this.select(it.id);
      if (it.type === "note") {
        this.startDrag(e, it, () => this.editNote(it));
      } else if (it.type === "text" || it.type === "image" || it.type === "ink") {
        this.startDrag(e, it);
      }
    });
    el.addEventListener("dblclick", (e) => {
      if (it.type === "text") { e.stopPropagation(); this.editText(it); }
    });
  }

  select(id) {
    if (this.selectedId === id) return;
    const prev = this.find(this.selectedId);
    this.selectedId = id;
    if (prev) this.renderPage(prev.page);
    const it = this.find(id);
    if (it) this.renderPage(it.page);
    this.app.onSelectionChanged(this.find(id));
  }

  deselect() {
    if (this.selectedId) this.select(null);
  }

  find(id) {
    return id ? this.items.find((i) => i.id === id) : null;
  }

  selectedEl() {
    if (!this.selectedId) return null;
    const it = this.find(this.selectedId);
    return this.layers.get(it?.page)?.querySelector(`[data-id="${this.selectedId}"]`);
  }

  /** Convert a client point to PDF coordinates on a given page. */
  clientToPdf(pageIndex, cx, cy) {
    const layer = this.layers.get(pageIndex);
    const r = layer.getBoundingClientRect();
    const vp = this.baseVp(pageIndex);
    const bx = ((cx - r.left) / r.width) * vp.width;
    const by = ((cy - r.top) / r.height) * vp.height;
    return vp.convertToPdfPoint(bx, by);
  }

  /** Unit vectors (PDF space) for "screen right" and "screen down" on a page. */
  axes(pageIndex) {
    const vp = this.baseVp(pageIndex);
    const o = vp.convertToPdfPoint(0, 0);
    const r = vp.convertToPdfPoint(1, 0);
    const d = vp.convertToPdfPoint(0, 1);
    return { u: [r[0] - o[0], r[1] - o[1]], d: [d[0] - o[0], d[1] - o[1]] };
  }

  startDrag(e, it, onClickOnly) {
    const page = it.page;
    const start = this.clientToPdf(page, e.clientX, e.clientY);
    const orig = JSON.parse(JSON.stringify(it));
    let moved = false;
    const target = e.currentTarget;
    try { target.setPointerCapture?.(e.pointerId); } catch {} // the box may have just been re-drawn
    const move = (ev) => {
      const p = this.clientToPdf(page, ev.clientX, ev.clientY);
      const dx = p[0] - start[0], dy = p[1] - start[1];
      if (!moved && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 3) return;
      if (!moved) { this.tab.pushHistory(); moved = true; }
      if (it.type === "ink") {
        it.points = orig.points.map(([x, y]) => [x + dx, y + dy]);
      } else {
        it.x = orig.x + dx;
        it.y = orig.y + dy;
      }
      this.renderPage(page);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (moved) this.tab.markDirty();
      else onClickOnly?.();
      this.app.onSelectionChanged(this.find(this.selectedId));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  startResize(e, it, page) {
    e.stopPropagation();
    e.preventDefault();
    this.tab.pushHistory();
    const ratio = it.h / it.w;
    const start = this.clientToPdf(page, e.clientX, e.clientY);
    const { u } = this.axes(page);
    const w0 = it.w;
    const move = (ev) => {
      const p = this.clientToPdf(page, ev.clientX, ev.clientY);
      const along = (p[0] - start[0]) * u[0] + (p[1] - start[1]) * u[1];
      it.w = Math.max(20, w0 + along);
      it.h = it.w * ratio;
      this.renderPage(page);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      this.tab.markDirty();
      this.app.onSelectionChanged(it);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  /* ---------- Layer pointer (pen / text / note / sign) ---------- */
  // (sticky note colours: yellow, green, blue, pink)

  onLayerDown(e, pageIndex) {
    const tool = this.app.tool;
    if (e.button !== 0) return;
    const editing = document.activeElement;
    if (editing?.classList?.contains("editing")) {
      e.preventDefault();
      editing.blur(); // finishes the current text box first
      return;
    }
    if (tool === "select") {
      this.deselect();
      return;
    }
    const [x, y] = this.clientToPdf(pageIndex, e.clientX, e.clientY);
    if (tool === "pen") {
      e.preventDefault();
      this.startInk(e, pageIndex);
    } else if (tool === "text") {
      e.preventDefault();
      const { u, d } = this.axes(pageIndex);
      const size = this.app.settings.textSize;
      // Place so the caret sits where the user clicked.
      const off = size * 0.62;
      const it = {
        id: newId(), type: "text", page: pageIndex,
        x: x - d[0] * off, y: y - d[1] * off, u, d,
        size, color: this.app.settings.textColor, text: "",
      };
      this.tab.pushHistory();
      this.items.push(it);
      this.renderPage(pageIndex);
      this.editText(it, true);
    } else if (tool === "note") {
      e.preventDefault();
      const it = { id: newId(), type: "note", page: pageIndex, x: x - 2, y: y + 2, text: "", color: "#f5b82e" };
      this.tab.pushHistory();
      this.items.push(it);
      this.selectedId = it.id;
      this.renderPage(pageIndex);
      this.tab.markDirty();
      this.editNote(it, true);
    } else if (tool === "sign") {
      e.preventDefault();
      const sig = this.app.pendingSignature;
      if (!sig) return;
      const { u, d } = this.axes(pageIndex);
      const w = sig.w, hh = sig.h;
      const it = {
        id: newId(), type: "image", page: pageIndex, src: sig.src, w, h: hh, u, d,
        x: x - u[0] * w / 2 - d[0] * hh / 2,
        y: y - u[1] * w / 2 - d[1] * hh / 2,
      };
      this.tab.pushHistory();
      this.items.push(it);
      this.tab.markDirty();
      this.app.setTool("select");
      this.select(it.id);
    }
  }

  startInk(e, pageIndex) {
    const layer = this.layers.get(pageIndex);
    layer.setPointerCapture(e.pointerId);
    const vp = this.baseVp(pageIndex);
    const pl = document.createElementNS(SVGNS, "polyline");
    const s = this.app.settings;
    pl.setAttribute("class", "ov-ink live");
    pl.setAttribute("stroke", s.penColor);
    pl.setAttribute("stroke-width", s.penWidth);
    pl.setAttribute("stroke-opacity", s.penOpacity);
    layer.querySelector(".ov-svg").append(pl);
    const pts = [];
    const ptsView = [];
    this.drawing = { page: pageIndex, el: pl };
    const add = (ev) => {
      const p = this.clientToPdf(pageIndex, ev.clientX, ev.clientY);
      const last = pts[pts.length - 1];
      if (last && Math.hypot(p[0] - last[0], p[1] - last[1]) < 0.4) return;
      pts.push(p);
      ptsView.push(vp.convertToViewportPoint(p[0], p[1]).join(","));
    };
    add(e);
    pl.setAttribute("points", ptsView.join(" "));
    const move = (ev) => {
      const evs = ev.getCoalescedEvents ? ev.getCoalescedEvents() : [ev];
      for (const c of evs.length ? evs : [ev]) add(c);
      pl.setAttribute("points", ptsView.join(" "));
    };
    const up = () => {
      layer.removeEventListener("pointermove", move);
      layer.removeEventListener("pointerup", up);
      layer.removeEventListener("pointercancel", up);
      this.drawing = null;
      if (pts.length) {
        this.tab.pushHistory();
        this.items.push({
          id: newId(), type: "ink", page: pageIndex, color: s.penColor, width: s.penWidth, opacity: s.penOpacity,
          points: simplify(pts, 0.25).map(([x, y]) => [round2(x), round2(y)]),
        });
        this.tab.markDirty();
      }
      this.renderPage(pageIndex);
    };
    layer.addEventListener("pointermove", move);
    layer.addEventListener("pointerup", up);
    layer.addEventListener("pointercancel", up);
  }

  /* ---------- Text & notes editing ---------- */

  editText(it, isNew = false) {
    this.selectedId = it.id;
    this.renderPage(it.page);
    const el = this.layers.get(it.page)?.querySelector(`[data-id="${it.id}"]`);
    if (!el) return;
    if (!isNew) this.tab.pushHistory();
    el.contentEditable = "plaintext-only";
    el.classList.add("editing");
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    const finish = () => {
      el.removeEventListener("blur", finish);
      it.text = el.innerText.replace(/\n$/, "");
      if (!it.text.trim()) {
        const i = this.items.indexOf(it);
        if (i >= 0) this.items.splice(i, 1);
        if (isNew) this.tab.dropHistory();
        this.selectedId = null;
      } else {
        this.tab.markDirty();
      }
      this.renderPage(it.page);
      this.app.onSelectionChanged(this.find(this.selectedId));
    };
    el.addEventListener("blur", finish);
    el.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.key === "Escape") el.blur();
      const k = ev.key.toLowerCase();
      if ((ev.ctrlKey || ev.metaKey) && ["b", "i", "u"].includes(k)) {
        ev.preventDefault();
        const key = { b: "bold", i: "italic", u: "underline" }[k];
        this.update(it.id, { [key]: !it[key] });
      }
    });
    this.app.onSelectionChanged(it);
  }

  editNote(it, isNew = false) {
    const el = this.layers.get(it.page)?.querySelector(`[data-id="${it.id}"]`);
    if (!el) return;
    const ta = h("textarea", { class: "note-input", rows: 5, placeholder: "Write a note…", "aria-label": "Note" });
    ta.value = it.text;
    const before = { text: it.text, color: it.color };
    ta.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Escape") closePopover(); });
    // the card takes the note's colour; the dots change it
    const body = h("div", { class: "note-pop" });
    const paint = () => body.style.setProperty("--c", it.color || NOTE_COLORS[0]);
    const dots = NOTE_COLORS.map((c) => h("button", {
      class: "note-dot" + ((it.color || NOTE_COLORS[0]) === c ? " active" : ""), style: { "--d": c }, "aria-label": "Note colour",
      onClick: () => { it.color = c; dots.forEach((d) => d.classList.toggle("active", d.style.getPropertyValue("--d") === c)); paint(); this.renderPage(it.page); },
    }));
    const del = h("button", { class: "note-del", "data-tip": "Delete note", "aria-label": "Delete note", html: icon("trash", 15), onClick: () => { this.remove(it.id); closePopover(); } });
    body.append(
      h("div", { class: "note-head" }, h("span", { class: "note-title" }, `Note · page ${it.page + 1}`), h("span", { class: "note-dots" }, ...dots), del),
      ta,
      h("div", { class: "note-foot" }, "Saved automatically"));
    paint();
    popover(el, body, {
      className: "pop-note",
      onClose: () => {
        if (!this.find(it.id)) return;
        if (ta.value !== before.text || it.color !== before.color) {
          if (!isNew) this.tab.pushHistory();
          it.text = ta.value;
          this.tab.markDirty();
          this.renderPage(it.page);
        }
      },
    });
    setTimeout(() => ta.focus(), 20);
  }

  /* ---------- Markups from text selection ---------- */

  markupFromSelection(type, color) {
    const sel = getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return false;
    const range = sel.getRangeAt(0);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5);
    if (!rects.length) return false;
    const byPage = new Map();
    const pageDivs = [...this.tab.viewerEl.querySelectorAll(".page")];
    for (const r of rects) {
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const div = pageDivs.find((d) => {
        const b = d.getBoundingClientRect();
        return cx >= b.left && cx <= b.right && cy >= b.top && cy <= b.bottom;
      });
      if (!div) continue;
      const pageIndex = +div.dataset.pageNumber - 1;
      if (!this.layers.has(pageIndex)) this.attach(pageIndex);
      const b = div.getBoundingClientRect();
      if (r.height > b.height * 0.25) continue; // ignore stray full-height selection boxes
      const p1 = this.clientToPdf(pageIndex, r.left, r.top);
      const p2 = this.clientToPdf(pageIndex, r.right, r.bottom);
      const rect = [Math.min(p1[0], p2[0]), Math.min(p1[1], p2[1]), Math.max(p1[0], p2[0]), Math.max(p1[1], p2[1])];
      if (!byPage.has(pageIndex)) byPage.set(pageIndex, []);
      byPage.get(pageIndex).push(rect);
    }
    if (!byPage.size) return false;
    this.tab.pushHistory();
    for (const [page, list] of byPage) {
      this.items.push({ id: newId(), type, page, color, rects: mergeLineRects(list).map((r) => r.map(round2)) });
      this.renderPage(page);
    }
    sel.removeAllRanges();
    this.tab.markDirty();
    return true;
  }

  /* ---------- Mutations ---------- */

  remove(id) {
    const it = this.find(id);
    if (!it) return;
    this.tab.pushHistory();
    this.items.splice(this.items.indexOf(it), 1);
    if (this.selectedId === id) this.selectedId = null;
    this.renderPage(it.page);
    this.tab.markDirty();
    this.app.onSelectionChanged(null);
  }

  update(id, patch) {
    const it = this.find(id);
    if (!it) return;
    this.tab.pushHistory();
    const el = this.layers.get(it.page)?.querySelector(`[data-id="${id}"]`);
    if (el?.classList.contains("editing")) {
      // Still typing: keep the text and apply the style directly, without re-drawing the box.
      it.text = el.innerText.replace(/\n$/, "");
      Object.assign(it, patch);
      styleText(el, it);
      this.tab.markDirty();
      this.app.onSelectionChanged(it);
      return;
    }
    Object.assign(it, patch);
    this.renderPage(it.page);
    this.tab.markDirty();
    this.app.onSelectionChanged(it);
  }
}

/** Font size, color, bold, italic and underline of a text box. */
function styleText(el, it) {
  el.style.color = it.color;
  el.style.fontSize = `calc(var(--s) * ${it.size}px)`;
  el.style.fontWeight = it.bold ? "700" : "";
  el.style.fontStyle = it.italic ? "italic" : "";
  el.style.textDecoration = it.underline ? "underline" : "";
  el.style.textUnderlineOffset = it.underline ? "0.12em" : "";
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

/** Merge selection rectangles that sit on the same line into one box per line. */
function mergeLineRects(rects) {
  const sorted = rects.slice().sort((a, b) => b[3] - a[3] || a[0] - b[0]);
  const lines = [];
  for (const r of sorted) {
    const hgt = r[3] - r[1];
    const line = lines.find((l) => {
      const ov = Math.min(l[3], r[3]) - Math.max(l[1], r[1]);
      return ov > Math.min(hgt, l[3] - l[1]) * 0.5 && r[0] <= l[2] + hgt * 1.5 && r[2] >= l[0] - hgt * 1.5;
    });
    if (line) {
      line[0] = Math.min(line[0], r[0]); line[1] = Math.min(line[1], r[1]);
      line[2] = Math.max(line[2], r[2]); line[3] = Math.max(line[3], r[3]);
    } else {
      lines.push(r.slice());
    }
  }
  return lines;
}

/** Ramer–Douglas–Peucker polyline simplification. */
function simplify(pts, eps) {
  if (pts.length < 3) return pts;
  const dist = (p, a, b) => {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy;
    if (!l2) return Math.hypot(p[0] - a[0], p[1] - a[1]);
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
    return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
  };
  const rec = (s, e, out) => {
    let max = 0, idx = -1;
    for (let i = s + 1; i < e; i++) {
      const d = dist(pts[i], pts[s], pts[e]);
      if (d > max) { max = d; idx = i; }
    }
    if (max > eps) { rec(s, idx, out); out.push(pts[idx]); rec(idx, e, out); }
  };
  const out = [pts[0]];
  rec(0, pts.length - 1, out);
  out.push(pts[pts.length - 1]);
  return out;
}
