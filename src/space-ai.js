// A space with another AI than Claude Code: the AI on this PC, or Claude through an API key.
// Soleth does here what Claude Code does by itself: it gives the AI the space's memory (CLAUDE.md, the same file
// Claude Code reads, so you can switch AIs and keep it), the list of files, and lets it read files ([read: path]),
// save files ([write: path] … [/write], after your OK; the old version goes to the Recycle Bin), and open things and
// type ([open:], [type:], [key:], after your OK). The chat itself is the space's log, so it continues after a switch.
// It talks to the space's page with the same events Claude Code's runs send ("part", "reply", "ask", "done").

const ROUNDS = 4; // reading files and answering again, at most this many times per message
const HISTORY = 16; // the last messages that go along (earlier ones are in the summary)

function promptFor(p, info, local) {
  const memory = (info.memory || "").trim();
  const files = info.files || [];
  const cap = local ? 6000 : 25000;
  return `You are Soleth, working with the user on their project "${p.name}". Its folder: ${p.cwd}\n` +
    "Be clear and direct, and do the work rather than describe it. Answer in the same language as the user.\n\n" +
    "PROJECT MEMORY (the file CLAUDE.md in the folder; keep it up to date: when something important is decided, done or planned, write the whole file again with [write: CLAUDE.md]):\n" +
    (memory ? memory.slice(0, cap) + (memory.length > cap ? "\n(…the rest of the file is longer)" : "") : "(empty: write a first CLAUDE.md when you learn what the project is about)") + "\n\n" +
    `FILES IN THE FOLDER (${files.length}${files.length >= 150 ? "+" : ""}):\n${files.slice(0, local ? 60 : 150).join("\n") || "(no files yet)"}\n\n` +
    "TOOLS (write these tags in your reply; paths are relative to the folder):\n" +
    "- [read: path/to/file] reads a file (or lists a folder); what's in it comes back to you in the next message. Read a file before changing it; never guess what's in it.\n" +
    "- [write: path/to/file]\nthe whole new content of the file\n[/write] creates or replaces a file (the user approves; the old version goes to the Recycle Bin).\n" +
    "- [open: notepad | https://… | a file in the folder], [type: text] (types into the app in front), [key: enter | ctrl+s | …]: things on the PC, after the user approves.\n" +
    "Don't put code meant for a file in the chat; write it to the file. Say in a few words what you did.";
}

// [read: …], [write: …]…[/write], [open:]/[type:]/[key:] out of a reply
export function parseTags(t) {
  const reads = [], writes = [], acts = [];
  let text = String(t || "");
  text = text.replace(/\[write:\s*([^\]\n]+)\]\n?([\s\S]*?)\[\/write\]/gi, (_m, p, body) => { writes.push({ path: p.trim(), text: body.replace(/\n$/, "") }); return ""; });
  const open = text.search(/\[write:[^\]]*\][\s\S]*$/i); // a file still being written
  const partial = open >= 0 && !/\[\/write\]/i.test(text.slice(open));
  if (partial) text = text.slice(0, open) + "\n_(writing a file…)_";
  text = text.replace(/\[read:\s*([^\]]+)\]/gi, (_m, p) => { reads.push(p.trim()); return ""; });
  text = text.replace(/\[(open|type|key):\s*([^\]]*)\]/gi, (_m, k, a) => { if (a.trim()) acts.push({ kind: k.toLowerCase(), arg: k.toLowerCase() === "type" ? a : a.trim() }); return ""; });
  text = text.replace(/^\s*\[[a-z]+\]\s*/i, ""); // a mood tag, if the AI adds one out of habit
  return { text: text.replace(/\n{3,}/g, "\n\n").trim(), reads, writes, acts, partial };
}

/**
 * opts: { brain: "local" | "api", settings(), logOf(key), emit(ev), ask(key, card) → Promise<"always"|true|false>, allowed(key, kind) → bool }
 * returns { stop() }
 */
export function runSpaceAI(p, text, jobId, opts) {
  const { emit } = opts;
  const ev = (o) => emit({ cwd: p.isMaster ? "master" : p.cwd, jobId, ...o });
  let stopped = false, curId = null;
  const via = opts.brain;
  const stop = () => { stopped = true; if (curId) (via === "api" ? window.api.claudeApi.stop(curId) : window.api.ai.stop(curId)); ev({ type: "done", stopped: true }); };

  // one answer from the AI, streamed as "part"
  const listeners = runSpaceAI.listeners ||= new Map();
  if (!runSpaceAI.bound) { runSpaceAI.bound = true; window.api.ai.onChunk((c) => listeners.get(c.id)?.(c)); }
  const ask = (system, msgs) => new Promise((resolve) => {
    const id = "sp" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    curId = id;
    let out = "";
    listeners.set(id, (c) => {
      if (c.activity) ev({ type: "activity", text: c.activity });
      if (c.delta) { out += c.delta; const t = parseTags(out).text; if (t) ev({ type: "part", text: t, by: who }); }
      if (c.done) { listeners.delete(id); curId = null; resolve({ text: out, error: c.error, stopped: c.stopped }); }
    });
    const s = opts.settings() || {};
    const all = [{ role: "system", content: system }, ...msgs];
    if (via === "api") window.api.claudeApi.chat(id, { model: (s.shii?.claude || "").startsWith("api:") ? s.shii.claude : "", messages: all, effort: s.shii?.effort || "" });
    else window.api.ai.chat(id, s.ai?.baseUrl || "builtin", { model: s.ai?.model || "", messages: all, temperature: 0.4, ...(s.ai?.think ? {} : { reasoning_effort: "none" }) });
  });
  const who = via === "api" ? "Claude (API key)" : "Soleth (this PC)";

  (async () => {
    try {
      ev({ type: "activity", text: "Reading the space" });
      const info = await window.api.projects.spaceInfo(p.cwd);
      if (info.error) return ev({ type: "done", error: info.error });
      const system = promptFor(p, info, via === "local");
      // the space's log is the conversation (Claude Code's replies too, after a switch)
      const log = opts.logOf(p.key).filter((e) => (e.k === "me" && !e.hidden) || e.k === "reply");
      const past = log.slice(-HISTORY - 1, -1).map((e) => ({ role: e.k === "me" ? "user" : "assistant", content: e.k === "me" ? (e.full || e.text) : e.text }));
      while (past.length && past[0].role !== "user") past.shift();
      const msgs = [...past, { role: "user", content: text }];
      for (let round = 0; round < ROUNDS && !stopped; round++) {
        ev({ type: "activity", text: round ? "Carrying on" : "Thinking" });
        const r = await ask(system, msgs);
        if (stopped) return;
        if (r.error) return ev({ type: "done", error: r.error === "local-off" || r.error === "local-none" || /^claude-api/.test(r.error) ? r.error : "Something went wrong: " + r.error });
        const tags = parseTags(r.text);
        if (tags.text) ev({ type: "reply", text: tags.text, by: who });
        const notes = [];
        // files to save: one card for all of them
        if (tags.writes.length) {
          const title = tags.writes.length === 1 ? `Save ${tags.writes[0].path}` : `Save ${tags.writes.length} files`;
          const ok = opts.allowed(p.key, "files") ? true : await opts.ask(p.key, { kind: "files", title, detail: tags.writes.map((w) => `${w.path} (${w.text.split("\n").length} lines)`).join("\n"), why: "Wants to save files in this space" });
          if (stopped) return;
          if (ok) {
            const res = await window.api.projects.writeFiles(p.cwd, tags.writes);
            for (const x of res) notes.push(x.ok ? `Saved ${x.path}${x.replaced ? " (the old version is in the Recycle Bin)" : ""}.` : `Couldn't save ${x.path}: ${x.error}.`);
          } else notes.push("The user didn't allow saving the files.");
        }
        if (tags.acts.length) {
          const ok = opts.allowed(p.key, "screen") ? true : await opts.ask(p.key, { kind: "screen", title: tags.acts.length === 1 ? actLabel(tags.acts[0]) : `${tags.acts.length} steps on your PC`, detail: tags.acts.length > 1 ? tags.acts.map(actLabel).join("\n") : "", why: "Wants to do this on your PC" });
          if (stopped) return;
          if (ok) {
            const acts = tags.acts.map((a) => (a.kind === "open" && !/^https?:|^[a-z]:[\\/]/i.test(a.arg) && /[\\/.]/.test(a.arg) ? { ...a, arg: p.cwd + "\\" + a.arg.replace(/\//g, "\\") } : a));
            const res = await window.api.screen.basic(acts);
            res.forEach((x) => notes.push(`${actLabel(x)}: ${x.ok ? "done" : "didn't work (" + (x.why || "?") + ")"}.`));
          } else notes.push("The user didn't allow it.");
        }
        if (notes.length) ev({ type: "activity", text: notes.at(-1) });
        if (!tags.reads.length) {
          if (notes.length) ev({ type: "reply", text: notes.map((n) => "_" + n + "_").join("\n"), by: who });
          break;
        }
        // files to read: what's in them goes back for the next round
        const got = await window.api.projects.readFiles(p.cwd, tags.reads);
        ev({ type: "activity", text: "Reading " + tags.reads.join(", ") });
        msgs.push({ role: "assistant", content: r.text }, { role: "user", content:
          "(Soleth, not the user:)\n" + [...notes, ...got.map((g) => g.error ? `[read: ${g.path}] ${g.error}` : `[read: ${g.path}]${g.cut ? " (only the beginning, it's long)" : ""}\n"""\n${g.text}\n"""`)].join("\n\n") +
          "\n\nCarry on with what the user asked." });
      }
      if (!stopped) ev({ type: "done", ok: true });
    } catch (e) { if (!stopped) ev({ type: "done", error: String(e?.message || e) }); }
  })();
  return { stop };
}
const actLabel = (a) => a.kind === "open" ? `Open ${a.arg}` : a.kind === "type" ? `Type “${a.arg.length > 50 ? a.arg.slice(0, 50) + "…" : a.arg}”` : `Press ${a.arg}`;
