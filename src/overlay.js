// Shown over a frozen image of the screen. A small bar at the top picks what to capture:
// an area (drag), a window (click it) or the full screen (click anywhere). Esc cancels.
import "./glance.css";
import { h } from "./ui.js";
import { icon } from "./icons.js";

const q = new URLSearchParams(location.search);
const displayId = q.get("display");
const textMode = q.get("mode") === "text"; // "copy text from the screen": no bar, always an area
const kind = "capture"; // (screenshots only since 2.11)
let shape = "area"; // area | window | full
let windows = []; // app windows on this screen, front to back
const root = document.getElementById("app");

const shot = h("img", { class: "shot", alt: "" });
const dim = h("div", { class: "ov-dim" });
const sel = h("div", { class: "ov-sel", hidden: true });
const crossH = h("div", { class: "ov-cross h" });
const crossV = h("div", { class: "ov-cross v" });
const size = h("div", { class: "ov-size", hidden: true });
const loupeCanvas = h("canvas", { width: 31, height: 31 });
const loupeLabel = h("div", { class: "ov-loupe-label" });
const loupe = h("div", { class: "ov-loupe", hidden: true }, loupeCanvas, loupeLabel);
const hint = h("div", { class: "ov-hint" });
const ovRoot = h("div", { class: "ov-root" }, shot, dim, sel, crossH, crossV, size, loupe, hint);
root.replaceWith(ovRoot);

/* ---------------- The bar ---------------- */
const SHAPES = [["area", "Area", "area"], ["window", "Window", "appWindow"], ["full", "Full screen", "monitor"]];
const shapeIcon = h("span");
const shapeBtn = h("button", { class: "cb-btn cb-shape", "aria-haspopup": "menu", title: "What to capture", onClick: () => toggleMenu() }, shapeIcon, h("span", { class: "cb-chev", html: icon("chevronDown", 14) }));
const shapeMenu = h("div", { class: "cb-menu", role: "menu", hidden: true });
// Soleth in the picture or not (only shown when Soleth is on the screen). Flipping it takes the screen again.
const MUSHROOM = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 12.5C3.5 7.6 7.3 4 12 4s8.5 3.6 8.5 8.5z"/><path d="M9 12.5V17a3 3 0 0 0 6 0v-4.5"/><circle cx="9" cy="8.6" r="1" fill="currentColor" stroke="none"/><circle cx="14.5" cy="7.6" r="1.2" fill="currentColor" stroke="none"/></svg>';
const MUSHROOM_OFF = MUSHROOM.replace("</svg>", '<path d="M4 4l16 16"/></svg>');
let shiiIn = null; // null: Soleth isn't on screen (no button)
const shiiBtn = h("button", { class: "cb-btn cb-shii", hidden: true, onClick: () => toggleShii() }, h("span"), h("i"));
const shiiDiv = h("span", { class: "cb-div", hidden: true });
const bar = h("div", { class: "cb", role: "toolbar", "aria-label": "Capture", hidden: true },
  h("div", { class: "cb-pop" }, shapeBtn, shapeMenu),
  shiiDiv, shiiBtn,
  h("span", { class: "cb-div" }),
  h("button", { class: "cb-btn", "aria-label": "Cancel", title: "Cancel (Esc)", html: icon("x", 20), onClick: () => cancel() }));
ovRoot.append(bar);
// clicks on the bar never start a selection
for (const ev of ["pointerdown", "pointerup", "pointermove"]) bar.addEventListener(ev, (e) => e.stopPropagation());

function paintBar() {
  const cur = SHAPES.find((s) => s[0] === shape);
  shapeIcon.innerHTML = icon(cur[2], 20);
  shapeBtn.setAttribute("aria-label", "What to capture: " + cur[1]);
  shapeBtn.classList.toggle("open", !shapeMenu.hidden);
  shapeMenu.replaceChildren(...SHAPES.map(([id, label, ic]) => h("button", {
    class: "cb-item" + (id === shape ? " on" : ""), role: "menuitemradio", "aria-checked": String(id === shape),
    onClick: () => { setShape(id); toggleMenu(false); },
  }, h("span", { html: icon(ic, 18) }), h("span", { class: "grow" }, label), id === shape ? h("span", { class: "cb-check", html: icon("check", 16) }) : null)));
  ovRoot.classList.toggle("pick", shape !== "area");
  shiiBtn.hidden = shiiDiv.hidden = shiiIn === null;
  if (shiiIn !== null) {
    shiiBtn.firstChild.innerHTML = shiiIn ? MUSHROOM : MUSHROOM_OFF;
    shiiBtn.classList.toggle("on", shiiIn);
    shiiBtn.setAttribute("aria-pressed", String(shiiIn));
    shiiBtn.title = shiiIn ? "Soleth is in the picture (click to leave it out)" : "Soleth is left out (click to include it)";
    shiiBtn.setAttribute("aria-label", shiiBtn.title);
  }
  paintHint();
}
async function toggleShii() {
  if (shiiBtn.classList.contains("busy")) return;
  shiiBtn.classList.add("busy");
  await window.api.overlayShii(!shiiIn); // every screen is taken again; the refresh below repaints it
  shiiBtn.classList.remove("busy");
}
// the screens were taken again (with or without Soleth): show the new picture, keep what you were doing
window.api.onOverlayRefresh?.(async (st) => {
  shiiIn = st.shii;
  const res = await window.api.overlayImage(displayId);
  if (res) shot.src = res.url;
  paintBar();
});
function paintHint() {
  const HINTS = {
    area: textMode ? "Drag over text to copy it" : "Drag to capture an area",
    window: "Click a window to capture it",
    full: "Click anywhere to capture the whole screen",
  };
  hint.replaceChildren(
    h("b", {}, HINTS[shape]),
    h("span", { class: "sep" }),
    h("span", {}, h("kbd", {}, "Esc"), "Cancel"));
}
function toggleMenu(open = shapeMenu.hidden) { shapeMenu.hidden = !open; paintBar(); }
function setShape(s, quiet) {
  shape = s;
  start = null; rect = null; moved = false;
  sel.hidden = true; size.hidden = true; dim.hidden = false;
  crossH.hidden = crossV.hidden = s !== "area";
  if (s !== "area") loupe.hidden = true;
  paintBar();
  if (last) hover(last.x, last.y);
  if (!quiet) window.api.overlayState({ shape });
}
window.api.onOverlayState?.((st) => { if (st.shape) setShape(st.shape, true); });
window.addEventListener("keydown", (e) => {
  if (textMode || bar.hidden) return;
  if (e.key === "Escape" && !shapeMenu.hidden) { e.stopImmediatePropagation(); toggleMenu(false); }
}, true);

/* ---------------- The frozen screen ---------------- */
let natural = { w: 1, h: 1 };
const lctx = loupeCanvas.getContext("2d");
lctx.imageSmoothingEnabled = false;

window.api.overlayImage(displayId).then((res) => {
  if (!res) return window.api.overlayCancel();
  windows = res.windows || [];
  if (res.shii !== null && res.shii !== undefined) { shiiIn = res.shii; paintBar(); }
  if (res.bar && !textMode) { bar.hidden = false; hint.classList.add("below-bar"); }
  shot.onload = () => { natural = { w: shot.naturalWidth, h: shot.naturalHeight }; window.api.overlayReady(); };
  shot.src = res.url;
});

let start = null, rect = null, moved = false, last = null, done = false;

function setCross(x, y) {
  crossH.style.transform = `translateY(${y}px)`;
  crossV.style.transform = `translateX(${x}px)`;
}
function drawLoupe(x, y) {
  if (!shot.naturalWidth || shape !== "area") return;
  const kx = natural.w / innerWidth, ky = natural.h / innerHeight;
  const px = Math.round(x * kx), py = Math.round(y * ky);
  lctx.fillStyle = "#000";
  lctx.fillRect(0, 0, 31, 31);
  lctx.drawImage(shot, px - 15, py - 15, 31, 31, 0, 0, 31, 31);
  lctx.strokeStyle = "rgba(255,255,255,0.9)";
  lctx.lineWidth = 0.25;
  lctx.strokeRect(15, 15, 1, 1);
  loupeLabel.textContent = rect && moved ? `${Math.round(rect.width * kx)} × ${Math.round(rect.height * ky)}` : `${px}, ${py}`;
  let lx = x + 22, ly = y + 22;
  if (lx + 124 > innerWidth - 8) lx = x - 22 - 124;
  if (ly + 124 > innerHeight - 8) ly = y - 22 - 124;
  loupe.style.transform = `translate(${lx}px, ${ly}px)`;
  loupe.hidden = false;
}
function drawSel(showSize = true) {
  if (!rect) return;
  sel.hidden = false;
  dim.hidden = true;
  Object.assign(sel.style, { left: rect.x + "px", top: rect.y + "px", width: rect.width + "px", height: rect.height + "px" });
  if (!showSize) { size.hidden = true; return; }
  const kx = natural.w / innerWidth, ky = natural.h / innerHeight;
  size.textContent = `${Math.round(rect.width * kx)} × ${Math.round(rect.height * ky)}`;
  size.hidden = false;
  const sw = size.offsetWidth;
  let sx = rect.x, sy = rect.y - 30;
  if (sy < 6) sy = rect.y + 6, sx = rect.x + 6;
  sx = Math.min(sx, innerWidth - sw - 6);
  size.style.transform = `translate(${sx}px, ${sy}px)`;
}
// Window / full screen: what a click would take, lit up under the mouse.
const clip = (r) => {
  const x = Math.max(0, r.x), y = Math.max(0, r.y);
  return { x, y, width: Math.min(innerWidth, r.x + r.width) - x, height: Math.min(innerHeight, r.y + r.height) - y };
};
function target(x, y) {
  if (shape === "full") return null;
  const w = windows.find((r) => x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height);
  return w ? clip(w) : null; // nothing under the mouse (the desktop): the whole screen
}
function hover(x, y) {
  if (shape === "area") return;
  rect = target(x, y) || { x: 0, y: 0, width: innerWidth, height: innerHeight };
  drawSel(false);
  sel.classList.toggle("whole", rect.width >= innerWidth && rect.height >= innerHeight);
}

ovRoot.addEventListener("pointermove", (e) => {
  last = { x: e.clientX, y: e.clientY };
  if (shape !== "area") return hover(e.clientX, e.clientY);
  if (!hint.classList.contains("gone") && (start || Math.hypot(e.movementX, e.movementY) > 0)) {
    // the hint steps aside once the user is clearly working near it
    if (start || (!hint.classList.contains("below-bar") && e.clientY < 90)) hint.classList.add("gone");
  }
  setCross(e.clientX, e.clientY);
  if (start) {
    const x = Math.min(start.x, e.clientX), y = Math.min(start.y, e.clientY);
    const w = Math.abs(e.clientX - start.x), hgt = Math.abs(e.clientY - start.y);
    if (w > 3 || hgt > 3) moved = true;
    rect = { x, y, width: w, height: hgt };
    if (moved) drawSel();
  }
  drawLoupe(e.clientX, e.clientY);
});
ovRoot.addEventListener("pointerdown", (e) => {
  window.api.log("overlay down", { button: e.button, type: e.pointerType, x: e.clientX, y: e.clientY, shape, kind });
  if (!shapeMenu.hidden) { toggleMenu(false); return; } // a click outside the menu just closes it
  if (e.button !== 0) { cancel(); return; }
  ovRoot.setPointerCapture(e.pointerId);
  start = { x: e.clientX, y: e.clientY };
  moved = false;
  if (shape === "area") hint.classList.add("gone");
});
ovRoot.addEventListener("pointerup", (e) => {
  window.api.log("overlay up", { start, done, moved, rect, x: e.clientX, y: e.clientY, shape });
  if (!start || done) return;
  if (shape !== "area") {
    const t = target(e.clientX, e.clientY);
    return finish(t && !(t.width >= innerWidth && t.height >= innerHeight) ? t : null);
  }
  const r = moved && rect && rect.width >= 4 && rect.height >= 4 ? rect : null;
  if (moved && !r) { start = null; sel.hidden = true; size.hidden = true; dim.hidden = false; return; }
  finish(r);
});
function finish(r) {
  done = true;
  ovRoot.style.visibility = "hidden"; // nothing of our own UI may end up in the picture
  window.api.overlaySelect(displayId, r);
}
ovRoot.addEventListener("contextmenu", (e) => { e.preventDefault(); cancel(); });
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") cancel();
  if (e.key === "Enter" && !start && !done) finish(shape === "window" && last ? target(last.x, last.y) : null);
  // arrow keys nudge the crosshair a pixel at a time for precise edges
  if (last && shape === "area" && e.key.startsWith("Arrow")) {
    const d = e.shiftKey ? 10 : 1;
    if (e.key === "ArrowLeft") last.x -= d;
    if (e.key === "ArrowRight") last.x += d;
    if (e.key === "ArrowUp") last.y -= d;
    if (e.key === "ArrowDown") last.y += d;
    setCross(last.x, last.y);
    drawLoupe(last.x, last.y);
  }
});
function cancel() {
  window.api.log("overlay cancel()", { done });
  if (done) return;
  done = true;
  window.api.overlayCancel();
}
setCross(-10, -10);
paintBar();
// for tests: what the bar shows, and picking without a mouse
window.__overlay = { get state() { return { kind, shape, windows: windows.length, bar: !bar.hidden, hint: hint.textContent, menu: !shapeMenu.hidden }; }, setShape, toggleMenu };
