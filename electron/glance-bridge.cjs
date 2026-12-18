// Soleth's tools for Claude: reminders, the PDF reader, what Soleth knows about you (after your OK) and the screen
// (after your OK, see hands.cjs). Setting a reminder or opening a PDF just happens; the rest asks on an Allow card in
// the chat or space that asked.
// Claude Code (Projects and Master) reaches this through a small MCP server (glance-mcp.cjs) that Claude Code starts;
// it talks to Soleth over a private local pipe that needs a secret only Soleth and that server know.
const { app, ipcMain } = require("electron");
const net = require("node:net");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const ASK_MS = 10 * 60 * 1000; // an Allow card nobody answers counts as "Don't" after this
const hands = require("./hands.cjs");
const TOOLS = ["add_reminder", "about_user", "open_pdf", ...hands.NAMES];
let extra = {}; // from main: addReminder, aboutUser, openPdf
function extras(x) { extra = x || {}; }
// Screen: "Allow" counts for the job that asked (until the user's next message); "Always in this space" or
// "Allow all in this chat" for longer (kept by the askers). A new message also ends a Stop.
const jobGrants = new Set();
function jobStart(asker) { jobGrants.delete(asker); hands.begin(asker); }
function jobResume(asker) { hands.begin(asker); } // Stop is over, the screen OK stays

/* ---------- dates: "2026-12-24" (a day) or "2026-12-24 18:30" ---------- */
function parseDue(s) {
  const m = String(s || "").trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?$/);
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3], m[4] ? +m[4] : 0, m[5] ? +m[5] : 0);
  return isNaN(d) ? null : { due: d.getTime(), allDay: !m[4] };
}
const p2 = (n) => String(n).padStart(2, "0");
const fmtDue = (t) => { if (!t.due) return ""; const d = new Date(t.due); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}${t.allDay ? "" : ` ${p2(d.getHours())}:${p2(d.getMinutes())}`}`; };

/**
 * One request from Claude. `asker` is who asked ("chat", "master" or a project); `ask(card)` shows the Allow card
 * and resolves to true / false.
 */
async function handle(asker, tool, args, { ask } = {}) {
  args = args && typeof args === "object" ? args : {};
  if (!TOOLS.includes(tool)) return { error: "Unknown tool " + tool };
  // a reminder: just happens, it rings in Soleth
  if (tool === "add_reminder") {
    const text = String(args.text || "").trim().slice(0, 200);
    let due = null;
    if (Number(args.in_minutes) > 0) due = Date.now() + Number(args.in_minutes) * 60000;
    else if (args.when) { const w = parseDue(args.when); if (!w) return { error: `"${args.when}" isn't a time I can use. Write it as YYYY-MM-DD HH:MM, or give in_minutes.` }; due = w.allDay ? w.due + 9 * 3600000 : w.due; }
    if (!due) return { error: "Say when: in_minutes, or when as YYYY-MM-DD HH:MM." };
    if (due < Date.now() - 60000) return { error: "That time has already passed." };
    const rep = { daily: "day", "every day": "day", weekdays: "weekdays", weekly: "week", monthly: "month", yearly: "year" }[String(args.repeat || "").toLowerCase()] || null;
    const it = extra.addReminder?.({ text, due, kind: args.in_minutes && !text ? "timer" : "reminder", repeat: rep });
    if (!it) return { error: "Couldn't set the reminder." };
    return { text: `Reminder set for ${fmtDue({ due: it.due })}${text ? `: "${text}"` : ""}${rep ? `, repeating (${rep})` : ""}.` };
  }
  // the PDF reader: opening a PDF is something the user sees right away
  if (tool === "open_pdf") {
    const p = String(args.path || "");
    if (!/\.pdf$/i.test(p) || !fs.existsSync(p)) return { error: "Give the full path of a PDF file that exists." };
    extra.openPdf?.(p, args.page);
    return { text: `Opened ${path.basename(p)} in Soleth's PDF reader${args.page ? ` at page ${args.page}` : ""}.` };
  }
  // what Soleth knows about the user (their "About you" note and the facts they said yes to): with their OK
  if (tool === "about_user") {
    if (!ask) return { error: "The user has to allow this in Soleth first, and there's no way to ask right now." };
    let timer;
    const ok = await Promise.race([ask({ kind: "memory", title: "Read what Soleth knows about you", why: "Wants to read your About you note and what Soleth remembered" }), new Promise((r) => { timer = setTimeout(() => r(false), ASK_MS); })]);
    clearTimeout(timer);
    if (!ok) return { error: "The user chose not to share that. Don't ask again in this task." };
    const mem = extra.aboutUser?.() || { about: "", facts: [] };
    return { text: [mem.about && "About the user (in their words):\n" + mem.about, mem.facts?.length && "Things they told Soleth:\n" + mem.facts.map((f) => "- " + f.text).join("\n")].filter(Boolean).join("\n\n") || "Soleth doesn't know anything about the user yet." };
  }
  // the screen: only with the user's OK, for this job
  if (hands.NAMES.has(tool)) {
    if (!jobGrants.has(asker)) {
      if (!ask) return { error: "The user has to allow using the screen in Soleth first, and there's no way to ask right now." };
      let timer;
      const ok = await Promise.race([ask({ kind: "screen", title: "See your screen and use the mouse and keyboard", why: "Wants to work on your screen", detail: "For this task. You can stop it any time with Stop in Soleth." }),
        new Promise((r) => { timer = setTimeout(() => r(false), ASK_MS); })]);
      clearTimeout(timer);
      if (!ok) return { error: "The user chose not to let you use their screen. Don't try another way; tell them briefly what you couldn't do." };
      jobGrants.add(asker);
    }
    const r = await hands.run(asker, tool, args, ask);
    return r.image ? { text: r.text, image: r.image } : r;
  }
  return { error: "Unknown tool " + tool };
}

/* ---------- the pipe the MCP server talks to ---------- */
const secret = crypto.randomBytes(24).toString("hex");
const pipeName = `\\\\.\\pipe\\glance-${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
let server = null, askers = null; // askers(asker) -> { ask } while that chat or space is working
function listen() {
  if (server) return;
  server = net.createServer((sock) => {
    sock.setEncoding("utf8");
    let buf = "";
    sock.on("data", (d) => {
      buf += d;
      if (buf.length > 2_000_000) return sock.destroy();
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        let j; try { j = JSON.parse(line); } catch { continue; }
        if (!j || typeof j.token !== "string" || j.token.length !== secret.length || !crypto.timingSafeEqual(Buffer.from(j.token), Buffer.from(secret))) { sock.destroy(); return; }
        const hooks = askers?.(String(j.asker || "")) || {};
        handle(String(j.asker || ""), String(j.tool || ""), j.args, hooks)
          .catch((e) => ({ error: String(e.message || e) }))
          .then((r) => { try { sock.write(JSON.stringify({ id: j.id, ...r }) + "\n"); } catch {} });
      }
    });
    sock.on("error", () => {});
  });
  server.on("error", (e) => console.warn("glance bridge:", e.message));
  server.listen(pipeName);
}
// the MCP server script: outside the app's archive, so Claude Code can start it with Soleth's own Node
function mcpScript() { return path.join(__dirname, "glance-mcp.cjs").replace(/app\.asar([\\/])/, "app.asar.unpacked$1"); }
/** A config file for Claude Code's --mcp-config: Soleth's MCP server, which tells Soleth who is asking. */
function mcpConfig(asker, only = "") {
  listen();
  const dir = path.join(app.getPath("userData"), "mcp");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, crypto.createHash("sha1").update(asker + "|" + only).digest("hex").slice(0, 12) + ".json");
  const cfg = { mcpServers: { soleth: { type: "stdio", command: process.execPath, args: [mcpScript()],
    env: { ELECTRON_RUN_AS_NODE: "1", GLANCE_PIPE: pipeName, GLANCE_TOKEN: secret, GLANCE_ASKER: asker, GLANCE_TOOLS: only } } } };
  fs.writeFileSync(file, JSON.stringify(cfg, null, 1));
  return file;
}
const allowedTools = (only = "") => TOOLS.filter((t) => !only || t.startsWith(only)).map((t) => "mcp__soleth__" + t).join(",");

function register({ askersFor } = {}) {
  askers = askersFor || null;
  // config files from earlier runs hold secrets that no longer open anything: tidy them away
  const dir = path.join(app.getPath("userData"), "mcp");
  try { for (const f of fs.readdirSync(dir)) if (/^[0-9a-f]{12}\.json$/.test(f)) fs.unlinkSync(path.join(dir, f)); } catch {}
  app.on("will-quit", () => { try { server?.close(); } catch {} });
}

module.exports = { register, extras, handle, mcpConfig, allowedTools, jobStart, jobResume };
