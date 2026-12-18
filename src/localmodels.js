/* The AI on this PC: the four models Soleth offers, how well each fits this computer, and download / use / remove.
   One list, used in Soleth's first "How should I think?" question (compact) and in Settings → AI (full). */
import { h } from "./ui.js";
import { icon } from "./icons.js";

let info = null, loading = null;
const subs = new Set();
const notify = () => { for (const fn of [...subs]) fn(info); };
window.api.local?.onChange?.((i) => { info = i; notify(); });
/** The latest state, loaded once (force = look at the PC again). */
export function localInfo(force) {
  if (!loading || force) loading = window.api.local.info(!!force).then((i) => { info = i; notify(); return i; }).catch(() => info);
  return loading;
}
export const lastLocalInfo = () => info;
/** Calls fn now (if known) and on every change, while el is on the page. */
export function onLocal(el, fn) {
  const sub = (i) => { if (!el.isConnected && seen) { subs.delete(sub); return; } if (el.isConnected) seen = true; fn(i); };
  let seen = false;
  subs.add(sub);
  if (info) fn(info); else localInfo();
  requestAnimationFrame(() => { if (el.isConnected) seen = true; });
  return () => subs.delete(sub);
}

const gb = (n) => (n >= 9.95e9 ? Math.round(n / 1e9) : (n / 1e9).toFixed(1)) + " GB";
const gib = (n) => Math.round(n / 1024 ** 3) + " GB";
export function pcLine(i) {
  if (!i?.hw) return "";
  const parts = [`${gib(i.hw.ram)} memory`];
  if (i.hw.gpu) parts.push(`${i.hw.gpu.name.replace(/\s*\((TM|R)\)/gi, "").replace(/ Laptop GPU$/, " Laptop")} with ${gib(i.hw.gpu.vram)}`);
  else parts.push(i.hw.igpu ? "built-in graphics only" : "no graphics card found");
  if (i.hw.disk != null) parts.push(`${gb(i.hw.disk)} free on the disk`);
  return "Your PC: " + parts.join(", ");
}
const nameOf = (i, id) => i?.models?.find((m) => m.id === id)?.name || "";

/**
 * The model rows. compact: for Soleth's small window (no descriptions, no Remove).
 * onUsed(id): after you pick one that's ready (Soleth then thinks with it). pick: every ready model shows "Use".
 * brainLocal: Soleth answers with the AI on this PC right now (else the one picked here is "Selected", not "In use").
 */
// focus: only the best pick for this PC (and any already downloaded), the other sizes one click away
export function modelList({ compact = false, onUsed, pick = false, brainLocal = true, focus = false } = {}) {
  const el = h("div", { class: "lai-list" + (compact ? " compact" : "") });
  let showAll = !focus;
  const busy = new Set(); // buttons pressed, waiting for an answer
  const act = async (id, fn) => { busy.add(id); paint(info); try { await fn(); } finally { busy.delete(id); paint(info); } };
  function row(m, i) {
    const active = i.active === m.id || (!i.active && i.models.filter((x) => x.installed)[0]?.id === m.id);
    const using = m.installed && active && i.on && i.builtin && !pick; // pick: Soleth's first question, where every ready model offers "Use"
    let action;
    if (m.downloading) {
      const pct = Math.min(100, (m.downloading.done / m.downloading.total) * 100);
      action = h("div", { class: "lai-dl" },
        h("div", { class: "lai-bar" }, h("i", { style: { width: pct.toFixed(1) + "%" } })),
        h("span", { class: "lai-dl-text" }, `${gb(m.downloading.done)} of ${gb(m.downloading.total)}`),
        h("button", { class: "lai-x", title: "Stop the download", "aria-label": "Stop the download", html: icon("x", 12), onClick: () => window.api.local.cancel(m.id) }));
    } else if (m.installed) {
      action = h("div", { class: "lai-acts" },
        using ? h("span", { class: "lai-inuse", title: brainLocal ? "Soleth thinks with this one" : "Soleth uses it when you pick “On this PC” above" }, brainLocal ? "In use" : "Selected")
          : h("button", { class: "btn btn-sm" + (pick ? " btn-primary" : ""), disabled: busy.has(m.id), onClick: () => act(m.id, async () => { await window.api.local.use(m.id); onUsed?.(m.id); }) }, "Use"),
        !compact && m.source !== "lmstudio" ? h("button", { class: "btn btn-ghost btn-sm", disabled: busy.has(m.id), title: `Delete it from this PC (frees ${gb(m.bytes)})`, onClick: () => act(m.id, () => window.api.local.remove(m.id)) }, "Remove") : null);
    } else {
      const no = m.fit.level === "no";
      action = h("button", { class: "btn btn-sm" + (m.recommended ? " btn-primary" : ""), disabled: no || busy.has(m.id) || !i.engine, title: no ? m.fit.text : `Download ${gb(m.bytes)} from Hugging Face`,
        onClick: () => act(m.id, () => window.api.local.download(m.id)) }, "Download");
    }
    const meta = [
      h("span", {}, m.tier),
      h("span", {}, gb(m.bytes)),
      m.speed ? h("span", { title: "Measured on this PC" }, `about ${m.speed} words a second`) : null,
    ];
    return h("div", { class: "lai-row" + (using ? " on" : "") },
      h("div", { class: "lai-text" },
        h("div", { class: "lai-name" }, h("b", {}, m.name), h("span", { class: "lai-meta" }, ...meta)),
        !compact ? h("div", { class: "lai-blurb" }, m.blurb) : null,
        h("div", { class: "lai-fit " + m.fit.level }, m.fit.text + (m.recommended && !m.installed ? ". Best pick for your PC" : "")),
        m.source === "lmstudio" ? h("div", { class: "lai-note" }, "Uses the copy LM Studio already downloaded") : null,
        m.error ? h("div", { class: "lai-err" }, m.error) : null),
      action);
  }
  function paint(i) {
    if (!i) { el.replaceChildren(h("div", { class: "lai-wait" }, "Looking at your PC…")); return; }
    if (!i.engine) { el.replaceChildren(h("div", { class: "lai-err" }, "The AI engine is missing from Soleth's folder. Reinstall Soleth to get it back.")); return; }
    const main = i.models.filter((m) => m.recommended || m.installed || m.downloading);
    if (!main.length && i.models.length) main.push(i.models.find((m) => m.fit.level !== "no") || i.models[0]);
    const rest = i.models.filter((m) => !main.includes(m));
    const toggle = rest.length && focus ? h("button", { class: "link-btn lai-more", onClick: () => { showAll = !showAll; paint(info); } },
      showAll ? "Fewer sizes" : `Other sizes (${rest.length})`) : null;
    el.replaceChildren(h("div", { class: "lai-pc" }, pcLine(i)), ...(showAll ? i.models : main).map((m) => row(m, i)), toggle || "");
  }
  onLocal(el, paint);
  paint(info);
  return el;
}

/** Settings only: the on/off switch, what it's doing now, and when it rests by itself. */
export function powerRow({ row }) {
  const wrap = h("div", { class: "lai-power" });
  const paint = (i) => {
    if (!i) return;
    const installed = i.models.filter((m) => m.installed);
    if (!installed.length) { wrap.replaceChildren(); return; }
    const input = h("input", { type: "checkbox", checked: i.on, "aria-label": "AI on this PC", disabled: !installed.length });
    input.addEventListener("change", () => window.api.local.power(input.checked));
    const name = nameOf(i, i.running) || nameOf(i, i.active) || installed[0]?.name || "";
    const st = !installed.length ? "Download a model below first."
      : !i.on ? "Off. Your graphics card is free for games and other apps."
      : i.state === "loading" ? `Starting ${name}…`
      : i.state === "on" ? `${name} is running. It rests by itself when you don't use it.`
      : i.state === "error" ? i.error || "It stopped unexpectedly."
      : `${name} is ready. It starts when you ask something (that takes a few seconds).`;
    const idle = h("select", { class: "input ai-select lai-idle", "aria-label": "Rest after" },
      ...[[5, "5 minutes"], [15, "15 minutes"], [30, "30 minutes"], [60, "1 hour"], [0, "Never"]].map(([v, label]) => h("option", { value: v, selected: v === i.idleMin }, label)));
    idle.addEventListener("change", () => window.api.local.idle(Number(idle.value)));
    wrap.replaceChildren(
      row("AI on this PC", h("span", { class: i.state === "error" && i.on ? "lai-err" : "" }, st), h("label", { class: "switch" }, input, h("span", { class: "track" }))),
      i.on && installed.length ? row("Rest after", "Frees the graphics card when you haven't asked anything for this long. It wakes up again by itself.", idle) : null);
  };
  onLocal(wrap, paint);
  return wrap;
}
