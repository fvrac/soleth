// Soleth's Projects: your Claude Code projects and their chats, and talking to them without opening VS Code.
// The list comes from Claude Code's own records on this PC (~/.claude/projects/*/<chat id>.jsonl: each chat file
// has the project folder ("cwd") and an automatic title). Talking to a project runs the user's own Claude Code in
// that folder, continuing the chosen chat (--resume), so it has the whole conversation and the project's memory.
// It runs in Claude Code's "auto" mode (as in VS Code): it decides most things itself, and what it would ask about
// comes to Soleth as an Allow card. One Claude Code process per project, kept for follow-ups.
const { app, ipcMain, shell } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const netcheck = require("./netcheck.cjs");
const { spawn } = require("node:child_process");
const { findExe, cleanEnv, describe, riskOf, DANGER } = require("./claude.cjs");
const bridge = require("./glance-bridge.cjs");
const MODEL_IDS = new Set(require("./claude-models.json").map((m) => m.id));

const ROOT = () => process.env.GLANCE_CLAUDE_PROJECTS_DIR || path.join(os.homedir(), ".claude", "projects"); // the variable is for tests only
// Chats run from Soleth compact by themselves at 500K tokens (VS Code keeps its own setting): long chats cost a lot
const COMPACT = { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "500000" };
const IDLE_MS = 15 * 60 * 1000;

/* ---------- reading the chats ---------- */
const cache = new Map(); // file -> { mtimeMs, size, info }
function readPart(file, start, len) {
  const fd = fs.openSync(file, "r");
  try { const b = Buffer.alloc(len); const n = fs.readSync(fd, b, 0, len, start); return b.subarray(0, n).toString("utf8"); }
  finally { fs.closeSync(fd); }
}
const plainText = (content) => (typeof content === "string" ? content : (content || []).filter((b) => b.type === "text").map((b) => b.text).join(" "));
function chatInfo(file, st) {
  const head = readPart(file, 0, Math.min(st.size, 96 * 1024));
  let cwd = null, first = "";
  for (const line of head.split("\n")) {
    if (!line.startsWith("{")) continue;
    let j; try { j = JSON.parse(line); } catch { continue; }
    if (!cwd && j.cwd) cwd = j.cwd;
    if (!first && j.type === "user" && !j.isSidechain && !j.isMeta) {
      const t = plainText(j.message?.content).trim();
      if (t && !t.startsWith("<") && !t.startsWith("[Request interrupted")) first = t;
    }
    if (cwd && first) break;
  }
  const tailLen = Math.min(st.size, 512 * 1024);
  const tail = readPart(file, st.size - tailLen, tailLen);
  let title = "", ctx = 0, model = "";
  for (const line of tail.split("\n").reverse()) { // the size of the conversation at its last answer
    if (!line.includes('"usage"') || !line.includes('"assistant"')) continue;
    let j; try { j = JSON.parse(line); } catch { continue; }
    const u = j.message?.usage;
    if (u) { ctx = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0); model = j.message?.model || ""; if (ctx) break; }
  }
  for (const line of tail.split("\n").reverse()) {
    if (!line.includes('"custom-title"') && !line.includes('"ai-title"') && !line.includes('"summary"')) continue;
    let j; try { j = JSON.parse(line); } catch { continue; }
    title = j.customTitle || j.title || j.aiTitle || (j.type === "summary" && j.summary) || "";
    if (title) break;
  }
  return { cwd, ctx, model, title: (title || first).replace(/\s+/g, " ").slice(0, 90) };
}
// Folders that aren't projects of yours: Soleth's own Claude chat, test and temp folders, Linux paths
function skipCwd(cwd) {
  if (!cwd || !/^[a-zA-Z]:\\/.test(cwd)) return true;
  const low = cwd.toLowerCase();
  const no = [app.getPath("userData"), os.tmpdir(), app.getPath("temp")].map((p) => p.toLowerCase());
  if (!process.env.GLANCE_CLAUDE_PROJECTS_DIR && no.some((p) => low.startsWith(p))) return true;
  if (low === os.homedir().toLowerCase()) return false;
  return !fs.existsSync(cwd);
}
/* Master: one chat that sees every project. It works in its own folder (for its tables and notes), can read all
   project folders (--add-dir) plus their memory notes and past chats, and hands work to a project by writing
   <send project="Name">…</send>, which Soleth runs in that project's chat. */
const masterDir = () => { const d = path.join(app.getPath("userData"), "master"); try { fs.mkdirSync(d, { recursive: true }); } catch {} return d; };
let lastList = { projects: [] };
function masterPrompt() {
  const ps = lastList.projects || [];
  const lines = ps.map((p) => `- ${p.name}: ${p.cwd}${p.chats?.[0] ? ` (latest chat: "${p.chats[0].title}")` : ""}${p.store ? `\n  memory notes: ${path.join(p.store, "memory")}  ·  past chats (.jsonl, large: search with Grep, never read whole): ${p.store}` : ""}`).join("\n");
  return `You are Master, the user's control centre for all their Claude Code projects (they talk to you through Soleth, in Soleth). In Soleth these projects are called "spaces": say "space" when you talk to the user.
Their projects (you may read all of these folders):
${lines || "(none yet)"}
Your own folder (the current directory) is for your work: tables (.csv or .md), summaries, notes. Keep a short summary of each project in master-notes.md here and update it as you learn, so you don't have to re-read whole projects every time.
Don't change files inside the project folders yourself. To have a project do something, write one block per project:
<send project="Project name">the message for that project, in the user's words where possible</send>
Soleth sends it to that project's own chat straight away (they run at the same time) and gives you their replies when they finish; then tell the user briefly what each one did. Only send work the user asked for.
Answer in the user's language, plainly; they are not a programmer.`;
}

function listAll() {
  let dirs = [];
  try { dirs = fs.readdirSync(ROOT(), { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { return { projects: [] }; }
  const chats = [];
  for (const d of dirs) {
    const dir = path.join(ROOT(), d.name);
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl")); } catch {}
    for (const f of files) {
      const file = path.join(dir, f);
      let st; try { st = fs.statSync(file); } catch { continue; }
      if (st.size < 200) continue;
      let c = cache.get(file);
      if (!c || c.mtimeMs !== st.mtimeMs || c.size !== st.size) {
        try { c = { mtimeMs: st.mtimeMs, size: st.size, info: chatInfo(file, st) }; } catch { continue; }
        cache.set(file, c);
      }
      if (!c.info.title) continue;
      const isMaster = c.info.cwd && c.info.cwd.toLowerCase() === masterDir().toLowerCase();
      if (!isMaster && skipCwd(c.info.cwd)) continue;
      chats.push({ id: f.slice(0, -6), cwd: c.info.cwd, title: c.info.title, ctx: c.info.ctx || 0, model: c.info.model || "", at: st.mtimeMs, store: dir, isMaster });
    }
  }
  const byCwd = new Map();
  for (const c of chats) {
    const key = c.cwd.toLowerCase();
    const p = byCwd.get(key) || { key, cwd: c.cwd, name: path.basename(c.cwd) || c.cwd, at: 0, chats: [], store: c.store, isMaster: c.isMaster };
    p.chats.push({ id: c.id, title: c.title, ctx: c.ctx, model: c.model, at: c.at });
    p.at = Math.max(p.at, c.at);
    byCwd.set(key, p);
  }
  const all = [...byCwd.values()];
  for (const p of all) p.chats.sort((a, b) => b.at - a.at);
  const projects = all.filter((p) => !p.isMaster).sort((a, b) => b.at - a.at);
  const md = masterDir(), m = all.find((p) => p.isMaster);
  const master = { key: "master", cwd: md, name: "Master", isMaster: true, chats: m?.chats || [], at: m?.at || 0 };
  lastList = { projects, folder: defaultFolder(projects), master };
  return lastList;
}
// Where new projects go: the folder most of your projects are in (or Documents)
function defaultFolder(projects) {
  const count = new Map();
  for (const p of projects) { const parent = path.dirname(p.cwd); if (parent && parent !== p.cwd) count.set(parent, (count.get(parent) || 0) + 1); }
  const best = [...count.entries()].sort((a, b) => b[1] - a[1])[0];
  return best ? best[0] : app.getPath("documents");
}

/* ---------- Red steps ask, even in auto mode ----------
   Spaces run Claude Code in its auto mode, where it decides most steps itself and only asks Soleth about some. So a
   PreToolUse hook (Soleth's helper, "hook" mode) checks every PowerShell / Bash command against the same red rules
   as the chat (claude.cjs DANGER) and makes Claude Code ask: the request then comes here as a red card. */
const HELPER = path.join(__dirname, "bin", "glance-helper.exe").replace(/app\.asar([\\/])/, "app.asar.unpacked$1");
// Claude Code runs hooks through Git Bash. Without Git for Windows the hook may not run, so then a Space doesn't use
// auto mode at all: Claude Code asks about every step that changes something, and Soleth marks the red ones.
function hasGitBash() {
  const pf = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs")].filter(Boolean);
  const fromPath = String(process.env.PATH || "").split(path.delimiter).filter((d) => d && fs.existsSync(path.join(d, "git.exe")))
    .flatMap((d) => [path.join(d, "bash.exe"), path.join(d, "..", "bin", "bash.exe")]);
  return [process.env.CLAUDE_CODE_GIT_BASH_PATH, ...fromPath, ...pf.map((p) => path.join(p, "Git", "bin", "bash.exe"))]
    .some((p) => { try { return !!p && fs.statSync(p).isFile(); } catch { return false; } });
}
function redHook() {
  const rules = path.join(app.getPath("userData"), "red-rules.txt");
  try { fs.writeFileSync(rules, DANGER.map(([re, why]) => re.flags + "\t" + re.source + "\t" + why).join("\n") + "\n"); } catch {}
  return JSON.stringify({ hooks: { PreToolUse: [{ matcher: "PowerShell|Bash", hooks: [{ type: "command", command: `"${HELPER}" hook "${rules}"`, timeout: 15 }] }] } });
}

/* ---------- "Always in this Space" ----------
   On an Allow card you can say "Always in this Space": that kind of step (seeing the screen, reading what Soleth knows about you, running
   commands, changing files, opening web pages, or one other tool) then runs in that Space without a card. It's
   kept per Space in userData/space-allows.json and can be taken back in the Space's menu. Red ("danger") steps,
   like changing system settings or sending data online, always ask, whatever you allowed. */
const KIND_LABEL = { memory: "Read what Soleth knows about you", screen: "See your screen and use the mouse and keyboard", commands: "Run commands", files: "Create and change files", web: "Open web pages and search the web" };
function kindOf(tool, input = {}) {
  if (riskOf(tool, input).risk === "danger") return null; // always asks
  if (tool === "PowerShell" || tool === "Bash") return "commands";
  if (["Write", "Edit", "MultiEdit", "NotebookEdit"].includes(tool)) return "files";
  if (tool === "WebFetch" || tool === "WebSearch") return "web";
  return tool ? "tool:" + tool : null;
}
const kindLabel = (kind) => KIND_LABEL[kind] || (String(kind).startsWith("tool:") ? "Use " + kind.slice(5).replace(/^mcp__([^_]+)__/, "$1: ").replace(/_/g, " ") : kind);
const spaceKey = (k) => (k === "master" ? masterDir().toLowerCase() : String(k || "").toLowerCase());
const allowsFile = () => path.join(app.getPath("userData"), "space-allows.json");
let allowsCache = null;
function allowsAll() {
  if (!allowsCache) { try { allowsCache = JSON.parse(fs.readFileSync(allowsFile(), "utf8")) || {}; } catch { allowsCache = {}; } }
  return allowsCache;
}
const alwaysOn = (key, kind) => !!kind && (allowsAll()[key] || []).includes(kind);
function setAlways(key, kind, on) {
  if (!key || !kind) return;
  const all = allowsAll(), s = new Set(all[key] || []);
  if (on) s.add(kind); else s.delete(kind);
  if (s.size) all[key] = [...s]; else delete all[key];
  try { fs.writeFileSync(allowsFile(), JSON.stringify(all, null, 1)); } catch {}
}
const allowsList = (key) => (allowsAll()[key] || []).map((kind) => ({ kind, label: kindLabel(kind) }));

/* ---------- Spaces with another AI (the one on this PC, or Claude through an API key) ----------
   Soleth gives that AI what Claude Code has by itself: the space's memory (its CLAUDE.md, the same file Claude Code
   reads, so switching AIs keeps it), a list of the files, and reading and saving files, only inside the space's
   folder. A file that's saved over goes to the Recycle Bin first (so a mistake can be undone). */
const SKIP_DIRS = new Set(["node_modules", ".git", ".venv", "venv", "__pycache__", "dist", "build", ".next", ".glance"]);
function inside(cwd, rel) {
  const base = path.resolve(String(cwd || "")), p = path.resolve(base, String(rel || "").replace(/^[\\/]+/, ""));
  return p.toLowerCase() === base.toLowerCase() || p.toLowerCase().startsWith(base.toLowerCase() + path.sep) ? p : null;
}
function listFiles(cwd, sub = "", limit = 150) {
  const base = inside(cwd, sub); if (!base) return [];
  const out = [], stack = [base];
  while (stack.length && out.length < limit) {
    const dir = stack.shift();
    let es = []; try { es = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of es.sort((a, b) => a.name.localeCompare(b.name))) {
      if (out.length >= limit) break;
      const full = path.join(dir, e.name), rel = path.relative(cwd, full).replace(/\\/g, "/");
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) { out.push(rel + "/"); stack.push(full); } }
      else { let size = 0; try { size = fs.statSync(full).size; } catch {} out.push(`${rel} (${size < 1024 ? size + " B" : Math.round(size / 1024) + " KB"})`); }
    }
  }
  return out;
}
function spaceInfo(cwd) {
  if (!cwd || !fs.existsSync(cwd)) return { error: "That space's folder isn't there any more." };
  let memory = ""; try { memory = fs.readFileSync(path.join(cwd, "CLAUDE.md"), "utf8"); } catch {}
  return { memory: memory.slice(0, 30000), files: listFiles(cwd) };
}
function readFiles(cwd, list = []) {
  return list.slice(0, 6).map((rel) => {
    const p = inside(cwd, rel);
    if (!p) return { path: rel, error: "outside the space's folder" };
    try {
      const st = fs.statSync(p);
      if (st.isDirectory()) return { path: rel, text: listFiles(cwd, rel, 80).join("\n") || "(empty folder)" };
      if (st.size > 2e6) return { path: rel, error: "too big to read" };
      const buf = fs.readFileSync(p);
      if (buf.includes(0)) return { path: rel, error: "not a text file" };
      return { path: rel, text: buf.toString("utf8").slice(0, 40000), cut: buf.length > 40000 };
    } catch { return { path: rel, error: "no such file" }; }
  });
}
async function writeFiles(cwd, files = []) {
  const out = [];
  for (const f of files.slice(0, 10)) {
    const p = inside(cwd, f.path);
    if (!p || p.toLowerCase() === path.resolve(cwd).toLowerCase()) { out.push({ path: f.path, error: "outside the space's folder" }); continue; }
    try {
      const existed = fs.existsSync(p);
      if (existed) await trash(p); // the old version goes to the Recycle Bin
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, String(f.text ?? ""), "utf8");
      out.push({ path: f.path, ok: true, replaced: existed });
    } catch (e) { out.push({ path: f.path, error: e.message }); }
  }
  return out;
}

/* ---------- talking to a project ---------- */
const runs = new Map(); // project key -> { proc, sessionId, busy, onLine, idle, err, buf, reply }
const asks = new Map(); // request id -> answer(ok)
function endRun(key) {
  const r = runs.get(key);
  if (!r) return;
  clearTimeout(r.idle);
  try { r.proc.stdin.end(); } catch {}
  try { r.proc.kill(); } catch {}
  runs.delete(key);
}
async function startRun(key, cwd, { sessionId, newId, name, effort, model, master }) {
  endRun(key);
  const bin = await findExe();
  if (!bin) throw Object.assign(new Error("claude-missing"), { code: "claude-missing" });
  // --replay-user-messages: Claude Code says when it takes in each message (one sent mid-work joins the job it's doing)
  const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--include-partial-messages", "--verbose", "--replay-user-messages",
    "--permission-mode", hasGitBash() ? "auto" : "default", "--permission-prompts", "host", "--permission-prompt-tool", "stdio",
    "--settings", redHook(), // red commands (delete, download, install…) always ask, even in auto mode
    "--disallowedTools", "AskUserQuestion", // its questions come back as text, which Soleth passes on
    // Soleth's own tools: reminders, the PDF reader, the screen (Soleth asks you itself before using the screen)
    "--mcp-config", bridge.mcpConfig(master ? "master" : key), "--allowedTools", bridge.allowedTools(),
    ...(["low", "medium", "high", "xhigh", "max"].includes(effort) ? ["--effort", effort] : []),
    ...(["opus", "sonnet", "haiku"].includes(model) || MODEL_IDS.has(model) ? ["--model", model] : []),
    ...(master ? [...(lastList.projects || []).flatMap((p) => ["--add-dir", p.cwd]), "--add-dir", ROOT(), "--append-system-prompt", masterPrompt()] : []),
    ...(sessionId ? ["--resume", sessionId] : ["--session-id", newId, ...(name ? ["-n", name] : [])])];
  const fake = process.env.GLANCE_FAKE_CLAUDE; // tests only: a stand-in script instead of the real Claude Code
  const proc = fake ? spawn(process.execPath, [fake, ...args], { cwd, env: { ...cleanEnv(), ...COMPACT, ELECTRON_RUN_AS_NODE: "1" }, windowsHide: true })
    : spawn(bin, args, { cwd, env: { ...cleanEnv(), ...COMPACT }, windowsHide: true });
  const r = { proc, sessionId: sessionId || newId, busy: false, onLine: null, err: "", buf: "", queue: [] }; // queue: ids of messages not taken in yet
  proc.stdout.setEncoding("utf8");
  proc.stdout.on("data", (d) => {
    r.buf += d;
    let nl;
    while ((nl = r.buf.indexOf("\n")) >= 0) {
      const line = r.buf.slice(0, nl); r.buf = r.buf.slice(nl + 1);
      let j; try { j = JSON.parse(line); } catch { continue; }
      r.onLine?.(j);
    }
  });
  proc.stderr.setEncoding("utf8");
  proc.stderr.on("data", (d) => { r.err = (r.err + d).slice(-3000); });
  const gone = () => { r.dead = true; r.onLine?.({ type: "exit" }); if (runs.get(key) === r) runs.delete(key); };
  proc.on("exit", gone);
  proc.on("error", gone);
  runs.set(key, r);
  return r;
}

// Claude Code tells how much of the plan is used (5-hour and weekly windows) while it works: kept for Soleth's warning
function limitInfo(j) {
  const i = j.rate_limit_info || {}, w = i.unifiedWindows || {};
  return { status: i.status, which: i.rateLimitType, five: w.five_hour?.utilization, fiveAt: w.five_hour?.resetsAt, week: w.seven_day?.utilization, weekAt: w.seven_day?.resetsAt,
    blocked: i.status && i.status !== "allowed" && i.status !== "allowed_warning" };
}
// "claude-limit|<which window>|<resets at, unix s>" so Soleth can say which limit and when it resets
const limitError = (lim) => `claude-limit|${lim?.which === "seven_day" || (lim?.week >= 1 && !(lim?.five >= 1)) ? "week" : "five"}|${(lim?.which === "seven_day" ? lim?.weekAt : lim?.fiveAt) || lim?.fiveAt || ""}`;
const friendly = (t, lim) => {
  t = String(t || "");
  if (/log ?in|logged out|sign ?in|authenticat|401/i.test(t)) return "claude-signed-out";
  if (lim?.blocked || /usage limit|rate limit|limit reached|hit your (?:session |weekly |usage )?limit|out of (?:extra )?usage|429/i.test(t)) return limitError(lim);
  if (/No conversation found|session.*not found/i.test(t)) return "chat-missing";
  return t.slice(-300) || "Claude Code stopped unexpectedly.";
};

/** Sends one message to a project's chat and streams what happens back to the page that asked. */
async function send(e, { cwd, sessionId, text, name, jobId, effort = "", model = "", master = false }) {
  if (master) { if (!lastList.projects.length) listAll(); cwd = masterDir(); }
  const ev = (msg) => { if (!e.sender.isDestroyed()) e.sender.send("proj:event", { jobId, cwd: master ? "master" : cwd, ...msg }); };
  const key = String(cwd || "").toLowerCase();
  if (!cwd || !fs.existsSync(cwd)) return ev({ type: "done", error: "That space's folder isn't there any more." });
  let r = runs.get(key), net = null;
  if (r?.busy) return ev({ type: "done", error: "busy" });
  try {
    if (!r || r.dead || (sessionId && r.sessionId !== sessionId) || !sessionId || (r.effort || "") !== effort || (r.model || "") !== model) {
      r = await startRun(key, cwd, sessionId ? { sessionId, effort, model, master } : { newId: crypto.randomUUID(), name, effort, model, master });
      r.effort = effort; r.model = model;
    }
    clearTimeout(r.idle);
    bridge.jobStart(master ? "master" : key); // a new message: screen OK and Stop start over
    r.busy = true;
    r.queue = [jobId];
    r.ev = ev;
    const blocks = [];
    let current = "", inText = false, lastPart = 0, sentAny = false;
    const finishBlock = () => {
      if (inText && current.trim()) { ev({ type: "reply", text: current.trim() }); sentAny = true; }
      inText = false; current = "";
    };
    const result = await new Promise((resolve) => {
      r.stop = () => resolve({ stopped: true });
      // no internet: Claude Code would keep retrying in silence, so say so instead of "working" forever
      net = netcheck.watch(() => resolve({ error: "claude-offline" }));
      r.onLine = (j) => {
        net.alive();
        if (j.type === "control_request") {
          const q = j.request || {};
          if (q.subtype !== "can_use_tool") { try { r.proc.stdin.write(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: j.request_id, response: {} } }) + "\n"); } catch {} return; }
          const answer = (ok) => {
            asks.delete(j.request_id);
            try {
              r.proc.stdin.write(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: j.request_id,
                response: ok ? { behavior: "allow", updatedInput: q.input } : { behavior: "deny", message: "The user chose not to allow this. Don't try it another way; say briefly what you couldn't do." } } }) + "\n");
            } catch {}
          };
          const kind = kindOf(q.tool_name, q.input), what = { ...describe(q.tool_name, q.input), ...riskOf(q.tool_name, q.input) };
          if (alwaysOn(key, kind)) { answer(true); ev({ type: "ask", rid: j.request_id, tool: q.tool_name, ...what, auto: true, state: "auto" }); return; }
          asks.set(j.request_id, (ok) => { net.alive(); if (ok === "always") setAlways(key, kind, true); answer(!!ok); });
          ev({ type: "ask", rid: j.request_id, tool: q.tool_name, ...what, always: kind ? kindLabel(kind) : "" });
          return;
        }
        if (j.type === "assistant") for (const b of j.message?.content || []) if (b.type === "tool_use") ev({ type: "activity", text: describe(b.name, b.input).title });
        // Each message Claude Code writes goes to Soleth as it's written ("part"), and as a finished message ("reply")
        if (j.type === "stream_event" && j.event?.type === "content_block_start" && j.event.content_block?.type === "text") { finishBlock(); inText = true; current = ""; }
        if (j.type === "stream_event" && j.event?.type === "content_block_delta" && j.event.delta?.type === "text_delta") {
          current += j.event.delta.text;
          if (Date.now() - lastPart > 120) { lastPart = Date.now(); ev({ type: "part", text: current }); }
        }
        if (j.type === "stream_event" && j.event?.type === "content_block_stop" && inText) finishBlock();
        if (j.type === "system" && j.subtype === "init" && j.session_id) r.sessionId = j.session_id;
        if (j.type === "rate_limit_event") { r.limits = limitInfo(j); ev({ type: "limits", ...r.limits }); }
        // a message of yours was taken in (the first one, or one sent while it works)
        if (j.type === "user" && j.isReplay && (Array.isArray(j.message?.content) ? j.message.content.some((b) => b.type === "text") : typeof j.message?.content === "string")) {
          const mid = r.queue.shift();
          if (mid && mid !== jobId) ev({ type: "taken", mid });
          return;
        }
        if (j.type === "result") {
          finishBlock();
          // messages still waiting: Claude Code answers them next, in the same chat, so keep listening
          if (!j.is_error && r.queue.length) return;
          resolve(j.is_error ? { error: friendly(j.result || j.subtype, r.limits) } : { ok: true, sessionId: j.session_id });
        }
        if (j.type === "exit") resolve({ error: friendly(r.err, r.limits) });
      };
      r.proc.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text }] } }) + "\n");
    });
    net?.stop();
    finishBlock();
    if (!sentAny && !result.error && !result.stopped) blocks.push("(It finished without a written reply.)");
    r.busy = false; r.onLine = null; r.stop = null; r.ev = null;
    for (const rid of r.gAsks || []) asks.get(rid)?.(false); // Allow cards from Soleth's tools nobody answered
    r.gAsks = new Set();
    const left = r.queue.splice(0); // never taken in (stopped or failed): Soleth sends them again later
    if (result.ok) {
      r.sessionId = result.sessionId || r.sessionId;
      r.idle = setTimeout(() => { if (runs.get(key) === r) endRun(key); }, IDLE_MS);
      ev({ type: "done", sessionId: r.sessionId, text: blocks.join("\n\n"), left });
    } else {
      endRun(key);
      ev({ type: "done", error: result.stopped ? null : result.error, stopped: !!result.stopped, sessionId: r.sessionId, text: blocks.join("\n\n"), left });
    }
  } catch (err) {
    net?.stop();
    if (r) r.busy = false;
    ev({ type: "done", error: err.code || String(err.message || err) });
  }
}

/** A new project: a new folder (under the projects folder), then a fresh chat in it. */
function newProject(name, folder) {
  name = String(name || "").trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, "").replace(/\s+/g, " ").replace(/[. ]+$/, "");
  if (!name) return { ok: false, error: "Give the space a name." };
  const base = folder || defaultFolder(listAll().projects);
  const dir = path.join(base, name);
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) return { ok: false, error: `There's already a folder called “${name}” in ${base}. Pick another name.` };
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { return { ok: false, error: "Couldn't make the folder: " + e.message }; }
  return { ok: true, cwd: dir, name };
}

/* Deleting a project: its folder and Claude Code's chats for it go to the Recycle Bin (you can still get them back from there).
   Never a drive, your user folder, a main Windows folder, or a folder that holds other projects. */
function guardFolder(cwd) {
  const dir = path.resolve(String(cwd || ""));
  const low = dir.toLowerCase().replace(/\\+$/, "");
  if (!cwd || /^[a-z]:$/i.test(low) || low.split("\\").length < 3) return "That folder is too close to the top of the drive to delete.";
  const keep = [os.homedir(), ...["desktop", "documents", "downloads", "pictures", "music", "videos", "appData", "userData", "temp"].map((k) => { try { return app.getPath(k); } catch { return ""; } }),
    process.env.SystemRoot, process.env.ProgramFiles, process.env["ProgramFiles(x86)"], path.dirname(process.execPath), masterDir()].filter(Boolean).map((p) => path.resolve(p).toLowerCase());
  if (keep.some((k) => k === low || k.startsWith(low + "\\"))) return "That's one of Windows' main folders (or holds one), so Soleth won't delete it.";
  if (process.defaultApp && path.resolve(app.getAppPath()).toLowerCase().startsWith(low)) return "That folder holds Soleth itself, so Soleth won't delete it.";
  const others = (lastList?.projects || []).filter((p) => p.key !== low && p.key.startsWith(low + "\\"));
  if (others.length) return `That folder holds other spaces too (${others.slice(0, 3).map((p) => p.name).join(", ")}), so Soleth won't delete it.`;
  return null;
}
function chatFilesFor(cwd) {
  const low = path.resolve(cwd).toLowerCase(), out = [];
  let dirs = [];
  try { dirs = fs.readdirSync(ROOT(), { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { return out; }
  for (const d of dirs) {
    const dir = path.join(ROOT(), d.name);
    let files = []; try { files = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl")); } catch {}
    for (const f of files) {
      const file = path.join(dir, f);
      let c = cache.get(file)?.info?.cwd;
      if (!c) { try { c = chatInfo(file, fs.statSync(file)).cwd; } catch {} }
      if (c && path.resolve(c).toLowerCase() === low) out.push({ dir, file, id: f.slice(0, -6) });
    }
  }
  return out;
}
function countFiles(dir, limit = 20000) {
  let n = 0; const stack = [dir];
  while (stack.length && n < limit) { let es = []; try { es = fs.readdirSync(stack.pop(), { withFileTypes: true }); } catch { continue; } for (const e of es) { if (e.isDirectory()) stack.push(path.join(e.path || e.parentPath, e.name)); else n++; } }
  return n;
}
function removeInfo(cwd) {
  const why = guardFolder(cwd);
  return { ok: !why, error: why, cwd, exists: fs.existsSync(cwd), files: fs.existsSync(cwd) ? countFiles(cwd) : 0, chats: chatFilesFor(cwd).length, busy: !!runs.get(String(cwd).toLowerCase())?.busy };
}
// (the tests delete for real, so the Recycle Bin on this PC stays clean)
const trash = (p) => (process.env.GLANCE_FAKE_CLAUDE ? fs.promises.rm(p, { recursive: true, force: true }) : shell.trashItem(p));
async function remove(cwd) {
  const why = guardFolder(cwd);
  if (why) return { ok: false, error: why };
  const key = String(cwd).toLowerCase();
  const r = runs.get(key); if (r) { try { r.stop?.(); } catch {} endRun(key); }
  const failed = [];
  for (const c of chatFilesFor(cwd)) {
    for (const p of [c.file, path.join(c.dir, c.id)]) if (fs.existsSync(p)) await trash(p).catch((e) => failed.push(p + ": " + e.message));
    try { if (!fs.readdirSync(c.dir).length) fs.rmdirSync(c.dir); } catch {}
  }
  if (fs.existsSync(cwd)) await trash(cwd).catch((e) => failed.push(cwd + ": " + e.message));
  for (const f of [...cache.keys()]) if (!fs.existsSync(f)) cache.delete(f);
  if (fs.existsSync(cwd)) return { ok: false, error: "Couldn't delete the folder (a file in it may be open in another app). " + (failed[0] || "") };
  return { ok: true, failed };
}

/** A message while the project is working: it goes in right away, and Claude Code takes it in at its next step. */
function add({ cwd, text, mid }) {
  const r = runs.get(String(cwd || "").toLowerCase());
  if (!r || !r.busy || r.dead || !r.onLine) return { ok: false };
  try { r.proc.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text }] } }) + "\n"); } catch { return { ok: false }; }
  r.queue.push(mid);
  return { ok: true };
}

function register() {
  ipcMain.handle("proj:add", (_e, req) => add(req || {}));
  ipcMain.handle("proj:list", () => listAll());
  // Only Soleth's chat window may run a Space, answer its cards or change its files
  const fromChat = (e) => /^(app:\/\/glance|http:\/\/localhost:5174)\/shii\.html(\?|$)/.test(e?.senderFrame?.url || "");
  ipcMain.handle("proj:send", (e, req) => (fromChat(e) ? send(e, req || {}) : { error: "not-allowed" }));
  ipcMain.handle("proj:stop", (_e, cwd) => { const r = runs.get(String(cwd || "").toLowerCase()); r?.stop?.(); endRun(String(cwd || "").toLowerCase()); });
  ipcMain.handle("proj:permit", (_e, rid, ok) => { if (!fromChat(_e)) return; asks.get(rid)?.(ok === "always" ? "always" : !!ok); });
  // spaces with another AI: memory and files (only inside the space's folder); "Always in this space" for them
  ipcMain.handle("proj:spaceInfo", (_e, cwd) => spaceInfo(cwd));
  ipcMain.handle("proj:readFiles", (_e, cwd, list) => readFiles(cwd, Array.isArray(list) ? list : []));
  ipcMain.handle("proj:writeFiles", (_e, cwd, files) => !fromChat(_e) ? { ok: false, error: "not-allowed" } : writeFiles(cwd, Array.isArray(files) ? files : []));
  ipcMain.handle("proj:allow", (_e, k, kind) => { setAlways(spaceKey(k), String(kind || ""), true); return allowsList(spaceKey(k)); });
  // what a Space may do without asking ("Always in this Space"), and taking it back
  ipcMain.handle("proj:allows", (_e, k) => allowsList(spaceKey(k)));
  ipcMain.handle("proj:unallow", (_e, k, kind) => { setAlways(spaceKey(k), String(kind || ""), false); return allowsList(spaceKey(k)); });
  ipcMain.handle("proj:new", (_e, name, folder) => newProject(name, folder));
  // "Keep as space": a new space whose CLAUDE.md holds the chat so far (its project memory from then on)
  ipcMain.handle("proj:fromChat", (_e, name, folder, md) => {
    const r = newProject(name, folder);
    if (!r.ok) return r;
    try { fs.writeFileSync(path.join(r.cwd, "CLAUDE.md"), String(md || "").slice(0, 200000), "utf8"); } catch (e) { return { ok: false, error: "Couldn't write the space's notes: " + e.message }; }
    return r;
  });
  ipcMain.handle("proj:removeInfo", (_e, cwd) => (fromChat(_e) ? removeInfo(cwd) : { ok: false, error: "not-allowed" }));
  ipcMain.handle("proj:remove", (_e, cwd) => (fromChat(_e) ? remove(cwd) : { ok: false, error: "not-allowed" }));
  ipcMain.handle("proj:busy", () => [...runs.entries()].filter(([, r]) => r.busy).map(([k]) => k));
  app.on("before-quit", () => { for (const k of [...runs.keys()]) endRun(k); });
}

// Soleth's tools (glance-bridge.cjs) ask and tell through the project's chat that's working right now
function askersFor(asker) {
  const key = spaceKey(asker), r = runs.get(key);
  if (!r || !r.busy || !r.ev) return {};
  return {
    ask: (card) => new Promise((resolve) => {
      const rid = "glance-" + crypto.randomUUID();
      const kind = card.kind || null;
      if (!card.risky && alwaysOn(key, kind)) { r.ev({ type: "ask", rid, tool: "glance", ...card, auto: true, state: "auto" }); return resolve(true); }
      (r.gAsks ||= new Set()).add(rid);
      asks.set(rid, (ok) => { asks.delete(rid); r.gAsks?.delete(rid); if (ok === "always") setAlways(key, kind, true); resolve(!!ok); });
      r.ev({ type: "ask", rid, tool: "glance", ...card, always: card.risky || !kind ? "" : kindLabel(kind) });
    }),
  };
}

// Stop from the "using your screen" strip
function stopFor(asker) { const key = spaceKey(asker), r = runs.get(key); try { r?.stop?.(); } catch {} }
module.exports = { register, listAll, askersFor, stopFor };
