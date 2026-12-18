// Soleth's Settings, in a window of their own. Kept quiet on purpose: a plain list of pages on the left; on the right,
// each page is a few headed groups of ruled rows (the setting's name, a line about it, its control).
import "./glance.css";
import { h, iconBtn, openModal, initTooltips } from "./ui.js";
import { icon } from "./icons.js";
import { bindTheme, titlebar } from "./common.js";
import { OCR_LANGS } from "./ocr.js";
import { modelList, powerRow, onLocal, localInfo } from "./localmodels.js";
import CLAUDE_MODELS from "../electron/claude-models.json";

bindTheme();
initTooltips();
document.body.classList.add("settings-window");
let settings = await window.api.settings();

/* ---------------- The pages ---------------- */
const SECTIONS = [
  { id: "general", label: "General" },
  { id: "shii", label: "Soleth" },
  { id: "ai", label: "AI" },
  { id: "voice", label: "Voice" },
  { id: "capture", label: "Screenshots" },
  { id: "shortcuts", label: "Shortcuts" },
  { sep: true },
  { id: "help", label: "Help" },
  { id: "about", label: "About" },
];
const PAGES = SECTIONS.filter((x) => !x.sep);
const OLD_IDS = { text: "capture" }; // (2.10's "Text & languages" page lives in Screenshots now)

function openSettings() {
  let s = settings;
  const pick = (id) => { id = OLD_IDS[id] || id; return PAGES.some((x) => x.id === id) ? id : null; };
  let section = pick(new URLSearchParams(location.search).get("section")) || pick((() => { try { return localStorage.getItem("glance:settingsTab"); } catch { return null; } })()) || "general";
  window.api.onSettings((fresh) => { s = settings = fresh; });
  let paintUpdate = null; // set while the About page is drawn
  window.api.update.onState((u) => paintUpdate?.({ ...u, can: true }));
  // Soleth asked for a given page (Soleth's menu, the reader, the tray)
  window.api.onOpenSettings((arg) => { const id = pick(typeof arg === "string" ? arg : arg?.section); if (id) goTo(id); });
  let winLangs = null;
  window.api.winOcrLangs?.().then((l) => { winLangs = l || []; if (section === "capture") draw(); });

  const nav = h("nav", { class: "set-nav" });
  const inner = h("div", { class: "set-page-inner" });
  const page = h("div", { class: "set-page scroll" }, inner);
  const body = h("div", { class: "settings" }, nav, page);
  function goTo(id) {
    section = id;
    try { localStorage.setItem("glance:settingsTab", id); } catch {}
    draw(); page.scrollTop = 0;
  }

  /* ---------------- Building blocks ---------------- */
  // one setting: its name, a line about it, and its control (stacked: the control goes under the words)
  const row = (label, hint, control, { err, stacked } = {}) => h("div", { class: "set-row" + (stacked ? " stacked" : "") },
    h("div", { class: "set-text" }, h("span", { class: "set-label" }, label),
      hint ? h("span", { class: "set-hint" }, hint) : null,
      err ? h("span", { class: "set-hint err" }, err) : null),
    control);
  const group = (...rows) => h("div", { class: "set-group" }, ...rows.flat().filter(Boolean));
  const groupTitle = (t) => h("div", { class: "set-group-title" }, t);
  const note = (...kids) => h("p", { class: "set-note" }, ...kids);
  const switchEl = (checked, label, onChange) => {
    const input = h("input", { type: "checkbox", checked: !!checked, "aria-label": label });
    input.addEventListener("change", () => onChange(input.checked));
    return h("label", { class: "switch" }, input, h("span", { class: "track" }));
  };
  const toggle = (key, label) => switchEl(s[key], label, (v) => update({ [key]: v }));
  const shiiToggle = (key, label) => switchEl(s.shii?.[key], label, (v) => update({ shii: { ...s.shii, [key]: v } }));
  const seg = (values, current, onPick) => h("div", { class: "seg seg-sm" }, ...values.map(([v, label]) =>
    h("button", { class: "seg-btn" + (current === v ? " active" : ""), onClick: () => onPick(v) }, label)));
  const btn = (label, onClick, { primary, cls = "" } = {}) => h("button", { class: "btn btn-sm" + (primary ? " btn-primary" : "") + (cls ? " " + cls : ""), onClick }, label);
  const folderRow = (path, ...buttons) => h("div", { class: "folder-row" }, h("span", { class: "folder-path", "data-tip": path }, path), ...buttons);
  const state = (text) => (text ? h("span", { class: "set-state" }, text) : null); // how something stands, in plain words
  const combo = (acc) => h("span", { class: "set-keys" }, acc || "");
  // pick one of a few: plain radio rows
  const radios = (items, current, onPick) => items.map((it) =>
    h("button", { class: "set-radio-row" + (it.id === current ? " on" : ""), role: "radio", "aria-checked": String(it.id === current), onClick: () => { if (it.id !== current) onPick(it.id); } },
      h("span", { class: "set-radio" }),
      h("span", { class: "set-text" }, h("span", { class: "set-label" }, it.title), it.line ? h("span", { class: "set-hint" }, it.line) : null),
      state(it.state)));
  const hk = (key, label) => {
    const bad = s.hotkeyStatus?.[key] === false;
    const b = h("button", { class: "hk-btn" + (bad ? " bad" : ""), "data-tip": "Click, then press the new keys" }, s.hotkeys[key]);
    b.addEventListener("click", () => listen(b, key));
    return row(label, null, b, { err: bad ? "Another app is using these keys. Click them to pick others." : null });
  };
  const langName = (code) => ({ en: "English", de: "German", ru: "Russian", tr: "Turkish" })[code.split("-")[0]] || code;

  /* ---------------- General ---------------- */
  // Which app opens a PDF when you double-click it (Windows lets only you choose that, in its own Settings)
  let pdfDef = null;
  const checkPdf = () => window.api.pdfDefault().then((r) => { pdfDef = r; if (section === "general") draw(); }).catch(() => {});
  checkPdf();
  window.addEventListener("focus", () => { if (section === "general") checkPdf(); }); // back from Windows Settings
  const pdfRow = () => pdfDef?.isGlance
    ? row("Open PDFs with Soleth", "Double-clicking a PDF opens it here.", state("On"))
    : row("Open PDFs with Soleth", (pdfDef?.other ? `Right now ${pdfDef.other} opens your PDFs. ` : "") +
        "Click the button, type .pdf in the search box at the top of the Windows page, click the app under “.pdf” and pick Soleth.",
        btn("Open Windows settings", () => window.api.openDefaultApps()));
  const generalPage = () => [
    group(
      row("Look", "In Forest, Soleth is the mushroom, with its own personality. In the others it's a calm orb and a plain assistant.",
        seg([["forest", "Forest"], ["system", "System"], ["light", "Light"], ["dark", "Dark"]], s.theme, (v) => update({ theme: v }))),
      row("Start with Windows", "So Soleth and the shortcuts are there right after you sign in.", toggle("startWithWindows", "Start with Windows"))),
    groupTitle("PDF reader"),
    group(
      row("PDF reader", "Your recent PDFs, Browse files and the PDF tools. Also in Soleth's right-click menu.", btn("Open", () => window.api.openPdfReader())),
      pdfRow()),
  ];

  /* ---------------- Soleth ---------------- */
  // Soleth's memory: an "About you" note you write, and facts it saved when you said yes.
  let mem = null;
  window.api.shii.memory().then((m) => { mem = m; if (section === "shii") draw(); });
  window.api.shii.onMemory((m) => { mem = m; if (section === "shii" && document.activeElement?.id !== "mem-about") draw(); });
  // Soleth's character: plain text in a file you can also edit in Notepad.
  const editCharacter = async () => {
    const chr = await window.api.shii.character();
    const ta = h("textarea", { class: "input chr-text", maxlength: 4000, spellcheck: "false" });
    ta.value = chr.text;
    ta.addEventListener("keydown", (e) => e.stopPropagation());
    const m = openModal({
      title: "Who Soleth is", width: 620, className: "modal-chr",
      body: h("div", { class: "stack", style: { gap: "10px" } },
        h("p", { class: "muted small", style: { margin: 0 } }, "Soleth's personality, voice, likes and dislikes, in your own words. Soleth reads this before everything it says; sarcasm, teasing, mood and memory are added on top."),
        ta,
        h("div", { class: "row gap-sm" },
          h("button", { class: "btn btn-ghost btn-sm", onClick: () => window.api.shii.characterOpen() }, "Open the file"),
          h("button", { class: "btn btn-ghost btn-sm", disabled: chr.isDefault, onClick: () => { ta.value = chr.defaultText; } }, "Back to the original"))),
      actions: [
        { label: "Cancel", onClick: () => m.close() },
        { label: "Save", primary: true, onClick: async () => { await window.api.shii.characterSave(ta.value); m.close(); } },
      ],
    });
    setTimeout(() => ta.focus(), 50);
  };
  const memoryRows = () => {
    if (!mem) return [row("Loading…", null, null)];
    const about = h("textarea", { id: "mem-about", class: "input mem-about", maxlength: 1500, placeholder: "For example: My name is … I study … I'm learning German. I prefer short answers.", spellcheck: "false" });
    about.value = mem.about;
    const count = h("span", { class: "mem-count" }, `${mem.about.length} / 1500`);
    about.addEventListener("input", () => { count.textContent = `${about.value.length} / 1500`; });
    about.addEventListener("change", () => window.api.shii.memorySave({ about: about.value }));
    about.addEventListener("keydown", (e) => e.stopPropagation());
    const n = mem.facts.length;
    const facts = n
      ? h("details", { class: "set-details" }, h("summary", {}, `Show ${n === 1 ? "it" : "all " + n}`),
          h("div", { class: "mem-facts" }, ...mem.facts.map((f) => h("div", { class: "mem-fact" }, h("span", {}, f.text),
            iconBtn("x", "Forget this", () => window.api.shii.forget(f.id), { class: "btn-xs", size: 14 })))),
          h("div", { class: "folder-row", style: { marginTop: "8px" } }, btn("Forget all of them", () => window.api.shii.forget("*"), { cls: "danger-text" })))
      : null;
    return [
      row("About you", "Soleth reads this before every answer. Keep it short.", h("div", { class: "stack", style: { gap: "4px" } }, about, count), { stacked: true }),
      row("Things Soleth learned", n ? `${n} thing${n === 1 ? "" : "s"} you said yes to. Your “About you” note isn't touched when you forget them.` : "Nothing yet. When you tell Soleth something about yourself, it asks before remembering it.",
        facts, { stacked: !!n }),
    ];
  };
  const shiiPage = () => {
    const sh = s.shii || {}, mushroom = s.theme === "forest";
    return [
      group(
        row("Show Soleth", "It sits at the edge of your screen. Drag it anywhere; it remembers the spot.", shiiToggle("show", "Show Soleth")),
        row("Size", null, seg([["small", "Small"], ["medium", "Medium"], ["large", "Large"]], sh.size || "medium", (v) => update({ shii: { ...sh, size: v } }))),
        row("Text size", "In the chat, Spaces and reminders. Soleth itself keeps its size.",
          seg([["normal", "Normal"], ["large", "Large"], ["larger", "Larger"]], sh.textSize || "normal", (v) => update({ shii: { ...sh, textSize: v } }))),
        mushroom ? row("Talks on its own", "Now and then the mushroom says something about what you're doing. Never during full-screen apps or meetings.",
          seg([["off", "Off"], ["rare", "Rarely"], ["normal", "Sometimes"]], sh.comments || "rare", (v) => update({ shii: { ...sh, comments: v } }))) : null,
        row("Visible to screen sharing", "Discord, Teams, OBS and other apps' screenshots see Soleth. Turn off to keep it out of them; you still see it.", shiiToggle("inShares", "Visible to screen sharing")),
        row("Looks at my screen when I ask", "A picture of your screen and its text go along with your question, so Soleth knows what you mean. From the PDF reader it reads the page instead.", shiiToggle("seesScreen", "Looks at my screen"))),
      // the personality is the mushroom's (Forest look); the orb is a plain assistant
      ...(mushroom ? [groupTitle("Personality"),
        group(
          row("Sarcasm", "How often its dry remarks turn sarcastic.", seg([["off", "Off"], ["light", "A little"], ["more", "More"]], sh.sarcasm || "light", (v) => update({ shii: { ...sh, sarcasm: v } }))),
          row("Teasing", "Gentle teasing about your habits. Never about anything personal.", seg([["off", "Off"], ["light", "A little"], ["more", "More"]], sh.roast || "off", (v) => update({ shii: { ...sh, roast: v } }))),
          row("Who Soleth is", "Its character in your own words: personality, voice, likes and dislikes.", btn("Edit", editCharacter)))] : []),
      groupTitle("Memory"),
      group(memoryRows()),
      groupTitle("Spaces"),
      group(
        row("New spaces work with", "A space is a project folder with its own saved chat and memory (its CLAUDE.md). Each space can switch later, in its menu at the top right.",
          seg([["code", "Claude Code"], ["local", "This PC"], ["api", "API key"]], (s.projects || {}).brain || "code", (v) => update({ projects: { ...(s.projects || {}), brain: v } }))),
        row("New spaces go in", "Each space is a folder there.",
          folderRow((s.projects || {}).folder || "Next to your other spaces",
            btn("Change", async () => { const p = await window.api.folderDialog(); if (p) update({ projects: { ...(s.projects || {}), folder: p } }); })), { stacked: true })),
      note(mushroom ? "Hold a click on the mushroom to pet it; right-click it for quick options."
        : "Right-click Soleth for quick options. In this look Soleth is a plain assistant; its personality (sarcasm, teasing, its character) comes with the Forest look."),
    ];
  };

  /* ---------------- AI ---------------- */
  // which way Soleth thinks, and whether each way is ready (checked when the page opens, or with "Check again")
  let aiInfo = null;
  const aiMsg = { local: "", code: "", api: "" };
  const loadAi = (force) => {
    if (aiInfo && !force) return;
    aiInfo = { ...(aiInfo || {}), loading: true };
    const own = settings.ai.baseUrl !== "builtin";
    Promise.all([window.api.ai.detect(own ? settings.ai.baseUrl : "").catch(() => null), window.api.claude.status(true).catch(() => null), window.api.claudeApi.status().catch(() => null), localInfo(force)])
      .then(async ([local, code, api]) => {
        aiInfo = { local, code, api };
        if (own && local?.ok && local.baseUrl !== settings.ai.baseUrl) s = settings = await window.api.setSettings({ ai: { ...settings.ai, baseUrl: local.baseUrl } });
        if (section === "ai") draw();
      });
  };
  let lastLocal = null, localSig = "";
  const localWatch = h("i", { hidden: true });
  body.append(localWatch); // gone when Settings closes
  onLocal(localWatch, (li) => {
    lastLocal = li;
    const sig = JSON.stringify([li.on, li.active, li.engine, li.models.map((m) => m.installed)]);
    if (sig !== localSig) { localSig = sig; if (section === "ai") { s = settings; draw(); } }
  });
  // every Claude model, newest first; the older ones in their own group
  const codeLabel = (m) => m.name + (m.credits ? " (needs usage credits on your plan)" : m.older ? "" : " (" + m.note + ")");
  const CODE_MODELS = [...CLAUDE_MODELS.filter((m) => !m.older).map((m) => ["claude:" + m.id, codeLabel(m)]),
    { group: "Older models", items: CLAUDE_MODELS.filter((m) => m.older).map((m) => ["claude:" + m.id, codeLabel(m)]) }];
  const KEY_ERR = { "not-a-key": "That isn't an API key. It starts with sk-ant-.", empty: "Paste the key first.", "claude-api-key": "Anthropic didn't accept this key (wrong or deleted).", "claude-api-offline": "Can't reach Anthropic. Check the internet connection.", "claude-api-credit": "The key works, but the account has no credit.", "claude-api-nokey": "No key saved." };
  const aiPage = () => {
    loadAi();
    const sh = s.shii || {}, cur = sh.claude || "";
    const brain = cur.startsWith("api:") ? "api" : cur.startsWith("claude:") ? "code" : "local";
    const codeModel = sh.codeModel || (brain === "code" ? cur : "claude:sonnet");
    const apiModel = sh.apiModel || (brain === "api" ? cur : "api:claude-opus-5-5");
    const i = aiInfo || {}, checking = !!i.loading;
    const { local, code, api } = i;
    const builtin = s.ai.baseUrl === "builtin";
    const li = lastLocal; // Soleth's own AI: models, on/off
    const haveLocal = !!li?.models?.some((m) => m.installed);
    const select = (options, value, onChange) => {
      const opt = ([v, label]) => h("option", { value: v, selected: v === value }, label);
      const el = h("select", { class: "input ai-select" }, ...options.map((o) => (o.group ? h("optgroup", { label: o.group }, ...o.items.map(opt)) : opt(o))));
      el.addEventListener("change", () => onChange(el.value));
      return el;
    };
    const msg = (k) => (aiMsg[k] ? h("span", { class: "set-hint" + (/^!/.test(aiMsg[k]) ? " err" : "") }, aiMsg[k].replace(/^!/, "")) : null);
    // is each way ready? (plain words next to it)
    const localSt = builtin
      ? (!li ? "" : !haveLocal ? "No AI downloaded yet" : !li.on ? "Switched off" : "Ready")
      : (checking && !local ? "" : local?.ok ? (local.kind || "Your AI app") : "Your AI app isn't running");
    const codeSt = checking && !code ? "" : code?.available ? "Signed in" : code?.reason === "missing" ? "Not installed" : "Signed out";
    const apiSt = checking && !api ? "" : api?.hasKey ? "Key saved" : "No key yet";
    const notReady = checking && !local && !code && !api ? null
      : brain === "local" && builtin && li && !haveLocal ? "There's no AI on this PC yet, so Soleth can't answer. Download one below."
      : brain === "local" && builtin && li && !li.on ? "The AI on this PC is switched off, so Soleth can't answer. Switch it on below."
      : brain === "local" && !builtin && local && !local.ok ? "Your AI app isn't running, so Soleth can't answer. Open it and start its server."
      : brain === "code" && code && !code.available ? "Claude Code isn't signed in, so Soleth can't answer. Sign in below."
      : brain === "api" && api && !api.hasKey ? "There's no API key yet, so Soleth can't answer. Add one below." : null;
    const pickBrain = (v) => update({ shii: { ...settings.shii, brainSet: true, claude: v === "local" ? "" : v === "code" ? codeModel : apiModel } });
    const top = [
      groupTitle("Soleth answers with"),
      group(radios([
        { id: "local", title: "This PC", line: "Private and free. Works without internet.", state: localSt },
        { id: "code", title: "Claude, with your subscription", line: "Through the Claude Code app, signed in once.", state: codeSt },
        { id: "api", title: "Claude, with an API key", line: "You pay Anthropic for each question.", state: apiSt },
      ], brain, pickBrain)),
      notReady ? h("p", { class: "set-note set-err" }, notReady)
        : note(brain === "local" ? "Your questions and your screen stay on this PC." : "Your question, and the screenshot or page it's about, go to Anthropic."),
    ];

    // 1. This PC: Soleth's own AI (the models it offers), or, under Advanced, your own LM Studio / Ollama
    const models = local?.ok && local.baseUrl !== "builtin" ? local.models || [] : [];
    const addr = h("input", { class: "input ai-addr", value: builtin ? (local?.ok ? local.baseUrl : "http://localhost:1234/v1") : s.ai.baseUrl, spellcheck: "false", "aria-label": "Address" });
    const testAddr = async () => {
      aiMsg.local = "Checking…"; draw();
      const r = await window.api.ai.check(addr.value.trim());
      if (r.ok) { aiInfo.local = r; aiMsg.local = `${r.kind} answers there. Soleth uses it now.`; await update({ ai: { ...settings.ai, ...(settings.ai.baseUrl === "builtin" ? { builtinModel: settings.ai.model } : {}), baseUrl: r.baseUrl, model: r.models?.find((m) => m.loaded)?.id || r.models?.[0]?.id || "" } }); }
      else { aiMsg.local = "!" + (r.error === "not-running" ? "Nothing answers at that address." : r.error); draw(); }
    };
    addr.addEventListener("keydown", (e) => { if (e.key === "Enter") testAddr(); });
    const textRow = (label, st, control) => h("div", { class: "set-row" }, h("div", { class: "set-text" }, h("span", { class: "set-label" }, label), st), control);
    const ownApp = builtin
      ? [h("div", { class: "set-row stacked" },
          h("div", { class: "set-text" }, h("span", { class: "set-label" }, "Use your own AI app instead"),
            h("span", { class: "set-hint" }, local?.ok ? `${local.kind} is running on this PC. Enter its address and click Use.` : "Already use LM Studio or Ollama? Start its server, enter its address and click Use. Only addresses on this computer work."), msg("local")),
          h("div", { class: "folder-row" }, addr, btn("Use", testAddr)))]
      : [textRow(local?.kind && local.kind !== "AI server" ? local.kind : "Your AI app",
          h("span", { class: "set-hint" }, checking && !local ? "Looking…" : local?.ok ? `Running, ${models.length} model${models.length === 1 ? "" : "s"} ready` : "Not running on this PC"),
          h("div", { class: "folder-row" }, btn("Check again", () => loadAi(true)),
            btn("Use Soleth's own AI", () => { aiMsg.local = ""; update({ ai: { ...settings.ai, baseUrl: "builtin", model: settings.ai.builtinModel || "" } }); }))),
        models.length ? row("Model", "Pick one that sees pictures, so Soleth can look at your screen.",
          select(models.map((m) => [m.id, m.id.split("/").pop() + (m.vision ? " (sees pictures)" : "") + (m.loaded === false ? " (not loaded)" : "")]), s.ai.model || (models.find((m) => m.loaded) || models[0]).id,
            (v) => update({ ai: { ...settings.ai, model: v } }))) : null,
        h("div", { class: "set-row stacked" },
          h("div", { class: "set-text" }, h("span", { class: "set-label" }, "Address"), h("span", { class: "set-hint" }, "Only addresses on this computer work."), msg("local")),
          h("div", { class: "folder-row" }, addr, btn("Test", testAddr)))];
    const adv = h("details", { class: "ai-adv set-details", open: !builtin || !!aiMsg.local }, h("summary", {}, "Advanced: use LM Studio or Ollama"), ...ownApp.filter(Boolean));
    const localPart = builtin
      ? [group(haveLocal ? powerRow({ row }) : null, modelList({ brainLocal: brain === "local" })),
         note("Download one once (from Hugging Face, the usual home of open AI models). Then it works without internet and nothing you ask leaves this PC. Bigger models answer better but need more memory."),
         group(adv)]
      : [group(adv), note("Soleth is using your own AI app. Soleth's own AI is one click away: “Use Soleth's own AI”.")];

    // 2. Claude through Claude Code
    const codeAction = checking && !code ? null
      : code?.available ? btn("Check again", () => loadAi(true))
      : code?.reason === "missing" ? h("div", { class: "folder-row" }, h("a", { class: "btn btn-sm", href: "https://claude.com/claude-code" }, "Get Claude Code"), btn("Check again", () => loadAi(true)))
      : h("div", { class: "folder-row" }, btn("Sign in", async () => {
          const r = await window.api.claude.signIn();
          aiMsg.code = r.ok ? "Finish signing in in the Claude Code window (your browser opens from there), then click Check again." : "!Couldn't start Claude Code.";
          draw();
        }, { primary: true }), btn("Check again", () => { aiMsg.code = ""; loadAi(true); }));
    const codePart = [
      groupTitle("Claude subscription"),
      group(
        textRow("Claude Code", h("div", { class: "stack-tight" },
          h("span", { class: "set-hint" }, checking && !code ? "Looking…" : code?.available ? "Signed in" + (code.plan ? `, ${code.plan} plan` : "")
            : code?.reason === "missing" ? "Not installed on this PC" : "Signed out"), msg("code")), codeAction),
        row("Model", "Haiku answers fastest, Opus best.", select(CODE_MODELS, codeModel, (v) => update({ shii: { ...sh, codeModel: v, ...(brain === "code" ? { claude: v } : {}) } })))),
      note("Uses your Claude plan through the Claude Code app. Soleth can also open files, folders and apps on your PC; it always asks first."),
    ];

    // 3. Claude with an API key
    let keyControl;
    if (api?.hasKey) keyControl = h("div", { class: "folder-row" },
      btn("Test", async () => {
        aiMsg.api = "Checking…"; draw();
        const r = await window.api.claudeApi.test();
        aiMsg.api = r.ok ? "The key works." : "!" + (KEY_ERR[r.error] || String(r.error).replace(/^claude-api-\w+: /, ""));
        draw();
      }),
      btn("Remove", async () => {
        await window.api.claudeApi.removeKey();
        aiInfo.api = await window.api.claudeApi.status(); aiMsg.api = "Key removed from this PC.";
        if (brain === "api") await update({ shii: { ...sh, claude: "" } }); else draw();
      }, { cls: "danger-text" }));
    else {
      const key = h("input", { class: "input ai-key", type: "password", placeholder: "sk-ant-…", spellcheck: "false", autocomplete: "off", "aria-label": "API key" });
      const save = async () => {
        aiMsg.api = "Checking the key with Anthropic…"; draw();
        const r = await window.api.claudeApi.setKey(key.value);
        if (r.ok) { aiInfo.api = await window.api.claudeApi.status(); aiMsg.api = "Saved. The key works."; await update({ shii: { ...sh, brainSet: true, claude: apiModel, apiModel } }); }
        else { aiMsg.api = "!" + (KEY_ERR[r.error] || "That didn't work: " + String(r.error).replace(/^claude-api-\w+: /, "")); draw(); }
      };
      key.addEventListener("keydown", (e) => { if (e.key === "Enter") save(); });
      keyControl = h("div", { class: "folder-row" }, key, btn("Save", save, { primary: true }));
    }
    const apiPart = [
      groupTitle("Claude API key"),
      group(
        h("div", { class: "set-row" + (api?.hasKey ? "" : " stacked") }, h("div", { class: "set-text" }, h("span", { class: "set-label" }, "API key"),
          api?.hasKey ? h("span", { class: "set-hint" }, `Saved (${api.hint}), locked to your Windows account`)
            : h("span", { class: "set-hint" }, "Make a key at ", h("a", { href: "https://console.anthropic.com/settings/keys" }, "console.anthropic.com"), " → API keys, and paste it here. Soleth checks it, then keeps it encrypted on this PC."),
          msg("api")), keyControl),
        row("Model", "Haiku costs the least, Opus answers best.", select([...(api?.models || []).filter((m) => !m.older).map((m) => [m.id, `${m.name} (${m.note})`]),
          { group: "Older models", items: (api?.models || []).filter((m) => m.older).map((m) => [m.id, m.name]) }], apiModel, (v) => update({ shii: { ...sh, apiModel: v, ...(brain === "api" ? { claude: v } : {}) } })))),
      note("You pay Anthropic for each question, from your account's credit. With a key Soleth chats, looks at your screen and PDFs and uses the PDF reader; opening files and apps on your PC needs Claude Code."),
    ];
    return [...top, ...(brain === "local" ? [groupTitle("This PC"), ...localPart] : brain === "code" ? codePart : apiPart)];
  };

  /* ---------------- Voice ---------------- */
  const voiceRow = () => {
    const hint = h("span", {}, "Checking…");
    const rm = btn("Remove", async () => paint(await window.api.voice.remove()));
    rm.hidden = true;
    const paint = (st) => {
      const has = st.gpu || st.cpu;
      hint.textContent = st.downloading ? "Downloading…" : has ? `Downloaded (${Math.round(st.bytes / 1e6)} MB). Works without internet.` : "Not downloaded yet. Click the mic in Soleth's chat to get it (once).";
      rm.hidden = !has || !!st.downloading;
    };
    window.api.voice.status().then(paint);
    return row("Voice pack", hint, rm);
  };
  const niceWake = (p) => p.replace(/\b\w/g, (c) => c.toUpperCase());
  const sendWordInput = () => {
    const inp = h("input", { class: "input set-word", value: s.shii?.sendWord ?? "abracadabra", placeholder: "Off", maxlength: 40, spellcheck: "false", "aria-label": "Send word" });
    inp.addEventListener("change", () => update({ shii: { ...(s.shii || {}), sendWord: inp.value.trim() } }));
    return inp;
  };
  // Talk without typing: the wake phrase and the talk button (settings.listen)
  const L = () => ({ wake: false, phrase: "hey jarvis", sensitivity: "normal", button: true, stayOn: true, ...(s.listen || {}) });
  const setListen = (p) => update({ listen: { ...L(), ...p } });
  const wakeRow = () => {
    const hint = h("span", {}, "Say “" + niceWake(L().phrase) + ", open Notepad” and Soleth does it, no clicks. While this is on, the mic listens for the phrase (Windows shows its mic icon); nothing is saved or sent anywhere, and what you say after it is read here on this PC.");
    const sw = switchEl(L().wake, "Listen for the wake phrase", async (on) => {
      if (!on) return setListen({ wake: false });
      const st = await window.api.listen.status();
      if (!st.installed) {
        hint.textContent = "Getting the wake word pack (18 MB, once)…";
        const off = window.api.listen.onProgress((p) => { const d = p.downloading; if (d?.total) hint.textContent = "Getting the wake word pack: " + Math.floor((d.done / d.total) * 100) + "%"; });
        const r = await window.api.listen.download(); off();
        if (!r.ok) { hint.textContent = r.error === "cancelled" ? "Download stopped." : "The download didn't work: " + r.error; sw.querySelector("input").checked = false; return; }
      }
      setListen({ wake: true });
    });
    return row("Wake phrase", hint, sw);
  };
  const phraseInput = () => {
    const inp = h("input", { class: "input set-word", value: L().phrase, placeholder: "hey jarvis", maxlength: 30, spellcheck: "false", "aria-label": "Wake phrase" });
    inp.addEventListener("change", () => { const v = inp.value.trim().replace(/[^A-Za-z' ]/g, "").replace(/\s+/g, " "); if (v.split(" ").join("").length >= 4) setListen({ phrase: v.toLowerCase() }); else inp.value = L().phrase; });
    return inp;
  };
  const voicePage = () => [
    groupTitle("Talk without typing"),
    group(
      wakeRow(),
      row("The phrase", "Two or three syllables that aren't everyday words work best (hey jarvis, okay computer). English letters only.", phraseInput()),
      row("How easily it wakes", "More often: it also hears you from further away, but may wake by mistake now and then.",
        seg([["low", "Less often"], ["normal", "Normal"], ["high", "More often"]], L().sensitivity, (v) => setListen({ sensitivity: v }))),
      row("Talk button", "A small mic on Soleth: click it and talk, no phrase needed.",
        switchEl(L().button, "Talk button", (v) => setListen({ button: v }))),
      row("Keep listening", "After the phrase or a click on the mic, Soleth keeps listening and does everything you say, one after another, until you click the mic again or say “stop listening”. Anything that sends, deletes, pays or closes something asks first; say yes or no. Off: one request at a time.",
        switchEl(L().stayOn !== false, "Keep listening", (v) => setListen({ stayOn: v })))),
    note("If you ask it to do something (open an app, set a reminder), it just does it, with a short note by Soleth. If your words need an answer, Soleth's chat opens with your message and the answer."),
    groupTitle("Typing with your voice"),
    group(
      voiceRow(),
      row("Send word", "Say it at the end and Soleth sends what you said, as if you pressed Enter. A long, unusual word works best (abracadabra, kaboom, eureka). Empty turns it off.", sendWordInput())),
    groupTitle("How to talk to Soleth"),
    h("ol", { class: "set-steps" },
      h("li", {}, "Click the mic in Soleth's chat and talk. Click again, check the text, and send."),
      h("li", {}, `Hold the mic, or press ${s.hotkeys.voice}, to keep talking: after each answer the mic opens again. Click it or press the keys again to stop.`),
      h("li", {}, "Your voice is turned into text right here on this PC (English only). The mic is only on while you talk, or while the wake phrase is on.")),
  ];

  /* ---------------- Screenshots ---------------- */
  const capturePage = () => [
    groupTitle("After a screenshot"),
    group(radios([
      { id: "ask", title: "Offer to ask Soleth", line: "A small note with Save and Ask about it." },
      { id: "shii", title: "Ask Soleth right away", line: "Soleth's chat opens with the screenshot." },
      { id: "none", title: "Just copy it", line: "Only a small “Copied” sign." },
    ], s.afterCapture === "editor" ? "ask" : s.afterCapture || "ask", (v) => update({ afterCapture: v }))),
    note("Every screenshot is copied right away, so you can paste it anywhere with Ctrl+V."),
    groupTitle("Options"),
    group(
      row("Include Soleth", "Soleth is in your screenshots. The mushroom button in the capture bar changes it for the one you're taking.", toggle("captureShii", "Include Soleth")),
      row("Countdown", "For the countdown screenshot. Press its keys again to cancel.",
        seg([[3, "3 s"], [5, "5 s"], [10, "10 s"]], s.delaySeconds || 3, (v) => update({ delaySeconds: v }))),
      row("Save folder", "Where Save puts a screenshot. Soleth itself keeps screenshots for a week.",
        folderRow(s.saveFolderResolved, btn("Change", async () => { const p = await window.api.folderDialog(); if (p) update({ saveFolder: p }); })), { stacked: true })),
    groupTitle("Reading text"),
    group(row("Languages on your screen", (winLangs
        ? `Windows reads ${winLangs.map(langName).join(", ") || "no languages"} itself (best quality); Soleth reads the others. Add languages in Windows Settings › Time & language.`
        : "Pick every language that appears on your screen.") + " Used by Copy text from screen, and when Soleth reads your screen.",
      h("div", { class: "chips" }, ...OCR_LANGS.map((l) => {
        const on = s.ocrLangs.includes(l.code);
        return h("button", { class: "chip" + (on ? " on" : ""), onClick: () => {
          const next = on ? s.ocrLangs.filter((x) => x !== l.code) : [...s.ocrLangs, l.code];
          if (next.length) update({ ocrLangs: next });
        } }, on ? h("span", { class: "chip-check", html: icon("check", 13) }) : null, l.label);
      })), { stacked: true })),
  ];

  /* ---------------- Shortcuts ---------------- */
  const shortcutsPage = () => [
    note("These work anywhere in Windows, even when no Soleth window is open. Click one, then press the new keys (Esc cancels)."),
    groupTitle("Screenshots"),
    group(
      hk("capture", "Take a screenshot"),
      hk("delayed", "Screenshot after a countdown"),
      hk("text", "Copy text from the screen"),
      row("Print Screen key", "The PrtSc key opens Soleth's capture bar too.", toggle("printScreen", "Use the Print Screen key"),
        { err: s.printScreen && s.hotkeyStatus?.printScreen === false ? "Windows is keeping this key for its Snipping Tool." : null }),
      s.printScreen && s.hotkeyStatus?.printScreen === false ? row("Free the Print Screen key", "In Windows settings, turn off “Use the Print screen key to open screen capture”, then come back and click Try again.",
        h("div", { class: "folder-row" }, btn("Open Windows settings", () => window.api.openKeyboardSettings()), btn("Try again", () => update({ printScreen: true }))), { stacked: true }) : null),
    groupTitle("Soleth"),
    group(
      hk("shii", "Ask Soleth"),
      hk("selection", "Ask Soleth about the text you selected"),
      hk("voice", "Talk to Soleth")),
    h("div", { class: "folder-row" }, btn("Reset all to the original keys", () => update({ hotkeys: null }))),
    note("On German, Polish and some other keyboards Ctrl+Alt is the same as AltGr. If a shortcut stops you typing a character like @, pick other keys for it."),
  ];

  /* ---------------- Help ---------------- */
  const helpPage = () => {
    const k = (key) => s.hotkeys[key];
    const go = (label, sec) => btn(label, () => goTo(sec));
    return [
      groupTitle("The everyday things"),
      group(
        row("Take a screenshot", `Press ${k("capture")}${s.printScreen ? " (or Print Screen)" : ""} anywhere and drag over what you want, or pick Window or Full screen in the bar at the top. It's copied right away: paste it with Ctrl+V.`, null),
        row("Copy text from the screen", `Press ${k("text")} and drag over any text, even inside a picture or a video. It's copied, ready to paste.`, null),
        row("Read and mark PDFs", "Double-click a PDF, or right-click Soleth and choose “PDF reader”. Highlight, write, sign and fill in forms with the tools at the top, then Save.", null),
        row("Ask Soleth", `Click Soleth or press ${k("shii")} and ask about anything on your screen. Soleth can also set reminders.`, go("AI settings", "ai")),
        row("Work in your spaces", "A space is a project: a folder, a saved chat and a memory file. Open the Spaces tab, pick one and say what you want. Claude Code, the AI on this PC or your API key does the work; pick which in the space's menu at the top right.", null),
        row("Turn a chat into a space", "When a chat becomes a real project, click the layers button next to New chat (Soleth also offers it once). The conversation goes along.", null),
        row("Let Soleth do things on your PC", "Ask in the chat or a space, for example “open Notepad and type hello”. Soleth asks first, then works on the screen; a strip shows each step, with Stop. It never sends emails, pays or types passwords for you, and doesn't work in banking or password apps.", null),
        row("Attach files, show your screen", "The + by the message box attaches a file or a recent screenshot. The eye sends a picture of your screen with your message (in a space, only while it's open).", null),
        row("Talk to Soleth without typing", "Click the small mic on Soleth and say what you want, or turn on the wake phrase in Settings → Voice and say “Hey Jarvis, …”. When you stop talking, Soleth does it. Questions open the chat with the answer.", null),
        row("Soleth too chatty?", "Right-click Soleth and choose “Hide Soleth”. To bring it back, click the Soleth icon by the clock.", go("Soleth settings", "shii"))),
      groupTitle("In the PDF reader"),
      group(
        row("Open a PDF", null, combo("Ctrl+O")),
        row("New tab (your recent PDFs)", null, combo("Ctrl+T")),
        row("Next tab", null, combo("Ctrl+Tab")),
        row("Close the tab", null, combo("Ctrl+W")),
        row("Find in the PDF", null, combo("Ctrl+F")),
        row("Print", null, combo("Ctrl+P"))),
      groupTitle("Something not working?"),
      group(
        row("Soleth doesn't answer", "Soleth needs an AI. The AI page shows what's missing and the one step to fix it.", go("AI settings", "ai")),
        row("A shortcut does nothing", "Another app may be using the same keys. Pick other keys; the taken ones are marked in red.", go("Shortcuts", "shortcuts")),
        row("Soleth seems to be gone", "It keeps running by the clock (the Soleth icon, maybe under the ^ arrow). Click it to bring Soleth back; right-click it for everything else.", null)),
    ];
  };

  /* ---------------- About ---------------- */
  const aboutPage = () => {
    const ver = h("span", { class: "set-state" }, "…"), dataPath = h("span", { class: "folder-path" }, "…");
    window.api.appInfo().then((i) => { ver.textContent = i.version; dataPath.textContent = i.dataDir; dataPath.dataset.tip = i.dataDir; });
    const li = (t) => h("li", {}, t);
    // Updates: what the updater is doing right now, with Check now / Restart now
    const updateBox = h("div", { class: "set-row" });
    const hhmm = (t) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    paintUpdate = (u) => {
      if (!u) return;
      const line = !u.can ? "Updates come with the installed app."
        : u.status === "checking" ? "Looking for a newer version…"
        : u.status === "downloading" ? `Downloading ${u.version || "the new version"}… ${u.percent || 0}%`
        : u.status === "ready" ? `${u.version} is ready. It installs when you quit Soleth.`
        : u.status === "error" ? u.error + (u.checkedAt ? ` (${hhmm(u.checkedAt)})` : "")
        : u.status === "current" ? `You have the newest version (checked at ${hhmm(u.checkedAt)}).`
        : s.autoUpdate === false ? "Automatic updates are off." : "Soleth looks for updates by itself.";
      const ctl = u.status === "ready" ? btn("Restart now", () => window.api.update.restart(), { primary: true })
        : !u.can || u.status === "checking" || u.status === "downloading" ? null
        : btn("Check now", async () => paintUpdate(await window.api.update.check()));
      updateBox.replaceChildren(...row("Updates", line, ctl).childNodes); // the same row element, new insides
    };
    window.api.update.state().then((u) => paintUpdate(u));
    return [
      group(
        row("Soleth", "An assistant, screenshots and a PDF reader, working on this PC.", ver),
        updateBox,
        row("Update automatically", "Soleth looks for a new version now and then, downloads it and installs it when you quit.", toggle("autoUpdate", "Update automatically"))),
      group(
        row("Data folder", "Settings, Soleth's memory, reminders, recent screenshots and downloaded models. Uninstalling keeps it; delete it to remove everything.",
          h("div", { class: "folder-row" }, dataPath, btn("Open", () => window.api.openDataFolder())), { stacked: true }),
        row("Open-source software", "Soleth is built with open-source parts (llama.cpp, PDF.js, Tesseract, Whisper and more).", btn("Licenses", () => window.api.openNotices()))),
      groupTitle("Privacy"),
      h("ul", { class: "set-list" },
        li("Screenshots, reading text, voice typing and the PDF reader work entirely on this PC."),
        li("Soleth answers on this PC too, unless you choose Claude on the AI page. Then your question, and the screenshot or page it's about, go to Anthropic."),
        li("Soleth only goes online to download an AI model or the voice pack when you click to get them, and to look for a new version of itself on GitHub (Update automatically, above)."),
        li("An API key is kept encrypted on this PC and only sent to Anthropic.")),
    ];
  };

  const pages = { general: generalPage, shii: shiiPage, ai: aiPage, voice: voicePage, capture: capturePage, shortcuts: shortcutsPage, help: helpPage, about: aboutPage };

  function draw() {
    nav.replaceChildren(...SECTIONS.map((x) => x.sep ? h("div", { class: "set-nav-sep" }) : h("button", {
      class: "set-nav-btn" + (x.id === section ? " active" : ""), "aria-current": x.id === section ? "page" : null,
      onClick: () => goTo(x.id),
    }, x.label)));
    const keep = page.scrollTop;
    const sec = PAGES.find((x) => x.id === section);
    inner.replaceChildren(h("div", { class: "set-page-head" }, h("h3", {}, section === "about" ? "About" : sec.label)), ...pages[section]());
    page.scrollTop = keep;
  }
  const update = async (patch) => { s = settings = await window.api.setSettings(patch); draw(); };
  const listen = (b, key) => {
    b.classList.add("listening");
    b.replaceChildren("Press the new keys");
    window.api.pauseHotkeys(true);
    const finish = (acc) => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("keyup", onUp, true);
      window.api.pauseHotkeys(false);
      if (acc) update({ hotkeys: { ...s.hotkeys, [key]: acc } });
      else draw();
    };
    const accFrom = (e, keyName) => [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Super", keyName].filter(Boolean).join("+");
    const keyName = (e) => {
      if (/^Key[A-Z]$/.test(e.code)) return e.code.slice(3);
      if (/^Digit\d$/.test(e.code)) return e.code.slice(5);
      if (/^F\d{1,2}$/.test(e.key)) return e.key;
      return { Space: "Space", PrintScreen: "PrintScreen", Insert: "Insert", Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown" }[e.code] || null;
    };
    const onKey = (e) => {
      e.preventDefault(); e.stopPropagation();
      if (e.key === "Escape") return finish(null);
      const k = keyName(e);
      if (!k) return;
      const plainOk = /^F\d/.test(k) || k === "PrintScreen";
      if (!e.ctrlKey && !e.altKey && !e.metaKey && !plainOk) return; // needs a modifier so it doesn't eat normal typing
      finish(accFrom(e, k));
    };
    // Windows only reports Print Screen on key up
    const onUp = (e) => { if (e.code === "PrintScreen") { e.preventDefault(); finish(accFrom(e, "PrintScreen")); } };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("keyup", onUp, true);
  };
  draw();
  document.getElementById("app").replaceWith(h("div", { id: "app" }, titlebar(h("span", { class: "settings-title" }, "Settings")), body));
}
openSettings();
