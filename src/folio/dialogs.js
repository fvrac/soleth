import { h, openModal, toast, busy, fmtBytes, parseRange, baseName, stripExt, yieldUI } from "./ui.js";
import { icon } from "./icons.js";
import { LEVELS, compressPdf, analyzePdf } from "./compress.js";
import { buildBytes, extractPages, mergeFiles, imagesToPdf, openForRender, renderPage, extractText, reorganize, EncryptedError, addPageNumbers, encryptBytes } from "./pdfout.js";
import { renderThumb } from "./sidebar.js";
import { OCR_LANGS, ocrPdf, OcrCancelled } from "./ocr.js";
import { spreadOf } from "./shiibridge.js";

const store = {
  get(k, d) { try { const v = localStorage.getItem("folio:" + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("folio:" + k, JSON.stringify(v)); } catch {} },
};

function seg(options, value, onChange) {
  const el = h("div", { class: "seg" });
  const draw = () => {
    el.replaceChildren(...options.map((o) =>
      h("button", { class: "seg-btn" + (o.value === value ? " active" : ""), onClick: () => { value = o.value; draw(); onChange(value); } }, o.label)
    ));
  };
  draw();
  return el;
}

function field(label, control, hint) {
  return h("div", { class: "field" }, h("label", { class: "label" }, label), control, hint ? h("div", { class: "hint" }, hint) : null);
}

function friendly(e) {
  if (e instanceof EncryptedError) return e.message;
  console.error(e);
  return "Something went wrong: " + (e?.message || e);
}

/* ======================= Signature ======================= */

export function signatureDialog(onPick) {
  const saved = store.get("signatures", []);
  let mode = saved.length ? "saved" : "draw";
  const body = h("div", { class: "sig" });
  const segWrap = h("div");
  const pane = h("div", { class: "sig-pane" });
  body.append(segWrap, pane);
  let current = null; // () => Promise<{src,w,h}|null>

  const m = openModal({ title: "Signature", body, width: 520, className: "modal-sig" });

  function renderSeg() {
    const opts = [];
    if (saved.length) opts.push({ value: "saved", label: "Saved" });
    opts.push({ value: "draw", label: "Draw" }, { value: "type", label: "Type" }, { value: "image", label: "Image" });
    segWrap.replaceChildren(seg(opts, mode, (v) => { mode = v; renderPane(); }));
  }

  function actions(extra = []) {
    m.setActions([
      ...extra,
      { label: "Cancel", onClick: () => m.close() },
      { label: "Place on page", primary: true, onClick: async () => {
        const sig = await current?.();
        if (!sig) return toast("Add a signature first");
        if (remember.checked && mode !== "saved") {
          saved.unshift({ src: sig.src, w: sig.w, h: sig.h });
          store.set("signatures", saved.slice(0, 6));
        }
        m.close();
        onPick(sig);
      } },
    ]);
  }
  const remember = h("input", { type: "checkbox", checked: true });
  const rememberRow = h("label", { class: "check" }, remember, "Remember this signature");

  function renderPane() {
    pane.replaceChildren();
    if (mode === "saved") {
      let pick = 0;
      const grid = h("div", { class: "sig-saved" });
      const draw = () => grid.replaceChildren(...saved.map((s, i) =>
        h("div", { class: "sig-card" + (i === pick ? " active" : ""), onClick: () => { pick = i; draw(); } },
          h("img", { src: s.src }),
          h("button", { class: "btn-icon sig-del", "data-tip": "Delete", html: icon("trash", 15), onClick: (e) => {
            e.stopPropagation();
            saved.splice(i, 1);
            store.set("signatures", saved);
            if (!saved.length) { mode = "draw"; renderSeg(); renderPane(); return; }
            pick = 0; draw();
          } })
        )
      ));
      draw();
      pane.append(grid);
      current = async () => saved[pick];
      actions();
    } else if (mode === "draw") {
      const canvas = h("canvas", { class: "sig-canvas", width: 960, height: 320 });
      const ctx = canvas.getContext("2d");
      let color = "#1c1c1f";
      let strokes = [];
      const redraw = () => {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.lineCap = ctx.lineJoin = "round";
        ctx.strokeStyle = color;
        for (const s of strokes) {
          ctx.lineWidth = 5;
          ctx.beginPath();
          s.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
          if (s.length === 1) ctx.lineTo(s[0][0] + 0.1, s[0][1]);
          ctx.stroke();
        }
      };
      canvas.addEventListener("pointerdown", (e) => {
        canvas.setPointerCapture(e.pointerId);
        const r = canvas.getBoundingClientRect();
        const pt = (ev) => [((ev.clientX - r.left) / r.width) * canvas.width, ((ev.clientY - r.top) / r.height) * canvas.height];
        const s = [pt(e)];
        strokes.push(s);
        hint.hidden = true;
        redraw();
        const mv = (ev) => { for (const c of ev.getCoalescedEvents?.() || [ev]) s.push(pt(c)); redraw(); };
        const up = () => { canvas.removeEventListener("pointermove", mv); canvas.removeEventListener("pointerup", up); };
        canvas.addEventListener("pointermove", mv);
        canvas.addEventListener("pointerup", up);
      });
      const hint = h("div", { class: "sig-hint" }, "Sign here");
      const colors = h("div", { class: "row gap-sm" }, ...["#1c1c1f", "#2459d6", "#d7362a"].map((c) =>
        h("button", { class: "swatch" + (c === color ? " active" : ""), style: { "--c": c }, onClick: (e) => {
          color = c; redraw();
          e.currentTarget.parentElement.querySelectorAll(".swatch").forEach((b) => b.classList.toggle("active", b === e.currentTarget));
        } })
      ));
      pane.append(h("div", { class: "sig-pad" }, canvas, hint, h("div", { class: "sig-line" })),
        h("div", { class: "row between" }, colors, rememberRow));
      current = async () => (strokes.length ? trimCanvas(canvas) : null);
      actions([{ label: "Clear", onClick: () => { strokes = []; redraw(); hint.hidden = false; } }]);
    } else if (mode === "type") {
      const fonts = [
        { label: "Script", css: "'Segoe Script', 'Brush Script MT', cursive" },
        { label: "Print", css: "'Segoe Print', 'Comic Sans MS', cursive" },
        { label: "Classic", css: "Georgia, 'Times New Roman', serif", style: "italic" },
      ];
      let font = 0;
      const input = h("input", { class: "input input-lg", placeholder: "Your name", value: store.get("sigName", "") });
      const previews = h("div", { class: "sig-fonts" });
      const draw = () => previews.replaceChildren(...fonts.map((f, i) =>
        h("button", { class: "sig-font" + (i === font ? " active" : ""), style: { fontFamily: f.css, fontStyle: f.style || "normal" }, onClick: () => { font = i; draw(); } }, input.value || "Your name")
      ));
      input.addEventListener("input", draw);
      draw();
      pane.append(input, previews, rememberRow);
      current = async () => {
        const name = input.value.trim();
        if (!name) return null;
        store.set("sigName", name);
        const f = fonts[font];
        const c = document.createElement("canvas");
        const x = c.getContext("2d");
        const px = 120;
        x.font = `${f.style || ""} ${px}px ${f.css}`;
        const w = Math.ceil(x.measureText(name).width) + 40;
        c.width = w; c.height = px * 1.6;
        x.font = `${f.style || ""} ${px}px ${f.css}`;
        x.fillStyle = "#1c1c1f";
        x.textBaseline = "middle";
        x.fillText(name, 20, c.height / 2);
        return trimCanvas(c);
      };
      actions();
    } else {
      let img = null;
      const drop = h("button", { class: "sig-upload", onClick: async () => {
        const [p] = await window.api.openDialog({ filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp"] }] });
        if (!p) return;
        const bytes = await window.api.readFile(p);
        const bmp = await createImageBitmap(new Blob([bytes]));
        const c = document.createElement("canvas");
        c.width = bmp.width; c.height = bmp.height;
        c.getContext("2d").drawImage(bmp, 0, 0);
        removeWhite(c);
        img = c;
        drop.replaceChildren(h("img", { src: c.toDataURL("image/png") }));
      } }, h("span", { html: icon("upload", 20) }), h("span", {}, "Choose an image of your signature"), h("span", { class: "muted small" }, "White background is removed automatically"));
      pane.append(drop, rememberRow);
      current = async () => (img ? trimCanvas(img) : null);
      actions();
    }
  }
  renderSeg();
  renderPane();
}

function removeWhite(canvas) {
  const ctx = canvas.getContext("2d");
  const d = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const p = d.data;
  for (let i = 0; i < p.length; i += 4) {
    const lum = (p[i] + p[i + 1] + p[i + 2]) / 3;
    if (lum > 235) p[i + 3] = 0;
    else if (lum > 180) p[i + 3] = Math.round(p[i + 3] * ((235 - lum) / 55));
  }
  ctx.putImageData(d, 0, 0);
}

function trimCanvas(canvas) {
  const ctx = canvas.getContext("2d");
  const { width, height } = canvas;
  const d = ctx.getImageData(0, 0, width, height).data;
  let x1 = width, y1 = height, x2 = -1, y2 = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (d[(y * width + x) * 4 + 3] > 8) { if (x < x1) x1 = x; if (x > x2) x2 = x; if (y < y1) y1 = y; if (y > y2) y2 = y; }
  }
  if (x2 < 0) return null;
  const pad = 6;
  x1 = Math.max(0, x1 - pad); y1 = Math.max(0, y1 - pad);
  x2 = Math.min(width - 1, x2 + pad); y2 = Math.min(height - 1, y2 + pad);
  const out = document.createElement("canvas");
  out.width = x2 - x1 + 1; out.height = y2 - y1 + 1;
  out.getContext("2d").drawImage(canvas, x1, y1, out.width, out.height, 0, 0, out.width, out.height);
  const w = 150; // points
  return { src: out.toDataURL("image/png"), w, h: (w * out.height) / out.width };
}

/* ======================= Compress ======================= */

export async function compressDialog(app, tab, opts = {}) {
  let level = store.get("compressLevel", "balanced");
  let source = null; // {bytes, name, password}
  if (tab) {
    source = { name: tab.name, password: tab.password, get: () => buildBytes(tab) };
  } else {
    const p = opts.path || (await window.api.openDialog())[0]; // a PDF from Soleth's shelf, or pick one
    if (!p) return;
    const bytes = await window.api.readFile(p);
    source = { name: baseName(p), get: async () => bytes };
  }
  const origBytes = await source.get().catch((e) => { toast(friendly(e), { type: "error" }); return null; });
  if (!origBytes) return;

  const cards = h("div", { class: "levels" });
  const drawCards = () => cards.replaceChildren(...LEVELS.map((l, i) =>
    h("button", { class: "level" + (l.id === level ? " active" : ""), onClick: () => { level = l.id; store.set("compressLevel", level); drawCards(); } },
      h("div", { class: "level-bar" }, ...[0, 1, 2, 3].map((k) => h("span", { class: k <= i ? "on" : "" }))),
      h("div", { class: "level-title" }, l.title, h("span", { class: "level-hint" }, l.hint)),
      h("div", { class: "level-desc" }, l.desc)
    )
  ));
  drawCards();
  const result = h("div", { class: "compress-result", hidden: true });
  const body = h("div", { class: "stack" },
    h("div", { class: "file-chip" }, h("span", { html: icon("file", 16) }), h("span", { class: "ellipsis" }, source.name), h("span", { class: "muted" }, fmtBytes(origBytes.length))),
    cards, result);
  const m = openModal({ title: "Compress PDF", body, width: 560 });
  const run = async () => {
    m.setBusy(true);
    result.hidden = false;
    const bar = h("div", { class: "progress-fill" });
    const label = h("span", { class: "muted small" }, "Starting…");
    result.replaceChildren(h("div", { class: "progress" }, bar), label);
    try {
      const stats = {};
      const out = await compressPdf(origBytes, level, {
        password: source.password, stats,
        onProgress: (fr, msg) => { bar.style.transform = `scaleX(${Math.max(0.02, fr)})`; if (msg) label.textContent = msg; },
      });
      console.info("compress", level, stats);
      const saved = origBytes.length - out.length;
      const pct = Math.round((saved / origBytes.length) * 100);
      const why = pct < 10 ? await explainSize(origBytes, stats, level).catch(() => null) : null;
      if (saved <= 0) {
        result.replaceChildren(
          h("div", { class: "result-line" }, h("strong", {}, level === "tiny" ? "This level would make the file bigger" : "Can't make this file smaller at this level")),
          ...(why ? [why] : []));
        m.setActions([{ label: "Close", onClick: () => m.close() }, { label: "Compress", primary: true, onClick: run }]);
        return;
      }
      result.replaceChildren(
        h("div", { class: "result-line" },
          h("span", { class: "muted" }, fmtBytes(origBytes.length)),
          h("span", { class: "arrow", html: icon("chevronRight", 14) }),
          h("strong", {}, fmtBytes(out.length)),
          h("span", { class: "pill pill-good" }, `−${Math.max(1, pct)}%`)),
        ...(why ? [why] : []));
      m.setActions([
        { label: "Try another level", onClick: run },
        { label: "Open", onClick: () => { m.close(); app.openBytes(out, stripExt(source.name) + " (compressed).pdf", { protectPassword: tab?.protectPassword }); } },
        { label: "Save as…", primary: true, onClick: async () => {
          const p = await window.api.saveDialog({ defaultPath: stripExt(source.name) + "-compressed.pdf" });
          if (!p) return;
          await window.api.writeFile(p, tab?.protectPassword ? await encryptBytes(out, tab.protectPassword) : out);
          m.close();
          toast("Saved " + baseName(p), { action: { label: "Show", onClick: () => window.api.showItem(p) } });
        } },
      ]);
    } catch (e) {
      result.replaceChildren(h("div", { class: "field-error" }, friendly(e)));
      m.setActions([{ label: "Close", onClick: () => m.close() }]);
    }
  };
  m.setActions([{ label: "Cancel", onClick: () => m.close() }, { label: "Compress", primary: true, onClick: run }]);
}

/** Explains, in plain words, why a file barely shrinks — with a breakdown of what's inside it. */
async function explainSize(bytes, stats, level) {
  const a = await analyzePdf(bytes);
  const parts = [
    { key: "images", label: "Images", v: a.images },
    { key: "fonts", label: "Fonts", v: a.fonts },
    { key: "other", label: "Text & drawings", v: a.other },
  ];
  const sum = Math.max(1, parts.reduce((t, p) => t + p.v, 0));
  const top = parts.slice().sort((x, y) => y.v - x.v)[0];
  const skipped = stats.skipped || {};
  const bw = (skipped.JBIG2Decode || 0) + (skipped.CCITTFaxDecode || 0) + (skipped["1-bit"] || 0);
  let text;
  if (a.total < 250 * 1024) text = "This file is already small, so there's very little left to remove.";
  else if (level === "tiny" && top.key !== "images") text = "Turning pages into pictures only helps scanned or photo-heavy files. This one is mostly text, which is already stored efficiently.";
  else if (top.key === "fonts") text = `Most of this file is embedded fonts, which can't be shrunk without changing how the text looks.${level !== "tiny" ? " Smallest can still cut it down a lot, but the text won't be selectable." : ""}`;
  else if (top.key === "images" && bw && bw >= (stats.images || 1) / 2) text = "The images are black-and-white scans, which are already stored in a very compact format. Try Smallest if you don't need selectable text.";
  else if (top.key === "images" && level === "light") text = "Light keeps images at full quality. Balanced or Strong will shrink them.";
  else if (top.key === "images") text = "The images are already compressed about as much as this level allows. Try a stronger level.";
  else text = `This file is mostly text and vector drawings, which are already compressed.${level !== "tiny" ? " Smallest can shrink it further, but the text won't be selectable." : ""}`;
  return h("div", { class: "why" },
    h("div", { class: "why-bar" }, ...parts.filter((p) => p.v > 0).map((p) => h("span", { class: "why-" + p.key, style: { flexGrow: String(p.v / sum) } }))),
    h("div", { class: "why-legend" }, ...parts.map((p) => h("span", {}, h("i", { class: "why-dot why-" + p.key }), `${p.label} ${fmtBytes(p.v)}`))),
    h("p", { class: "muted small" }, text));
}

/* ======================= Split / extract ======================= */

export function splitDialog(app, tab) {
  let mode = "extract";
  const range = h("input", { class: "input", placeholder: "e.g. 1-3, 5, 8-" });
  const every = h("input", { class: "input", type: "number", min: 1, value: 1, style: { width: "90px" } });
  const err = h("div", { class: "field-error" });
  const pane = h("div", { class: "stack" });
  const draw = () => {
    err.textContent = "";
    if (mode === "extract") pane.replaceChildren(field("Pages", range, `This document has ${tab.numPages} pages. Saves them as one new PDF.`));
    else pane.replaceChildren(field("Pages per file", every, "Creates several PDFs in a folder you choose."));
  };
  const body = h("div", { class: "stack" }, seg([{ value: "extract", label: "Extract pages" }, { value: "split", label: "Split into files" }], mode, (v) => { mode = v; draw(); }), pane, err);
  draw();
  const m = openModal({ title: "Split or extract", body, width: 440, actions: [
    { label: "Cancel", onClick: () => m.close() },
    { label: "Save…", primary: true, onClick: async () => {
      try {
        const bytes = await buildBytes(tab);
        if (mode === "extract") {
          let idx;
          try { idx = parseRange(range.value, tab.numPages); } catch (e) { err.textContent = e.message; return; }
          const p = await window.api.saveDialog({ defaultPath: `${stripExt(tab.name)} (pages ${range.value.replace(/\s+/g, "") || "all"}).pdf` });
          if (!p) return;
          m.close();
          await window.api.writeFile(p, await extractPages(bytes, idx));
          toast("Saved " + baseName(p), { action: { label: "Show", onClick: () => window.api.showItem(p) } });
        } else {
          const n = Math.max(1, parseInt(every.value) || 1);
          const dir = await window.api.folderDialog();
          if (!dir) return;
          m.close();
          const b = busy("Splitting…");
          const files = [];
          const count = Math.ceil(tab.numPages / n);
          for (let k = 0; k < count; k++) {
            b.update(k / count, `File ${k + 1} of ${count}`);
            const idx = [];
            for (let i = k * n; i < Math.min(tab.numPages, (k + 1) * n); i++) idx.push(i);
            const label = idx.length === 1 ? `${idx[0] + 1}` : `${idx[0] + 1}-${idx[idx.length - 1] + 1}`;
            files.push({ name: `${stripExt(tab.name)} - ${label}.pdf`, data: await extractPages(bytes, idx) });
            await yieldUI();
          }
          await window.api.writeMany(dir, files);
          b.done();
          toast(`Saved ${files.length} files`, { action: { label: "Show", onClick: () => window.api.showItem(dir + "\\" + files[0].name) } });
        }
      } catch (e) { toast(friendly(e), { type: "error" }); }
    } },
  ] });
}

/* ======================= Page picker ======================= */

/** "All / Current / Choose" selector with clickable thumbnails. getPages() returns 0-based indices or throws. */
function pagePicker(tab, { initial = "all" } = {}) {
  const total = tab.numPages;
  const current = (tab.viewer?.currentPageNumber || 1) - 1;
  // "Current" means what you're looking at: one page, or both pages of a two-page spread (odd or even start)
  const shown = (tab.viewer && tab.pdfDoc ? spreadOf(tab, current + 1) : [current + 1]).map((n) => n - 1);
  const currentLabel = shown.length > 1 ? `Current pages (${shown[0] + 1}–${shown.at(-1) + 1})` : `Current page (${current + 1})`;
  let mode = initial;
  const chosen = new Set(shown);
  let last = current;

  const range = h("input", { class: "input input-sm", placeholder: "e.g. 1-3, 5, 8-" });
  const count = h("span", { class: "muted small" });
  const grid = h("div", { class: "pick-grid" });
  const chooser = h("div", { class: "pick-wrap", hidden: true },
    h("div", { class: "row gap-sm" }, range,
      h("button", { class: "link-btn", onClick: () => { for (let i = 0; i < total; i++) chosen.add(i); sync(); } }, "All"),
      h("button", { class: "link-btn", onClick: () => { chosen.clear(); sync(); } }, "None")),
    grid, count);

  const fmt = () => {
    const s = [...chosen].sort((a, b) => a - b);
    const parts = [];
    for (let i = 0; i < s.length; i++) {
      let j = i;
      while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
      parts.push(j > i ? `${s[i] + 1}-${s[j] + 1}` : `${s[i] + 1}`);
      i = j;
    }
    return parts.join(", ");
  };
  const sync = (fromInput = false) => {
    if (!fromInput) range.value = fmt();
    grid.querySelectorAll(".pick").forEach((el) => el.classList.toggle("on", chosen.has(+el.dataset.i)));
    count.textContent = `${chosen.size} of ${total} page${total === 1 ? "" : "s"} selected`;
  };
  range.addEventListener("input", () => {
    try {
      const idx = range.value.trim() ? parseRange(range.value, total) : [];
      chosen.clear();
      idx.forEach((i) => chosen.add(i));
      range.classList.remove("invalid");
      sync(true);
    } catch { range.classList.add("invalid"); }
  });

  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      io.unobserve(e.target);
      const i = +e.target.dataset.i;
      renderThumb(tab.pdfDoc, i, 76).then((c) => e.target.querySelector(".pick-img").replaceChildren(c)).catch(() => {});
    }
  }, { root: grid, rootMargin: "200px" });
  for (let i = 0; i < total; i++) {
    const el = h("button", { class: "pick", dataset: { i } }, h("div", { class: "pick-img" }), h("span", {}, String(i + 1)));
    el.addEventListener("click", (e) => {
      if (e.shiftKey) {
        const [a, b] = [Math.min(last, i), Math.max(last, i)];
        for (let k = a; k <= b; k++) chosen.add(k);
      } else {
        chosen.has(i) ? chosen.delete(i) : chosen.add(i);
      }
      last = i;
      sync();
    });
    grid.append(el);
    io.observe(el);
  }
  sync();

  const segEl = seg(
    [{ value: "all", label: `All pages (${total})` }, { value: "current", label: currentLabel }, { value: "choose", label: "Choose pages" }],
    mode,
    (v) => {
      mode = v;
      chooser.hidden = v !== "choose";
      if (v === "choose") requestAnimationFrame(() => grid.querySelector(`[data-i="${current}"]`)?.scrollIntoView({ block: "nearest" }));
    }
  );
  return {
    el: h("div", { class: "stack-sm" }, segEl, chooser),
    getPages() {
      if (mode === "all") return Array.from({ length: total }, (_, i) => i);
      if (mode === "current") return shown.slice();
      if (!chosen.size) throw new Error("Choose at least one page");
      return [...chosen].sort((a, b) => a - b);
    },
    destroy() { io.disconnect(); },
  };
}

/* ======================= Export images ======================= */

export function exportImagesDialog(app, tab) {
  let format = store.get("exportFmt", "png");
  let dpi = store.get("exportDpi", 150);
  const picker = pagePicker(tab);
  const err = h("div", { class: "field-error" });
  const body = h("div", { class: "stack" },
    field("Pages", picker.el),
    field("Format", seg([{ value: "png", label: "PNG" }, { value: "jpg", label: "JPG" }], format, (v) => (format = v))),
    field("Resolution", seg([{ value: 72, label: "72 dpi" }, { value: 150, label: "150 dpi" }, { value: 300, label: "300 dpi" }], dpi, (v) => (dpi = v)), "150 dpi is good for screens, 300 dpi for print."),
    err);
  const m = openModal({ title: "Export as images", body, width: 520, onClose: () => picker.destroy(), actions: [
    { label: "Cancel", onClick: () => m.close() },
    { label: "Export…", primary: true, onClick: async () => {
      let idx;
      try { idx = picker.getPages(); } catch (e) { err.textContent = e.message; return; }
      store.set("exportFmt", format); store.set("exportDpi", dpi);
      const dir = await window.api.folderDialog();
      if (!dir) return;
      m.close();
      const b = busy("Exporting pages…");
      try {
        const pdf = await openForRender(await buildBytes(tab), tab.password);
        const files = [];
        const pad = String(tab.numPages).length;
        for (let k = 0; k < idx.length; k++) {
          b.update(k / idx.length, `Page ${idx[k] + 1}`);
          const { blob } = await renderPage(pdf, idx[k], dpi, { type: format === "png" ? "image/png" : "image/jpeg", quality: 0.92 });
          files.push({ name: `${stripExt(tab.name)} - ${String(idx[k] + 1).padStart(pad, "0")}.${format}`, data: new Uint8Array(await blob.arrayBuffer()) });
          if (files.length >= 10) { await window.api.writeMany(dir, files.splice(0)); }
        }
        if (files.length) await window.api.writeMany(dir, files);
        await pdf.loadingTask.destroy();
        b.done();
        toast(`Exported ${idx.length} image${idx.length > 1 ? "s" : ""}`, { action: { label: "Show", onClick: () => window.api.showItem(dir) } });
      } catch (e) { b.done(); toast(friendly(e), { type: "error" }); }
    } },
  ] });
}

export function exportText(app, tab) {
  const picker = pagePicker(tab);
  const err = h("div", { class: "field-error" });
  const m = openModal({ title: "Export as text", body: h("div", { class: "stack" }, field("Pages", picker.el), err), width: 520, onClose: () => picker.destroy(), actions: [
    { label: "Cancel", onClick: () => m.close() },
    { label: "Export…", primary: true, onClick: async () => {
      let idx;
      try { idx = picker.getPages(); } catch (e) { err.textContent = e.message; return; }
      const p = await window.api.saveDialog({ defaultPath: stripExt(tab.name) + ".txt", filters: [{ name: "Text", extensions: ["txt"] }] });
      if (!p) return;
      m.close();
      const b = busy("Extracting text…");
      try {
        const text = await extractText(tab.pdfDoc, (f) => b.update(f), idx);
        await window.api.writeFile(p, new TextEncoder().encode(text));
        b.done();
        if (!text.replace(/\s/g, "")) toast("No text found. These pages may be scanned images.", { type: "error", duration: 5000 });
        else toast("Saved " + baseName(p), { action: { label: "Show", onClick: () => window.api.showItem(p) } });
      } catch (e) { b.done(); toast(friendly(e), { type: "error" }); }
    } },
  ] });
}

/* ======================= Images → PDF ======================= */

export async function imagesToPdfDialog(app) {
  const paths = await window.api.openDialog({ filters: [{ name: "Images", extensions: ["jpg", "jpeg", "png", "webp", "gif", "bmp"] }] });
  if (!paths.length) return;
  const list = paths.slice();
  let size = store.get("imgPageSize", "a4");
  const listEl = h("div", { class: "file-list" });
  const draw = () => listEl.replaceChildren(...list.map((p, i) =>
    h("div", { class: "file-row" },
      h("span", { class: "file-row-icon", html: icon("image", 16) }),
      h("span", { class: "ellipsis grow" }, baseName(p)),
      h("button", { class: "btn-icon btn-xs", "data-tip": "Move up", disabled: i === 0, html: icon("chevronUp", 15), onClick: () => { [list[i - 1], list[i]] = [list[i], list[i - 1]]; draw(); } }),
      h("button", { class: "btn-icon btn-xs", "data-tip": "Move down", disabled: i === list.length - 1, html: icon("chevronDown", 15), onClick: () => { [list[i + 1], list[i]] = [list[i], list[i + 1]]; draw(); } }),
      h("button", { class: "btn-icon btn-xs", "data-tip": "Remove", html: icon("x", 15), onClick: () => { list.splice(i, 1); draw(); } })
    )));
  draw();
  const body = h("div", { class: "stack" },
    listEl,
    h("button", { class: "btn btn-ghost btn-sm self-start", onClick: async () => { list.push(...(await window.api.openDialog({ filters: [{ name: "Images", extensions: ["jpg", "jpeg", "png", "webp", "gif", "bmp"] }] }))); draw(); } }, "+ Add images"),
    field("Page size", seg([{ value: "a4", label: "A4" }, { value: "letter", label: "Letter" }, { value: "fit", label: "Same as image" }], size, (v) => (size = v))));
  const m = openModal({ title: "Images to PDF", body, width: 480, actions: [
    { label: "Cancel", onClick: () => m.close() },
    { label: "Create PDF", primary: true, onClick: async () => {
      if (!list.length) return;
      store.set("imgPageSize", size);
      m.close();
      const b = busy("Creating PDF…");
      try {
        const images = [];
        for (const p of list) {
          const ext = p.split(".").pop().toLowerCase();
          images.push({ bytes: await window.api.readFile(p), type: ext === "jpeg" || ext === "jpg" ? "jpg" : ext === "png" ? "png" : "other" });
        }
        const out = await imagesToPdf(images, { size, margin: size === "fit" ? 0 : 28 }, (f) => b.update(f));
        b.done();
        app.openBytes(out, stripExt(baseName(list[0])) + ".pdf");
      } catch (e) { b.done(); toast(friendly(e), { type: "error" }); }
    } },
  ] });
}

/* ======================= Merge ======================= */

export async function mergeDialog(app, tab, opts = {}) {
  const list = [];
  if (tab) list.push({ name: tab.name, tab });
  const paths = opts.paths?.length ? opts.paths : await window.api.openDialog(); // picked on Soleth's shelf, or pick now
  if (!paths.length && !tab) return;
  paths.forEach((p) => list.push({ name: baseName(p), path: p }));
  const listEl = h("div", { class: "file-list" });
  const draw = () => listEl.replaceChildren(...list.map((f, i) =>
    h("div", { class: "file-row" },
      h("span", { class: "file-row-icon", html: icon("file", 16) }),
      h("span", { class: "ellipsis grow" }, f.name, f.tab ? h("span", { class: "muted small" }, "  · open now") : null),
      h("button", { class: "btn-icon btn-xs", "data-tip": "Move up", disabled: i === 0, html: icon("chevronUp", 15), onClick: () => { [list[i - 1], list[i]] = [list[i], list[i - 1]]; draw(); } }),
      h("button", { class: "btn-icon btn-xs", "data-tip": "Move down", disabled: i === list.length - 1, html: icon("chevronDown", 15), onClick: () => { [list[i + 1], list[i]] = [list[i], list[i + 1]]; draw(); } }),
      h("button", { class: "btn-icon btn-xs", "data-tip": "Remove", html: icon("x", 15), onClick: () => { list.splice(i, 1); draw(); } })
    )));
  draw();
  const body = h("div", { class: "stack" }, h("p", { class: "muted small" }, "Files are joined top to bottom."), listEl,
    h("button", { class: "btn btn-ghost btn-sm self-start", onClick: async () => { (await window.api.openDialog()).forEach((p) => list.push({ name: baseName(p), path: p })); draw(); } }, "+ Add PDFs"));
  const m = openModal({ title: "Merge PDFs", body, width: 480, actions: [
    { label: "Cancel", onClick: () => m.close() },
    { label: "Merge", primary: true, onClick: async () => {
      if (list.length < 2) return toast("Add at least two PDFs");
      m.close();
      const b = busy("Merging…");
      try {
        const files = [];
        for (const f of list) files.push({ name: f.name, bytes: f.tab ? await buildBytes(f.tab) : await window.api.readFile(f.path) });
        const out = await mergeFiles(files, (fr, name) => b.update(fr, name));
        b.done();
        app.openBytes(out, "Merged.pdf");
      } catch (e) { b.done(); toast(friendly(e), { type: "error" }); }
    } },
  ] });
}

/* ======================= Organize pages ======================= */

export function organizeView(app, tab) {
  if (!tab.canEditFile) return toast("This PDF is password-protected, so its pages can't be rearranged.", { type: "error" });
  const order = Array.from({ length: tab.numPages }, (_, i) => ({ src: i, rotate: 0 }));
  const selected = new Set();
  let lastClicked = null;
  const history = [];
  const snap = () => { history.push(JSON.stringify(order)); undoBtn.disabled = false; };

  const grid = h("div", { class: "org-grid" });
  const count = h("span", { class: "muted small" });
  const undoBtn = h("button", { class: "btn btn-ghost btn-sm", disabled: true, onClick: () => {
    const s = history.pop();
    if (!s) return;
    order.splice(0, order.length, ...JSON.parse(s));
    undoBtn.disabled = !history.length;
    selected.clear();
    draw();
  } }, h("span", { html: icon("undo", 15) }), "Undo");

  const selTargets = () => (selected.size ? [...selected] : null);
  const rotateSel = (deg) => {
    const t = selTargets();
    if (!t) return toast("Select pages first (click, Shift+click or Ctrl+click)");
    snap();
    t.forEach((i) => (order[i].rotate = (order[i].rotate + deg + 360) % 360));
    draw();
  };
  const deleteSel = () => {
    const t = selTargets();
    if (!t) return toast("Select pages first (click, Shift+click or Ctrl+click)");
    if (t.length >= order.length) return toast("A PDF needs at least one page");
    snap();
    t.sort((a, b) => b - a).forEach((i) => order.splice(i, 1));
    selected.clear();
    draw();
  };

  const view = h("div", { class: "organize" },
    h("div", { class: "org-bar" },
      h("div", { class: "row gap-sm" }, h("strong", {}, "Organize pages"), count),
      h("div", { class: "row gap-sm" },
        h("button", { class: "btn btn-ghost btn-sm", onClick: () => rotateSel(-90) }, h("span", { html: icon("rotateCcw", 15) }), "Rotate left"),
        h("button", { class: "btn btn-ghost btn-sm", onClick: () => rotateSel(90) }, h("span", { html: icon("rotateCw", 15) }), "Rotate right"),
        h("button", { class: "btn btn-ghost btn-sm", onClick: deleteSel }, h("span", { html: icon("trash", 15) }), "Delete"),
        h("div", { class: "vsep" }),
        undoBtn,
        h("button", { class: "btn btn-ghost btn-sm", onClick: () => close() }, "Cancel"),
        h("button", { class: "btn btn-primary btn-sm", onClick: () => apply() }, "Apply changes")
      )
    ),
    h("div", { class: "org-scroll" }, grid)
  );

  let dragFrom = null;
  const thumbCache = new Map();
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      io.unobserve(e.target);
      const src = +e.target.dataset.src;
      const slot = e.target;
      const key = src;
      const p = thumbCache.get(key) || renderThumb(tab.pdfDoc, src, 150);
      thumbCache.set(key, p);
      p.then((c) => { if (slot.isConnected) slot.replaceChildren(c); });
    }
  }, { rootMargin: "300px" });

  function draw() {
    count.textContent = `${order.length} page${order.length === 1 ? "" : "s"}${selected.size ? ` · ${selected.size} selected` : ""}`;
    grid.replaceChildren(...order.map((o, i) => {
      const thumb = h("div", { class: "org-thumb", dataset: { src: o.src } });
      const cached = thumbCache.get(o.src);
      if (cached) cached.then((c) => thumb.replaceChildren(c.cloneNode ? cloneCanvas(c) : c));
      else io.observe(thumb);
      const card = h("div", { class: "org-card" + (selected.has(i) ? " selected" : ""), draggable: "true" },
        h("div", { class: "org-thumb-wrap" }, h("div", { class: "org-rot", style: { transform: `rotate(${o.rotate}deg)` } }, thumb)),
        h("div", { class: "org-meta" },
          h("span", {}, String(i + 1)),
          h("div", { class: "org-actions" },
            h("button", { class: "btn-icon btn-xs", "data-tip": "Rotate", html: icon("rotateCw", 14), onClick: (e) => { e.stopPropagation(); snap(); o.rotate = (o.rotate + 90) % 360; draw(); } }),
            h("button", { class: "btn-icon btn-xs", "data-tip": "Delete", html: icon("trash", 14), onClick: (e) => {
              e.stopPropagation();
              if (order.length <= 1) return toast("A PDF needs at least one page");
              snap(); order.splice(i, 1); selected.clear(); draw();
            } })
          )
        )
      );
      card.addEventListener("click", (e) => {
        if (e.shiftKey && lastClicked != null) {
          const [a, b] = [Math.min(lastClicked, i), Math.max(lastClicked, i)];
          for (let k = a; k <= b; k++) selected.add(k);
        } else if (e.ctrlKey || e.metaKey) {
          selected.has(i) ? selected.delete(i) : selected.add(i);
        } else {
          const only = selected.size === 1 && selected.has(i);
          selected.clear();
          if (!only) selected.add(i);
        }
        lastClicked = i;
        draw();
      });
      card.addEventListener("dragstart", (e) => { dragFrom = i; card.classList.add("dragging"); e.dataTransfer.effectAllowed = "move"; });
      card.addEventListener("dragend", () => { card.classList.remove("dragging"); grid.querySelectorAll(".drop-before,.drop-after").forEach((c) => c.classList.remove("drop-before", "drop-after")); });
      card.addEventListener("dragover", (e) => {
        if (dragFrom == null) return;
        e.preventDefault();
        const r = card.getBoundingClientRect();
        const after = e.clientX > r.left + r.width / 2;
        grid.querySelectorAll(".drop-before,.drop-after").forEach((c) => c !== card && c.classList.remove("drop-before", "drop-after"));
        card.classList.toggle("drop-after", after);
        card.classList.toggle("drop-before", !after);
      });
      card.addEventListener("drop", (e) => {
        e.preventDefault();
        if (dragFrom == null) return;
        const r = card.getBoundingClientRect();
        let to = e.clientX > r.left + r.width / 2 ? i + 1 : i;
        const moving = selected.has(dragFrom) && selected.size > 1 ? [...selected].sort((a, b) => a - b) : [dragFrom];
        snap();
        const items = moving.map((k) => order[k]);
        to -= moving.filter((k) => k < to).length;
        moving.slice().reverse().forEach((k) => order.splice(k, 1));
        order.splice(to, 0, ...items);
        selected.clear();
        dragFrom = null;
        draw();
      });
      return card;
    }));
  }
  draw();

  const onKey = (e) => {
    if (e.key === "Escape") { e.stopPropagation(); close(); }
    if ((e.key === "Delete" || e.key === "Backspace") && selected.size) { e.stopPropagation(); deleteSel(); }
    if (e.ctrlKey && e.key.toLowerCase() === "a") { e.preventDefault(); e.stopPropagation(); order.forEach((_, i) => selected.add(i)); draw(); }
  };
  document.addEventListener("keydown", onKey, true);
  document.body.append(view);
  requestAnimationFrame(() => view.classList.add("in"));

  function close() {
    document.removeEventListener("keydown", onKey, true);
    io.disconnect();
    view.classList.remove("in");
    view.classList.add("out");
    setTimeout(() => view.remove(), 180);
  }

  async function apply() {
    const unchanged = order.length === tab.numPages && order.every((o, i) => o.src === i && !o.rotate);
    if (unchanged) return close();
    const b = busy("Updating pages…");
    try {
      const formsBytes = await buildBytes(tab, { overlay: false });
      const out = await reorganize(formsBytes, order);
      // Move annotations with their pages; drop ones on deleted pages.
      const map = new Map(order.map((o, i) => [o.src, i]));
      tab.undoStack = [];
      tab.redoStack = [];
      tab.items = tab.items.filter((it) => map.has(it.page)).map((it) => ({ ...it, page: map.get(it.page) }));
      await tab.reload(out);
      tab.markDirty();
      app.afterReload(tab);
      b.done();
      close();
      toast("Pages updated. Save to keep the changes.");
    } catch (e) { b.done(); toast(friendly(e), { type: "error" }); }
  }
}

function cloneCanvas(c) {
  const n = document.createElement("canvas");
  n.width = c.width; n.height = c.height;
  n.style.cssText = c.style.cssText;
  n.getContext("2d").drawImage(c, 0, 0);
  return n;
}

/* ======================= Page numbers ======================= */

export function pageNumbersDialog(app, tab) {
  const saved = store.get("pageNumbers", {});
  let position = saved.position || "bc";
  let format = saved.format || "n";
  let size = saved.size || 10;
  const start = h("input", { class: "input", type: "number", min: 0, value: 1, style: { width: "90px" } });
  const picker = pagePicker(tab);
  const err = h("div", { class: "field-error" });

  const sample = () => ({ n: "1", "page-n": "Page 1", "n-of": `1 / ${tab.numPages}`, "page-n-of": `Page 1 of ${tab.numPages}` })[format];
  const posEl = h("div", { class: "pn-page" });
  const drawPos = () => {
    posEl.replaceChildren(
      h("div", { class: "pn-lines" }, ...Array.from({ length: 7 }, (_, i) => h("span", { style: { width: [90, 75, 85, 60, 80, 70, 40][i] + "%" } }))),
      ...["tl", "tc", "tr", "bl", "bc", "br"].map((p) =>
        h("button", { class: `pn-spot pn-${p}` + (p === position ? " active" : ""), "aria-label": p, onClick: () => { position = p; drawPos(); } },
          p === position ? h("span", { class: "pn-label" }, sample()) : h("span", { class: "pn-dot" })))
    );
  };
  drawPos();

  const body = h("div", { class: "pn" },
    h("div", { class: "pn-left" }, h("label", { class: "label" }, "Position"), posEl),
    h("div", { class: "stack grow" },
      field("Style", seg([
        { value: "n", label: "1" }, { value: "page-n", label: "Page 1" }, { value: "n-of", label: "1 / N" }, { value: "page-n-of", label: "Page 1 of N" },
      ], format, (v) => { format = v; drawPos(); })),
      h("div", { class: "row gap-lg" },
        field("Size", seg([{ value: 8, label: "S" }, { value: 10, label: "M" }, { value: 13, label: "L" }], size, (v) => (size = v))),
        field("First number", start)),
      field("Pages", picker.el, "Tip: choose pages 2 onwards to skip a cover page."),
      err)
  );
  const m = openModal({ title: "Add page numbers", body, width: 660, onClose: () => picker.destroy(), actions: [
    { label: "Cancel", onClick: () => m.close() },
    { label: "Add numbers", primary: true, onClick: async () => {
      let pages;
      try { pages = picker.getPages(); } catch (e) { err.textContent = e.message; return; }
      const first = parseInt(start.value);
      if (!Number.isFinite(first) || first < 0) { err.textContent = "First number must be 0 or more"; return; }
      store.set("pageNumbers", { position, format, size });
      m.close();
      const b = busy("Adding page numbers…");
      try {
        const out = await addPageNumbers(await buildBytes(tab, { overlay: false }), { pages, position, format, start: first, size });
        tab.undoStack = [];
        tab.redoStack = [];
        await tab.reload(out);
        tab.markDirty();
        app.afterReload(tab);
        b.done();
        toast("Page numbers added. Save to keep them.");
      } catch (e) { b.done(); toast(friendly(e), { type: "error" }); }
    } },
  ] });
}

/* ======================= Password ======================= */

export function passwordDialog(app, tab) {
  const has = !!tab.protectPassword;
  const pw = h("input", { class: "input", type: "password", placeholder: "New password", autocomplete: "new-password" });
  const pw2 = h("input", { class: "input", type: "password", placeholder: "Type it again", autocomplete: "new-password" });
  const show = h("input", { type: "checkbox" });
  show.addEventListener("change", () => { pw.type = pw2.type = show.checked ? "text" : "password"; });
  const err = h("div", { class: "field-error" });
  const body = h("div", { class: "stack" },
    h("p", { class: "muted small" }, has
      ? "This PDF is protected. Anyone opening it needs the password."
      : "Anyone opening the PDF will need this password. It's encrypted with AES-256. If you forget it, the file can't be recovered."),
    h("div", { class: "stack-sm" }, pw, pw2, h("label", { class: "check" }, show, "Show password")),
    err);
  const apply = async (newPw) => {
    tab.protectPassword = newPw || null;
    tab.markDirty();
    app.renderTabs();
    m.close();
    if (await app.save(tab, false, { quiet: true })) toast(newPw ? (has ? "Password changed" : "Password added") : "Password removed");
  };
  const set = () => {
    if (pw.value.length < 1) { err.textContent = "Enter a password"; return; }
    if (pw.value !== pw2.value) { err.textContent = "The passwords don't match"; return; }
    apply(pw.value);
  };
  pw2.addEventListener("keydown", (e) => e.key === "Enter" && set());
  const m = openModal({ title: has ? "Password protection" : "Protect with password", body, width: 420, actions: [
    has ? { label: "Remove password", danger: true, onClick: () => apply(null) } : null,
    { label: "Cancel", onClick: () => m.close() },
    { label: has ? "Change password" : "Add password & save", primary: true, onClick: set },
  ].filter(Boolean) });
}

/* ======================= OCR ======================= */

export function ocrDialog(app, tab) {
  if (!tab.canEditFile) return toast("Unlock this PDF first.", { type: "error" });
  const chosen = new Set(store.get("ocrLangs", ["eng"]));
  const langEl = h("div", { class: "chips" });
  const drawLangs = () => langEl.replaceChildren(...OCR_LANGS.map((l) =>
    h("button", { class: "chip" + (chosen.has(l.id) ? " on" : ""), onClick: () => {
      chosen.has(l.id) ? chosen.delete(l.id) : chosen.add(l.id);
      if (!chosen.size) chosen.add(l.id);
      drawLangs();
    } }, chosen.has(l.id) ? h("span", { class: "chip-check", html: icon("check", 13) }) : null, l.label)));
  drawLangs();
  const picker = pagePicker(tab, { initial: "current" });
  const skip = h("input", { type: "checkbox", checked: true });
  const err = h("div", { class: "field-error" });
  const body = h("div", { class: "stack" },
    h("p", { class: "muted small" }, "Finds the text in scanned pages and makes it selectable, copyable and searchable. The pages look exactly the same. Everything runs on this computer."),
    field("Languages in the document", langEl, "Pick only the languages that appear. Fewer languages is faster and more accurate."),
    field("Pages", picker.el),
    h("label", { class: "check" }, skip, "Skip pages that already have selectable text"),
    err);
  const m = openModal({ title: "Make scanned text selectable", body, width: 540, onClose: () => picker.destroy(), actions: [
    { label: "Cancel", onClick: () => m.close() },
    { label: "Recognize text", primary: true, onClick: async () => {
      let pages;
      try { pages = picker.getPages(); } catch (e) { err.textContent = e.message; return; }
      const langs = OCR_LANGS.map((l) => l.id).filter((id) => chosen.has(id));
      store.set("ocrLangs", langs);
      m.close();
      const signal = { cancelled: false };
      const b = busy("Recognizing text…", { onCancel: () => (signal.cancelled = true) });
      try {
        const { bytes, stats } = await ocrPdf(await buildBytes(tab, { overlay: false }), {
          pages, langs, skipText: skip.checked, signal, onProgress: (f, msg) => b.update(f, msg),
        });
        b.done();
        if (!stats.recognized) return toast(stats.skipped ? "Those pages already have selectable text." : "No pages were processed.");
        tab.undoStack = [];
        tab.redoStack = [];
        await tab.reload(bytes);
        tab.markDirty();
        app.afterReload(tab);
        toast(stats.words
          ? `Text recognized on ${stats.recognized} page${stats.recognized > 1 ? "s" : ""}. Save to keep it.`
          : "No readable text was found on those pages.", { duration: 5000 });
      } catch (e) {
        b.done();
        if (e instanceof OcrCancelled) toast("Stopped. Nothing was changed.");
        else toast(friendly(e), { type: "error" });
      }
    } },
  ] });
}

export { store };
