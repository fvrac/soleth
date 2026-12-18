// Folio's actions, exposed to the local AI as "tools".
// Each tool: description + JSON parameters (for the model), whether it needs the user's approval,
// a human-readable label for the action card, and the code that runs it.
import { parseRange, baseName, stripExt, fmtBytes, yieldUI } from "./ui.js";
import { buildBytes, reorganize, extractPages, mergeFiles, addPageNumbers, openForRender, renderPage, extractText, encryptBytes } from "./pdfout.js";
import { compressPdf } from "./compress.js";
import { ocrPdf } from "./ocr.js";
import { printDialog } from "./print.js";

const HL = { yellow: "#ffd84d", green: "#8ee08a", blue: "#86c8ff", pink: "#ff9ccf", orange: "#ffb066" };
const PAGES_DESC = "Pages: 'all', 'current', or a list/range like '3', '2-4', '1,5,9-12'. Page numbers start at 1.";

class ToolError extends Error {}

function needTab(app) {
  const t = app.active;
  if (!t?.pdfDoc) throw new ToolError("No document is open.");
  return t;
}
function needEditable(app) {
  const t = needTab(app);
  if (!t.canEditFile) throw new ToolError("This PDF is locked with a password that couldn't be removed, so it can't be changed.");
  return t;
}
function pagesOf(tab, spec) {
  const s = String(spec ?? "all").trim().toLowerCase();
  if (!s || s === "all") return Array.from({ length: tab.numPages }, (_, i) => i);
  if (s === "current") return [tab.viewer.currentPageNumber - 1];
  try { return parseRange(s, tab.numPages); } catch (e) { throw new ToolError(e.message + ` (the document has ${tab.numPages} pages)`); }
}
const fmtPages = (idx) => {
  const s = [...idx].sort((a, b) => a - b).map((i) => i + 1);
  const parts = [];
  for (let i = 0; i < s.length; i++) {
    let j = i;
    while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
    parts.push(j > i ? `${s[i]}–${s[j]}` : `${s[i]}`);
    i = j;
  }
  return (s.length === 1 ? "page " : "pages ") + parts.join(", ");
};

/** Rotate / delete / reorder pages, keeping annotations attached to their pages. */
async function applyOrder(app, tab, order) {
  const out = await reorganize(await buildBytes(tab, { overlay: false }), order);
  const map = new Map(order.map((o, i) => [o.src, i]));
  tab.undoStack = [];
  tab.redoStack = [];
  tab.items = tab.items.filter((it) => map.has(it.page)).map((it) => ({ ...it, page: map.get(it.page) }));
  await tab.reload(out);
  tab.markDirty();
  app.afterReload(tab);
}

/** Text matches → highlight rectangles in PDF coordinates. */
async function findMatches(tab, pageIdx, test) {
  // 1) Page is on screen: use the exact positions of the text layer (same as manual highlighting).
  const pv = tab.viewer.getPageView(pageIdx);
  const spans = pv?.div ? [...pv.div.querySelectorAll(".textLayer span")].filter((s) => s.firstChild?.nodeType === 3) : [];
  if (spans.length) {
    tab.overlay.attach(pageIdx);
    const rects = [];
    for (const span of spans) {
      const node = span.firstChild;
      for (const [start, end] of test(node.textContent)) {
        const r = document.createRange();
        r.setStart(node, start);
        r.setEnd(node, end);
        for (const cr of r.getClientRects()) {
          if (cr.width < 0.5) continue;
          const p1 = tab.overlay.clientToPdf(pageIdx, cr.left, cr.top);
          const p2 = tab.overlay.clientToPdf(pageIdx, cr.right, cr.bottom);
          rects.push([Math.min(p1[0], p2[0]), Math.min(p1[1], p2[1]), Math.max(p1[0], p2[0]), Math.max(p1[1], p2[1])]);
        }
      }
    }
    if (rects.length) return rects;
  }
  // 2) Page not rendered yet: use PDF.js text positions, measuring real letter widths.
  const page = await tab.pdfDoc.getPage(pageIdx + 1);
  const tc = await page.getTextContent();
  const ctx = (findMatches.ctx ||= document.createElement("canvas").getContext("2d"));
  const rects = [];
  for (const it of tc.items) {
    if (!it.str) continue;
    const family = tc.styles?.[it.fontName]?.fontFamily || "sans-serif";
    ctx.font = `100px ${family}`;
    const full = ctx.measureText(it.str).width || 1;
    for (const [start, end] of test(it.str)) {
      const [, b, c, d, e, f] = it.transform;
      if (Math.abs(b) > 0.01) continue; // only horizontal text
      const fh = Math.hypot(c, d) || it.height || 10;
      const x0 = e + (it.width * ctx.measureText(it.str.slice(0, start)).width) / full;
      const x1 = e + (it.width * ctx.measureText(it.str.slice(0, end)).width) / full;
      rects.push([x0, f - fh * 0.22, x1, f + fh * 0.82]);
    }
  }
  return rects;
}
function matcher(text, isRegex) {
  if (isRegex) {
    let re;
    try { re = new RegExp(text, "gi"); } catch { throw new ToolError("That search pattern isn't valid."); }
    return (s) => { const out = []; for (const m of s.matchAll(re)) if (m[0]) out.push([m.index, m.index + m[0].length]); return out; };
  }
  const needle = String(text).toLowerCase();
  if (!needle) throw new ToolError("Nothing to search for.");
  return (s) => { const out = []; const hay = s.toLowerCase(); let i = 0; while ((i = hay.indexOf(needle, i)) >= 0) { out.push([i, i + needle.length]); i += needle.length; } return out; };
}
const newId = () => "a" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const store = {
  get(k, d) { try { const v = localStorage.getItem("folio:" + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
};

/* ---------- Finding a passage on a page (Soleth's "show me", marks and signatures) ----------
   A phrase can run across several text pieces and lines, so the page's text is read as one stream with the spaces
   left out (PDFs space words in odd ways), and the match is mapped back onto the pieces it touches. */
const FOLD = { "’": "'", "‘": "'", "“": '"', "”": '"', "„": '"', "–": "-", "—": "-", "‐": "-", "ﬁ": "fi", "ﬂ": "fl", "ﬀ": "ff", "­": "" };
async function pageSegments(tab, pageIdx) {
  const pv = tab.viewer.getPageView(pageIdx);
  const spans = pv?.div ? [...pv.div.querySelectorAll(".textLayer span")].filter((s) => s.firstChild?.nodeType === 3) : [];
  if (spans.length) {
    tab.overlay.attach(pageIdx);
    return spans.map((span) => {
      const node = span.firstChild;
      return {
        str: node.textContent,
        rects: (start, end) => {
          const r = document.createRange();
          r.setStart(node, start); r.setEnd(node, end);
          const out = [];
          for (const cr of r.getClientRects()) {
            if (cr.width < 0.5) continue;
            const p1 = tab.overlay.clientToPdf(pageIdx, cr.left, cr.top), p2 = tab.overlay.clientToPdf(pageIdx, cr.right, cr.bottom);
            out.push([Math.min(p1[0], p2[0]), Math.min(p1[1], p2[1]), Math.max(p1[0], p2[0]), Math.max(p1[1], p2[1])]);
          }
          return out;
        },
      };
    });
  }
  const page = await tab.pdfDoc.getPage(pageIdx + 1);
  const tc = await page.getTextContent();
  const ctx = (findMatches.ctx ||= document.createElement("canvas").getContext("2d"));
  return tc.items.filter((it) => it.str).map((it) => ({
    str: it.str,
    rects: (start, end) => {
      const [, b, c, d, e, f] = it.transform;
      if (Math.abs(b) > 0.01) return [];
      ctx.font = `100px ${tc.styles?.[it.fontName]?.fontFamily || "sans-serif"}`;
      const full = ctx.measureText(it.str).width || 1;
      const fh = Math.hypot(c, d) || it.height || 10;
      const x0 = e + (it.width * ctx.measureText(it.str.slice(0, start)).width) / full;
      const x1 = e + (it.width * ctx.measureText(it.str.slice(0, end)).width) / full;
      return [[x0, f - fh * 0.22, x1, f + fh * 0.82]];
    },
  }));
}
const fold = (s) => [...String(s)].map((ch) => (/\s/.test(ch) ? "" : (FOLD[ch] ?? ch))).join("").toLowerCase();
/** Every place a phrase appears on a page: [{ rects }] in reading order (top to bottom, left to right). */
async function findText(tab, pageIdx, text, { regex = false } = {}) {
  const segs = await pageSegments(tab, pageIdx);
  const found = [];
  if (regex) {
    const test = matcher(text, true);
    segs.forEach((s) => { for (const [a, b] of test(s.str)) { const rects = s.rects(a, b); if (rects.length) found.push({ rects }); } });
    return found;
  }
  const needle = fold(text);
  if (!needle) throw new ToolError("Nothing to look for.");
  // the page as one stream without spaces; each letter remembers where it came from
  const build = (dropLineDash) => {
    let hay = ""; const at = [];
    segs.forEach((s, i) => {
      const str = s.str;
      const end = dropLineDash ? str.replace(/[-‐­]\s*$/, "") : str;
      for (let j = 0; j < end.length; j++) {
        const ch = end[j];
        if (/\s/.test(ch)) continue;
        const f = (FOLD[ch] ?? ch).toLowerCase();
        for (const c of f) { hay += c; at.push([i, j]); }
      }
    });
    return { hay, at };
  };
  for (const dropLineDash of [false, true]) {
    const { hay, at } = build(dropLineDash);
    let k = 0;
    while ((k = hay.indexOf(needle, k)) >= 0) {
      const bySeg = new Map();
      for (let q = k; q < k + needle.length; q++) {
        const [i, j] = at[q];
        const r = bySeg.get(i);
        if (r) r[1] = j + 1; else bySeg.set(i, [j, j + 1]);
      }
      const rects = [];
      for (const [i, [a, b]] of bySeg) rects.push(...segs[i].rects(a, b));
      if (rects.length) found.push({ rects });
      k += needle.length;
    }
    if (found.length) break;
  }
  found.sort((m1, m2) => (Math.max(...m2.rects.map((r) => r[3])) - Math.max(...m1.rects.map((r) => r[3]))) || (m1.rects[0][0] - m2.rects[0][0]));
  return found;
}
/** One match of a phrase: on the given page, or the first page from the current one on that has it. */
async function locate(tab, a) {
  const occ = Math.max(1, Math.round(+a.occurrence) || 1);
  const pick = (list, p) => {
    if (!list.length) return null;
    if (occ > list.length) throw new ToolError(`“${a.text}” appears only ${list.length} time(s) on page ${p + 1}.`);
    return { page: p, rects: list[occ - 1].rects, count: list.length };
  };
  if (a.page) {
    const p = Math.round(+a.page) - 1;
    if (!(p >= 0 && p < tab.numPages)) throw new ToolError(`There is no page ${a.page}; the document has ${tab.numPages} pages.`);
    const m = pick(await findText(tab, p, a.text), p);
    if (m) return m;
    throw new ToolError(`Couldn't find “${a.text}” on page ${p + 1}. Use a shorter piece copied exactly from the page.`);
  }
  const cur = tab.viewer.currentPageNumber - 1;
  const order = [...Array(tab.numPages).keys()].map((i) => (cur + i) % tab.numPages);
  for (let n = 0; n < order.length; n++) {
    const m = pick(await findText(tab, order[n], a.text), order[n]);
    if (m) return m;
    if (n % 20 === 19) await yieldUI();
  }
  throw new ToolError(`Couldn't find “${a.text}” in the document. Use a shorter piece copied exactly from the page.`);
}
const boxOf = (rects) => [Math.min(...rects.map((r) => r[0])), Math.min(...rects.map((r) => r[1])), Math.max(...rects.map((r) => r[2])), Math.max(...rects.map((r) => r[3]))];
// rectangles on the same line joined into one box per line, top line first
function linesOf(rects) {
  const lines = [];
  for (const r of [...rects].sort((p, q) => q[3] - p[3] || p[0] - q[0])) {
    const mid = (r[1] + r[3]) / 2;
    const l = lines.find((b) => mid > b[1] && mid < b[3]);
    if (l) { l[0] = Math.min(l[0], r[0]); l[1] = Math.min(l[1], r[1]); l[2] = Math.max(l[2], r[2]); l[3] = Math.max(l[3], r[3]); }
    else lines.push([...r]);
  }
  return lines;
}
/** Scrolls so the passage is in view and makes it glow for a moment (nothing is added to the PDF). */
function showSpot(tab, page, rects, { glow = true } = {}) {
  const [x0, , , y1] = rects.length ? boxOf(rects) : [0, 0, 0, 0];
  const pv = tab.viewer.getPageView(page);
  const vp = pv?.viewport?.clone({ scale: 1 });
  const [, top] = vp ? vp.convertToViewportPoint(x0, y1) : [0, 0];
  // the passage about a third of the way down the window, not glued to its top edge
  const room = tab.container.clientHeight / (tab.viewer.currentScale || 1);
  const [, yTop] = vp ? vp.convertToPdfPoint(0, Math.max(0, top - room * 0.3)) : [0, y1];
  tab.viewer.scrollPageIntoView({ pageNumber: page + 1, destArray: [null, { name: "XYZ" }, null, yTop, null], allowNegativeOffset: false });
  if (glow && rects.length) tab.overlay.flash(page, rects);
}
const INK = { red: "#d7362a", blue: "#2459d6", green: "#1d8a4c", black: "#1c1c1f", purple: "#8a3ffc", orange: "#e8760c" };
/** Where the text of the passage's lines starts and ends (so margin marks don't land on other words). */
async function lineExtent(tab, page, rects) {
  const lines = linesOf(rects);
  let minX = Infinity, maxX = -Infinity;
  for (const s of await pageSegments(tab, page)) {
    if (!s.str.trim()) continue;
    for (const r of s.rects(0, s.str.length)) {
      const mid = (r[1] + r[3]) / 2;
      if (lines.some((l) => mid > l[1] && mid < l[3])) { minX = Math.min(minX, r[0]); maxX = Math.max(maxX, r[2]); }
    }
  }
  const [x0, , x1] = boxOf(rects);
  return { minX: Math.min(minX, x0), maxX: Math.max(maxX, x1) };
}
/** A mark drawn around/next to a passage, as pen strokes (the user can select, move or delete them later). */
function shapeStrokes(shape, rects, pageView, ext) {
  const [x0, y0, x1, y1] = boxOf(rects);
  ext ||= { minX: x0, maxX: x1 };
  const lh = Math.max(6, Math.min(30, ...linesOf(rects).map((l) => l[3] - l[1])));
  const [px0, , px1] = pageView; // page edges
  const r2 = (n) => Math.round(n * 100) / 100;
  const pts = (list) => list.map(([x, y]) => [r2(x), r2(y)]);
  switch (shape) {
    case "circle": {
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = (x1 - x0) / 2 + lh * 0.45, ry = (y1 - y0) / 2 + lh * 0.45;
      const out = [];
      for (let i = 0; i <= 52; i++) { // a bit more than once round, like a pen circle
        const t = -2.5 + (i / 52) * Math.PI * 2.12, k = 1 + 0.035 * Math.sin(i / 5) + (i / 52) * 0.05;
        out.push([cx + Math.cos(t) * rx * k, cy + Math.sin(t) * ry * k]);
      }
      return [pts(out)];
    }
    case "box": {
      const p = lh * 0.3;
      return [pts([[x0 - p, y1 + p], [x1 + p, y1 + p], [x1 + p, y0 - p], [x0 - p, y0 - p], [x0 - p, y1 + p + 0.6]])];
    }
    case "wavy": return linesOf(rects).map(([a, b, c]) => {
      const out = [], amp = lh * 0.09, wave = lh * 0.42, y = b - lh * 0.06;
      for (let x = a; x <= c; x += wave / 4) out.push([x, y + Math.sin(((x - a) / wave) * Math.PI * 2) * amp]);
      return pts(out);
    });
    case "bracket": {
      const x = Math.max(px0 + 4, ext.minX - lh * 0.8), w = lh * 0.35;
      return [pts([[x + w, y1 + 1], [x, y1 + 1], [x, y0 - 1], [x + w, y0 - 1]])];
    }
    case "tick": case "cross": {
      const last = linesOf(rects).at(-1);
      const s = lh * 0.9, gap = lh * 0.6;
      const right = ext.maxX + gap + s < px1 - 4; // after the end of the line, or else in the left margin
      const bx = right ? ext.maxX + gap : Math.max(px0 + 4, ext.minX - gap - s), by = last[1];
      if (shape === "tick") return [pts([[bx, by + s * 0.5], [bx + s * 0.35, by + s * 0.1], [bx + s, by + s * 1.05]])];
      return [pts([[bx, by + s], [bx + s, by]]), pts([[bx, by], [bx + s, by + s]])];
    }
    case "arrow": {
      const first = linesOf(rects)[0];
      const cy = (first[1] + first[3]) / 2, len = lh * 3, head = lh * 0.55;
      const fromLeft = ext.minX - len - 6 > px0 + 2; // from the margin, pointing at the line
      const tipX = fromLeft ? ext.minX - 4 : ext.maxX + 4, dir = fromLeft ? -1 : 1;
      const sx = tipX + dir * len, sy = cy + lh * 0.9;
      const ang = Math.atan2(sy - cy, sx - tipX);
      const h1 = [tipX + Math.cos(ang + 0.45) * head, cy + Math.sin(ang + 0.45) * head], h2 = [tipX + Math.cos(ang - 0.45) * head, cy + Math.sin(ang - 0.45) * head];
      return [pts([[sx, sy], [tipX, cy], h1, [tipX, cy], h2])];
    }
  }
  return [];
}

/* ------------------------------------------------------------------ */

export const TOOLS = [
  /* ---------- Looking around (no approval) ---------- */
  {
    name: "get_document_info",
    description: "Get facts about the open PDF: name, number of pages, current page, unsaved changes, password protection.",
    parameters: {},
    label: () => "Read document info",
    run: async (app) => {
      const t = needTab(app);
      return JSON.stringify({ name: t.name, pages: t.numPages, current_page: t.viewer.currentPageNumber, unsaved_changes: !!t.dirty, password_protected: !!t.protectPassword, size: fmtBytes(t.baseBytes.length) });
    },
  },
  {
    name: "go_to_page",
    description: "Scroll the viewer to a page.",
    parameters: { page: { type: "integer", description: "Page number, starting at 1" } },
    required: ["page"],
    label: (a) => `Go to page ${a.page}`,
    run: async (app, a) => {
      const t = needTab(app);
      const p = Math.round(+a.page);
      if (!(p >= 1 && p <= t.numPages)) throw new ToolError(`There is no page ${a.page}; the document has ${t.numPages} pages.`);
      t.viewer.currentPageNumber = p;
      return `Showing page ${p}.`;
    },
  },
  {
    name: "zoom",
    description: "Change the zoom. Use 'fit-width', 'fit-page', or a percentage like '150'.",
    parameters: { level: { type: "string" } },
    required: ["level"],
    label: (a) => `Zoom: ${a.level}`,
    run: async (app, a) => {
      const t = needTab(app);
      const v = String(a.level).toLowerCase().replace("%", "").trim();
      if (v.includes("width")) t.viewer.currentScaleValue = "page-width";
      else if (v.includes("page") || v.includes("fit")) t.viewer.currentScaleValue = "page-fit";
      else if (+v > 0) t.viewer.currentScaleValue = String(Math.min(800, Math.max(10, +v)) / 100);
      else throw new ToolError("Unknown zoom level.");
      return `Zoom set to ${Math.round(t.viewer.currentScale * 100)}%.`;
    },
  },
  {
    name: "search",
    description: "Find text in the document. Shows the matches and returns which pages contain it.",
    parameters: { text: { type: "string" } },
    required: ["text"],
    label: (a) => `Search for “${a.text}”`,
    run: async (app, a) => {
      const t = needTab(app);
      const test = matcher(a.text, false);
      const pages = [];
      let total = 0;
      for (let i = 0; i < Math.min(t.numPages, 1500); i++) {
        const tc = await (await t.pdfDoc.getPage(i + 1)).getTextContent();
        const n = test(tc.items.map((x) => x.str || "").join(" ")).length;
        if (n) { pages.push(i + 1); total += n; }
        if (i % 25 === 24) await yieldUI();
      }
      app.findInput.value = a.text;
      app.findBar.hidden = false;
      app.runFind("");
      return total ? `Found ${total} match${total > 1 ? "es" : ""} on page${pages.length > 1 ? "s" : ""} ${pages.slice(0, 40).join(", ")}${pages.length > 40 ? "…" : ""}.` : "No matches found.";
    },
  },
  {
    name: "show_text",
    description: "Show the user where something is: scrolls to a passage and makes it glow for a moment (nothing is added to the PDF). Use a short, exact piece of the text.",
    parameters: {
      text: { type: "string", description: "A short exact piece of the passage, copied from the page" },
      page: { type: "integer", description: "Page number, if you know it (otherwise the document is searched from the current page on)" },
      occurrence: { type: "integer", description: "Which match on that page (1 = first)" },
    },
    required: ["text"],
    label: (a) => `Show “${short(a.text)}”${a.page ? ` on page ${a.page}` : ""}`,
    run: async (app, a) => {
      const t = needTab(app);
      const m = await locate(t, a);
      showSpot(t, m.page, m.rects);
      return `Showing it on page ${m.page + 1}.`;
    },
  },
  {
    name: "get_page_text",
    description: "Read the text of some pages (to find something before showing, marking or answering).",
    parameters: { pages: { type: "string", description: PAGES_DESC } },
    required: ["pages"],
    label: (a, app) => `Read ${fmtPagesSafe(app, a.pages)}`,
    run: async (app, a) => {
      const t = needTab(app);
      const idx = pagesOf(t, a.pages).slice(0, 30);
      let out = "", budget = 9000;
      for (const i of idx) {
        const tc = await (await t.pdfDoc.getPage(i + 1)).getTextContent();
        let s = "";
        for (const it of tc.items) { if ("str" in it) { s += it.str; if (it.hasEOL) s += "\n"; } }
        s = s.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim() || "(no text on this page)";
        const take = s.slice(0, Math.max(300, Math.floor(budget / Math.max(1, idx.length))));
        out += `[Page ${i + 1}]\n${take}${take.length < s.length ? " […]" : ""}\n\n`;
      }
      return out.trim();
    },
  },
  {
    name: "sidebar",
    description: "Show the page thumbnails or the bookmarks (table of contents) at the side, or hide the side panel.",
    parameters: { show: { type: "string", enum: ["pages", "bookmarks", "hide"] } },
    required: ["show"],
    label: (a) => (a.show === "hide" ? "Hide the side panel" : a.show === "bookmarks" ? "Show the bookmarks" : "Show the page thumbnails"),
    run: async (app, a) => {
      needTab(app);
      if (a.show === "hide") { if (app.settings.sidebar) app.toggleSidebar(); return "Side panel hidden."; }
      app.sidebar.mode = a.show === "bookmarks" ? "outline" : "pages";
      app.sidebar.renderSeg();
      if (!app.settings.sidebar) app.toggleSidebar(); else app.sidebar.render();
      if (a.show === "bookmarks") {
        const ol = await app.active.getOutline?.().catch(() => null);
        if (!ol?.length) return "The side panel shows the bookmarks, but this PDF has none.";
        const list = [];
        const walk = (items, depth) => { for (const it of items) { if (list.length < 60) list.push("  ".repeat(depth) + it.title); if (it.items?.length && depth < 2) walk(it.items, depth + 1); } };
        walk(ol, 0);
        return "Bookmarks shown. They are:\n" + list.join("\n");
      }
      return "Page thumbnails shown.";
    },
  },
  {
    name: "switch_pdf",
    description: "Bring another PDF that is already open (in its own tab) to the front.",
    parameters: { name: { type: "string", description: "Its name, or part of it" } },
    required: ["name"],
    label: (a) => `Switch to “${short(a.name)}”`,
    run: async (app, a) => {
      const t = bestByName(app.tabs, a.name, (x) => x.name);
      if (!t) throw new ToolError(`No open PDF is called “${a.name}”. Open: ${app.tabs.map((x) => x.name).join(", ") || "none"}.`);
      app.activate(t);
      app.reportDocs();
      return `“${t.name}” is in front.`;
    },
  },
  {
    name: "open_pdf",
    description: "Open a PDF from the reading shelf (the PDFs the user opened recently) by its name.",
    parameters: { name: { type: "string", description: "Its name, or part of it" } },
    required: ["name"],
    label: (a) => `Open “${short(a.name)}”`,
    run: async (app, a) => {
      const open = bestByName(app.tabs, a.name, (x) => x.name);
      if (open) { app.activate(open); app.reportDocs(); return `“${open.name}” was already open; it's in front now.`; }
      const recent = store.get("recent", []);
      const r = bestByName(recent, a.name, (x) => x.name);
      if (!r) throw new ToolError(`“${a.name}” isn't on the shelf. On the shelf: ${recent.map((x) => x.name).join(", ") || "nothing yet"}.`);
      await app.openPath(r.path);
      return app.active?.path === r.path ? `Opened “${r.name}” (${app.active.numPages} pages).` : `Couldn't open “${r.name}”; it may have been moved or deleted.`;
    },
  },
  {
    name: "list_form_fields",
    description: "List the fillable form fields of the PDF (name, type, page, current value, choices).",
    parameters: {},
    label: () => "Look at the form fields",
    run: async (app) => {
      const t = needTab(app);
      const fields = await formFields(t);
      if (!fields.length) return "This PDF has no fillable form fields. To write on it, use add_text next to the labels instead.";
      return JSON.stringify(fields.slice(0, 80).map((f) => ({ name: f.name, type: f.type, page: f.page, value: f.value, ...(f.choices ? { choices: f.choices } : {}) })));
    },
  },
  {
    name: "set_layout",
    description: "Change how pages are shown.",
    parameters: { layout: { type: "string", enum: ["continuous", "single-page", "two-pages", "two-pages-book"] } },
    required: ["layout"],
    label: (a) => `Layout: ${a.layout}`,
    run: async (app, a) => {
      const map = { continuous: "continuous", "single-page": "single", "two-pages": "two", "two-pages-book": "two-even" };
      if (!map[a.layout]) throw new ToolError("Unknown layout.");
      app.setLayout(map[a.layout]);
      return `Layout is now ${a.layout}.`;
    },
  },
  {
    name: "set_theme",
    description: "Switch the app between light and dark mode.",
    parameters: { theme: { type: "string", enum: ["light", "dark"] } },
    required: ["theme"],
    label: (a) => `${a.theme === "dark" ? "Dark" : "Light"} mode`,
    run: async (app, a) => {
      if (app.settings.theme !== a.theme) app.toggleTheme();
      return `Now in ${a.theme} mode.`;
    },
  },
  {
    name: "undo",
    description: "Undo the last highlight, note or drawing change.",
    parameters: {},
    label: () => "Undo last annotation change",
    run: async (app) => {
      const t = needTab(app);
      return t.undo() ? "Undone." : "There is nothing to undo.";
    },
  },
  {
    name: "open_file",
    description: "Let the user pick a PDF to open (shows the file picker).",
    parameters: {},
    label: () => "Open a file",
    run: async (app) => {
      const files = await window.api.openDialog();
      if (!files.length) return "The user cancelled.";
      for (const f of files) await app.openPath(f);
      return `Opened ${files.map(baseName).join(", ")}.`;
    },
  },
  {
    name: "print",
    description: "Open the print dialog for the open PDF.",
    parameters: {},
    label: () => "Open print dialog",
    run: async (app) => { printDialog(app, needTab(app)); return "The print dialog is open for the user."; },
  },

  /* ---------- Changing the document (approval) ---------- */
  {
    name: "save",
    description: "Save the open PDF (overwrites the file).",
    parameters: {},
    approve: true,
    label: (_a, app) => `Save “${app.active?.name || "document"}”`,
    run: async (app) => (await app.save(needTab(app), false, { quiet: true })) ? "Saved." : "Not saved (cancelled).",
  },
  {
    name: "save_as",
    description: "Save the open PDF under a new name or location (the user picks it).",
    parameters: {},
    label: () => "Save as…",
    run: async (app) => (await app.save(needTab(app), true, { quiet: true })) ? `Saved as ${app.active.name}.` : "The user cancelled.",
  },
  {
    name: "rotate_pages",
    description: "Rotate pages clockwise. Use 180 to fix upside-down pages.",
    parameters: { pages: { type: "string", description: PAGES_DESC }, degrees: { type: "integer", enum: [90, 180, 270] } },
    required: ["pages", "degrees"],
    approve: true,
    label: (a, app) => `Rotate ${fmtPagesSafe(app, a.pages)} by ${a.degrees}°`,
    run: async (app, a) => {
      const t = needEditable(app);
      const set = new Set(pagesOf(t, a.pages));
      const deg = [90, 180, 270].includes(+a.degrees) ? +a.degrees : 90;
      await applyOrder(app, t, Array.from({ length: t.numPages }, (_, i) => ({ src: i, rotate: set.has(i) ? deg : 0 })));
      return `Rotated ${fmtPages(set)} by ${deg}°. Not saved yet.`;
    },
  },
  {
    name: "delete_pages",
    description: "Delete pages from the open PDF.",
    parameters: { pages: { type: "string", description: PAGES_DESC } },
    required: ["pages"],
    approve: true,
    label: (a, app) => `Delete ${fmtPagesSafe(app, a.pages)}`,
    run: async (app, a) => {
      const t = needEditable(app);
      const del = new Set(pagesOf(t, a.pages));
      if (del.size >= t.numPages) throw new ToolError("A PDF needs at least one page.");
      await applyOrder(app, t, Array.from({ length: t.numPages }, (_, i) => i).filter((i) => !del.has(i)).map((i) => ({ src: i, rotate: 0 })));
      return `Deleted ${fmtPages(del)}. The document now has ${t.numPages} pages. Not saved yet.`;
    },
  },
  {
    name: "move_pages",
    description: "Move pages to a new position. 'to_position' is where the first moved page should end up (1 = first; use a number larger than the page count for the end).",
    parameters: { pages: { type: "string", description: PAGES_DESC }, to_position: { type: "integer" } },
    required: ["pages", "to_position"],
    approve: true,
    label: (a, app) => `Move ${fmtPagesSafe(app, a.pages)} to position ${a.to_position}`,
    run: async (app, a) => {
      const t = needEditable(app);
      const moving = pagesOf(t, a.pages).sort((x, y) => x - y);
      const rest = Array.from({ length: t.numPages }, (_, i) => i).filter((i) => !moving.includes(i));
      const at = Math.max(0, Math.min(rest.length, Math.round(+a.to_position) - 1));
      rest.splice(at, 0, ...moving);
      await applyOrder(app, t, rest.map((i) => ({ src: i, rotate: 0 })));
      return `Moved ${fmtPages(moving)} to position ${at + 1}. Not saved yet.`;
    },
  },
  {
    name: "add_page_numbers",
    description: "Add page numbers to the open PDF.",
    parameters: {
      position: { type: "string", enum: ["bottom-center", "bottom-right", "bottom-left", "top-center", "top-right", "top-left"] },
      style: { type: "string", enum: ["1", "Page 1", "1 / N", "Page 1 of N"] },
      skip_first_page: { type: "boolean", description: "True to leave the cover page unnumbered" },
    },
    required: ["position"],
    approve: true,
    label: (a) => `Add page numbers (${a.position || "bottom-center"}${a.skip_first_page ? ", not on the cover" : ""})`,
    run: async (app, a) => {
      const t = needEditable(app);
      const pos = { "bottom-center": "bc", "bottom-right": "br", "bottom-left": "bl", "top-center": "tc", "top-right": "tr", "top-left": "tl" }[a.position] || "bc";
      const fmt = { "1": "n", "Page 1": "page-n", "1 / N": "n-of", "Page 1 of N": "page-n-of" }[a.style] || "n";
      const pages = Array.from({ length: t.numPages }, (_, i) => i).filter((i) => !(a.skip_first_page && i === 0));
      const out = await addPageNumbers(await buildBytes(t, { overlay: false }), { pages, position: pos, format: fmt, start: a.skip_first_page ? 2 : 1, size: 10 });
      t.undoStack = []; t.redoStack = [];
      await t.reload(out); t.markDirty(); app.afterReload(t);
      return `Added page numbers to ${pages.length} pages. Not saved yet.`;
    },
  },
  {
    name: "highlight_text",
    description: "Highlight every occurrence of some text in the document. Set is_regex true to use a regular expression (for example to find all dates).",
    parameters: {
      text: { type: "string" },
      is_regex: { type: "boolean" },
      color: { type: "string", enum: ["yellow", "green", "blue", "pink", "orange"] },
      pages: { type: "string", description: PAGES_DESC },
    },
    required: ["text"],
    approve: true,
    label: (a, app) => `Highlight “${a.text}” ${a.pages && String(a.pages).toLowerCase() !== "all" ? "on " + fmtPagesSafe(app, a.pages) : "in the whole document"}${a.color ? ` (${a.color})` : ""}`,
    check: async (app, a) => {
      const t = needTab(app);
      if (a.is_regex) return;
      for (const i of pagesOf(t, a.pages)) if ((await findText(t, i, a.text)).length) return;
      throw new ToolError(`Couldn't find “${a.text}”${a.pages && String(a.pages).toLowerCase() !== "all" ? " on " + fmtPages(pagesOf(t, a.pages)) : ""}. Use a piece copied exactly from the PDF.`);
    },
    run: async (app, a) => {
      const t = needTab(app);
      const test = matcher(a.text, !!a.is_regex);
      const color = HL[a.color] || HL.yellow;
      let count = 0;
      const found = [];
      for (const i of pagesOf(t, a.pages)) {
        const rects = a.is_regex ? await findMatches(t, i, test) : (await findText(t, i, a.text)).flatMap((m) => m.rects);
        if (rects.length) { found.push({ page: i, rects }); count += rects.length; }
      }
      if (!count) return "No matches found, nothing highlighted.";
      t.pushHistory();
      for (const f of found) {
        t.items.push({ id: newId(), type: "highlight", page: f.page, color, rects: f.rects.map((r) => r.map((n) => Math.round(n * 100) / 100)) });
        t.overlay.renderPage(f.page);
      }
      t.markDirty();
      return `Highlighted ${count} match${count > 1 ? "es" : ""} on ${fmtPages(found.map((f) => f.page))}. Not saved yet.`;
    },
  },
  {
    name: "add_note",
    description: "Add a sticky note with text to a page.",
    parameters: { page: { type: "integer" }, text: { type: "string" } },
    required: ["page", "text"],
    approve: true,
    label: (a) => `Add a note on page ${a.page}: “${String(a.text).slice(0, 50)}${String(a.text).length > 50 ? "…" : ""}”`,
    run: async (app, a) => {
      const t = needTab(app);
      const p = Math.round(+a.page) - 1;
      if (!(p >= 0 && p < t.numPages)) throw new ToolError(`There is no page ${a.page}.`);
      const [, , x1, y1] = (await t.pdfDoc.getPage(p + 1)).view;
      t.pushHistory();
      t.items.push({ id: newId(), type: "note", page: p, x: x1 - 40, y: y1 - 24, text: String(a.text), color: "#f5b82e" });
      t.overlay.renderPage(p);
      t.markDirty();
      return `Added a note on page ${p + 1}. Not saved yet.`;
    },
  },
  {
    name: "add_text",
    description: "Write text onto a page: fill in gaps/blanks in exercises, write answers, names, dates, comments (a normal text box the user can later move or edit). For a gap '____' use place 'on' with anchor '____' and occurrence = which gap on the page (1, 2, 3…), one call per gap. Place it relative to a short, EXACT piece of text that is visible on the page (the 'anchor', e.g. 'Name:', '3. Ich', or a blank like '____'): 'after' = right after it on the same line, 'on' = on top of it (use for blanks/gaps), 'below' / 'above' = on the next/previous line. Or use a fixed spot (top-left … bottom-right) without an anchor.",
    parameters: {
      page: { type: "integer", description: "Page number (default: the current page)" },
      text: { type: "string", description: "The text to write. Use \\n for a new line." },
      place: { type: "string", enum: ["after", "on", "below", "above", "top-left", "top-center", "top-right", "bottom-left", "bottom-center", "bottom-right"] },
      anchor: { type: "string", description: "Exact text on the page to place relative to (needed for after/on/below/above)" },
      occurrence: { type: "integer", description: "Which match of the anchor to use if it appears several times (1 = first)" },
      size: { type: "number", description: "Font size in points (default 11)" },
      color: { type: "string", enum: ["black", "blue", "red", "green"] },
    },
    required: ["text", "place"],
    approve: true,
    label: (a, app) => {
      const p = a.page || app.active?.viewer?.currentPageNumber || 1;
      const where = a.anchor && ["after", "on", "below", "above"].includes(a.place) ? `${a.place} “${String(a.anchor).slice(0, 30)}”` : a.place;
      return `Write “${String(a.text).slice(0, 60)}${String(a.text).length > 60 ? "…" : ""}” on page ${p} (${where})`;
    },
    run: async (app, a) => {
      const t = needTab(app);
      const p = Math.round(+(a.page || t.viewer.currentPageNumber)) - 1;
      if (!(p >= 0 && p < t.numPages)) throw new ToolError(`There is no page ${a.page}.`);
      const text = String(a.text ?? "").replace(/\\n/g, "\n");
      if (!text.trim()) throw new ToolError("The text is empty.");
      const size = Math.max(5, Math.min(72, +a.size || 11));
      const color = { black: "#1c1c1f", blue: "#2459d6", red: "#d7362a", green: "#1d8a4c" }[a.color] || "#1c1c1f";
      const place = String(a.place || "after");
      const page = await t.pdfDoc.getPage(p + 1);
      if (page.rotate) throw new ToolError("This page is rotated; add text to rotated pages by hand.");
      const [vx0, vy0, vx1, vy1] = page.view;
      const lines = text.split("\n");
      const ctx = (findMatches.ctx ||= document.createElement("canvas").getContext("2d"));
      ctx.font = `${size}px Arial, Helvetica, sans-serif`;
      const width = Math.max(...lines.map((l) => ctx.measureText(l).width));
      const height = size * 1.25 * lines.length;
      let x, top; // top-left corner of the text box, PDF coordinates (y grows upwards)

      if (["after", "on", "below", "above"].includes(place)) {
        if (!a.anchor) throw new ToolError(`'${place}' needs an anchor: a short exact text from the page.`);
        if (!t.overlay.layers.has(p)) t.viewer.currentPageNumber = p + 1; // make sure the page is laid out
        const anchor = String(a.anchor);
        const BLANK = /_{2,}|\.{4,}|…{2,}/;
        // If the anchor contains a gap ("Gestern ____ ich"), target the gap itself, not the start of the phrase.
        const blankTest = (phrase) => {
          const b = phrase.match(BLANK);
          if (!b) return null;
          const needle = phrase.toLowerCase();
          return (str) => {
            const out = [], hay = str.toLowerCase();
            let i = 0;
            while ((i = hay.indexOf(needle, i)) >= 0) { out.push([i + b.index, i + b.index + b[0].length]); i += needle.length; }
            return out;
          };
        };
        let rects = [];
        let onBlank = false;
        const tries = [];
        if (BLANK.test(anchor)) {
          const m = anchor.match(BLANK);
          const before = anchor.slice(0, m.index).trim().split(/\s+/).pop() || "";
          const after = anchor.slice(m.index + m[0].length).trim().split(/\s+/)[0] || "";
          tries.push(anchor, before && `${before} ${m[0]}`, after && `${m[0]} ${after}`, m[0]);
        }
        for (const phrase of tries.filter(Boolean)) {
          const test = blankTest(phrase);
          if (!test) continue;
          rects = await findMatches(t, p, test);
          if (!rects.length) {
            // gaps can be drawn with a different number of underscores than the model wrote
            const loose = phrase.replace(BLANK, "@@GAP@@").replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace("@@GAP@@", "(_{2,}|\\.{4,}|…{2,})");
            const re = new RegExp(loose, "gi");
            rects = await findMatches(t, p, (str) => {
              const out = [];
              for (const mm of str.matchAll(re)) { const g = mm[1]; const off = mm[0].indexOf(g); out.push([mm.index + off, mm.index + off + g.length]); }
              return out;
            });
          }
          if (rects.length) { onBlank = true; break; }
        }
        if (!rects.length) rects = await findMatches(t, p, matcher(anchor, false));
        rects.sort((r1, r2) => (r2[3] - r1[3]) || (r1[0] - r2[0]));
        if (!rects.length) {
          const tc = await page.getTextContent();
          const hasText = tc.items.some((it) => it.str && it.str.trim());
          throw new ToolError(hasText
            ? `Couldn't find “${a.anchor}” on page ${p + 1}. Use a shorter exact phrase copied from the page.`
            : `Page ${p + 1} has no selectable text (it's a scan). Run recognize_text first, or use a fixed spot like top-right.`);
        }
        const r = rects[Math.max(0, Math.min(rects.length - 1, (Math.round(+a.occurrence) || 1) - 1))];
        const [rx0, ry0, rx1, ry1] = r;
        const baseline = ry0 + (ry1 - ry0) * 0.2;
        if (onBlank) { x = rx0 + size * 0.3; top = baseline + size * 0.97 + size * 0.12; }
        else if (place === "after") { x = rx1 + size * 0.3; top = baseline + size * 0.97; }
        else if (place === "on") { x = rx0 + size * 0.2; top = baseline + size * 0.97 + (ry1 - ry0) * 0.15; }
        else if (place === "below") { x = rx0; top = ry0 - size * 0.25; }
        else { x = rx0; top = ry1 + height + size * 0.15; }
      } else {
        const m = 36;
        const [vert, horiz] = place.split("-");
        x = horiz === "left" ? vx0 + m : horiz === "right" ? vx1 - m - width : (vx0 + vx1) / 2 - width / 2;
        top = vert === "top" ? vy1 - m : vy0 + m + height;
      }
      x = Math.max(vx0 + 4, Math.min(x, vx1 - width - 4));
      top = Math.max(vy0 + height + 4, Math.min(top, vy1 - 4));

      t.pushHistory();
      t.items.push({ id: newId(), type: "text", page: p, x, y: top, u: [1, 0], d: [0, -1], size, color, text });
      t.overlay.renderPage(p);
      t.markDirty();
      return `Wrote the text on page ${p + 1}. The user can move or edit it with the mouse. Not saved yet.`;
    },
  },
  {
    name: "mark_text",
    description: "Mark ONE passage like a pen on paper: circle, box, underline, wavy (wavy underline), strike (cross it out), highlight, bracket (in the margin), tick or cross (next to it), arrow (pointing at it). Use a short exact piece of the text. One call per passage.",
    parameters: {
      text: { type: "string", description: "A short exact piece of the passage, copied from the page" },
      shape: { type: "string", enum: ["circle", "box", "underline", "wavy", "strike", "highlight", "bracket", "tick", "cross", "arrow"] },
      color: { type: "string", enum: ["red", "blue", "green", "black", "purple", "orange", "yellow", "pink"] },
      page: { type: "integer", description: "Page number (otherwise searched from the current page on)" },
      occurrence: { type: "integer", description: "Which match on that page (1 = first)" },
    },
    required: ["text", "shape"],
    approve: true,
    label: (a) => `${SHAPE_WORD[a.shape] || "Mark"} “${short(a.text)}”${a.page ? ` on page ${a.page}` : ""}${a.color ? ` (${a.color})` : ""}`,
    check: async (app, a) => { if (!SHAPE_WORD[a.shape]) throw new ToolError(`Unknown mark “${a.shape}”.`); await locate(needTab(app), a); },
    run: async (app, a) => {
      const t = needTab(app);
      const shape = String(a.shape || "circle");
      if (!SHAPE_WORD[shape]) throw new ToolError(`Unknown mark “${a.shape}”.`);
      const m = await locate(t, a);
      const rects = m.rects.map((r) => r.map((n) => Math.round(n * 100) / 100));
      t.pushHistory();
      if (shape === "highlight" || shape === "underline" || shape === "strike") {
        const color = shape === "highlight" ? HL[a.color] || HL.yellow : INK[a.color] || INK.red;
        t.items.push({ id: newId(), type: shape, page: m.page, color, rects });
      } else {
        const view = (await t.pdfDoc.getPage(m.page + 1)).view;
        const color = INK[a.color] || (a.color === "yellow" ? "#e0a800" : a.color === "pink" ? "#e0559a" : INK.red);
        const ext = ["tick", "cross", "arrow", "bracket"].includes(shape) ? await lineExtent(t, m.page, rects) : null;
        for (const points of shapeStrokes(shape, rects, view, ext)) if (points.length > 1) t.items.push({ id: newId(), type: "ink", page: m.page, color, width: 1.6, opacity: 1, points });
      }
      t.overlay.renderPage(m.page);
      t.markDirty();
      showSpot(t, m.page, rects, { glow: false });
      return `${SHAPE_WORD[shape]}d it on page ${m.page + 1}.${m.count > 1 ? ` (It appears ${m.count} times on that page; this was number ${Math.max(1, Math.round(+a.occurrence) || 1)}.)` : ""} Not saved yet.`;
    },
  },
  {
    name: "add_signature",
    description: "Put the user's saved signature on the page, next to a short exact text such as 'Signature:' or a signature line '______' (place 'on' sits it on the line), or at a fixed spot.",
    parameters: {
      anchor: { type: "string", description: "Exact text on the page to place it by" },
      place: { type: "string", enum: ["on", "after", "above", "below", "bottom-left", "bottom-center", "bottom-right"] },
      page: { type: "integer", description: "Page number (default: searched from the current page on, or the current page for a fixed spot)" },
      occurrence: { type: "integer" },
    },
    required: ["place"],
    approve: true,
    label: (a) => `Sign with your saved signature${a.anchor ? ` ${a.place || "after"} “${short(a.anchor, 30)}”` : ` (${a.place})`}${a.page ? ` on page ${a.page}` : ""}`,
    check: async (app, a) => {
      const t = needTab(app);
      if (!store.get("signatures", [])[0]) throw new ToolError("There is no saved signature yet. The user can make one with the Sign tool in the toolbar (tick “Remember this signature”), then ask again.");
      if (a.anchor && ["on", "after", "above", "below"].includes(a.place || "after")) await locate(t, { text: a.anchor, page: a.page, occurrence: a.occurrence });
    },
    run: async (app, a) => {
      const t = needTab(app);
      const sig = store.get("signatures", [])[0];
      if (!sig) throw new ToolError("There is no saved signature yet. The user can make one with the Sign tool in the toolbar (tick “Remember this signature”), then ask again.");
      const place = String(a.place || "after");
      const hgt = Math.min(38, sig.h || 38), wid = (sig.w / sig.h) * hgt;
      let page, x, top;
      if (["on", "after", "above", "below"].includes(place)) {
        if (!a.anchor) throw new ToolError(`'${place}' needs an anchor: a short exact text from the page.`);
        const m = await locate(t, { text: a.anchor, page: a.page, occurrence: a.occurrence });
        page = m.page;
        const [rx0, ry0, rx1, ry1] = boxOf(m.rects);
        if (place === "on") { x = rx0 + Math.max(2, (rx1 - rx0 - wid) / 2); top = ry0 + hgt * 0.78; }
        else if (place === "after") { x = rx1 + 6; top = (ry0 + ry1) / 2 + hgt * 0.62; }
        else if (place === "above") { x = rx0; top = ry1 + hgt + 2; }
        else { x = rx0; top = ry0 - 4; }
      } else {
        page = Math.round(+(a.page || t.viewer.currentPageNumber)) - 1;
        if (!(page >= 0 && page < t.numPages)) throw new ToolError(`There is no page ${a.page}.`);
        const [vx0, vy0, vx1] = (await t.pdfDoc.getPage(page + 1)).view;
        const horiz = place.split("-")[1];
        x = horiz === "left" ? vx0 + 48 : horiz === "right" ? vx1 - 48 - wid : (vx0 + vx1) / 2 - wid / 2;
        top = vy0 + 60 + hgt;
      }
      const pg = await t.pdfDoc.getPage(page + 1);
      if (pg.rotate) throw new ToolError("This page is rotated; sign rotated pages by hand.");
      const [vx0, vy0, vx1, vy1] = pg.view;
      x = Math.max(vx0 + 4, Math.min(x, vx1 - wid - 4));
      top = Math.max(vy0 + hgt + 4, Math.min(top, vy1 - 4));
      t.pushHistory();
      t.items.push({ id: newId(), type: "image", page, src: sig.src, w: Math.round(wid * 10) / 10, h: Math.round(hgt * 10) / 10, u: [1, 0], d: [0, -1], x, y: top });
      t.overlay.renderPage(page);
      t.markDirty();
      showSpot(t, page, [[x, top - hgt, x + wid, top]], { glow: false });
      return `Signed on page ${page + 1}. The user can drag or resize it. Not saved yet.`;
    },
  },
  {
    name: "fill_form",
    description: "Fill the PDF's fillable form fields. 'values' maps each field name (from list_form_fields) to its value: text for text fields, true/false for checkboxes, the choice for radio buttons and lists.",
    parameters: { values: { type: "object", description: "{ \"field name\": value, … }" } },
    required: ["values"],
    approve: true,
    label: (a) => {
      const e = Object.entries(a.values || {});
      return `Fill ${e.length} form field${e.length === 1 ? "" : "s"}: ` + e.slice(0, 4).map(([k, v]) => `${short(k, 24)} = ${short(String(v), 24)}`).join(", ") + (e.length > 4 ? "…" : "");
    },
    check: async (app) => { if (!(await formFields(needTab(app))).length) throw new ToolError("This PDF has no fillable form fields. Use add_text next to the labels instead."); },
    run: async (app, a) => {
      const t = needTab(app);
      const entries = Object.entries(a.values || {});
      if (!entries.length) throw new ToolError("No values given.");
      const fields = await formFields(t);
      if (!fields.length) throw new ToolError("This PDF has no fillable form fields. Use add_text next to the labels instead.");
      const done = [], missing = [];
      for (const [name, value] of entries) {
        const f = fields.find((x) => x.name === name) || bestByName(fields, name, (x) => x.name);
        if (!f) { missing.push(name); continue; }
        const st = t.pdfDoc.annotationStorage;
        const yes = (v) => v === true || /^(true|yes|on|x|checked|1|ja|да)$/i.test(String(v).trim());
        if (f.type === "checkbox") {
          for (const w of f.widgets) { st.setValue(w.id, { value: yes(value) }); setDom(w.id, (el) => { el.checked = yes(value); }); }
        } else if (f.type === "radiobutton") {
          const want = String(value).trim().toLowerCase();
          const pick = f.widgets.find((w) => String(w.exportValues ?? "").toLowerCase() === want) || f.widgets.find((w) => String(w.exportValues ?? "").toLowerCase().includes(want));
          if (!pick) { missing.push(`${name} (choices: ${f.choices?.join(", ")})`); continue; }
          for (const w of f.widgets) { st.setValue(w.id, { value: w === pick }); setDom(w.id, (el) => { el.checked = w === pick; }); }
        } else if (f.type === "combobox" || f.type === "listbox") {
          const want = String(value).trim().toLowerCase();
          const opt = (f.widgets[0].items || []).find((o) => String(o.displayValue).toLowerCase() === want || String(o.exportValue).toLowerCase() === want)
            || (f.widgets[0].items || []).find((o) => String(o.displayValue).toLowerCase().includes(want));
          const v = opt ? opt.exportValue : String(value);
          for (const w of f.widgets) { st.setValue(w.id, { value: v }); setDom(w.id, (el) => { for (const o of el.options || []) o.selected = o.value === v; if (el.tagName === "INPUT") el.value = v; }); }
        } else {
          for (const w of f.widgets) { st.setValue(w.id, { value: String(value), formattedValue: null }); setDom(w.id, (el) => { el.value = String(value); }); }
        }
        done.push(name);
      }
      if (done.length) { t.formsDirty = true; t.markDirty(); }
      const firstW = fields.filter((f) => done.includes(f.name)).flatMap((f) => f.widgets).filter((w) => w.rect).sort((p1, p2) => p1.pageIndex - p2.pageIndex || p2.rect[3] - p1.rect[3])[0];
      if (firstW) showSpot(t, firstW.pageIndex, [firstW.rect], { glow: true });
      return (done.length ? `Filled ${done.length} field(s).` : "Nothing filled.") + (missing.length ? ` Not found: ${missing.join("; ")}.` : "") + (done.length ? " Not saved yet." : "");
    },
  },
  {
    name: "set_password",
    description: "Protect the PDF with a password (encrypted). The file is saved right away.",
    parameters: { password: { type: "string" } },
    required: ["password"],
    approve: true,
    label: () => "Protect with a password and save",
    run: async (app, a) => {
      const t = needEditable(app);
      if (!a.password) throw new ToolError("The password is empty.");
      t.protectPassword = String(a.password);
      t.markDirty(); app.renderTabs();
      return (await app.save(t, false, { quiet: true })) ? "Password added and saved." : "Not saved (cancelled).";
    },
  },
  {
    name: "remove_password",
    description: "Remove password protection from the PDF. The file is saved right away.",
    parameters: {},
    approve: true,
    label: () => "Remove the password and save",
    run: async (app) => {
      const t = needTab(app);
      if (!t.protectPassword) return "This PDF has no password.";
      t.protectPassword = null;
      t.markDirty(); app.renderTabs();
      return (await app.save(t, false, { quiet: true })) ? "Password removed and saved." : "Not saved (cancelled).";
    },
  },
  {
    name: "recognize_text",
    description: "Run OCR so scanned pages get selectable, searchable text.",
    parameters: {
      pages: { type: "string", description: PAGES_DESC },
      languages: { type: "array", items: { type: "string", enum: ["eng", "rus", "tur", "deu"] }, description: "Languages in the scan" },
    },
    required: ["pages"],
    approve: true,
    label: (a, app) => `Make scanned text selectable on ${fmtPagesSafe(app, a.pages)}`,
    run: async (app, a, ui) => {
      const t = needEditable(app);
      const langs = (a.languages || []).filter((l) => ["eng", "rus", "tur", "deu"].includes(l));
      const { bytes, stats } = await ocrPdf(await buildBytes(t, { overlay: false }), {
        pages: pagesOf(t, a.pages), langs: langs.length ? langs : ["eng"], skipText: true,
        onProgress: (f, msg) => ui.progress(msg),
      });
      if (!stats.recognized) return "Those pages already have selectable text; nothing to do.";
      t.undoStack = []; t.redoStack = [];
      await t.reload(bytes); t.markDirty(); app.afterReload(t);
      return `Recognized text on ${stats.recognized} page(s) (${stats.words} words). Not saved yet.`;
    },
  },

  /* ---------- New files (the user picks where; the picker is the confirmation) ---------- */
  {
    name: "compress",
    description: "Make a smaller copy of the PDF. light = almost no visible change; balanced = good for email; strong = much smaller, lower image quality; smallest = pages become images (text no longer selectable, only for scans). The user picks where to save it.",
    parameters: { level: { type: "string", enum: ["light", "balanced", "strong", "smallest"] } },
    required: ["level"],
    label: (a) => `Compress (${a.level})`,
    run: async (app, a, ui) => {
      const t = needTab(app);
      const lvl = { smallest: "tiny" }[a.level] || a.level;
      const before = await buildBytes(t);
      ui.progress("Compressing…");
      let out = await compressPdf(before, lvl, { onProgress: (f, msg) => ui.progress(msg) });
      if (out.length >= before.length) return `The file is already as small as this level allows (${fmtBytes(before.length)}).`;
      const p = await window.api.saveDialog({ defaultPath: stripExt(t.name) + "-compressed.pdf" });
      if (!p) return "The user cancelled saving.";
      if (t.protectPassword) out = await encryptBytes(out, t.protectPassword);
      await window.api.writeFile(p, out);
      return `Saved ${baseName(p)}: ${fmtBytes(before.length)} → ${fmtBytes(out.length)}.`;
    },
  },
  {
    name: "extract_pages",
    description: "Save some pages as a new, separate PDF (the user picks where).",
    parameters: { pages: { type: "string", description: PAGES_DESC } },
    required: ["pages"],
    label: (a, app) => `Save ${fmtPagesSafe(app, a.pages)} as a new PDF`,
    run: async (app, a) => {
      const t = needTab(app);
      const idx = pagesOf(t, a.pages);
      const p = await window.api.saveDialog({ defaultPath: `${stripExt(t.name)} (${fmtPages(idx)}).pdf` });
      if (!p) return "The user cancelled.";
      await window.api.writeFile(p, await extractPages(await buildBytes(t), idx));
      return `Saved ${fmtPages(idx)} as ${baseName(p)}.`;
    },
  },
  {
    name: "split_pdf",
    description: "Split the PDF into several files with a fixed number of pages each (the user picks a folder).",
    parameters: { pages_per_file: { type: "integer" } },
    required: ["pages_per_file"],
    label: (a) => `Split into files of ${a.pages_per_file} page(s)`,
    run: async (app, a, ui) => {
      const t = needTab(app);
      const n = Math.max(1, Math.round(+a.pages_per_file || 1));
      const dir = await window.api.folderDialog();
      if (!dir) return "The user cancelled.";
      const bytes = await buildBytes(t);
      const files = [];
      for (let k = 0; k * n < t.numPages; k++) {
        ui.progress(`File ${k + 1}…`);
        const idx = Array.from({ length: Math.min(n, t.numPages - k * n) }, (_, i) => k * n + i);
        files.push({ name: `${stripExt(t.name)} - ${idx[0] + 1}${idx.length > 1 ? "-" + (idx[idx.length - 1] + 1) : ""}.pdf`, data: await extractPages(bytes, idx) });
      }
      await window.api.writeMany(dir, files);
      return `Created ${files.length} files in ${dir}.`;
    },
  },
  {
    name: "merge_with_files",
    description: "Merge the open PDF with other PDFs the user picks; the result opens in a new tab.",
    parameters: {},
    label: () => "Merge with other PDFs",
    run: async (app) => {
      const paths = await window.api.openDialog();
      if (!paths.length) return "The user cancelled.";
      const list = [];
      if (app.active?.pdfDoc) list.push({ name: app.active.name, bytes: await buildBytes(app.active) });
      for (const p of paths) list.push({ name: baseName(p), bytes: await window.api.readFile(p) });
      if (list.length < 2) return "Need at least two PDFs to merge.";
      await app.openBytes(await mergeFiles(list), "Merged.pdf");
      return `Merged ${list.length} PDFs into a new tab "Merged.pdf" (not saved yet).`;
    },
  },
  {
    name: "export_images",
    description: "Export pages as image files (the user picks a folder).",
    parameters: { pages: { type: "string", description: PAGES_DESC }, format: { type: "string", enum: ["png", "jpg"] }, dpi: { type: "integer", enum: [72, 150, 300] } },
    required: ["pages"],
    label: (a, app) => `Export ${fmtPagesSafe(app, a.pages)} as ${(a.format || "png").toUpperCase()} images`,
    run: async (app, a, ui) => {
      const t = needTab(app);
      const idx = pagesOf(t, a.pages);
      const fmt = a.format === "jpg" ? "jpg" : "png";
      const dir = await window.api.folderDialog();
      if (!dir) return "The user cancelled.";
      const pdf = await openForRender(await buildBytes(t), t.password);
      const files = [];
      for (const i of idx) {
        ui.progress(`Page ${i + 1}…`);
        const { blob } = await renderPage(pdf, i, [72, 150, 300].includes(+a.dpi) ? +a.dpi : 150, { type: fmt === "png" ? "image/png" : "image/jpeg", quality: 0.92 });
        files.push({ name: `${stripExt(t.name)} - ${String(i + 1).padStart(String(t.numPages).length, "0")}.${fmt}`, data: new Uint8Array(await blob.arrayBuffer()) });
        if (files.length >= 10) await window.api.writeMany(dir, files.splice(0));
      }
      if (files.length) await window.api.writeMany(dir, files);
      await pdf.loadingTask.destroy();
      return `Exported ${idx.length} image(s) to ${dir}.`;
    },
  },
  {
    name: "export_text",
    description: "Save the text of some pages as a .txt file (the user picks where).",
    parameters: { pages: { type: "string", description: PAGES_DESC } },
    required: ["pages"],
    label: (a, app) => `Export the text of ${fmtPagesSafe(app, a.pages)}`,
    run: async (app, a) => {
      const t = needTab(app);
      const idx = pagesOf(t, a.pages);
      const p = await window.api.saveDialog({ defaultPath: stripExt(t.name) + ".txt", filters: [{ name: "Text", extensions: ["txt"] }] });
      if (!p) return "The user cancelled.";
      await window.api.writeFile(p, new TextEncoder().encode(await extractText(t.pdfDoc, null, idx)));
      return `Saved the text as ${baseName(p)}.`;
    },
  },
];

const SHAPE_WORD = { circle: "Circle", box: "Box", underline: "Underline", wavy: "Wavy-underline", strike: "Strike out", highlight: "Highlight", bracket: "Bracket", tick: "Tick", cross: "Cross", arrow: "Point an arrow at" };
const short = (s, n = 50) => { s = String(s ?? ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
// "thesis" finds "Thesis draft.pdf"; every word of the name you gave has to be in it
function bestByName(list, name, get) {
  const norm = (s) => String(s).toLowerCase().replace(/\.pdf$/i, "").replace(/[_\-.]+/g, " ").trim();
  const want = norm(name);
  if (!want) return null;
  return list.find((x) => norm(get(x)) === want) || list.find((x) => norm(get(x)).startsWith(want))
    || list.find((x) => want.split(/\s+/).every((w) => norm(get(x)).includes(w))) || null;
}
function setDom(id, fn) { for (const el of document.querySelectorAll(`[data-element-id="${id}"]`)) try { fn(el); } catch {} }
/** The fillable fields: one entry per field name, with its widgets (a field can show up in several places).
    Read page by page from the widgets (pdf.js's own field list comes back empty for some PDFs). */
async function formFields(tab) {
  const byName = new Map();
  for (let i = 0; i < Math.min(tab.numPages, 300); i++) {
    const annots = await (await tab.pdfDoc.getPage(i + 1)).getAnnotations().catch(() => []);
    for (const w of annots) {
      if (w.subtype !== "Widget" || !w.fieldName || w.readOnly || w.hidden) continue;
      const type = w.fieldType === "Tx" ? "text" : w.fieldType === "Ch" ? (w.combo ? "combobox" : "listbox")
        : w.fieldType === "Btn" ? (w.checkBox ? "checkbox" : w.radioButton ? "radiobutton" : null) : null;
      if (!type) continue;
      const f = byName.get(w.fieldName) || { name: w.fieldName, type, page: i + 1, widgets: [] };
      f.widgets.push({ id: w.id, pageIndex: i, rect: w.rect, value: w.fieldValue, exportValues: w.checkBox ? w.exportValue : w.buttonValue, items: w.options });
      byName.set(w.fieldName, f);
    }
    if (i % 20 === 19) await yieldUI();
  }
  const st = tab.pdfDoc.annotationStorage;
  return [...byName.values()].map((f) => {
    const w0 = f.widgets[0];
    let value;
    if (f.type === "checkbox") value = !!st.getValue(w0.id, { value: !!w0.value && w0.value !== "Off" && w0.value === w0.exportValues }).value;
    else if (f.type === "radiobutton") { const on = f.widgets.find((w) => st.getValue(w.id, { value: w.value === w.exportValues }).value === true); value = on ? on.exportValues : ""; }
    else { value = st.getValue(w0.id, { value: w0.value }).value ?? ""; if (Array.isArray(value)) value = value.join(", "); }
    const choices = f.type === "radiobutton" ? f.widgets.map((w) => w.exportValues).filter(Boolean) : w0.items?.length ? w0.items.map((o) => o.displayValue) : null;
    return { ...f, value, choices };
  });
}

function fmtPagesSafe(app, spec) {
  try { return app.active?.pdfDoc ? fmtPages(pagesOf(app.active, spec)) : String(spec); } catch { return `pages ${spec}`; }
}

/* ---------- For Soleth ----------
   view: runs right away (moving around, showing, reading); edit: asks first, then goes into the normal Undo;
   file: always asks (saving, printing, new files, passwords). The look is Soleth's, so set_theme isn't offered. */
const FILE_TOOLS = new Set(["save", "save_as", "print", "open_file", "set_password", "remove_password", "compress", "extract_pages", "split_pdf", "merge_with_files", "export_images", "export_text"]);
export const tierOf = (t) => (FILE_TOOLS.has(t.name) ? "file" : t.approve ? "edit" : "view");
// what the Allow card says about going back
const UNDOABLE = new Set(["highlight_text", "mark_text", "add_note", "add_text", "add_signature"]);
export const undoNote = (t) => (UNDOABLE.has(t.name) ? "You can undo it in the reader (Ctrl+Z)."
  : ["rotate_pages", "delete_pages", "move_pages", "add_page_numbers", "recognize_text"].includes(t.name) ? "Ctrl+Z can't undo page changes; close the PDF without saving to go back."
  : t.name === "fill_form" ? "To go back, close the PDF without saving." : "");
const NOT_FOR_SHII = new Set(["set_theme"]);
export const shiiTool = (name) => (NOT_FOR_SHII.has(name) ? null : findTool(name));
export const shiiTools = () => TOOLS.filter((t) => !NOT_FOR_SHII.has(t.name));

/** Tool definitions in the OpenAI / LM Studio format. */
export function toolSchemas() {
  return TOOLS.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: { type: "object", properties: t.parameters, ...(t.required ? { required: t.required } : {}) },
    },
  }));
}

export function findTool(name) {
  return TOOLS.find((t) => t.name === name);
}

/** Runs a tool and always returns a short text result for the model (never throws). */
export async function runTool(app, tool, args, ui) {
  try {
    const out = await tool.run(app, args || {}, ui);
    return { ok: true, result: String(out) };
  } catch (e) {
    console.error("tool failed", tool.name, e);
    return { ok: false, result: "Failed: " + (e instanceof ToolError ? e.message : e?.message || String(e)) };
  }
}
