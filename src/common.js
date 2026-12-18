// Shared bits for Soleth windows: theme sync and formatting helpers.
import { h } from "./ui.js";
import { icon } from "./icons.js";

// One accent: graphite (the colour choices were removed in 2.11)
export const ACCENTS = [{ id: "graphite", label: "Graphite", light: "#3f3f46", dark: "#e2e2e2" }];
export function applyTheme(t, accent) {
  if (t && document.documentElement.dataset.noForest) document.documentElement.dataset.shiiLook = t; // Soleth's chat: forest, light or dark version
  if (t === "forest" && document.documentElement.dataset.noForest) t = "dark"; // shared parts of Soleth's window use the dark tokens
  if (t) document.documentElement.dataset.theme = t;
  document.documentElement.dataset.accent = "graphite";
  window.dispatchEvent(new Event("glance-theme"));
}
export function bindTheme() {
  window.api.onTheme?.((t) => applyTheme(t));
  window.api.onSettings?.((s) => applyTheme(s.resolvedTheme, s.accent));
}

/** Folio-style title bar: brand mark + name, draggable, leaves room for the window controls. */
export function titlebar(...children) {
  return h("header", { class: "titlebar" },
    // the same ring as Soleth's app icon (taskbar, Start menu), so the two match
    h("div", { class: "brand" }, h("span", { class: "brand-mark", "aria-label": "Soleth", html: '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><circle cx="12" cy="12" r="7.2" fill="none" stroke="currentColor" stroke-width="3.2"/><circle cx="12" cy="12" r="2.7" fill="currentColor"/></svg>' })),
    ...children,
    h("div", { class: "drag-fill" }));
}

/** "Ctrl+Alt+S" → <kbd>Ctrl</kbd><kbd>Alt</kbd><kbd>S</kbd> */
export function keys(acc, cls = "kbd-hint") {
  return h("span", { class: cls }, ...(acc || "").split("+").filter(Boolean).map((k) => h("kbd", {}, k === "Space" ? "Space" : k)));
}

export function fmtTime(ts) {
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
export function fmtDur(sec) {
  sec = Math.max(0, sec || 0);
  const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}
export function dayLabel(ts) {
  const d = new Date(ts), now = new Date();
  const start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(now) - start(d)) / 86400000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  if (diff < 7) return d.toLocaleDateString([], { weekday: "long" });
  return d.toLocaleDateString([], { day: "numeric", month: "long", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}
export function defaultName(cap) {
  const d = new Date(cap.created), p = (n) => String(n).padStart(2, "0");
  return `${cap.kind === "video" ? "Recording" : "Screenshot"} ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}
export const safeName = (s) => s.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
