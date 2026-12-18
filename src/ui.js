import { icon } from "./icons.js";

// Optional children (cond ? el : null) are common here; never render them as the text "null".
const _replace = Element.prototype.replaceChildren;
Element.prototype.replaceChildren = function (...nodes) {
  return _replace.apply(this, nodes.flat().filter((n) => n != null && n !== false));
};

/* ---------- DOM helper ---------- */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style" && typeof v === "object") {
      for (const [sk, sv] of Object.entries(v)) {
        if (sk.startsWith("--")) el.style.setProperty(sk, sv);
        else el.style[sk] = sv;
      }
    }
    else if (k === "html") el.innerHTML = v;
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "dataset") Object.assign(el.dataset, v);
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function iconBtn(name, tip, onClick, extra = {}) {
  return h("button", { class: "btn-icon " + (extra.class || ""), "data-tip": tip, "aria-label": tip, onClick, html: icon(name, extra.size || 18), ...(extra.attrs || {}) });
}

export function fmtBytes(n) {
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(0) + " KB";
  return (n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0) + " MB";
}

export const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
export const yieldUI = () => new Promise((r) => setTimeout(r, 0));

/* ---------- Toasts ---------- */
let toastRoot;
export function toast(message, { type = "info", action, duration = 3200 } = {}) {
  toastRoot ||= document.body.appendChild(h("div", { class: "toasts" }));
  const el = h("div", { class: `toast toast-${type}` }, h("span", {}, message));
  if (action) {
    el.append(h("button", { class: "toast-action", onClick: () => { action.onClick(); dismiss(); } }, action.label));
  }
  toastRoot.append(el);
  requestAnimationFrame(() => el.classList.add("in"));
  let timer = setTimeout(dismiss, duration);
  el.addEventListener("mouseenter", () => clearTimeout(timer));
  el.addEventListener("mouseleave", () => (timer = setTimeout(dismiss, 1500)));
  function dismiss() {
    el.classList.remove("in");
    el.classList.add("out");
    setTimeout(() => el.remove(), 200);
  }
  return dismiss;
}

/* ---------- Modal ---------- */
const modalStack = [];
export function openModal({ title, body, actions = [], width = 440, onClose, className = "" }) {
  const backdrop = h("div", { class: "modal-backdrop" });
  const actionsEl = h("div", { class: "modal-actions" });
  const panel = h(
    "div",
    { class: "modal " + className, role: "dialog", "aria-modal": "true", style: { width: typeof width === "number" ? width + "px" : width } },
    title ? h("div", { class: "modal-head" }, h("h2", {}, title), iconBtn("x", "Close", () => close())) : null,
    h("div", { class: "modal-body" }, body),
    actionsEl
  );
  const api = { close, el: panel, setActions, setBusy };
  function setActions(list) {
    actionsEl.replaceChildren(
      ...list.map((a) =>
        h("button", { class: "btn " + (a.primary ? "btn-primary" : a.danger ? "btn-danger" : "btn-ghost"), disabled: a.disabled, onClick: () => a.onClick?.(api) }, a.label)
      )
    );
    actionsEl.hidden = list.length === 0;
  }
  function setBusy(on) {
    actionsEl.querySelectorAll("button").forEach((b) => (b.disabled = on));
  }
  setActions(actions);
  backdrop.append(panel);
  backdrop.addEventListener("pointerdown", (e) => {
    if (e.target === backdrop) close();
  });
  document.body.append(backdrop);
  requestAnimationFrame(() => backdrop.classList.add("in"));
  modalStack.push(api);
  let closed = false;
  function close(result) {
    if (closed) return;
    closed = true;
    modalStack.splice(modalStack.indexOf(api), 1);
    backdrop.classList.remove("in");
    backdrop.classList.add("out");
    setTimeout(() => backdrop.remove(), 160);
    onClose?.(result);
  }
  setTimeout(() => panel.querySelector("input:not([type=hidden]),textarea,select,[autofocus]")?.focus(), 30);
  return api;
}
export function topModal() {
  return modalStack[modalStack.length - 1];
}
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && modalStack.length && !e.defaultPrevented) {
    e.preventDefault();
    topModal().close();
  }
});

export function confirmDialog(title, message, buttons) {
  return new Promise((resolve) => {
    const m = openModal({
      title,
      body: h("p", { class: "muted" }, message),
      width: 400,
      actions: buttons.map((b) => ({ ...b, onClick: () => { resolve(b.value); m.close(b.value); } })),
      onClose: (v) => resolve(v ?? null),
    });
  });
}

export function promptDialog(title, { label, value = "", type = "text", placeholder = "", okLabel = "OK", error } = {}) {
  return new Promise((resolve) => {
    const input = h("input", { class: "input", type, value, placeholder });
    const err = h("div", { class: "field-error" }, error || "");
    const body = h("div", { class: "stack" }, label ? h("label", { class: "label" }, label) : null, input, err);
    const submit = () => { resolve(input.value); m.close(input.value); };
    input.addEventListener("keydown", (e) => e.key === "Enter" && submit());
    const m = openModal({
      title, body, width: 380,
      actions: [{ label: "Cancel", onClick: () => m.close() }, { label: okLabel, primary: true, onClick: submit }],
      onClose: (v) => resolve(v ?? null),
    });
  });
}

/* ---------- Busy / progress ---------- */
export function busy(label, { onCancel } = {}) {
  const bar = h("div", { class: "progress-fill" });
  const text = h("div", { class: "muted small" }, "");
  const m = openModal({
    body: h("div", { class: "stack busy" }, h("div", { class: "busy-title" }, label), h("div", { class: "progress" }, bar), text),
    width: 360,
    actions: onCancel ? [{ label: "Cancel", onClick: () => { text.textContent = "Stopping…"; m.setBusy(true); onCancel(); } }] : [],
  });
  return {
    update(frac, msg) {
      bar.style.transform = `scaleX(${Math.max(0.02, Math.min(1, frac))})`;
      if (msg != null) text.textContent = msg;
    },
    done() { m.close(); },
  };
}

/* ---------- Popover / menu ---------- */
let openPop = null;
export function popover(anchor, content, { align = "start", className = "", onClose } = {}) {
  if (openPop) {
    const same = openPop.anchor === anchor;
    openPop.close();
    if (same) return null;
  }
  const el = h("div", { class: "popover " + className }, content);
  document.body.append(el);
  const r = anchor.getBoundingClientRect();
  const pw = el.offsetWidth, ph = el.offsetHeight;
  let left = align === "end" ? r.right - pw : align === "center" ? r.left + r.width / 2 - pw / 2 : r.left;
  left = Math.max(8, Math.min(left, innerWidth - pw - 8));
  let top = r.bottom + 6;
  let originY = "top";
  if (top + ph > innerHeight - 8) { top = r.top - ph - 6; originY = "bottom"; }
  el.style.left = left + "px";
  el.style.top = top + "px";
  const ox = Math.max(0, Math.min(pw, r.left + r.width / 2 - left));
  el.style.transformOrigin = `${ox}px ${originY}`;
  anchor.classList.add("is-open");
  requestAnimationFrame(() => el.classList.add("in"));
  const onDown = (e) => {
    if (!el.contains(e.target) && !anchor.contains(e.target)) close();
  };
  const onKey = (e) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };
  setTimeout(() => {
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
  });
  function close() {
    if (!el.isConnected) return;
    document.removeEventListener("pointerdown", onDown, true);
    document.removeEventListener("keydown", onKey, true);
    anchor.classList.remove("is-open");
    el.classList.remove("in");
    el.classList.add("out");
    setTimeout(() => el.remove(), 120);
    if (openPop?.el === el) openPop = null;
    onClose?.();
  }
  openPop = { el, anchor, close };
  return openPop;
}
export function closePopover() {
  openPop?.close();
}

export function menu(anchor, items, opts) {
  const list = h("div", { class: "menu", role: "menu" });
  let pop;
  for (const it of items) {
    if (it === "-") { list.append(h("div", { class: "menu-sep" })); continue; }
    if (it.heading) { list.append(h("div", { class: "menu-heading" }, it.heading)); continue; }
    if (it.custom) { list.append(it.custom); continue; }
    list.append(
      h("button", {
        class: "menu-item" + (it.active ? " active" : ""), role: "menuitem", disabled: it.disabled,
        onClick: () => { pop?.close(); it.onClick?.(); },
      },
        h("span", { class: "menu-icon", html: it.icon ? icon(it.icon, 16) : "" }),
        h("span", { class: "menu-label" }, it.label),
        it.active ? h("span", { class: "menu-check", html: icon("check", 15) }) : it.kbd ? h("kbd", {}, it.kbd) : null
      )
    );
  }
  pop = popover(anchor, list, opts);
  return pop;
}

/* ---------- Tooltips (delay first, instant after) ---------- */
export function initTooltips() {
  const tip = h("div", { class: "tooltip" });
  document.body.append(tip);
  let timer = null, current = null, warmUntil = 0;
  const show = (el) => {
    current = el;
    tip.textContent = el.dataset.tip;
    const kbd = el.dataset.kbd;
    if (kbd) tip.append(h("kbd", {}, kbd));
    const r = el.getBoundingClientRect();
    tip.style.left = "0px";
    tip.style.top = "0px";
    tip.classList.add("measure");
    const tw = tip.offsetWidth;
    tip.classList.remove("measure");
    let left = Math.max(6, Math.min(r.left + r.width / 2 - tw / 2, innerWidth - tw - 6));
    let top = r.bottom + 8;
    if (top + 30 > innerHeight) top = r.top - 34;
    tip.style.left = left + "px";
    tip.style.top = top + "px";
    const instant = Date.now() < warmUntil;
    tip.classList.toggle("instant", instant);
    tip.classList.add("in");
  };
  const hide = () => {
    clearTimeout(timer);
    if (current) warmUntil = Date.now() + 600;
    current = null;
    tip.classList.remove("in");
  };
  document.addEventListener("pointerover", (e) => {
    const el = e.target.closest?.("[data-tip]");
    if (el === current) return;
    clearTimeout(timer);
    if (!el || el.classList.contains("is-open")) return hide();
    if (Date.now() < warmUntil || current) {
      show(el);
    } else {
      timer = setTimeout(() => show(el), 550);
    }
  });
  document.addEventListener("pointerdown", hide, true);
  document.addEventListener("wheel", hide, { passive: true, capture: true });
  window.addEventListener("blur", hide);
}

/* ---------- Range parsing ("1-3, 5, 8-") ---------- */
export function parseRange(str, total) {
  const out = [];
  const s = (str || "").trim();
  if (!s) return Array.from({ length: total }, (_, i) => i);
  for (const part of s.split(/[,\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d*)\s*-\s*(\d*)$/);
    if (m) {
      const a = m[1] ? +m[1] : 1;
      const b = m[2] ? +m[2] : total;
      if (a < 1 || b > total || a > b) throw new Error(`"${part}" is outside 1–${total}`);
      for (let i = a; i <= b; i++) out.push(i - 1);
    } else if (/^\d+$/.test(part)) {
      const n = +part;
      if (n < 1 || n > total) throw new Error(`Page ${n} doesn't exist`);
      out.push(n - 1);
    } else {
      throw new Error(`Can't read "${part}"`);
    }
  }
  return [...new Set(out)];
}

export function baseName(p) {
  return (p || "").split(/[\\/]/).pop();
}
export function stripExt(name) {
  return name.replace(/\.[^.]+$/, "");
}
export function dirName(p) {
  const i = Math.max(p.lastIndexOf("\\"), p.lastIndexOf("/"));
  return i >= 0 ? p.slice(0, i) : "";
}
