// Soleth's Projects tab: your Claude Code projects and their chats, as a small workspace.
// - Projects / All chats: one card with a switch at the top, + for a new project, a filter when there are many.
// - Inside a project: a header (project, which chat, its size) with New chat, Chats and Compact; the conversation
//   (your messages as typed, Claude Code's replies word for word, Allow cards for risky steps); a composer with
//   + (attach files or recent screenshots) and / commands, like in Claude Code.
// - Long chats warn (every message sends the whole chat again, which uses up the Claude plan).
import { h } from "./ui.js";
import { icon } from "./icons.js";
import { markdown } from "./markdown.js";
import CLAUDE_LIST from "../electron/claude-models.json";
import { runSpaceAI } from "./space-ai.js";
import { Dictation, voiceVariant, voiceLoad } from "./voice.js";

const LS = {
  get(k, d) { try { const v = localStorage.getItem("shii:" + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("shii:" + k, JSON.stringify(v)); } catch {} },
};
const ago = (t) => {
  const s = (Date.now() - t) / 1000;
  if (s < 90) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 2 * 86400) return "yesterday";
  if (s < 14 * 86400) return `${Math.round(s / 86400)} days ago`;
  return new Date(t).toLocaleDateString([], { day: "numeric", month: "short" });
};
const K = (n) => (n >= 1000 ? Math.round(n / 1000) + "K" : String(n || 0));
const LONG = 300000; // (chats compact by themselves at 500K when run from Soleth) // tokens: past this a chat is expensive to keep using
const norm = (s) => String(s || "").toLowerCase().replace(/[_\-.]+/g, " ").replace(/[^\p{L}\p{N} ]/gu, "").replace(/\s+/g, " ").trim();
function bestMatch(list, words, get) {
  const w = norm(words);
  if (!w) return null;
  const squash = (s) => norm(s).replace(/ /g, "");
  return list.find((x) => norm(get(x)) === w) || list.find((x) => squash(get(x)) === w.replace(/ /g, ""))
    || list.find((x) => norm(get(x)).startsWith(w)) || list.find((x) => w.split(" ").every((p) => norm(get(x)).includes(p))) || null;
}
const hue = (s) => [...String(s)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);
const COMMANDS = [
  ["/new", "Start a fresh chat in this space"],
  ["/chats", "This space's chats"],
  ["/resume", "Continue another chat: /resume and part of its name"],
  ["/compact", "Shrink this chat to a summary (saves usage)"],
  ["/effort", "How hard it thinks: /effort low, medium, high, xhigh or max"],
  ["/model", "Which Claude: /model opus, sonnet or haiku"],
  ["/stop", "Stop what it's doing"],
  ["/spaces", "All your spaces"],
  ["/all", "Every chat in every space"],
  ["/newspace", "Start a new space"],
];

/** ctx: { notify(text, onOpen), visible(key) → bool, markScroll(el), settings(), openTab(), focusOut() } */
export function mountProjects(ctx) {
  let data = { projects: [], folder: "" };
  const MASTER0 = { key: "master", name: "Master", isMaster: true, chats: [], cwd: "" };
  let current = LS.get("projCurrent", null); // the project you're in (folder, lower case)
  let mode = current ? "log" : "list"; // log | chats | list | all | new
  const chosen = LS.get("projChosen", {}); // project -> chat id Soleth continues (null = a fresh one next)
  const extra = LS.get("projExtra", []); // new projects not in Claude Code's records yet
  const jobs = new Map(); // project -> { jobId, working, compact }
  const unread = new Set();
  const logs = new Map();
  let filter = "", newPrefill = "", attachments = [];
  const logOf = (key) => { if (!logs.has(key)) logs.set(key, LS.get("projLog:" + key, []).map((e) => (e.waiting ? { ...e, waiting: false } : e))); return logs.get(key); };
  const save = (key) => LS.set("projLog:" + key, logOf(key).filter((e) => !["ask", "working"].includes(e.k)).map(({ el, ...e }) => e).slice(-80));
  const push = (key, e) => { logOf(key).push({ at: Date.now(), ...e }); save(key); if (key === current) paint(); };
  const proj = (key) => (key === "master" ? data.master || MASTER0 : data.projects.find((p) => p.key === key) || extra.find((p) => p.key === key));
  const allProjects = () => [...data.projects, ...extra.filter((x) => !data.projects.some((p) => p.key === x.key))];
  const allWithMaster = () => [proj("master"), ...allProjects()];
  const sizeNote = (c) => (c?.ctx > LONG ? ` This chat is very long (about ${K(c.ctx)} tokens): every message sends all of it again, which uses up your Claude plan fast. Use **/compact** to shrink it, or **/new** for a fresh chat (the project's memory notes carry over).` : "");

  /* ---------- elements ---------- */
  const head = h("div", { class: "pj-head", hidden: true });
  const list = h("div", { class: "shii-list shii-proj-list" });
  const view = h("div", { class: "shii-chat shii-proj", hidden: true }, head, list);
  const input = h("textarea", { class: "shii-input", rows: 1, spellcheck: "false" });
  const sendBtn = h("button", { class: "shii-send", "aria-label": "Send", html: icon("send", 15), onClick: () => (jobs.has(current) && !input.value.trim() ? stopJob() : submit()) });
  const plusBtn = h("button", { class: "shii-rb pj-plus", title: "Attach files or screenshots", "aria-label": "Attach", html: icon("plus", 17), onClick: () => togglePlus() });
  const chips = h("div", { class: "pj-chips", hidden: true });
  // the eye: when it's open, each message goes with a picture of your screen (saved as a file Claude Code looks at)
  let eyeOn = LS.get("projEye", false);
  const eyeBtn = h("button", { class: "shii-rb shii-eye pj-eye", onClick: () => { eyeOn = !eyeOn; LS.set("projEye", eyeOn); paintEye(); } });
  function paintEye() {
    eyeBtn.classList.toggle("on", eyeOn);
    eyeBtn.title = eyeOn ? "Each message goes with a picture of your screen (click to stop)" : "Send a picture of your screen with each message";
    eyeBtn.setAttribute("aria-label", eyeBtn.title);
    eyeBtn.innerHTML = icon(eyeOn ? "eye" : "eyeOff", 15);
  }
  paintEye();
  // voice typing, the same as the chat's mic: click and talk (the words show grey), click again to stop
  const ghost = h("div", { class: "shii-ghost", "aria-hidden": "true" });
  const inputWrap = h("div", { class: "shii-inputwrap" }, input, ghost);
  const micBtn = h("button", { class: "shii-rb shii-mic", "aria-label": "Talk", html: icon("mic", 15), onClick: () => toggleMic() });
  micBtn.addEventListener("mousedown", (e) => e.preventDefault()); // keep the typing focus in the box, so Enter sends
  const voiceCard = h("div", { class: "shii-msg her shii-voice-card pj-voice-card", hidden: true });
  const bar = h("div", { class: "shii-bar pj-bar" }, plusBtn, eyeBtn, h("div", { class: "pj-compose" }, chips, inputWrap), micBtn, sendBtn);
  const plusMenu = h("div", { class: "shii-menu pj-menu", hidden: true });
  const slashMenu = h("div", { class: "shii-menu pj-menu pj-slash", role: "listbox", hidden: true });
  const barWrap = h("div", { class: "pj-barwrap", hidden: true }, voiceCard, plusMenu, slashMenu, bar);
  const tags = h("span", { hidden: true }); // (everything lives in the tab itself)
  const autosize = () => { input.style.height = "auto"; input.style.height = Math.min(140, input.scrollHeight) + "px"; };
  input.addEventListener("input", () => { autosize(); paintSlash(); paintSend(); });
  let slashPick = 0;
  input.addEventListener("keydown", (e) => {
    if (!slashMenu.hidden) {
      const items = [...slashMenu.querySelectorAll(".shii-menu-item")];
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); slashPick = (slashPick + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length; paintSlash(); return; }
      if ((e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) && items[slashPick] && !/\s/.test(input.value.trim())) { e.preventDefault(); items[slashPick].click(); return; }
    }
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); }
    if (e.key === "Escape") { e.preventDefault(); if (!slashMenu.hidden || !plusMenu.hidden) { slashMenu.hidden = plusMenu.hidden = true; } else ctx.focusOut(); }
  });
  document.addEventListener("pointerdown", (e) => { if (!plusMenu.hidden && !plusMenu.contains(e.target) && !plusBtn.contains(e.target)) plusMenu.hidden = true; });

  async function refresh() { data = await window.api.projects.list().catch(() => data); paint(); }

  /* ---------- the header inside a project ---------- */
  const iconBtn = (ic, label, onClick, cls = "") => h("button", { class: "pj-icon " + cls, title: label, "aria-label": label, html: icon(ic, 15), onClick });
  const avatar = (name, small) => h("span", { class: "pj-avatar" + (small ? " sm" : ""), style: { "--h": hue(name) } }, (name.match(/\p{L}|\p{N}/u) || ["?"])[0].toUpperCase());
  function paintHead(p) {
    const c = chatFor(p);
    const busy = jobs.has(p.key);
    head.replaceChildren(
      iconBtn("chevronLeft", "All spaces", () => { mode = "list"; paint(); }, "back"),
      p.isMaster ? h("span", { class: "pj-avatar sm pj-master-av", html: icon("layers", 13) }) : avatar(p.name, true),
      h("div", { class: "pj-head-text" },
        h("span", { class: "pj-head-name" }, p.name),
        h("span", { class: "pj-head-sub" }, h("span", { class: "ellipsis" }, c ? c.title : "New chat"),
          c?.ctx ? h("span", { class: "pj-size" + (c.ctx > LONG ? " warn" : ""), title: `This chat is about ${K(c.ctx)} tokens long; every message sends all of it again` }, K(c.ctx)) : null)),
      iconBtn("pen", "New chat (/new)", () => freshChat(p), mode === "log" && !c ? "on" : ""),
      iconBtn("message", "Chats (/chats)", () => { mode = mode === "chats" ? "log" : "chats"; paint(); }, mode === "chats" ? "on" : ""),
      iconBtn("shrink", compactTip(c), () => compact(p), (busy || !c ? "off" : "") + (c?.ctx > LONG ? " warn" : "")),
      h("button", { class: "pj-effort" + (effortOpen ? " on" : ""), title: "Which Claude, how hard it thinks (/model, /effort), and what this space may do without asking", onClick: () => { effortOpen = !effortOpen; allowsFor.key = null; paint(); } },
        brainOf(p) === "local" ? "This PC" : brainOf(p) === "api" ? "API key" : [modelOf() ? MODELS.find(([v]) => v === modelOf())[1] : "", effortOf() ? EFF.find(([v]) => v === effortOf())[1].replace("Extra high", "extra").toLowerCase() : ""].filter(Boolean).join(", ").replace(/^./, (c) => c.toUpperCase()) || "Default"),
      effortOpen ? effortMenu(p) : null);
  }
  // "Always in this space": the kinds of steps this space may do without asking (read when its menu opens)
  let allowsFor = { key: null, list: [], loading: null };
  const spaceId = (p) => (p.isMaster ? "master" : p.cwd);
  function allowRows(p) {
    if (allowsFor.key !== p.key) {
      if (allowsFor.loading !== p.key) {
        allowsFor.loading = p.key;
        window.api.projects.allows(spaceId(p)).catch(() => []).then((list) => { allowsFor = { key: p.key, list: list || [], loading: null }; if (effortOpen) paint(); });
      }
      return [];
    }
    if (!allowsFor.list.length) return [];
    return [h("div", { class: "shii-menu-head" }, "Allowed without asking"),
      ...allowsFor.list.map((a) => h("div", { class: "shii-menu-item pj-allow-row" }, h("span", { class: "grow ellipsis", title: a.label }, a.label),
        h("button", { class: "link-btn", title: "Ask me first again, from the next time", onClick: async () => { allowsFor.list = await window.api.projects.unallow(spaceId(p), a.kind).catch(() => allowsFor.list); paint(); } }, "Ask again")))];
  }

  // Claude Code compacts a chat by itself when it nears its size limit (most models: 1M tokens, older Haiku: 200K)
  function compactTip(c) {
    if (!c?.ctx) return "Compact this chat (/compact)";
    const win = /haiku-4|claude-3|-200k/i.test(c.model || "") ? 200000 : 500000; // Soleth sets 500K
    const room = win * 0.92; // it steps in a little before the limit
    const left = Math.max(0, Math.round((1 - c.ctx / room) * 100));
    return `Compact this chat (/compact): ${left}% left before it compacts by itself (${K(c.ctx)} of ${K(win)} used)`;
  }

  // How hard Claude Code thinks (Claude Code's own --effort levels), for every project; "" = its default
  const EFF = [["", "Auto"], ["low", "Low"], ["medium", "Medium"], ["high", "High"], ["xhigh", "Extra high"], ["max", "Max"]];
  const effortOf = () => ctx.settings()?.projects?.effort || "";
  // Which Claude works on your projects ("" = the one set in Claude Code itself)
  const MODELS = [["", "Default"], ...CLAUDE_LIST.filter((m) => !m.older).map((m) => [m.id, m.name])];
  const OLDER = CLAUDE_LIST.filter((m) => m.older).map((m) => [m.id, m.name]);
  const modelOf = () => ctx.settings()?.projects?.model || "";
  async function setModel(v) { await window.api.setSettings({ projects: { ...(ctx.settings()?.projects || {}), model: v } }); effortOpen = false; setTimeout(paint, 50); }
  let effortOpen = false;
  async function setEffort(v) { await window.api.setSettings({ projects: { ...(ctx.settings()?.projects || {}), effort: v } }); effortOpen = false; setTimeout(paint, 50); }
  const effortMenu = (p) => h("div", { class: "shii-menu pj-effort-menu" },
    ...(p && !p.isMaster ? [h("div", { class: "shii-menu-head" }, "AI in this space"),
      ...BRAINS.map(([v, label]) => h("button", { class: "shii-menu-item" + (brainOf(p) === v ? " on" : ""), onClick: () => { if (brainOf(p) !== v) setBrain(p, v); else { effortOpen = false; paint(); } } },
        h("span", { class: "grow" }, label), brainOf(p) === v ? h("span", { html: icon("check", 13) }) : null))] : []),
    ...(p && brainOf(p) !== "code" ? [] : [h("div", { class: "shii-menu-head" }, "Model"),
    ...MODELS.map(([v, label]) => h("button", { class: "shii-menu-item" + (modelOf() === v ? " on" : ""), title: v ? "" : "The model set in Claude Code itself", onClick: () => setModel(v) },
      h("span", { class: "grow" }, label), modelOf() === v ? h("span", { html: icon("check", 13) }) : null)),
    h("details", { class: "pj-older", open: OLDER.some(([v]) => v === modelOf()) || undefined }, h("summary", { class: "shii-menu-item" }, "Older models"),
      ...OLDER.map(([v, label]) => h("button", { class: "shii-menu-item" + (modelOf() === v ? " on" : ""), onClick: () => setModel(v) },
        h("span", { class: "grow" }, label), modelOf() === v ? h("span", { html: icon("check", 13) }) : null))),
    h("div", { class: "shii-menu-head" }, "Effort"),
    h("div", { class: "shii-effort" }, ...EFF.map(([v, label]) => h("button", { class: "shii-effort-btn" + (effortOf() === v ? " on" : ""), onClick: () => setEffort(v) }, label.replace("Extra high", "Extra").replace("Medium", "Med"))))]),
    ...(p ? allowRows(p) : []));

  /* ---------- painting ---------- */
  let lastView = "";
  function paintSend() {
    const stop = !!(current && jobs.has(current) && !input.value.trim());
    sendBtn.innerHTML = icon(stop ? "stop" : "send", 15);
    sendBtn.classList.toggle("stop", stop);
    sendBtn.setAttribute("aria-label", stop ? "Stop" : "Send");
  }
  /* ---------- voice typing ---------- */
  let dict = null, voiceState = "off", voiceBase = "", voiceDone = null; // off | starting | on | finishing
  function paintMic() {
    const on = voiceState === "on", p = current ? proj(current) : null, word = ctx.voice.sendWord();
    micBtn.classList.toggle("on", on);
    micBtn.classList.toggle("wait", voiceState === "starting" || voiceState === "finishing");
    micBtn.title = on ? "Stop listening" : "Click to talk";
    micBtn.setAttribute("aria-label", on ? "Stop listening" : "Talk");
    input.placeholder = voiceState === "starting" ? "Getting ready…" : on ? (word ? `Listening… say “${word}” to send` : "Listening…")
      : p && mode === "log" ? `Message ${p.name}` : "Pick a space";
    ctx.voice.pauseWake(voiceState !== "off"); // the wake phrase rests while you type by voice
  }
  function setGhosting(on) { inputWrap.classList.toggle("ghosting", on); input.readOnly = on; if (!on) ghost.replaceChildren(); }
  function showVoiceText(text) {
    input.value = voiceBase + text;
    ghost.replaceChildren(h("span", { class: "base" }, voiceBase), h("span", {}, text));
    autosize(); input.scrollTop = input.scrollHeight; ghost.scrollTop = input.scrollTop;
  }
  function toggleMic() { if (voiceState === "on") return finishMic(); if (voiceState === "off") return startMic(); }
  async function startMic() {
    if (voiceState !== "off") return;
    let variant;
    try { variant = await voiceVariant(); } catch (e) { return voiceProblem("Voice typing couldn't start: " + e.message); }
    const st = await window.api.voice.status();
    if (!st[variant]) return offerVoiceDownload(variant);
    voiceCard.hidden = true;
    voiceState = "starting"; paintMic();
    voiceBase = input.value.trim() ? input.value.trim() + " " : "";
    setGhosting(true); showVoiceText(""); input.focus();
    const d = new Dictation({
      onText: (t) => { if (dict !== d) return; showVoiceText(t); if (voiceState === "on" && ctx.voice.sendWordAt(t) >= 0) voiceSend(t); },
      onError: (e) => console.warn("voice", e),
    });
    dict = d;
    try { await Promise.all([d.start(), voiceLoad()]); }
    catch (e) {
      d.cancel();
      if (dict === d) { dict = null; voiceState = "off"; setGhosting(false); input.value = voiceBase.trim(); autosize(); paintMic(); }
      return voiceProblem(e.name === "NotAllowedError" || e.name === "NotFoundError" ? "I can't hear you: no microphone was found, or Windows blocks it for apps (Settings → Privacy → Microphone)." : "Voice typing couldn't start: " + e.message);
    }
    if (dict !== d) return; // stopped while getting ready
    voiceState = "on"; paintMic();
  }
  // stops the mic; the finished text replaces the grey one (and stays in the box to send or change)
  function finishMic() {
    if (voiceDone) return voiceDone;
    const d = dict;
    if (!d) return Promise.resolve();
    if (voiceState === "starting") { cancelMic(); return Promise.resolve(); }
    voiceState = "finishing"; paintMic();
    voiceDone = (async () => {
      const text = await d.stop();
      if (dict !== d) return;
      dict = null; setGhosting(false);
      input.value = ctx.voice.stripSendWord((voiceBase + text).trim()); autosize(); paintSend();
      voiceState = "off"; paintMic();
      input.focus(); input.setSelectionRange(input.value.length, input.value.length);
    })().finally(() => { voiceDone = null; });
    return voiceDone;
  }
  // you said the send word: same as pressing Enter
  function voiceSend(heard) {
    const d = dict;
    if (!d || voiceState !== "on") return;
    dict = null; d.cancel(); setGhosting(false);
    input.value = ctx.voice.stripSendWord((voiceBase + heard).trim()); autosize();
    voiceState = "off"; paintMic();
    if (input.value.trim()) submit(); else paintSend();
  }
  function cancelMic() {
    const d = dict;
    dict = null; d?.cancel(); setGhosting(false);
    input.value = voiceBase.trim(); autosize();
    voiceState = "off"; paintMic();
  }
  function voiceProblem(text) {
    voiceCard.replaceChildren(text, h("div", { class: "shii-quick" }, h("button", { class: "shii-pill", onClick: () => { voiceCard.hidden = true; } }, "OK")));
    voiceCard.hidden = false;
  }
  // first use: the voice pack downloads once (the same one the chat uses), then everything runs on this PC
  function offerVoiceDownload(variant) {
    const status = h("div", { class: "shii-sub" });
    const btn = h("button", { class: "shii-pill", onClick: async () => {
      btn.disabled = true; btn.textContent = "Downloading…";
      const off = window.api.voice.onProgress((p) => { const dl = p.downloading; if (dl?.total) status.textContent = Math.floor((dl.done / dl.total) * 100) + "% of " + Math.round(dl.total / 1e6) + " MB"; });
      const r = await window.api.voice.download(variant);
      off();
      if (r.ok) { voiceCard.hidden = true; startMic(); }
      else { btn.disabled = false; btn.textContent = "Try again"; status.textContent = r.error === "cancelled" ? "Download stopped." : "Download failed: " + r.error; }
    } }, "Download");
    voiceCard.replaceChildren(
      "To understand what you say, I need a voice pack (English, " + ctx.voice.size(variant) + "). It downloads once; after that nothing you say leaves your PC, and the mic is only on while you talk.",
      status, h("div", { class: "shii-quick" }, btn, h("button", { class: "shii-pill", onClick: () => { window.api.voice.cancel(); voiceCard.hidden = true; } }, "Not now")));
    voiceCard.hidden = false;
  }

  function paint() {
    const p = current ? proj(current) : null;
    const v = mode + "|" + current;
    const atBottom = v !== lastView || list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    const keep = list.scrollTop;
    if (!p && (mode === "log" || mode === "chats")) mode = "list";
    head.hidden = !(p && (mode === "log" || mode === "chats"));
    if (!head.hidden) paintHead(p);
    paintMic();
    paintSend();
    if (mode === "list" || mode === "all") list.replaceChildren(pickerCard());
    else if (mode === "new") list.replaceChildren(newCard());
    else if (mode === "delete") list.replaceChildren(deleteCard());
    else if (mode === "chats") list.replaceChildren(chatsCard(p));
    else list.replaceChildren(...logView(p));
    if (mode === "log") list.scrollTop = atBottom ? list.scrollHeight : keep;
    else list.scrollTop = v === lastView ? keep : 0;
    lastView = v;
    ctx.markScroll(list);
  }
  const status = (key) => (jobs.has(key) ? h("span", { class: "pj-spin", title: "Working" }) : unread.has(key) ? h("i", { class: "pj-dot", title: "New reply" }) : h("span", { class: "pj-chev", html: icon("chevronRight", 14) }));
  function pickerCard() {
    const seg = h("div", { class: "pj-seg", role: "tablist" },
      h("button", { class: "pj-seg-btn" + (mode === "list" ? " on" : ""), role: "tab", onClick: () => { mode = "list"; paint(); } }, "Spaces"),
      h("button", { class: "pj-seg-btn" + (mode === "all" ? " on" : ""), role: "tab", onClick: () => { mode = "all"; paint(); } }, "All chats"));
    const ps = allProjects();
    const find = h("input", { class: "pj-find", placeholder: mode === "all" ? "Find a chat…" : "Find a space…", value: filter, spellcheck: "false" });
    find.addEventListener("input", () => { filter = find.value; const pos = find.selectionStart; paint(); const f = list.querySelector(".pj-find"); f?.focus(); f?.setSelectionRange(pos, pos); });
    find.addEventListener("keydown", (e) => e.stopPropagation());
    const f = norm(filter);
    let body;
    if (mode === "list") {
      const shown = ps.filter((x) => !f || norm(x.name).includes(f));
      const m = proj("master");
      const masterRow = !f || norm("master").includes(f) ? h("button", { class: "pj-row pj-master" + (current === "master" ? " on" : ""), onClick: () => enter("master") },
        h("span", { class: "pj-avatar pj-master-av", html: icon("layers", 15) }),
        h("span", { class: "pj-row-text" }, h("span", { class: "pj-row-title" }, "Master"), h("span", { class: "pj-row-sub" }, "Control all your spaces from here")),
        status("master")) : null;
      body = [masterRow, ...(shown.length ? shown.map((x) => {
        const c = x.chats?.[0];
        return h("div", { class: "pj-rowwrap" }, h("button", { class: "pj-row" + (x.key === current ? " on" : ""), onClick: () => enter(x.key) },
          avatar(x.name),
          h("span", { class: "pj-row-text" }, h("span", { class: "pj-row-title" }, x.name), h("span", { class: "pj-row-sub" }, c ? `${c.title}, ${ago(c.at)}` : "No chats yet")),
          status(x.key)),
          h("button", { class: "pj-del", title: "Delete space", "aria-label": "Delete " + x.name, html: icon("trash", 14), onClick: (e) => { e.stopPropagation(); askDelete(x); } }));
      }) : [h("div", { class: "pj-empty" }, ps.length ? "No space matches." : "No spaces yet. Start one with +.")])].filter(Boolean);
    } else {
      const groups = [proj("master"), ...ps].map((x) => ({ x, chats: (x.chats || []).filter((c) => !f || norm(c.title).includes(f) || norm(x.name).includes(f)) })).filter((g) => g.chats.length);
      body = groups.length ? groups.flatMap(({ x, chats }) => [h("div", { class: "pj-group" }, x.name), ...chats.slice(0, 8).map((c) => chatRow(x, c))])
        : [h("div", { class: "pj-empty" }, "No chats found.")];
    }
    return h("div", { class: "shii-msg her pj-card" },
      h("div", { class: "pj-card-head" }, seg, iconBtn("plus", "New space", () => { mode = "new"; paint(); })),
      ps.length > 5 || filter ? find : null,
      h("div", { class: "pj-rows" }, ...body));
  }
  const chatRow = (x, c, on = chosen[x.key] === c.id && x.key === current) => h("button", { class: "pj-row chat" + (on ? " on" : ""), onClick: () => { enter(x.key, { silent: true }); pickChat(x, c); } },
    h("span", { class: "pj-chat-ic", html: icon("message", 14) }),
    h("span", { class: "pj-row-text" }, h("span", { class: "pj-row-title" }, c.title), h("span", { class: "pj-row-sub" }, ago(c.at), c.ctx ? h("span", { class: "pj-size" + (c.ctx > LONG ? " warn" : "") }, K(c.ctx)) : null)),
    on ? h("span", { class: "pj-chev", html: icon("check", 14) }) : null);
  function chatsCard(p) {
    const cur = chatFor(p);
    return h("div", { class: "shii-msg her pj-card" },
      h("div", { class: "pj-card-head" }, h("strong", { class: "grow" }, "Chats"), h("button", { class: "pj-btn", onClick: () => freshChat(p) }, h("span", { html: icon("pen", 13) }), "New chat")),
      h("div", { class: "pj-rows" }, ...((p.chats || []).length ? p.chats.slice(0, 25).map((c) => chatRow(p, c, cur?.id === c.id))
        : [h("div", { class: "pj-empty" }, "No chats yet: your next message starts one.")])));
  }
  /* ---------- deleting a project: asked twice (then you type its name), everything goes to the Recycle Bin ---------- */
  let del = null; // { p, step, info, err, busy }
  async function askDelete(p) {
    del = { p, step: 1, info: null, err: "" }; mode = "delete"; paint();
    del.info = await window.api.projects.removeInfo(p.cwd).catch((e) => ({ ok: false, error: e.message }));
    if (mode === "delete" && del?.p === p) paint();
  }
  function deleteCard() {
    const { p, step, info } = del;
    const back = () => { del = null; mode = "list"; paint(); };
    const head = h("div", { class: "pj-card-head" }, iconBtn("chevronLeft", "Back", back, "back"), h("strong", { class: "grow" }, step === 1 ? `Delete ${p.name}?` : "Are you sure?"));
    if (!info) return h("div", { class: "shii-msg her pj-card" }, head, h("div", { class: "pj-muted" }, "Looking at the space…"));
    if (!info.ok) return h("div", { class: "shii-msg her pj-card" }, head, h("div", { class: "pj-del-text" }, info.error), h("div", { class: "pj-form-foot" }, h("span", { class: "grow" }), h("button", { class: "pj-btn", onClick: back }, "OK")));
    const nChats = Math.max(info.chats, (p.chats || []).length);
    if (step === 1) {
      return h("div", { class: "shii-msg her pj-card pj-del-card" }, head,
        h("div", { class: "pj-del-text" }, "This deletes:"),
        h("ul", { class: "pj-del-list" },
          info.exists ? h("li", {}, h("b", {}, "The folder"), ` with ${info.files >= 20000 ? "20,000+" : info.files.toLocaleString()} file${info.files === 1 ? "" : "s"}`, h("div", { class: "pj-del-path" }, p.cwd)) : h("li", {}, "The folder (it's already gone)"),
          h("li", {}, h("b", {}, nChats ? `${nChats} chat${nChats === 1 ? "" : "s"}` : "Its chats"), " with Claude Code, and this chat in Soleth")),
        info.busy ? h("div", { class: "pj-del-text warn" }, "It's working right now: deleting stops it.") : null,
        h("div", { class: "pj-del-text pj-muted" }, "Everything goes to the Recycle Bin."),
        h("div", { class: "pj-form-foot" }, h("span", { class: "grow" }), h("button", { class: "pj-btn", onClick: back }, "Cancel"),
          h("button", { class: "pj-btn danger", onClick: () => { del.step = 2; paint(); } }, "Delete…")));
    }
    const name = h("input", { class: "pj-field", placeholder: p.name, spellcheck: "false" });
    const ok = () => name.value.trim().toLowerCase() === p.name.trim().toLowerCase();
    const go = h("button", { class: "pj-btn danger", disabled: true, onClick: async () => {
      if (!ok() || del.busy) return;
      del.busy = true; go.disabled = true; go.textContent = "Deleting…";
      const r = await window.api.projects.remove(p.cwd).catch((e) => ({ ok: false, error: e.message }));
      if (!r.ok) { del.busy = false; del.err = r.error || "Couldn't delete it."; paint(); return; }
      jobs.delete(p.key); unread.delete(p.key); logs.delete(p.key);
      try { localStorage.removeItem("shii:projLog:" + p.key); } catch {}
      const i = extra.findIndex((x) => x.key === p.key); if (i >= 0) { extra.splice(i, 1); LS.set("projExtra", extra); }
      delete chosen[p.key]; LS.set("projChosen", chosen);
      if (current === p.key) { current = null; LS.set("projCurrent", null); }
      del = null; mode = "list";
      await refresh();
      ctx.note?.(`${p.name} is deleted. It's in the Recycle Bin if you change your mind.`);
    } }, `Delete ${p.name}`);
    name.addEventListener("input", () => { go.disabled = !ok(); });
    name.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Enter") go.click(); if (e.key === "Escape") back(); });
    setTimeout(() => name.focus(), 30);
    return h("div", { class: "shii-msg her pj-card pj-del-card" }, head,
      h("div", { class: "pj-del-text" }, "This can't be undone from Soleth. Type ", h("b", {}, p.name), " to delete it."),
      name, del.err ? h("div", { class: "pj-err" }, del.err) : null,
      h("div", { class: "pj-form-foot" }, h("span", { class: "grow" }), h("button", { class: "pj-btn", onClick: back }, "Cancel"), go));
  }
  function newCard() {
    const name = h("input", { class: "pj-field", placeholder: "Name, e.g. Recipe site", value: newPrefill, spellcheck: "false" });
    const what = h("textarea", { class: "pj-field", rows: 3, placeholder: "What should it be? (optional: it becomes the first message)", spellcheck: "false" });
    const err = h("div", { class: "pj-err" });
    const go = async () => {
      const r = await window.api.projects.create(name.value, ctx.settings()?.projects?.folder || "");
      if (!r.ok) { err.textContent = r.error; return; }
      newPrefill = "";
      const key = r.cwd.toLowerCase();
      extra.push({ key, cwd: r.cwd, name: r.name, chats: [], at: Date.now() }); LS.set("projExtra", extra);
      current = key; LS.set("projCurrent", key); chosen[key] = null; LS.set("projChosen", chosen);
      mode = "log";
      push(key, { k: "info", text: `New space **${r.name}**, in ${r.cwd.replace(/\\[^\\]+$/, "")}.` });
      if (what.value.trim()) talk(key, what.value.trim());
    };
    for (const el of [name, what]) el.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Enter" && el === name) go(); });
    return h("div", { class: "shii-msg her pj-card" },
      h("div", { class: "pj-card-head" }, iconBtn("chevronLeft", "Back", () => { mode = "list"; paint(); }, "back"), h("strong", { class: "grow" }, "New space")),
      h("div", { class: "pj-form" }, name, what, err,
        h("div", { class: "pj-form-foot" }, h("span", { class: "pj-muted ellipsis" }, `In ${ctx.settings()?.projects?.folder || data.folder || "your spaces folder"}`), h("button", { class: "pj-btn primary", onClick: go }, "Create"))));
  }
  function logView(p) {
    const out = []; let named = false; // the name sits on the first reply after each of your messages only
    for (const e of logOf(p.key)) {
      if (e.k === "me" && e.hidden) continue;
      if (e.k === "me") named = false;
      if (e.k === "me") out.push(h("div", { class: "shii-msg me" + (e.waiting || e.notSent ? " waiting" : "") + (e.from ? " from-master" : "") }, e.from ? h("span", { class: "pj-wait" }, "From " + e.from) : null,
        e.waiting ? h("span", { class: "pj-wait" }, "Waiting") : null,
        e.notSent ? h("span", { class: "pj-wait" }, "Not sent ", h("button", { class: "pj-resend", onClick: () => { if (jobs.has(p.key)) return; e.notSent = false; save(p.key); start(p, e.full || e.text); } }, "Send")) : null, e.text, e.files?.length ? h("div", { class: "pj-sent-files" }, ...e.files.map((f) => h("span", { class: "pj-file" }, h("span", { html: icon(/\.(png|jpe?g|gif|webp)$/i.test(f) ? "image" : "file", 12) }), f.split("\\").pop()))) : null));
      else if (e.k === "info") { const b = h("div", { class: "pj-note" }); b.innerHTML = markdown(e.text); out.push(b); }
      else if (e.k === "error") out.push(h("div", { class: "shii-msg her error" }, e.text));
      else if (e.k === "working") out.push(h("div", { class: "pj-working" }, h("span", { class: "pj-spin" }), (e.el = h("span", { class: "grow ellipsis" }, e.activity || (e.compact ? "Compacting the chat…" : "Working…"))),
        h("button", { class: "link-btn", onClick: () => stopJob() }, "Stop")));
      else if (e.k === "ask") out.push(askCard(p, e));
      else if (e.k === "reply") { const b = h("div", { class: "ai-md" }); b.innerHTML = markdown(shownText(e.text)); e.el = b; out.push(h("div", { class: "shii-msg her pj-reply" }, named ? null : h("div", { class: "pj-from" }, e.by || (p.isMaster ? "Master" : "Claude Code")), b)); named = true; }
    }
    if (!out.length) out.push(h("div", { class: "pj-note" }, `Tell ${p.name} what to do. Type / for commands.`));
    return out;
  }
  function askCard(p, e) {
    if (e.state !== "wait") return h("div", { class: "shii-act " + e.state, title: e.state === "auto" ? "You allowed this kind of step for this space. Take it back in the menu at the top right." : "" },
      h("span", { html: icon(e.state === "deny" ? "x" : "check", 12) }), h("span", { class: "ellipsis" }, e.title),
      h("span", { class: "shii-act-state" }, e.state === "deny" ? "Not allowed" : e.state === "auto" ? "Always allowed here" : e.state === "always" ? "Allowed, from now on" : "Allowed"));
    const answer = (ok) => { e.state = ok === "always" ? "always" : ok ? "allow" : "deny"; if (localAsks.has(e.rid)) localAsks.get(e.rid)(ok); else window.api.projects.permit(e.rid, ok); paint(); };
    return h("div", { class: "shii-act wait" + (e.risk ? " " + e.risk : "") },
      h("div", { class: "shii-act-why" }, h("span", { html: icon(e.glance ? "listChecks" : "bell", 12) }), p.name + " wants to"),
      h("div", { class: "shii-act-title" }, e.title),
      e.detail ? h("div", { class: "shii-act-detail" }, e.detail) : null,
      h("div", { class: "shii-act-btns" },
        e.always ? h("button", { class: "link-btn", title: `${e.always} in ${p.name} from now on, without asking. You can take it back in the menu at the top right.`, onClick: () => answer("always") }, "Always in this space") : null,
        h("span", { class: "grow" }),
        h("button", { class: "btn btn-ghost btn-sm", onClick: () => answer(false) }, e.question ? "No" : "Don't"),
        h("button", { class: "btn btn-primary btn-sm", onClick: () => answer(true) }, e.question ? "Yes, press it" : "Allow")));
  }

  /* ---------- + : attach files or recent screenshots ---------- */
  function paintChips() {
    chips.hidden = !attachments.length;
    chips.replaceChildren(...attachments.map((a, i) => h("span", { class: "pj-chip", title: a.path },
      a.thumb ? h("img", { src: a.thumb, alt: "" }) : h("span", { html: icon(a.image || /\.(png|jpe?g|gif|webp|bmp)$/i.test(a.name) ? "image" : "file", 12) }), h("span", { class: "ellipsis" }, a.name),
      h("button", { "aria-label": "Remove", html: icon("x", 11), onClick: () => { attachments.splice(i, 1); paintChips(); paintSend(); } }))));
  }
  const addAttach = (a) => { if (!attachments.some((x) => x.path === a.path)) attachments.push(a); paintChips(); input.focus(); };
  async function togglePlus(open = plusMenu.hidden) {
    slashMenu.hidden = true;
    if (!open) { plusMenu.hidden = true; return; }
    const caps = await window.api.projects.captures().catch(() => []);
    plusMenu.replaceChildren(
      h("button", { class: "shii-menu-item", onClick: async () => { plusMenu.hidden = true; for (const p of await window.api.projects.pickFiles()) addAttach({ path: p, name: p.split("\\").pop() }); } },
        h("span", { class: "pj-menu-ic", html: icon("folder", 14) }), h("span", { class: "grow" }, "Files from this PC…")),
      caps.length ? h("div", { class: "shii-menu-head" }, "Recent screenshots") : null,
      caps.length ? h("div", { class: "pj-thumbs" }, ...caps.slice(0, 6).map((c) => h("button", { class: "pj-thumb", title: c.title || "Screenshot", onClick: () => { plusMenu.hidden = true; addAttach({ path: c.path, name: c.title || "Screenshot", thumb: c.thumb }); } }, h("img", { src: c.thumb, alt: "" })))) : null);
    plusMenu.hidden = false;
  }

  /* ---------- / commands ---------- */
  function paintSlash() {
    const v = input.value;
    const items = v.startsWith("/") && !/\s/.test(v) ? COMMANDS.filter(([c]) => c.startsWith(v.toLowerCase())) : [];
    slashMenu.hidden = !items.length;
    if (!items.length) { slashPick = 0; return; }
    plusMenu.hidden = true;
    slashPick = Math.min(slashPick, items.length - 1);
    slashMenu.replaceChildren(h("div", { class: "shii-menu-head" }, "Commands"), ...items.map(([c, d], i) => h("button", { class: "shii-menu-item" + (i === slashPick ? " pick" : ""), role: "option",
      onClick: () => { if (c === "/resume") { input.value = "/resume "; slashMenu.hidden = true; input.focus(); } else { input.value = c; submit(); } } },
      h("span", { class: "pj-cmd" }, c), h("span", { class: "grow pj-cmd-desc" }, d))));
  }
  function command(text) {
    const [cmd, ...rest] = text.trim().split(/\s+/);
    const arg = rest.join(" ");
    const p = current && proj(current);
    switch (cmd.toLowerCase()) {
      case "/new": case "/clear": if (p) freshChat(p); else { mode = "list"; paint(); } return true;
      case "/chats": mode = p ? "chats" : "all"; paint(); return true;
      case "/resume": {
        if (!p) { mode = "all"; paint(); return true; }
        const c = arg ? bestMatch(p.chats || [], arg, (x) => x.title) : null;
        if (c) pickChat(p, c); else { mode = "chats"; paint(); }
        return true;
      }
      case "/compact": if (p) compact(p); return true;
      case "/model": {
        const v = arg.toLowerCase().replace(/^claude\s+/, "").replace(/^(auto|default)$/, "");
        if (MODELS.some(([x]) => x === v)) { setModel(v); if (p) push(p.key, { k: "info", text: `Model: **${MODELS.find(([x]) => x === v)[1]}**. It applies from the next message.` }); }
        else { effortOpen = true; paint(); }
        return true;
      }
      case "/effort": {
        const v = arg.toLowerCase().replace(/^extra(\s*high)?$/, "xhigh").replace(/^auto|default$/, "");
        if (EFF.some(([x]) => x === v)) { setEffort(v); if (p) push(p.key, { k: "info", text: `Effort: **${EFF.find(([x]) => x === v)[1]}**. It applies from the next message.` }); }
        else { effortOpen = true; paint(); }
        return true;
      }
      case "/stop": stopJob(); return true;
      case "/spaces": case "/projects": mode = "list"; paint(); return true;
      case "/all": mode = "all"; paint(); return true;
      case "/newspace": case "/newproject": newPrefill = arg; mode = "new"; paint(); return true;
    }
    return false; // any other /command goes to Claude Code as it is (its own commands and skills)
  }

  /* ---------- moving around ---------- */
  function enter(key, { silent = false } = {}) {
    const p = proj(key);
    if (!p) return;
    current = key; LS.set("projCurrent", key);
    unread.delete(key);
    mode = "log";
    if (!silent && !logOf(key).length) {
      const c = chatFor(p);
      push(key, { k: "info", text: c ? `Continuing “${c.title}” from ${ago(c.at)}.${sizeNote(c)}` : "This will be a fresh chat." });
    } else paint();
  }
  function chatFor(p) {
    const id = chosen[p.key];
    if (id === null) return null; // a fresh chat next
    if (id) return (p.chats || []).find((c) => c.id === id) || { id, title: "This chat", at: Date.now() };
    return (p.chats || [])[0] || null;
  }
  function pickChat(p, c) {
    chosen[p.key] = c.id; LS.set("projChosen", chosen);
    mode = "log";
    push(p.key, { k: "info", text: `Now continuing “${c.title}” (${ago(c.at)}).${sizeNote(c)}` });
  }
  // Which AI works in a space: Claude Code, the AI on this PC, or Claude through an API key (Master: always Claude Code)
  const brains = LS.get("projBrain", {}), lastBrain = LS.get("projLastBrain", {});
  const brainOf = (p) => (p.isMaster ? "code" : brains[p.key] || ctx.settings()?.projects?.brain || "code");
  const BRAINS = [["code", "Claude Code"], ["local", "This PC"], ["api", "Claude API key"]];
  function setBrain(p, v) { brains[p.key] = v; LS.set("projBrain", brains); effortOpen = false; push(p.key, { k: "info", text: `From now on **${BRAINS.find(([x]) => x === v)[1]}** works in this space. It reads the same memory (CLAUDE.md) and the chat so far.` }); }
  const localAsks = new Map(); // a card from the other AIs -> its answer
  const allowCache = new Map(); // space -> kinds allowed for good (for the other AIs)
  const ALWAYS_LABEL = { files: "Create and change files", screen: "Open things and type" };
  // the conversation since the last "New chat" (what the other AIs see)
  const historyOf = (key) => { const l = logOf(key); let i = l.length; while (i > 0 && !(l[i - 1].k === "info" && l[i - 1].fresh)) i--; return l.slice(i).filter((e) => (e.k === "me" && !e.hidden) || e.k === "reply"); };
  function freshChat(p) {
    chosen[p.key] = null; LS.set("projChosen", chosen);
    mode = "log";
    push(p.key, { k: "info", fresh: true, text: "**New chat.** Your next message starts it. It still knows the space through its memory notes." });
  }
  function stopJob() { const p = current && proj(current); const j = p && jobs.get(p.key); if (!j) return; if (j.local) j.local.stop(); else window.api.projects.stop(p.cwd); }
  function compact(p) {
    if (jobs.has(p.key)) return push(p.key, { k: "error", text: `${p.name} is busy. Compact when it's done.` });
    if (!chatFor(p)) return push(p.key, { k: "info", text: "Nothing to compact yet: this is a fresh chat." });
    mode = "log";
    start(p, "/compact", { compact: true });
  }

  /* ---------- talking ---------- */
  function submit() {
    if (dict || voiceDone) { finishMic().then(() => submit()); return; } // Enter or Send while the mic is on: stop it, then send what you said
    const text = input.value.trim();
    if (!text && !attachments.length) return;
    input.value = ""; autosize(); slashMenu.hidden = plusMenu.hidden = true;
    if (text.startsWith("/") && command(text)) return;
    const ps = allProjects();
    // moving around by talking
    const move = text.match(/^(?:ok(?:ay)?[, ]+)?(?:let'?s\s+|now\s+|please\s+)*(?:move|switch|go|change|jump)\s+(?:over\s+|back\s+)?(?:to|into)\s+(?:the\s+|my\s+)?(.+?)(?:\s+(?:space|project|folder|app|one))?[\s.!]*$/i);
    if (move && text.length < 60) {
      const target = bestMatch(allWithMaster(), move[1], (x) => x.name);
      if (target) return enter(target.key);
      const p = current && proj(current);
      const chat = p && /\bchat\b/i.test(move[1]) ? bestMatch(p.chats || [], move[1].replace(/\b(the|chat)\b/gi, ""), (c) => c.title) : null;
      if (chat) return pickChat(p, chat);
    }
    if (current && text.length < 80 && /^(?:please\s+|ok(?:ay)?[, ]+)?(?:let'?s\s+)?(?:(?:start|open|make|begin|create)\s+(?:a\s+|me\s+a\s+)?)?(?:new|fresh|clean)\s+(?:chat|conversation|session)\b/i.test(text)) return freshChat(proj(current));
    if (/^(?:show|list|see|open)\s+(?:me\s+)?(?:the\s+|my\s+)?(?:all\s+(?:the\s+|my\s+)?|other\s+)?chats?[\s.!]*$/i.test(text)) { mode = /all/i.test(text) ? "all" : current ? "chats" : "all"; return paint(); }
    if (/^(?:show|list|see)\s+(?:me\s+)?(?:my\s+|the\s+)?(?:spaces|projects)\b/i.test(text)) { mode = "list"; return paint(); }
    const np = text.match(/^(?:let'?s\s+)?(?:create|make|start|set up|begin)\s+(?:a\s+)?new\s+(?:space|project)(?:\s+(?:called|named))?\s*[:\-]?\s*(.*)$/i);
    if (np) { newPrefill = np[1].replace(/[.!]+$/, "").trim(); mode = "new"; return paint(); }
    if (!current || !proj(current)) { mode = "list"; paint(); return; }
    mode = "log";
    const key = current;
    // the eye is open: a picture of the screen goes along (as a file, like an attachment)
    if (eyeOn) { window.api.projects.screenShot().catch(() => null).then((f) => { if (f) attachments.push({ path: f, name: "Your screen" }); talk(key, text); }); return; }
    talk(key, text);
  }
  // Your words go to the project exactly as you wrote them; attached files are listed under them (Claude Code reads them)
  function talk(key, text) {
    const p = proj(key);
    const files = attachments.map((a) => a.path);
    attachments = []; paintChips();
    const full = files.length ? `${text}\n\nAttached files (please look at them):\n${files.map((f) => "- " + f).join("\n")}` : text;
    if (jobs.has(key)) return addWhileWorking(p, text, files, full); // like VS Code: it joins the job it's doing
    push(key, { k: "me", text, files });
    start(p, full, { name: chatFor(p) ? null : (text || "Files").replace(/\s+/g, " ").slice(0, 50) });
  }
  // A message while it works goes in at once; it shows "Waiting" until Claude Code takes it in at its next step.
  // If the job ends just before it gets there, it simply goes as the next message.
  const later = new Map(); // project -> messages to send when the job ends
  async function addWhileWorking(p, text, files, full, from = null, hidden = false) {
    const mid = "m" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    const l = logOf(p.key), job = jobs.get(p.key);
    const msg = { k: "me", text, files, mid, full, waiting: true, at: Date.now(), from, hidden };
    l.splice(Math.max(0, l.indexOf(job.working)), 0, msg); // above the working line
    save(p.key); paint();
    const r = await window.api.projects.add({ cwd: p.cwd, text: full, mid });
    if (!r?.ok) { if (!later.has(p.key)) later.set(p.key, []); later.get(p.key).push({ msg, full }); }
  }
  function start(p, text, { compact = false, name = null, fromMaster = null } = {}) {
    const l = logOf(p.key);
    const jobId = "pj" + Date.now().toString(36);
    const working = { k: "working", activity: "", compact };
    const brain = brainOf(p);
    // the space's AI changed since the last message: the new one gets the recent conversation
    const before = lastBrain[p.key];
    lastBrain[p.key] = brain; LS.set("projLastBrain", lastBrain);
    if (brain === "code" && before && before !== "code" && !compact) {
      const recent = historyOf(p.key).slice(-10).map((e) => (e.k === "me" ? "Me: " : "Soleth: ") + (e.full || e.text)).join("\n\n");
      if (recent) text = `(Earlier in this space I was talking with another AI; the last messages:)\n${recent}\n\n(Now:)\n${text}`;
    }
    l.push(working);
    jobs.set(p.key, { jobId, working, compact, startedAt: Date.now(), fromMaster: fromMaster || null });
    save(p.key); paint();
    if (brain !== "code" && !p.isMaster) {
      if (compact) { onEv({ cwd: p.cwd, jobId, type: "done", error: "busy" }); return; }
      const job = jobs.get(p.key);
      window.api.projects.allows(spaceId(p)).catch(() => []).then((list) => {
        allowCache.set(p.key, new Set((list || []).map((a) => a.kind)));
        job.local = runSpaceAI(p, text, jobId, {
          brain, settings: () => ctx.settings(), logOf: historyOf, emit: onEv,
          allowed: (key, kind) => !!allowCache.get(key)?.has(kind),
          ask: (key, card) => new Promise((resolve) => {
            const rid = "local-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
            localAsks.set(rid, (ok) => {
              localAsks.delete(rid);
              if (ok === "always") { allowCache.get(key)?.add(card.kind); window.api.projects.allow(spaceId(p), card.kind); }
              resolve(!!ok);
            });
            onEv({ cwd: p.cwd, jobId, type: "ask", rid, tool: card.kind, title: card.title, detail: card.detail, why: card.why, always: ALWAYS_LABEL[card.kind] || "" });
          }),
        });
      });
      return;
    }
    const c = chatFor(p);
    window.api.projects.send({ cwd: p.cwd, sessionId: c?.id || null, text, name, jobId, effort: effortOf(), model: modelOf(), master: !!p.isMaster });
  }
  const onEv = async (ev) => {
    const key = String(ev.cwd || "").toLowerCase();
    const job = jobs.get(key);
    if (!job || job.jobId !== ev.jobId) return;
    const p = proj(key);
    const l = logOf(key);
    if (ev.type === "activity") { // only the working line changes; the rest stays put
      job.working.activity = ev.text;
      if (job.working.el?.isConnected) job.working.el.textContent = ev.text;
      return;
    }
    if (ev.type === "limits") { ctx.limits?.(ev); return; }
    if (ev.type === "taken") {
      const m = l.find((e) => e.mid === ev.mid);
      if (m) { m.waiting = false; save(key); if (key === current) paint(); }
      return;
    }
    // Claude Code's messages one by one, as it writes them (a message while it's being written, then the finished one)
    if (ev.type === "part" || ev.type === "reply") {
      if (!ev.text?.trim()) return;
      let e = job.live;
      if (!e) { e = job.live = { k: "reply", text: "", at: Date.now(), ...(ev.by ? { by: ev.by } : {}) }; l.splice(l.indexOf(job.working), 0, e); }
      e.text = ev.text.trim();
      if (ev.type === "reply") { job.live = null; job.last = e.text; save(key); }
      if (e.el?.isConnected) {
        const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
        e.el.innerHTML = markdown(shownText(e.text));
        if (atBottom) list.scrollTop = list.scrollHeight;
      } else if (key === current) paint();
      return;
    }
    if (ev.type === "ask") {
      // (auto: you said "Always in this Space" for this kind of step earlier, so it just ran)
      l.splice(l.indexOf(job.working), 0, { k: "ask", rid: ev.rid, title: ev.title, detail: ev.detail, why: ev.why, risk: ev.risk, question: !!ev.question, glance: ev.tool === "glance", always: ev.always || "", state: ev.auto ? "auto" : "wait" });
      if (key === current) paint();
      if (!ev.auto && !ctx.visible(key)) ctx.notify(`${p?.name || "A space"} needs your OK: ${ev.title}`, () => openOn(key));
      return;
    }
    if (ev.type !== "done") return;
    jobs.delete(key);
    l.splice(l.indexOf(job.working), 1);
    // messages that didn't get in go next, as one message (in the order you wrote them)
    const pending = [...(later.get(key) || []), ...(ev.left || []).map((mid) => ({ msg: l.find((e) => e.mid === mid) })).filter((x) => x.msg && !later.get(key)?.some((y) => y.msg === x.msg))];
    later.delete(key);
    for (const x of pending) { x.msg.waiting = false; x.msg.full = x.full || x.msg.full; }
    if (pending.length && (ev.stopped || ev.error)) for (const x of pending) x.msg.notSent = true; // you stopped it: these never went
    if (ev.error === "claude-offline") { const mine = [...l].reverse().find((e) => e.k === "me"); if (mine) mine.notSent = true; } // no internet: one click sends it again
    const resend = pending.length && !ev.stopped && !ev.error ? pending : [];
    if (resend.length) setTimeout(() => { const pp = proj(key); if (pp && !jobs.has(key)) start(pp, resend.map((x) => x.full || [x.msg.text, ...(x.msg.files?.length ? ["Attached files (please look at them):", ...x.msg.files.map((f) => "- " + f)] : [])].join("\n")).join("\n\n")); }, 50);
    for (const e of l) if (e.k === "ask" && e.state === "wait") e.state = "deny";
    if (ev.sessionId) { chosen[key] = ev.sessionId; LS.set("projChosen", chosen); }
    if (ev.error) {
      const msg = ev.error === "claude-signed-out" ? "Claude Code is signed out. Open it once and sign in, then try again."
        : ev.error === "claude-missing" ? "I can't find Claude Code on this PC."
        : ev.error === "claude-offline" ? "You're offline, so Claude can't work on this. Check your internet connection and send it again."
        : /^claude-limit/.test(ev.error) ? ctx.limitMessage(ev.error)
        : ev.error === "chat-missing" ? "That chat isn't there any more. The next message starts a fresh one."
        : ev.error === "busy" ? `${p?.name} is still busy.` : "Something went wrong, so it couldn't finish. Try again in a moment.";
      if (ev.error === "chat-missing") { chosen[key] = null; LS.set("projChosen", chosen); }
      push(key, { k: "error", text: msg });
      if (!/^(busy|claude-|chat-)/.test(ev.error)) console.warn("project error", ev.error);
      return;
    }
    if (ev.stopped) { push(key, { k: "info", text: "Stopped." }); return; }
    await refresh();
    if (key === "master" && !job.compact) dispatch(l.filter((e) => e.k === "reply" && e.at >= job.startedAt).map((e) => e.text).join("\n\n") + "\n" + (ev.text || ""));
    if (job.fromMaster) masterResult(key, ev, job);
    if (job.compact) { const c = chatFor(proj(key)); push(key, { k: "info", text: `**Compacted.** The chat continues from a summary${c?.ctx ? ` (about ${K(c.ctx)} tokens now)` : ""}.` }); return; }
    if (job.live) { job.live = null; save(key); }
    if ((ev.text || "").trim()) push(key, { k: "reply", text: ev.text.trim() }); else paint();
    const full = (ev.text || "").trim() || job.last || "";
    if (!ctx.visible(key) && !(job.fromMaster && ctx.visible("master"))) { // Master reports these itself
      unread.add(key);
      const first = full.replace(/[*_#>`]/g, "").split("\n").find((x) => x.trim()) || "";
      ctx.notify(`${p?.name || "Your space"}: ${first.length > 140 ? first.slice(0, 139) + "…" : first}`, () => openOn(key));
    }
  };
  window.api.projects.onEvent(onEv);
  /* ---------- Master: hands work to projects, then reads their replies ---------- */
  const SEND_RE = /<send\s+project\s*=\s*"([^"]+)"\s*>([\s\S]*?)<\/send>/gi;
  const shownText = (t) => String(t || "").replace(SEND_RE, (_m, name, msg) => `\n> **To ${name.trim()}:** ${msg.trim().replace(/\n+/g, " ")}\n`).replace(/<send[^>]*>[\s\S]*$/i, "");
  let batch = null; // { pending: Set<key>, results: [] }
  function dispatch(text) {
    const sends = [...String(text).matchAll(SEND_RE)].map((m) => ({ name: m[1].trim(), msg: m[2].trim() })).filter((s) => s.msg);
    if (!sends.length) return;
    batch = { pending: new Set(), results: [] };
    for (const s of sends) {
      const p = bestMatch(allProjects(), s.name, (x) => x.name);
      if (!p) { batch.results.push(`## ${s.name}\n(There is no project with that name.)`); continue; }
      batch.pending.add(p.key);
      if (jobs.has(p.key)) { jobs.get(p.key).fromMaster = true; addWhileWorking(p, s.msg, [], s.msg, "Master"); }
      else { push(p.key, { k: "me", text: s.msg, from: "Master" }); start(p, s.msg, { fromMaster: true, name: chatFor(p) ? null : s.msg.replace(/\s+/g, " ").slice(0, 50) }); }
    }
    push("master", { k: "info", text: `Sent to ${[...batch.pending].map((k) => "**" + proj(k).name + "**").join(", ")}. I'll report back when they're done.` });
    if (!batch.pending.size) finishBatch();
  }
  function masterResult(key, ev, job) {
    if (!batch?.pending.has(key)) return;
    const replies = logOf(key).filter((e) => e.k === "reply" && e.at >= (job?.startedAt || 0)).map((e) => e.text);
    const last = logOf(key).filter((e) => e.k === "reply").slice(-3).map((e) => e.text).join("\n\n");
    batch.results.push(`## ${proj(key).name}\n${ev.error ? "(It couldn't finish: " + (/^claude-limit/.test(ev.error) ? "the Claude limit is reached" : ev.error) + ")" : ev.stopped ? "(Stopped.)" : (replies.join("\n\n") || last || "(no written reply)").slice(0, 12000)}`);
    batch.pending.delete(key);
    if (!batch.pending.size) finishBatch();
  }
  function finishBatch() {
    const b = batch; batch = null;
    const m = proj("master");
    const note = "(The projects' replies; the user doesn't see this message. Tell them briefly what each did.)\n\n" + b.results.join("\n\n");
    if (jobs.has("master")) return addWhileWorking(m, "", [], note, null, true);
    start(m, note);
  }
  function openOn(key) { current = key; LS.set("projCurrent", key); unread.delete(key); mode = "log"; ctx.openTab(); paint(); }

  return {
    view, bar: barWrap, tags,
    show(on) { view.hidden = barWrap.hidden = !on; if (on) { refresh(); setTimeout(() => input.focus(), 30); } else { plusMenu.hidden = slashMenu.hidden = true; voiceCard.hidden = true; finishMic(); } },
    voice: { toggle: () => toggleMic(), state: () => voiceState, text: () => input.value, grey: () => inputWrap.classList.contains("ghosting") }, // (tests)
    current: () => current, mode: () => mode,
    addFiles(list) { // dropped or pasted files; false when no project is open
      const p = current && proj(current);
      if (!p || !["log", "chats"].includes(mode)) return false;
      if (mode !== "log") { mode = "log"; paint(); }
      for (const f of list) addAttach({ path: f.path, name: f.name, image: f.image });
      paintSend(); return true;
    },
    busyCount: () => jobs.size,
    // Keep as space: the space made from Soleth's chat opens, and Claude Code picks up from its CLAUDE.md
    adopt(r, firstMessage) {
      const key = r.cwd.toLowerCase();
      if (!extra.some((x) => x.key === key)) { extra.push({ key, cwd: r.cwd, name: r.name, chats: [], at: Date.now() }); LS.set("projExtra", extra); }
      current = key; LS.set("projCurrent", key); chosen[key] = null; LS.set("projChosen", chosen);
      mode = "log";
      push(key, { k: "info", text: `New space **${r.name}**, made from your chat with Soleth (the conversation is in its CLAUDE.md).` });
      if (firstMessage) talk(key, firstMessage);
      paint();
    },
    _test: { submit: (t) => { input.value = t; return submit(); }, state: () => ({ current, mode, chosen: { ...chosen }, jobs: [...jobs.keys()], log: current ? logOf(current).map((e) => ({ k: e.k, text: e.text, state: e.state, files: e.files })) : [] }), data: () => data },
  };
}
