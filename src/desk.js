// The PDF reader's window: a tab up in the title bar for each open PDF and for Home (the reader page itself sits
// below it), and + for a new Home tab. Drop PDFs anywhere on it to open them.
import "./glance.css";
import { h, iconBtn, openModal, initTooltips } from "./ui.js";
import { icon } from "./icons.js";
import { bindTheme, titlebar } from "./common.js";

bindTheme();
initTooltips();
document.body.classList.add("reader-window");

const tabsEl = h("div", { class: "tabs desk-tabs" });
const newTab = iconBtn("plus", "New tab (Ctrl+T)", () => window.api.desk.home(), { class: "tab-new", size: 16 });
// Only seen for a moment (the window opens before the reader page is ready)
const empty = h("div", { class: "reader-empty" },
  h("div", { class: "reader-empty-card" },
    h("span", { class: "reader-empty-icon", html: icon("fileText", 28) }),
    h("strong", {}, "No PDF open"),
    h("span", { class: "muted" }, "Drop a PDF here, or open one."),
    h("button", { class: "btn btn-primary", onClick: () => window.api.openPdf() }, "Open a PDF…")));
document.getElementById("app").replaceWith(h("div", { id: "app" },
  titlebar(tabsEl, newTab, iconBtn("settings", "Settings", () => window.api.openSettings("general"), { class: "reader-settings", size: 16 })),
  empty));

let deskState = { active: null, tabs: [] };
function renderTabs() {
  const tab = (t) => {
    const active = deskState.active === t.key;
    const el = h("div", { class: "tab" + (active ? " active" : "") + (t.dirty ? " dirty" : "") + (t.kind === "home" ? " tab-home" : ""), title: t.title, role: "tab", "aria-selected": String(active) },
      h("span", { class: "tab-icon", html: icon(t.kind === "home" ? "home" : "fileText", 13) }),
      h("span", { class: "tab-name" }, t.title),
      h("button", { class: "tab-close", "aria-label": "Close " + t.title, html: icon("x", 13), onClick: (e) => { e.stopPropagation(); window.api.desk.close(t.key); } }));
    el.addEventListener("pointerdown", (e) => {
      if (e.button === 1) { e.preventDefault(); window.api.desk.close(t.key); }
      else if (e.button === 0 && !e.target.closest(".tab-close")) window.api.desk.activate(t.key);
    });
    return el;
  };
  tabsEl.replaceChildren(...deskState.tabs.map(tab));
  const cur = deskState.tabs.find((t) => t.key === deskState.active);
  document.title = cur && cur.kind !== "home" ? cur.title : "Soleth PDF reader";
  tabsEl.querySelector(".tab.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}
window.api.desk.onTabs((s) => { deskState = s; renderTabs(); });
deskState = await window.api.desk.state();
renderTabs();

// Drop PDFs anywhere: each opens as a tab (several at once: open them all, or join them into one)
const dropZone = h("div", { class: "drop-zone", hidden: true },
  h("div", { class: "drop-zone-card" }, h("span", { class: "drop-zone-icon", html: icon("fileText", 30) }), h("strong", {}), h("span", { class: "drop-zone-sub" })));
document.body.append(dropZone);
const fileItems = (e) => [...(e.dataTransfer?.items || [])].filter((i) => i.kind === "file");
const showDrop = (e) => {
  const files = fileItems(e);
  const pdf = files.some((i) => i.type === "application/pdf");
  dropZone.classList.toggle("no", !pdf);
  dropZone.querySelector("strong").textContent = pdf ? (files.length > 1 ? "Drop to open these PDFs" : "Drop to open this PDF") : "Only PDFs can be opened here";
  dropZone.querySelector(".drop-zone-sub").textContent = pdf ? "Each one opens in its own tab." : "To ask Soleth about a picture, drop it on Soleth's chat.";
  dropZone.hidden = false;
};
let dropHide = 0;
window.addEventListener("dragenter", (e) => { if (!fileItems(e).length) return; e.preventDefault(); clearTimeout(dropHide); if (dropZone.hidden) showDrop(e); });
window.addEventListener("dragover", (e) => {
  if (!fileItems(e).length) return;
  e.preventDefault(); clearTimeout(dropHide); if (dropZone.hidden) showDrop(e);
  e.dataTransfer.dropEffect = fileItems(e).some((i) => i.type === "application/pdf") ? "copy" : "none";
});
window.addEventListener("dragleave", () => { clearTimeout(dropHide); dropHide = setTimeout(() => { dropZone.hidden = true; }, 180); });
window.addEventListener("drop", (e) => {
  clearTimeout(dropHide); dropZone.hidden = true;
  if (!fileItems(e).length) return;
  e.preventDefault();
  const paths = [...(e.dataTransfer?.files || [])].filter((f) => /\.pdf$/i.test(f.name)).map((f) => window.api.pathForFile(f)).filter(Boolean);
  if (paths.length < 2) return paths.forEach((p) => window.api.openPdf(p));
  const m = openModal({
    title: paths.length + " PDFs", width: 420,
    body: h("p", { class: "muted" }, "Open each one in its own tab, or join them into one PDF (you can change the order first)."),
    actions: [
      { label: "Cancel", onClick: () => m.close() },
      { label: "Merge into one", onClick: () => { m.close(); window.api.pdfTool("merge", { paths }); } },
      { label: "Open them all", primary: true, onClick: () => { m.close(); paths.forEach((p) => window.api.openPdf(p)); } },
    ],
  });
});
// Ctrl+O: pick PDFs (Ctrl+T, Ctrl+Tab and Ctrl+W on Home are handled by Soleth itself, wherever the focus is)
window.addEventListener("keydown", (e) => { if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "o") { e.preventDefault(); window.api.openPdf(); } });
