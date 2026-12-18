/* Answers Soleth when it asks what you're reading (see electron/shii-bridge.cjs).
   Read-only: the open file's name, the page(s) you're looking at, their full text, a picture of them,
   and the text you've selected in the document.
   "The pages you're looking at" follows the layout: one page, or the two-page spread (odd or even start). */
import * as pdfjs from "pdfjs-dist";
import { SpreadMode } from "pdfjs-dist/web/pdf_viewer.mjs";
import { shiiTool, tierOf, undoNote, runTool } from "./agent.js";

const MAX_TEXT_CHARS = 12000; // for everything sent at once (split between the pages of a spread)
const MAX_IMAGE_W = 2000, MAX_IMAGE_H = 1400;

// The pages shown together with page p, in the current layout.
//   one page:            [p]
//   two pages, odd start: [1,2] [3,4] [5,6] …
//   two pages, even start: [1] [2,3] [4,5] …
export function spreadOf(tab, p) {
  const n = tab.pdfDoc.numPages;
  const mode = tab.viewer.spreadMode;
  let left;
  if (mode === SpreadMode.ODD) left = p % 2 ? p : p - 1;
  else if (mode === SpreadMode.EVEN) { if (p === 1) return [1]; left = p % 2 ? p - 1 : p; }
  else return [p];
  return [left, left + 1].filter((x) => x >= 1 && x <= n);
}

async function pageText(tab, pageIndex, max) {
  const page = await tab.pdfDoc.getPage(pageIndex + 1);
  const tc = await page.getTextContent();
  let s = "";
  for (const it of tc.items) {
    if (!("str" in it)) continue;
    s += it.str;
    if (it.hasEOL) s += "\n";
  }
  s = s.replace(/[ \t]+\n/g, "\n").trim();
  return s.length > max ? s.slice(0, max) + "\n[…]" : s;
}

// The page(s), drawn from the PDF itself (not a screenshot), so zoom and scrolling don't matter.
// A spread becomes one picture with the pages side by side, the way they sit on screen.
async function spreadImage(tab, pages) {
  const loaded = await Promise.all(pages.map((n) => tab.pdfDoc.getPage(n)));
  const base = loaded.map((pg) => pg.getViewport({ scale: 1 }));
  const gap = pages.length > 1 ? 16 : 0;
  const tallest = Math.max(...base.map((v) => v.height));
  const totalW = base.reduce((a, v) => a + v.width * (tallest / v.height), 0);
  const k = Math.min(2.5, MAX_IMAGE_H / tallest, (MAX_IMAGE_W - gap) / totalW); // every page drawn to the same height
  const c = document.createElement("canvas");
  c.width = Math.round(totalW * k + gap);
  c.height = Math.round(tallest * k);
  const ctx = c.getContext("2d");
  ctx.fillStyle = pages.length > 1 ? "#d4d4d8" : "#fff"; // a thin grey gutter between the two pages
  ctx.fillRect(0, 0, c.width, c.height);
  let x = 0;
  for (let i = 0; i < loaded.length; i++) {
    const scale = k * (tallest / base[i].height);
    const vp = loaded[i].getViewport({ scale });
    const pc = document.createElement("canvas");
    pc.width = Math.round(vp.width);
    pc.height = Math.round(vp.height);
    const pctx = pc.getContext("2d");
    pctx.fillStyle = "#fff";
    pctx.fillRect(0, 0, pc.width, pc.height);
    await loaded[i].render({ canvasContext: pctx, canvas: pc, viewport: vp, annotationMode: pdfjs.AnnotationMode.ENABLE_STORAGE }).promise;
    ctx.drawImage(pc, Math.round(x), 0);
    x += pc.width + gap;
    pc.width = pc.height = 0;
  }
  const url = c.toDataURL("image/jpeg", 0.85);
  c.width = c.height = 0;
  return url;
}

// Text selected in the document (not in a text box or a panel).
function selectedText() {
  const sel = getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return "";
  // either end of the selection may be on the page (a drag can start in the margin and end on a word)
  const inText = (n) => (n?.nodeType === 1 ? n : n?.parentElement)?.closest?.(".textLayer, .page");
  if (!inText(sel.anchorNode) && !inText(sel.focusNode)) return "";
  return sel.toString().replace(/\s+/g, " ").trim().slice(0, 6000);
}

export function startShiiBridge(app) {
  const api = window.api?.shii;
  if (!api) return;
  const info = (t) => {
    const page = t.viewer.currentPageNumber;
    return { open: true, name: t.name, path: t.path || "", page, pages: t.pdfDoc.numPages, shown: spreadOf(t, page) };
  };
  async function answer(what, args) {
    // Soleth using the reader: what's open, how each wanted action reads (and whether it asks first), running one
    if (what === "status") {
      const a = app.active?.pdfDoc ? app.active : null;
      return {
        docs: app.tabs.filter((x) => x.pdfDoc).map((x) => ({ name: x.name, pages: x.numPages, active: x === a, unsaved: !!x.dirty })),
        active: a ? { ...info(a), unsaved: !!a.dirty } : null,
        signature: !!(JSON.parse(localStorage.getItem("folio:signatures") || "[]")[0]),
      };
    }
    if (what === "plan") {
      const out = [];
      for (const { name, args: a = {} } of args.actions || []) {
        const tool = shiiTool(name);
        if (!tool) { out.push({ name, ok: false, error: `There is no reader action called “${name}”.` }); continue; }
        const missing = (tool.required || []).filter((k) => a[k] == null || a[k] === "");
        if (missing.length) { out.push({ name, ok: false, error: `“${name}” needs ${missing.join(", ")}.` }); continue; }
        // nothing to approve if it can't work (text that isn't in the PDF, no saved signature…)
        if (tool.check) {
          if (!app.active && app.tabs.length) { app.activate(app.tabs.at(-1)); app.reportDocs(); }
          try { await tool.check(app, a); } catch (e) { out.push({ name, ok: false, error: e?.message || String(e) }); continue; }
        }
        let label = name;
        try { label = tool.label(a, app); } catch {}
        out.push({ name, ok: true, tier: tierOf(tool), label, note: undoNote(tool) });
      }
      return out;
    }
    if (what === "tool") {
      const tool = shiiTool(args.name);
      if (!tool) return { ok: false, result: `There is no reader action called “${args.name}”.` };
      // on Soleth's home no PDF is in front: act on the one you had last
      if (!app.active && app.tabs.length && !["open_pdf", "switch_pdf"].includes(tool.name)) { app.activate(app.tabs.at(-1)); app.reportDocs(); }
      const r = await runTool(app, tool, args.args || {}, { progress: () => {} });
      const a = app.active?.pdfDoc ? app.active : null;
      return { ...r, now: a ? { name: a.name, page: a.viewer.currentPageNumber, pages: a.numPages } : null };
    }
    const t = app.active;
    if (!t?.pdfDoc || !t.viewer) return { open: false };
    if (what === "info") return { ...info(t), selection: selectedText() };
    if (what === "page") {
      const p = Math.min(Math.max(1, Math.round(+args.page || t.viewer.currentPageNumber)), t.pdfDoc.numPages);
      const shown = spreadOf(t, p);
      const each = Math.floor(MAX_TEXT_CHARS / shown.length);
      const [texts, image] = await Promise.all([
        Promise.all(shown.map((n) => pageText(t, n - 1, each))),
        args.image ? spreadImage(t, shown).catch(() => null) : null,
      ]);
      // one page: its text; a spread: each page's text under its own heading
      const text = shown.length === 1 ? texts[0] : shown.map((n, i) => `[Page ${n}]\n${texts[i] || "(no text on this page)"}`).join("\n\n");
      return { ...info(t), page: p, shown, text, texts, image, selection: selectedText() };
    }
    return { error: "unknown request" };
  }
  api.onRequest(async ({ id, what, args }) => {
    let result;
    try { result = await answer(what, args || {}); } catch (e) { result = { error: String(e?.message || e) }; }
    api.respond(id, result);
  });
  // Tell Soleth the page(s) you're on as you scroll, switch tabs or change the layout, so its note always matches.
  let pageTimer = null, lastPage = "";
  const sendPage = () => {
    clearTimeout(pageTimer);
    pageTimer = setTimeout(() => {
      const t = app.active;
      const ev = t?.pdfDoc && t.viewer ? { type: "page", ...info(t) } : { type: "page", open: false };
      const key = JSON.stringify(ev);
      if (key === lastPage) return;
      lastPage = key;
      api.event(ev);
    }, 150);
  };
  const onPage = app.onPageChange.bind(app);
  app.onPageChange = (n) => { onPage(n); sendPage(); };
  const activate = app.activate.bind(app);
  app.activate = (...a) => { const r = activate(...a); sendPage(); return r; };
  const home = app.showHome.bind(app);
  app.showHome = (...a) => { const r = home(...a); sendPage(); return r; };
  const setLayout = app.setLayout.bind(app);
  app.setLayout = (...a) => { const r = setLayout(...a); sendPage(); return r; };
  // Tell Soleth when you select text in the document (it shows it in the chat).
  let last = "", timer = null;
  document.addEventListener("selectionchange", () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const text = selectedText();
      if (text === last) return;
      last = text;
      const t = app.active;
      api.event({ type: "selection", text, name: t?.name || "", page: t?.viewer?.currentPageNumber || 0 });
    }, 300);
  });
}
