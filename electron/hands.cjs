// Soleth's screen hands: look at the screen, click, type, press keys, scroll, bring a window forward.
// Every AI that can use tools gets them from the same place (glance-bridge.cjs → this file → glance-helper.exe),
// only after the user allowed it, with a "using your screen" strip and Stop in Soleth, and a log of every step
// (userData/screen-log.txt).
// Positions: the AI sees a picture of one screen (at most 1456 px wide) and gives positions in that picture;
// they're turned into real screen pixels here, so display scaling and several screens just work.
// Hard rules (whatever the AI says): never typing or pressing keys into Soleth itself, nothing in password
// managers or banking apps, and never the "send" shortcuts in a mail app (sending is the user's click).
const { app, screen, nativeImage, shell } = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

let deps = null; // { shot(rect, file), act(cmd), ui(cmd), shield(on), working(asker, text), activityRect() }
let lastLook = null; // { rect (real pixels), k (real px per picture px), w, h }
const stopped = new Set(); // askers who pressed Stop (until their next message)

function init(d) { deps = d; }
const logFile = () => path.join(app.getPath("userData"), "screen-log.txt");
function log(asker, what) { try { fs.appendFileSync(logFile(), `${new Date().toISOString()}  ${asker}  ${what}\n`); } catch {} }

const PRIVATE = /password|passwort|kennwort|1password|bitwarden|keepass|lastpass|dashlane|online.?banking|sparkasse|volksbank|commerzbank|deutsche bank|\bing\b|n26|paypal|revolut|bank of|chase\.com/i;
const MAIL = /gmail|outlook|mail|thunderbird|proton/i;
const SEND_KEYS = /^(ctrl\+enter|ctrl\+return|alt\+s|ctrl\+shift\+enter)$/i;
const isGlance = (proc) => /^(soleth|glance|electron)$/i.test(proc || "");
// A terminal or the Run box: whatever is typed there runs when Enter (or OK) is pressed, without the checks Claude's own
// command tool goes through. So there Enter always asks, showing what was typed, and typed text can't carry its own Enter.
const SHELL_PROC = /^(cmd|powershell|powershell_ise|pwsh|windowsterminal|windows terminal|openconsole|conhost|wt|bash|wsl|mintty|ubuntu[\w.]*|debian|kali\w*|git-bash)$/i;
const RUN_TITLE = /^(run|ausführen|exécuter|ejecutar|esegui|uitvoeren|executar|uruchamianie|çalıştır)$/i;
const isShell = (proc, title) => String(proc || "").split(/\s*\|\s*/).some((p) => SHELL_PROC.test(p.replace(/\.exe$/i, "").trim()))
  || (/explorer/i.test(proc || "") && RUN_TITLE.test(String(title || "").trim()));
const ENTER_KEYS = /^(enter|return|numpadenter|ctrl\+enter|ctrl\+return|shift\+enter|shift\+return|alt\+enter)$/i;
const lastTyped = new Map(); // asker -> the last text typed or filled in (shown on the "run this?" card)
async function shellEnter(ask, asker, f) {
  const t = (lastTyped.get(asker) || "").trim();
  return cardFor(ask, "Should I run this in " + where2(f?.title, f?.proc) + "?", "A command typed here runs right away",
    t ? "Command: " + (t.length > 300 ? t.slice(0, 299) + "…" : t) : "Whatever is on the command line now. Soleth asks every time.");
}
// Opening: program files, scripts and download links are the user's step (the AI's own command tool asks for those)
const RUNNABLE = /\.(exe|msi|msix|msixbundle|appx|appxbundle|bat|cmd|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|scr|com|pif|jar|reg|hta|cpl|inf)$/i;
const DOWNLOAD_URL = /^https?:\/\/[^\s?#]+\.(exe|msi|msix|appx|zip|7z|rar|iso|img|bat|cmd|ps1|vbs|scr|jar|dmg|apk)(?:[?#]|$)/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function front() { return deps.act("front"); }

/** A picture of the screen the user is working on (or screen N), plus what's where. */
async function look(args = {}) {
  const displays = screen.getAllDisplays();
  let d = args.screen ? displays[Number(args.screen) - 1] : null;
  if (!d) {
    const r = deps.activityRect?.();
    const rr = r ? screen.screenToDipRect(null, r) : null;
    d = rr ? screen.getDisplayNearestPoint({ x: Math.round(rr.x + rr.width / 2), y: Math.round(rr.y + rr.height / 2) }) : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  }
  const rect = screen.dipToScreenRect(null, d.bounds);
  const file = path.join(app.getPath("temp"), `glance-hands-${Date.now()}.jpg`);
  let ok = false;
  try { await deps.shield(true); ok = await deps.shot(rect, file); } finally { deps.shield(false); }
  if (!ok) return { error: "Couldn't take a picture of the screen." };
  let img = nativeImage.createFromBuffer(fs.readFileSync(file)); fs.unlink(file, () => {});
  const { width, height } = img.getSize();
  const big = Math.max(width, height);
  if (big > 1456) img = img.resize({ width: Math.round(width * 1456 / big), height: Math.round(height * 1456 / big), quality: "good" });
  const sz = img.getSize();
  lastLook = { rect, k: width / sz.width, w: sz.width, h: sz.height };
  const f = await front();
  const n = displays.length, idx = displays.findIndex((x) => x.id === d.id) + 1;
  return {
    image: img.toJPEG(80).toString("base64"),
    text: `Screen ${idx} of ${n}, shown ${sz.width}×${sz.height}. Give positions for click and scroll in these picture pixels (x from the left, y from the top).` +
      (f?.proc ? ` In front: ${f.proc} “${f.title}”.` : "") + (n > 1 ? ` For another screen use screen_look with "screen": 1…${n}.` : ""),
  };
}

const real = (x, y) => {
  if (!lastLook) return null;
  const px = Math.round(lastLook.rect.x + Math.max(0, Math.min(lastLook.w, Number(x))) * lastLook.k);
  const py = Math.round(lastLook.rect.y + Math.max(0, Math.min(lastLook.h, Number(y))) * lastLook.k);
  return Number.isFinite(px) && Number.isFinite(py) ? { px, py } : null;
};
const after = (r, what) => (r?.ok ? { text: `Done: ${what}. In front now: ${r.proc || "?"} “${r.title || ""}”. Check the result (screen_read, or screen_look for pictures) before the next step.` }
  : { error: `That didn't work (${r?.note || "no answer from Windows"}).` });

/** One action. `asker` is who asked (for the strip, the log and Stop); `ask` shows an Allow card in their chat. */
async function run(asker, tool, a = {}, ask = null) {
  if (stopped.has(asker)) return { error: "The user pressed Stop. Don't do anything more on the screen; tell them briefly where you got to." };
  if (tool === "screen_read") return screenRead(asker, a);
  if (tool === "screen_do") return screenDo(asker, a, ask);
  if (tool === "screen_look") { const r = await look(a); if (!r.error) { deps.working(asker, "Looking at your screen"); log(asker, "look"); } return r; }
  const f = await front();
  if (tool === "screen_focus") {
    const t = String(a.window || "").trim();
    if (!t) return { error: "Say which window (part of its title)." };
    if (PRIVATE.test(t)) return { error: "Soleth doesn't use password managers or banking apps. Ask the user to do that part." };
    deps.working(asker, `Bringing “${t}” forward`); log(asker, `focus "${t}"`);
    return after(await deps.act("focus " + t.replace(/[\r\n]/g, " ")), `brought “${t}” forward`);
  }
  if (PRIVATE.test(`${f?.proc} ${f?.title}`)) return { error: `${f.proc} “${f.title}” looks like a password manager or a banking page: Soleth doesn't act there. Ask the user to do this part.` };
  if (tool === "screen_click" || tool === "screen_scroll") {
    const p = real(a.x, a.y);
    if (!p) return { error: "Look at the screen first (screen_look), then give a position in that picture." };
    if (tool === "screen_click") {
      const b = ["left", "right", "middle"].includes(a.button) ? a.button : "left", n = a.double ? 2 : 1;
      deps.working(asker, `${n === 2 ? "Double-clicking" : b === "right" ? "Right-clicking" : "Clicking"} at ${Math.round(a.x)}, ${Math.round(a.y)}`);
      log(asker, `click ${b} x${n} at picture ${a.x},${a.y} = screen ${p.px},${p.py} (in front: ${f?.proc} "${f?.title}")`);
      deps.passThrough?.(true);
      try { return after(await deps.act(`click ${p.px} ${p.py} ${b} ${n}`), `${b} click${n === 2 ? " (double)" : ""} at ${a.x}, ${a.y}`); } finally { deps.passThrough?.(false); }
    }
    const notches = Math.max(1, Math.min(30, Math.round(Number(a.amount) || 5))) * (a.direction === "up" ? 1 : -1);
    deps.working(asker, `Scrolling ${a.direction === "up" ? "up" : "down"}`); log(asker, `scroll ${notches} at ${p.px},${p.py}`);
    deps.passThrough?.(true);
    try { return after(await deps.act(`scroll ${p.px} ${p.py} ${notches}`), `scrolled ${a.direction === "up" ? "up" : "down"}`); } finally { deps.passThrough?.(false); }
  }
  // typing and keys go to the window in front: never Soleth itself (that would be Soleth's own chat)
  if (isGlance(f?.proc)) return { error: "Soleth's own window is in front, so typing would go into Soleth's chat. Click the place to type into first (or screen_focus the window)." };
  if (tool === "screen_type") {
    const t = String(a.text ?? "");
    if (!t) return { error: "Nothing to type." };
    if (t.length > 20000) return { error: "That's too much to type at once; split it up." };
    if (isShell(f?.proc, f?.title) && /[\r\n]/.test(t)) return { error: "In a terminal or the Run box, type the command without a line break, then press enter as its own step (the user is asked first)." };
    lastTyped.set(asker, t);
    const file = path.join(app.getPath("temp"), `glance-type-${Date.now()}.txt`);
    fs.writeFileSync(file, t, "utf8");
    deps.working(asker, `Typing in ${f?.proc || "the window in front"}`); log(asker, `type ${t.length} chars into ${f?.proc} "${f?.title}"`);
    try { return after(await deps.act("type " + file), `typed ${t.length} characters`); } finally { fs.unlink(file, () => {}); }
  }
  if (tool === "screen_key") {
    const k = String(a.keys || "").toLowerCase().replace(/\s+/g, "");
    if (!k) return { error: "Which keys?" };
    if (SEND_KEYS.test(k) && MAIL.test(`${f?.proc} ${f?.title}`)) return { error: "That would send the email. Sending is the user's step: tell them it's ready to check and send." };
    if (RISKY_KEYS.test(k) && !(await cardFor(ask, "Should I press " + k + " in " + where2(f?.title, f?.proc) + "?", "This key can delete or close something"))) return { error: "The user said no to pressing " + k + ". Don't try another way." };
    if (ENTER_KEYS.test(k) && isShell(f?.proc, f?.title) && !(await shellEnter(ask, asker, f))) return { error: "The user said no to running that command. Don't try another way." };
    deps.working(asker, `Pressing ${k}`); log(asker, `keys ${k} in ${f?.proc} "${f?.title}"`);
    return after(await deps.act("keys " + k), `pressed ${k}`);
  }
  return { error: "Unknown screen tool " + tool };
}

/* ---------- The screen as a list (screen_read / screen_do) ----------
   Windows describes most apps' buttons, fields, menus and links to screen readers (UI Automation). Reading that is
   much faster than a picture, and "press Save" can't miss by a few pixels. The AI reads the list once, then sends a
   short plan; before every step Soleth reads the list again and finds the item by its name, so a step never lands on
   something that moved. A plan stops at the first thing that doesn't match. Steps that send, delete, pay and the
   like never run inside a plan: each gets its own Allow card (never covered by "Allow all"). */
const RISKY_NAME = /\b(send|delete|remove|download|install|uninstall|run|open file|save to|erase|discard|trash|pay|buy|purchase|order|checkout|check out|submit|post|publish|tweet|share|transfer|sell|subscribe|unsubscribe|uninstall|format|empty|confirm|sign|book now|place order|reply all|forward|accept|decline|archive|block|report|log ?out|sign ?out)\b/i;
const RISKY_KEYS = /^(delete|del|shift\+delete|shift\+del|alt\+f4|ctrl\+enter|ctrl\+return|ctrl\+shift\+enter|alt\+s|ctrl\+d|ctrl\+shift\+d)$/i;
let seen = { items: [] }; // the list the AI saw last (its numbers point into this)
let uiChain = Promise.resolve(); // one list or step at a time (the helper keeps one list)
const one = (fn) => { const p = uiChain.then(fn, fn); uiChain = p.catch(() => {}); return p; };

async function readList(title) {
  let r = await deps.ui("list" + (title ? " " + String(title).replace(/[\r\n]/g, " ") : ""));
  // apps built on Chrome turn their descriptions on only when something asks: ask once more
  if (r?.ok && !(r.items || []).length) { await sleep(400); r = await deps.ui("list" + (title ? " " + title : "")); }
  return r;
}
function describe(it) {
  let s = it.n + " " + it.role + (it.name ? " “" + it.name + "”" : "");
  if (it.password) s += " (password field)";
  if (it.value !== undefined) s += " = “" + it.value + "”";
  const flags = [it.on === true && "on", it.on === false && /check|radio/.test(it.role) && "off", it.selected && "selected", it.open && "open", it.off && "greyed out", it.focus && "has the cursor"].filter(Boolean);
  return flags.length ? s + " (" + flags.join(", ") + ")" : s;
}
function listText(r) {
  const items = r.items || [];
  const head = (r.app && r.app !== r.proc ? "Window: " : "In front: ") + (r.app || r.proc || "?") + " “" + (r.window || r.title || "") + "”.";
  if (!items.length) return head + " This app doesn't describe its buttons to Windows (games and some apps don't). Use screen_look and screen_click for it.";
  return head + " " + items.length + " items, top to bottom" + (r.more ? " (" + r.more + " more not shown: scroll or open the part you need)" : "") + ":\n" +
    items.map(describe).join("\n");
}
const norm = (s) => String(s || "").toLowerCase().replace(/[\u2026.:]+$/, "").replace(/\s+/g, " ").trim();
const FIELD = /edit|document|combo/;
// Which item in the fresh list is the one the AI means: by number (from the list it saw, matched by name and kind)
// or by name. null with a reason when it isn't clear.
function find(items, target, want) {
  if (typeof target === "number" || /^\d+$/.test(String(target ?? "").trim())) {
    const n = Number(target), old = seen.items[n - 1];
    if (!old) return { why: "there's no item " + n + " in the list you read" };
    const same = items.filter((x) => x.role === old.role && x.name === old.name);
    if (!same.length) return { why: "item " + n + " (" + old.role + " “" + old.name + "”) isn't there any more" };
    // several with the same name: the one nearest to where it was
    same.sort((a, b) => Math.hypot(a.x - old.x, a.y - old.y) - Math.hypot(b.x - old.x, b.y - old.y));
    return { it: same[0] };
  }
  const t = norm(target);
  if (!t) return { why: "say which item (its number or name)" };
  const ok = (x) => (want === "fill" ? FIELD.test(x.role) : true);
  for (const test of [(x) => norm(x.name) === t, (x) => norm(x.name).startsWith(t), (x) => norm(x.name).includes(t)]) {
    const m = items.filter((x) => ok(x) && test(x));
    if (m.length === 1) return { it: m[0] };
    if (m.length > 1) { const e = m.filter((x) => !x.off); if (e.length === 1) return { it: e[0] }; return { why: "“" + target + "” matches " + m.length + " items (" + m.slice(0, 5).map((x) => x.n).join(", ") + "): use the number" }; }
  }
  return { why: "nothing called “" + target + "” is on the screen now" };
}
const where2 = (title, proc) => { const t = String(title || "").trim(); return t ? "“" + (t.length > 48 ? t.slice(0, 47) + "…" : t) + "”" : proc || "the app"; };
async function cardFor(ask, title, why, detail) {
  if (!ask) return false;
  return !!(await ask({ kind: "screen-risky", risky: true, risk: "danger", question: true, title, why, detail: detail || "This can't be taken back, so Soleth asks every time." }));
}
// Brings a window forward; waits for it to settle only if it really had to move (nothing is pressed when it's already in front)
async function focusWin(win) {
  const r = await deps.act("focus " + win);
  if (r?.ok && !/already in front/.test(r.note || "")) await sleep(250);
  return r;
}
// Before asking about a button: the pointer goes onto it, so you see exactly which one (its window comes forward)
async function pointAt(it, win) {
  if (!(it.w > 0 && it.h > 0)) return false;
  if (win) await focusWin(win);
  const r = await deps.act("move " + Math.round(it.x + it.w / 2) + " " + Math.round(it.y + it.h / 2));
  return !!r?.ok;
}
// Soleth's own window in front (the chat): the app you were in comes back first
async function backToApp() {
  const f = await front();
  if (isGlance(f?.proc) && deps.lastApp?.()) { await deps.act("focus " + deps.lastApp()); await sleep(300); return front(); }
  return f;
}

async function screenRead(asker, a) {
  const f = a.window ? await front() : await backToApp();
  if (a.window && PRIVATE.test(String(a.window))) return { error: "Soleth doesn't use password managers or banking apps. Ask the user to do that part." };
  const r = await one(() => readList(a.window));
  if (!r?.ok) return { error: "Couldn't read the screen (" + (r?.note || "no answer") + "). Use screen_look instead." };
  if (PRIVATE.test((r.app || r.proc || "") + " " + (r.window || ""))) return { error: (r.app || r.proc || "") + " “" + (r.window || "") + "” looks like a password manager or a banking page: Soleth doesn't act there. Ask the user to do this part." };
  seen = r;
  deps.working(asker, "Reading your screen"); log(asker, "read " + (r.items || []).length + " items in " + (r.app || r.proc) + " \"" + (r.window || "") + "\"" + (f ? "" : ""));
  return { text: listText(r) + ((r.items || []).length ? "\n\nAct with screen_do (numbers or names from this list). Use screen_look only when you need to see pictures, colours or where things are." : "") };
}

async function screenDo(asker, a, ask) {
  const steps = Array.isArray(a.steps) ? a.steps.slice(0, 15) : [];
  if (!steps.length) return { error: "Give the steps, e.g. [{\"do\":\"fill\",\"target\":\"Search\",\"text\":\"cats\"},{\"do\":\"key\",\"text\":\"enter\"}]." };
  const win = a.window ? String(a.window).replace(/[\r\n]/g, " ").trim() : ""; // a window by title: presses and fills work without bringing it forward
  if (win && PRIVATE.test(win)) return { error: "Soleth doesn't use password managers or banking apps. Ask the user to do that part." };
  const done = [];
  let problem = "";
  for (const [i, st] of steps.entries()) {
    if (stopped.has(asker)) { problem = "the user pressed Stop"; break; }
    const what = String(st.do || "").toLowerCase();
    if (win && (what === "key" || what === "type")) { const r = await focusWin(win); if (!r?.ok) { problem = "couldn't bring “" + win + "” forward"; break; } }
    // (a named window: keys and typing have just brought it forward; presses and fills reach it where it is)
    const f = !win ? await backToApp() : (what === "key" || what === "type") && process.env.GLANCE_HANDS_DRY !== "1" ? await front() : { proc: seen.app || "", title: seen.window || win };
    if (PRIVATE.test((f?.proc || "") + " " + (f?.title || ""))) { problem = (f.proc || "") + " looks like a password manager or a banking page: Soleth doesn't act there"; break; }
    if (what === "wait") { await sleep(Math.max(100, Math.min(3000, Number(st.ms) || 800))); done.push("waited"); continue; }
    if (what === "key") {
      const k = String(st.text || st.keys || "").toLowerCase().replace(/\s+/g, "");
      if (!k) { problem = "step " + (i + 1) + ": which keys?"; break; }
      if (isGlance(f?.proc)) { problem = "Soleth's own window is in front"; break; }
      if (SEND_KEYS.test(k) && MAIL.test((f?.proc || "") + " " + (f?.title || ""))) { problem = "that key would send the email: sending is the user's step"; break; }
      if (RISKY_KEYS.test(k) && !(await cardFor(ask, "Should I press " + k + " in " + where2(f?.title, f?.proc) + "?", "This key can delete or close something"))) { problem = "the user said no to pressing " + k; break; }
      if (ENTER_KEYS.test(k) && isShell(f?.proc, f?.title) && !(await shellEnter(ask, asker, f))) { problem = "the user said no to running that command"; break; }
      deps.working(asker, "Pressing " + k); log(asker, "plan key " + k + " in " + f?.proc);
      const r = await deps.act("keys " + k);
      if (!r?.ok) { problem = "pressing " + k + " didn't work (" + (r?.note || "no answer") + ")"; break; }
      done.push("pressed " + k); await sleep(250); continue;
    }
    if (what === "type") {
      const t = String(st.text ?? "");
      if (!t) { problem = "step " + (i + 1) + ": nothing to type"; break; }
      if (isGlance(f?.proc)) { problem = "Soleth's own window is in front"; break; }
      if (isShell(f?.proc, f?.title) && /[\r\n]/.test(t)) { problem = "in a terminal or the Run box, type the command without a line break, then press enter as its own step (the user is asked first)"; break; }
      lastTyped.set(asker, t);
      const file = path.join(app.getPath("temp"), "glance-type-" + Date.now() + ".txt"); fs.writeFileSync(file, t, "utf8");
      deps.working(asker, "Typing in " + (f?.proc || "the app")); log(asker, "plan type " + t.length + " chars in " + f?.proc);
      try { const r = await deps.act("type " + file); if (!r?.ok) { problem = "typing didn't work (" + (r?.note || "no answer") + ")"; break; } } finally { fs.unlink(file, () => {}); }
      done.push("typed " + t.length + " characters"); continue;
    }
    if (what !== "press" && what !== "fill" && what !== "focus") { problem = "step " + (i + 1) + ": unknown step “" + what + "” (use press, fill, key, type or wait)"; break; }
    // press / fill / focus an item: read the screen again and find it
    const fresh = await one(() => readList(win));
    if (!fresh?.ok) { problem = "couldn't read the screen (" + (fresh?.note || "no answer") + ")"; break; }
    const hit = find(fresh.items || [], st.target, what);
    if (!hit.it) { problem = "step " + (i + 1) + ": " + hit.why; seen = fresh; break; }
    const it = hit.it, label = it.role + " “" + it.name + "”";
    if (it.off) { problem = label + " is greyed out"; seen = fresh; break; }
    if (what === "fill") {
      if (it.password) { problem = label + " is a password field: Soleth never types passwords. Ask the user to fill it in"; break; }
      if (!FIELD.test(it.role)) { problem = label + " isn't a text field"; break; }
      if (isShell(fresh.app + "|" + fresh.proc, fresh.window) && /[\r\n]/.test(String(st.text ?? ""))) { problem = "in a terminal or the Run box, fill in the command without a line break, then press enter as its own step"; break; }
      lastTyped.set(asker, String(st.text ?? ""));
      const file = path.join(app.getPath("temp"), "glance-fill-" + Date.now() + ".txt"); fs.writeFileSync(file, String(st.text ?? ""), "utf8");
      deps.working(asker, "Filling in " + (it.name || "a field")); log(asker, "plan fill " + label + " in " + (fresh.app || fresh.proc));
      let r;
      try { r = await one(() => deps.ui("act " + it.n + " set " + file)); } finally { fs.unlink(file, () => {}); }
      if (!r?.ok) { problem = "filling in " + label + " didn't work (" + (r?.note || "no answer") + ")"; seen = fresh; break; }
      done.push("filled in " + label); continue;
    }
    if (what === "focus") {
      const r = await one(() => deps.ui("act " + it.n + " focus"));
      if (!r?.ok) { problem = "couldn't put the cursor in " + label + " (" + (r?.note || "") + ")"; break; }
      done.push("put the cursor in " + label); continue;
    }
    // press: risky names get their own card
    if (isShell(fresh.app + "|" + fresh.proc, fresh.window) && !/^(cancel|abbrechen|annuler|cancelar|annulla|annuleren|browse.*|durchsuchen.*)$/i.test(it.name.trim())) {
      // the Run box's OK (or a terminal's button): runs what's typed
      const shown = await pointAt(it, win);
      if (!(await shellEnter(ask, asker, { proc: fresh.app || fresh.proc, title: fresh.window }))) { problem = "the user said no to running that command"; break; }
      if (shown) log(asker, "asked before pressing " + label + " in a terminal or the Run box");
    } else if (RISKY_NAME.test(it.name)) {
      const shown = await pointAt(it, win);
      log(asker, "plan asks before pressing " + label + (shown ? " (pointer on it)" : ""));
      if (!(await cardFor(ask, "Should I press “" + it.name + "”?", "This can send, delete, pay or post something",
        "In " + where2(fresh.window, fresh.app || fresh.proc) + "." + (shown ? " The mouse is on it." : "") + " Soleth asks every time."))) { problem = "the user said no to pressing " + label; break; }
    }
    if (/^(send)$/i.test(it.name.trim()) && MAIL.test((fresh.app || fresh.proc || "") + " " + (fresh.window || ""))) { problem = "that would send the email: sending is the user's step"; break; }
    deps.working(asker, "Pressing " + (it.name || it.role)); log(asker, "plan press " + label + " in " + (fresh.app || fresh.proc) + " \"" + (fresh.window || "") + "\"");
    const r = await one(() => deps.ui("act " + it.n + " press"));
    if (!r?.ok) { problem = "pressing " + label + " didn't work (" + (r?.note || "no answer") + ")"; seen = fresh; break; }
    done.push("pressed " + label + (/window opened/.test(r.note || "") ? " (a window opened)" : ""));
  }
  await sleep(300);
  const now = await one(() => readList(win));
  if (now?.ok) seen = now;
  const head = problem ? "Stopped at step " + (done.length + 1) + ": " + problem + "." + (done.length ? " Done before that: " + done.join("; ") + "." : "")
    : "Done: " + done.join("; ") + ".";
  return { text: head + "\n\nThe screen now (numbers changed, use these):\n" + (now?.ok ? listText(now) : "(couldn't read it: " + (now?.note || "") + ")") };
}

/* ---------- Basic actions, for AIs without screen tools (the AI on this PC writes [open:], [type:], [key:]) ----------
   Open an app, a web page, a file or a folder; then type or press keys in what's in front (if Soleth's chat is in
   front, the app you were in before comes back first). The user allowed them on a card in the chat first. */
const FOLDERS = { downloads: "downloads", documents: "documents", desktop: "desktop", pictures: "pictures", music: "music", videos: "videos" };
function where(t) {
  const k = t.toLowerCase().replace(/^(my|the)\s+/, "").replace(/\s+folder$/, "");
  if (FOLDERS[k]) return app.getPath(FOLDERS[k]);
  const p = t.replace(/^~(?=[\\/])/, app.getPath("home")).replace(/%([^%]+)%/g, (_m, v) => process.env[v] || _m);
  return /^[a-z]:[\\/]|^\\\\/i.test(p) && fs.existsSync(p) ? p : null;
}
async function openThing(asker, raw) {
  const t = String(raw || "").trim().replace(/^["']|["']$/g, "");
  if (!t) return { ok: false, why: "nothing to open" };
  if (PRIVATE.test(t)) return { ok: false, why: "Soleth doesn't open password managers or banking apps for an AI" };
  const before = await front();
  deps.working(asker, `Opening ${t}`); log(asker, `open "${t}"`);
  const dry = process.env.GLANCE_HANDS_DRY === "1";
  const path0 = where(t);
  if (DOWNLOAD_URL.test(/^www\./i.test(t) ? "https://" + t : t)) return { ok: false, why: "that link downloads a file: downloading is the user's step" };
  // (a bare app name like "notepad" or "notepad.exe" is fine: Windows finds it among installed apps)
  if ((path0 && RUNNABLE.test(path0)) || (!path0 && RUNNABLE.test(t) && !/^[\w .+-]+\.exe$/i.test(t)))
    return { ok: false, why: "that starts a program file or script: the user opens those themselves" };
  if (/^https?:\/\//i.test(t) || /^www\./i.test(t)) { if (!dry) await shell.openExternal(/^www\./i.test(t) ? "https://" + t : t); }
  else if (path0) { if (!dry) { const e = await shell.openPath(path0); if (e) return { ok: false, why: e }; } }
  else if (/^[\w .+-]{1,40}$/.test(t)) { if (!dry) spawn("cmd.exe", ["/d", "/c", "start", '""', `"${t}"`], { windowsHide: true, windowsVerbatimArguments: true, detached: true, stdio: "ignore" }).unref(); }
  else return { ok: false, why: "I don't know how to open that" };
  if (dry) return { ok: true };
  for (let i = 0; i < 20; i++) { // until it's in front (up to 5 s)
    await sleep(250);
    const f = await front();
    if (f?.ok && !isGlance(f.proc) && (f.proc !== before?.proc || f.title !== before?.title)) return { ok: true, now: `${f.proc} “${f.title}”` };
  }
  return { ok: true };
}
async function basic(asker, acts = []) {
  const out = [];
  for (const a of acts.slice(0, 8)) {
    if (stopped.has(asker)) { out.push({ ...a, ok: false, why: "you pressed Stop" }); continue; }
    if (a.kind === "open") { out.push({ ...a, ...(await openThing(asker, a.arg)) }); continue; }
    if (a.kind !== "type" && a.kind !== "key") { out.push({ ...a, ok: false, why: "unknown" }); continue; }
    const f = await front();
    if (isGlance(f?.proc) && deps.lastApp?.()) { await deps.act("focus " + deps.lastApp()); await sleep(300); } // back to the app you were in
    const r = await run(asker, a.kind === "type" ? "screen_type" : "screen_key", a.kind === "type" ? { text: a.arg } : { keys: a.arg });
    out.push({ ...a, ok: !r.error, why: r.error || "" });
  }
  return out;
}

function stop(asker) { stopped.add(asker); log(asker, "STOP pressed"); }
function begin(asker) { stopped.delete(asker); } // a new message from the user: Stop is over

const { TOOLS } = require("./hands-tools.cjs");
const NAMES = new Set(TOOLS.map((t) => t.name));

module.exports = { init, run, basic, stop, begin, TOOLS, NAMES, _last: () => lastLook, _seen: () => seen, RISKY_NAME };
