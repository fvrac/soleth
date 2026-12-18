// The Reminders tab's "+": set a timer with a wheel (1–60 min), or a reminder with a small calendar and time wheels.
// Wheels: mouse wheel, touchpad, drag, click a number or arrow keys; the middle row is the choice.
import { h } from "./ui.js";
import { icon } from "./icons.js";

const ROW = 30; // px per wheel row
const pad = (n) => String(n).padStart(2, "0");

/** A wheel you can spin with the mouse wheel or touchpad, drag up and down, click a number on, or use the arrow keys.
 *  It moves exactly one row per step and the middle row is the choice. items: [{ value, label }]. Returns { el, get(), set(value) } */
function wheel(items, value, onChange, { cls = "", onTouch } = {}) {
  const rows = items.map((it, i) => h("div", { class: "rp-wheel-item", onClick: () => { if (dragged) return; to(i, true); } }, it.label));
  const track = h("div", { class: "rp-wheel-track" }, ...rows);
  const el = h("div", { class: "rp-wheel " + cls, tabIndex: 0, role: "listbox" }, h("div", { class: "rp-wheel-hi" }), track);
  let idx = Math.max(0, items.findIndex((it) => it.value === value)), pos = idx * ROW, acc = 0, dragged = false;
  const clamp = (i) => Math.max(0, Math.min(items.length - 1, i));
  function render(animate) {
    track.style.transition = animate ? "transform 180ms cubic-bezier(0.23, 1, 0.32, 1)" : "none";
    track.style.transform = `translateY(${2 * ROW - pos}px)`;
    const mid = pos / ROW;
    rows.forEach((r, i) => { const d = Math.abs(i - mid); r.classList.toggle("on", i === idx); r.style.opacity = d > 2.6 ? 0 : String(Math.max(0.18, 1 - d * 0.32)); });
  }
  function to(i, animate) {
    const was = idx; idx = clamp(i); pos = idx * ROW; render(animate);
    if (idx !== was) onChange?.(items[idx].value);
  }
  el.addEventListener("wheel", (e) => {
    e.preventDefault();
    const d = e.deltaMode === 1 ? e.deltaY * ROW : e.deltaY;
    if (Math.abs(d) >= 50) { acc = 0; to(idx + Math.sign(d), true); return; } // a mouse wheel notch: one row
    acc += d; // a touchpad: small steps add up
    while (Math.abs(acc) >= ROW * 0.8) { const s = Math.sign(acc); acc -= s * ROW * 0.8; to(idx + s, true); }
  }, { passive: false });
  el.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const y0 = e.clientY, p0 = pos, z = el.currentCSSZoom || 1; dragged = false; // (Soleth's text size zooms the picker)
    const move = (ev) => {
      if (!dragged && Math.abs(ev.clientY - y0) < 4) return;
      if (!dragged) { dragged = true; el.setPointerCapture?.(e.pointerId); }
      pos = Math.max(0, Math.min((items.length - 1) * ROW, p0 - (ev.clientY - y0) / z));
      const i = clamp(Math.round(pos / ROW));
      if (i !== idx) { idx = i; onChange?.(items[idx].value); }
      render(false);
    };
    const up = () => {
      el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up); el.removeEventListener("pointercancel", up);
      if (dragged) { to(Math.round(pos / ROW), true); setTimeout(() => { dragged = false; }, 0); }
    };
    el.addEventListener("pointermove", move); el.addEventListener("pointerup", up); el.addEventListener("pointercancel", up);
  });
  el.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); to(idx + 1, true); }
    if (e.key === "ArrowUp") { e.preventDefault(); to(idx - 1, true); }
  });
  if (onTouch) for (const ev of ["pointerdown", "wheel", "keydown"]) el.addEventListener(ev, () => onTouch(), { passive: true });
  render(false);
  return { el, get: () => items[idx].value, set: (v) => to(items.findIndex((it) => it.value === v), false) };
}

/** A day on a small calendar. Countdowns: just the day. Tasks: a time only if you add one ("Add time").
 *  time: "none" | "optional"; hasTime: start with a time. onChange({ at, allDay }). Returns { el, get() }. */
export function datePicker({ at = null, hasTime = false, time: timeMode = "none", onChange, unpicked = false } = {}) {
  let picked = !unpicked;
  const now = new Date(), today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const start = at ? new Date(at) : new Date(Date.now() + 3600e3);
  let day = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  let month = new Date(day.getFullYear(), day.getMonth(), 1);
  let hour = start.getHours(), minute = Math.round(start.getMinutes() / 5) * 5 % 60, whole = timeMode === "none" || !hasTime;
  const get = () => { const d = new Date(day); if (whole) d.setHours(0, 0, 0, 0); else d.setHours(hour, minute, 0, 0); return { at: d.getTime(), allDay: whole, picked }; };
  const fire = () => onChange?.(get());
  const cal = h("div", { class: "rp-cal" });
  function paintCal() {
    const startDow = (month.getDay() + 6) % 7, days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
    const cells = [];
    for (let i = 0; i < startDow; i++) cells.push(h("span"));
    for (let d = 1; d <= days; d++) {
      const dt = new Date(month.getFullYear(), month.getMonth(), d);
      cells.push(h("button", { class: "rp-day" + (picked && dt.getTime() === day.getTime() ? " on" : "") + (dt.getTime() === today.getTime() ? " today" : ""), disabled: dt < today,
        onClick: () => { day = dt; picked = true; paintCal(); fire(); } }, String(d)));
    }
    cal.replaceChildren(
      h("div", { class: "rp-cal-head" },
        h("button", { class: "rp-nav", "aria-label": "Previous month", html: icon("chevronLeft", 14), disabled: month <= new Date(today.getFullYear(), today.getMonth(), 1), onClick: () => { month = new Date(month.getFullYear(), month.getMonth() - 1, 1); paintCal(); } }),
        h("span", {}, month.toLocaleDateString([], { month: "long", year: "numeric" })),
        h("button", { class: "rp-nav", "aria-label": "Next month", html: icon("chevronRight", 14), onClick: () => { month = new Date(month.getFullYear(), month.getMonth() + 1, 1); paintCal(); } })),
      h("div", { class: "rp-dow" }, ..."MTWTFSS".split("").map((c) => h("span", {}, c))),
      h("div", { class: "rp-days" }, ...cells));
  }
  paintCal();
  const hw = wheel(Array.from({ length: 24 }, (_, i) => ({ value: i, label: pad(i) })), hour, (v) => { hour = v; fire(); }, { cls: "sm" });
  const mw = wheel(Array.from({ length: 12 }, (_, i) => ({ value: i * 5, label: pad(i * 5) })), minute, (v) => { minute = v; fire(); }, { cls: "sm" });
  const time = h("div", { class: "rp-time" }, hw.el, h("span", { class: "rp-colon" }, ":"), mw.el);
  if (timeMode === "none") return { el: h("div", { class: "rp-datepick" }, cal), get };
  const timeBtn = h("button", { class: "rp-addtime" });
  const paintTime = () => {
    time.hidden = whole;
    timeBtn.replaceChildren(h("span", { html: icon(whole ? "clock" : "x", 13) }), whole ? "Add a time" : "Remove the time");
  };
  timeBtn.addEventListener("click", () => { whole = !whole; paintTime(); fire(); });
  paintTime();
  return { el: h("div", { class: "rp-datepick" }, h("div", { class: "rp-when" }, cal, time), timeBtn), get };
}
const DAY = 86400000;
/** "in 12 days", "tomorrow", "today" */
export function daysLeft(at, now = Date.now()) {
  const a = new Date(at), n = new Date(now);
  const d = Math.round((new Date(a.getFullYear(), a.getMonth(), a.getDate()) - new Date(n.getFullYear(), n.getMonth(), n.getDate())) / DAY);
  return d;
}

/** opts: { add(r) → Promise, onDone(), onState() (what's picked changed; see pending()), text() (the box's words, for a timer's name) } */
export function mountRemPicker(opts) {
  let mode = "timer", minutes = 15;
  const now0 = new Date();
  let day = new Date(now0.getFullYear(), now0.getMonth(), now0.getDate());
  let month = new Date(day.getFullYear(), day.getMonth(), 1);
  const later = new Date(Date.now() + 60 * 60000);
  let hour = later.getHours(), minute = Math.ceil(later.getMinutes() / 5) * 5 % 60, repeat = "";
  let dayPicked = false, timePicked = false, yearly = false, dp = null, summary = null;
  const REPS = [["", "Once"], ["day", "Every day"], ["weekdays", "Weekdays"], ["week", "Weekly"], ["month", "Monthly"], ["year", "Yearly"]];
  const card = h("div", { class: "rp-card", hidden: true });
  const close = () => { card.hidden = true; opts.onDone?.(); };

  function paint() {
    const seg = h("div", { class: "rp-seg" },
      h("button", { class: "rp-seg-btn" + (mode === "timer" ? " on" : ""), onClick: () => { mode = "timer"; paint(); opts.onState?.(); } }, h("span", { html: icon("timer", 14) }), "Timer"),
      h("button", { class: "rp-seg-btn" + (mode === "rem" ? " on" : ""), onClick: () => { mode = "rem"; paint(); opts.onState?.(); } }, h("span", { html: icon("bell", 14) }), "Reminder"),
      h("button", { class: "rp-seg-btn" + (mode === "count" ? " on" : ""), onClick: () => { mode = "count"; paint(); opts.onState?.(); } }, h("span", { html: icon("hourglass", 14) }), "Countdown"));
    const head = h("div", { class: "rp-head" }, seg, h("button", { class: "rp-x", "aria-label": "Close", html: icon("x", 13), onClick: close }));
    summary = null;
    card.replaceChildren(head, mode === "timer" ? timerBody() : mode === "count" ? countBody() : remBody());
  }
  function timerBody() {
    const w = wheel(Array.from({ length: 60 }, (_, i) => ({ value: i + 1, label: String(i + 1) })), minutes, (v) => { minutes = v; ends.textContent = endsAt(); });
    const ends = h("span", { class: "rp-sub" }, endsAt());
    function endsAt() { return "Ends at " + new Date(Date.now() + minutes * 60000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); }
    return h("div", { class: "rp-body" },
      h("div", { class: "rp-wheels" }, w.el, h("span", { class: "rp-unit" }, "min")),
      ends,
      h("button", { class: "rp-go", onClick: async () => { await opts.add({ due: Date.now() + minutes * 60000, text: (opts.text?.() || "").trim(), kind: "timer" }); opts.onSet?.(); close(); } }, "Start timer"));
  }
  // Reminder: the words go in the box at the bottom of the tab; here you pick the day and the time (both, before it can be set)
  function remBody() {
    const today = new Date(now0.getFullYear(), now0.getMonth(), now0.getDate());
    const cal = h("div", { class: "rp-cal" });
    function paintCal() {
      const first = new Date(month), startDow = (first.getDay() + 6) % 7; // weeks start on Monday
      const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
      const cells = [];
      for (let i = 0; i < startDow; i++) cells.push(h("span"));
      for (let d = 1; d <= days; d++) {
        const dt = new Date(month.getFullYear(), month.getMonth(), d), past = dt < today;
        cells.push(h("button", { class: "rp-day" + (dayPicked && dt.getTime() === day.getTime() ? " on" : "") + (dt.getTime() === today.getTime() ? " today" : ""), disabled: past,
          onClick: () => { day = dt; dayPicked = true; paintCal(); changed(); } }, String(d)));
      }
      cal.replaceChildren(
        h("div", { class: "rp-cal-head" },
          h("button", { class: "rp-nav", "aria-label": "Previous month", html: icon("chevronLeft", 14), disabled: month <= new Date(today.getFullYear(), today.getMonth(), 1), onClick: () => { month = new Date(month.getFullYear(), month.getMonth() - 1, 1); paintCal(); } }),
          h("span", {}, month.toLocaleDateString([], { month: "long", year: "numeric" })),
          h("button", { class: "rp-nav", "aria-label": "Next month", html: icon("chevronRight", 14), onClick: () => { month = new Date(month.getFullYear(), month.getMonth() + 1, 1); paintCal(); } })),
        h("div", { class: "rp-dow" }, ..."MTWTFSS".split("").map((c) => h("span", {}, c))),
        h("div", { class: "rp-days" }, ...cells));
    }
    paintCal();
    const touched = () => { if (!timePicked) { timePicked = true; time.classList.remove("unpicked"); changed(); } };
    const hw = wheel(Array.from({ length: 24 }, (_, i) => ({ value: i, label: pad(i) })), hour, (v) => { hour = v; touched(); changed(); }, { cls: "sm", onTouch: touched });
    const mw = wheel(Array.from({ length: 12 }, (_, i) => ({ value: i * 5, label: pad(i * 5) })), minute, (v) => { minute = v; touched(); changed(); }, { cls: "sm", onTouch: touched });
    const time = h("div", { class: "rp-time" + (timePicked ? "" : " unpicked"), title: "Scroll or click to pick the time" }, hw.el, h("span", { class: "rp-colon" }, ":"), mw.el);
    const reps = h("div", { class: "rp-reps" }, ...REPS.map(([v, l]) => h("button", { class: "rp-rep" + (repeat === v ? " on" : ""), onClick: (e) => { repeat = v; for (const b of reps.children) b.classList.toggle("on", b === e.currentTarget); changed(); } }, l)));
    summary = h("span", { class: "rp-sub" });
    changed();
    return h("div", { class: "rp-body" }, h("div", { class: "rp-when" }, cal, time), reps, summary);
  }
  // Countdown: the name goes in the box at the bottom; here the day (a time if you like), once or every year
  function countBody() {
    dp = datePicker({ at: new Date(Date.now() + 7 * DAY).setHours(9, 0, 0, 0), time: "none", unpicked: true, onChange: () => changed() });
    const reps = h("div", { class: "rp-reps" }, ...[["Once", false], ["Every year", true]].map(([l, v]) => h("button", { class: "rp-rep" + (yearly === v ? " on" : ""), onClick: (e) => { yearly = v; for (const b of reps.children) b.classList.toggle("on", b === e.currentTarget); changed(); } }, l)));
    summary = h("span", { class: "rp-sub" });
    changed();
    return h("div", { class: "rp-body" }, dp.el, reps, summary);
  }
  const due = () => { const d = new Date(day); d.setHours(hour, minute, 0, 0); return d.getTime(); };
  /** What's chosen in the card: { ready, item } when it can be set, else { ready: false, hint } */
  function pending() {
    if (card.hidden || mode === "timer") return null;
    if (mode === "rem") {
      if (!dayPicked && !timePicked) return { ready: false, hint: "Pick a day and a time" };
      if (!dayPicked) return { ready: false, hint: "Now pick a day" };
      if (!timePicked) return { ready: false, hint: "Now pick a time" };
      if (due() <= Date.now()) return { ready: false, hint: "That time has passed: pick a later one" };
      return { ready: true, label: new Date(due()).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" }) + " at " + pad(hour) + ":" + pad(minute) + (repeat ? ", " + REPS.find(([v]) => v === repeat)[1].toLowerCase() : ""),
        item: { due: due(), kind: "reminder", repeat: repeat || null } };
    }
    const { at, allDay, picked } = dp.get(), n = daysLeft(at);
    if (!picked) return { ready: false, hint: "Pick a day" };
    if (n < 0 || (!allDay && at <= Date.now())) return { ready: false, hint: "That day has passed: pick a later one" };
    const left = n === 0 ? "today" : n === 1 ? "tomorrow" : `in ${n} days`;
    return { ready: true, label: new Date(at).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" }) + (allDay ? "" : " at " + new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })) + ", " + left + (yearly ? ", every year" : ""),
      item: { kind: "countdown", at, allDay, repeat: yearly ? "year" : null } };
  }
  function changed() {
    const p = pending();
    if (summary && p) { summary.textContent = p.ready ? p.label : p.hint; summary.classList.toggle("todo", !p.ready); }
    opts.onState?.();
  }
  return {
    card,
    open(m = "timer") { mode = m; dayPicked = false; timePicked = false; yearly = false; minutes = 15; const t = new Date(Date.now() + 3600e3); day = new Date(t.getFullYear(), t.getMonth(), t.getDate()); month = new Date(day.getFullYear(), day.getMonth(), 1); hour = t.getHours(); minute = Math.ceil(t.getMinutes() / 5) * 5 % 60; if (minute === 0 && t.getMinutes() > 55) hour = (hour + 1) % 24; repeat = ""; card.hidden = false; paint(); opts.onState?.(); },
    close, isOpen: () => !card.hidden, mode: () => mode, pending,
    /** Enter while something is missing: the hint in the card says so */
    nudge() { if (!summary) return; summary.classList.remove("nudge"); void summary.offsetWidth; summary.classList.add("nudge"); },
  };
}
