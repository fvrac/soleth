// Soleth's MCP server for Claude Code (Projects and Master). Claude Code starts it (with Soleth's own Node) and talks
// MCP over stdin/stdout; every tool call goes to Soleth over its private pipe. Soleth decides: a reminder or opening a
// PDF just happens; what Soleth knows about you and the screen wait for your Allow in Soleth.
const net = require("node:net");

const PIPE = process.env.GLANCE_PIPE, TOKEN = process.env.GLANCE_TOKEN, ASKER = process.env.GLANCE_ASKER || "";
const ALL = [
  { name: "add_reminder", description: "Set a reminder or timer in Soleth; Soleth rings it on the user's screen. Do it when they ask to be reminded; no need to ask first.",
    inputSchema: { type: "object", properties: { text: { type: "string", description: "What to remind them of, in their words" }, when: { type: "string", description: "YYYY-MM-DD HH:MM (24-hour, the user's local time)" }, in_minutes: { type: "number", description: "Or: in this many minutes" }, repeat: { type: "string", enum: ["daily", "weekdays", "weekly", "monthly", "yearly"] } } } },
  { name: "about_user", description: "What Soleth knows about the user: their own \"About you\" note and facts they told it. The user is asked to allow it first; use it when knowing them helps (their name, studies, job, preferences).",
    inputSchema: { type: "object", properties: {} } },
  { name: "open_pdf", description: "Open a PDF in Soleth's PDF reader, for the user to look at (optionally at a page).",
    inputSchema: { type: "object", properties: { path: { type: "string", description: "Full path of the PDF" }, page: { type: "integer" } }, required: ["path"] } },
];
ALL.push(...require("./hands-tools.cjs").TOOLS); // the screen (asks the user first, inside Soleth)
const ONLY = process.env.GLANCE_TOOLS || ""; // e.g. "screen" for Soleth's chat (it sets reminders its own way)
const TOOLS = ALL.filter((t) => !ONLY || t.name.startsWith(ONLY));
let sock = null, sbuf = "", seq = 0;
const waiting = new Map();
function glance(tool, args) {
  return new Promise((resolve) => {
    const go = () => { const id = ++seq; waiting.set(id, resolve); sock.write(JSON.stringify({ token: TOKEN, asker: ASKER, id, tool, args }) + "\n"); };
    if (sock && !sock.destroyed) return go();
    sock = net.connect(PIPE);
    sock.setEncoding("utf8");
    sock.on("connect", go);
    sock.on("data", (d) => {
      sbuf += d; let nl;
      while ((nl = sbuf.indexOf("\n")) >= 0) { const line = sbuf.slice(0, nl); sbuf = sbuf.slice(nl + 1); let j; try { j = JSON.parse(line); } catch { continue; } waiting.get(j.id)?.(j); waiting.delete(j.id); }
    });
    const fail = () => { for (const r of waiting.values()) r({ error: "Soleth isn't answering. Is it still running?" }); waiting.clear(); sock = null; };
    sock.on("error", () => { fail(); resolve({ error: "Soleth isn't answering. Is it still running?" }); });
    sock.on("close", fail);
  });
}

const send = (o) => process.stdout.write(JSON.stringify(o) + "\n");
async function onMessage(m) {
  if (!m || m.jsonrpc !== "2.0") return;
  const reply = (result) => m.id != null && send({ jsonrpc: "2.0", id: m.id, result });
  if (m.method === "initialize") return reply({ protocolVersion: m.params?.protocolVersion || "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "soleth", version: "1.0.0" },
    instructions: "Soleth is the user's desktop app. These tools set reminders and open PDFs in Soleth. The screen_ tools let you see the user's screen and use their mouse and keyboard, after they allow it: screen_read lists the app's buttons and fields, screen_do does several steps by number or name; screen_look is a picture for what a list can't show." });
  if (m.method === "ping") return reply({});
  if (m.method === "tools/list") return reply({ tools: TOOLS });
  if (m.method === "tools/call") {
    const r = await glance(m.params?.name, m.params?.arguments || {});
    const content = [{ type: "text", text: r.error || r.text || "Done." }];
    if (r.image && !r.error) content.unshift({ type: "image", data: r.image, mimeType: "image/jpeg" });
    return reply({ content, isError: !!r.error });
  }
  if (m.id != null && m.method) send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Method not found" } });
}
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => {
  buf += d; let nl;
  while ((nl = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1); if (!line) continue; let m; try { m = JSON.parse(line); } catch { continue; } onMessage(m); }
});
process.stdin.on("end", () => process.exit(0));
