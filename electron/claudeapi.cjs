// Soleth's third way to think: Claude through the user's own Anthropic API key (pay per use, billed by Anthropic).
// Used ONLY when an "api:" model is picked for Soleth. The key is stored encrypted with Windows' own protection
// (Electron safeStorage = DPAPI, tied to this Windows account), never shown again in full, and only sent to Anthropic.
// With a key Soleth chats, sees screenshots/pages and uses the PDF reader ([reader:] tags); acting on the PC
// (files, apps) stays a Claude Code feature.
const { app, ipcMain, safeStorage } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
// The SDK is loaded the first time it's needed (keeps Soleth's start fast)
let Anthropic = null;
const sdk = () => { if (!Anthropic) { const m = require("@anthropic-ai/sdk"); Anthropic = m.default || m; } return Anthropic; };

// Every Claude model an API key can use (one list for all of Soleth: electron/claude-models.json)
const MODELS = require("./claude-models.json").map((m) => ({ ...m, id: "api:" + m.id, model: m.id }));
// Models that can hand a declined answer to another Claude model on Anthropic's side (server-side fallback)
const FALLBACK = new Set(["claude-fable-5-1", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5"]);
// How hard it thinks, as each model takes it: Haiku 4.5 has no effort setting, the 4.6 models have no "xhigh"
const effortFor = (m, want) => {
  if (m.noEffort) return {};
  const e = ["low", "medium", "high", "xhigh", "max"].includes(want) ? want : "medium";
  return { output_config: { effort: m.noXhigh && e === "xhigh" ? "high" : e } };
};

const keyFile = () => path.join(app.getPath("userData"), "claude-api-key.bin");
let cachedKey; // undefined = not read yet, null = none
function readKey() {
  if (cachedKey !== undefined) return cachedKey;
  try { cachedKey = safeStorage.decryptString(fs.readFileSync(keyFile())); } catch { cachedKey = null; }
  return cachedKey;
}
function writeKey(key) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows can't protect the key on this PC, so it isn't saved.");
  fs.mkdirSync(app.getPath("userData"), { recursive: true });
  fs.writeFileSync(keyFile(), safeStorage.encryptString(key));
  cachedKey = key;
}
function removeKey() { try { fs.unlinkSync(keyFile()); } catch {} cachedKey = null; }
const hint = (k) => (k ? `${k.slice(0, 10)}…${k.slice(-4)}` : "");
// Always Anthropic's own address (an ANTHROPIC_BASE_URL on the PC is ignored); the variable is for tests only.
const fromChat = (e) => /^(app:\/\/glance|http:\/\/localhost:5174)\/shii\.html(\?|$)/.test(e?.senderFrame?.url || "");
const client = (key) => new (sdk())({ apiKey: key, authToken: null, baseURL: process.env.GLANCE_CLAUDE_API_BASE || "https://api.anthropic.com", maxRetries: 2, timeout: 10 * 60 * 1000 });

/** A short code Soleth turns into words. */
function friendly(err) {
  const Anthropic = sdk();
  if (err instanceof Anthropic.APIConnectionError) return "claude-api-offline";
  if (err instanceof Anthropic.AuthenticationError) return "claude-api-key";
  if (err instanceof Anthropic.PermissionDeniedError) return "claude-api-denied: " + (err.error?.error?.message || err.message);
  if (err instanceof Anthropic.RateLimitError) return "claude-api-limit";
  if (err instanceof Anthropic.BadRequestError) {
    const m = err.error?.error?.message || err.message || "";
    return /credit balance|billing|purchase credits/i.test(m) ? "claude-api-credit" : "claude-api-bad: " + m.slice(0, 200);
  }
  if (err instanceof Anthropic.APIError && (err.status === 529 || (err.status >= 500 && err.status < 600))) return "claude-api-busy";
  return String(err?.message || err).slice(0, 300);
}

/** Checks a key with a free request (the model list). */
async function check(key) {
  try { await client(key).models.list({ limit: 1 }); return { ok: true }; } catch (e) { return { ok: false, error: friendly(e) }; }
}

/* ---------- Soleth's conversation, in the Messages API format ---------- */
function toBlocks(content) {
  if (typeof content === "string") return content.trim() ? [{ type: "text", text: content }] : [];
  return (content || []).map((p) => {
    if (p.type === "image_url") {
      const m = /^data:([^;]+);base64,(.*)$/s.exec(p.image_url?.url || "");
      return m ? { type: "image", source: { type: "base64", media_type: m[1], data: m[2] } } : null;
    }
    return p.type === "text" && p.text?.trim() ? { type: "text", text: p.text } : null;
  }).filter(Boolean);
}
const plain = (content) => (typeof content === "string" ? content : (content || []).filter((p) => p.type === "text").map((p) => p.text).join("\n"));
function convert(msgs) {
  const system = plain(msgs.find((m) => m.role === "system")?.content || "");
  const out = [];
  for (const m of msgs) {
    if (m.role !== "user" && m.role !== "assistant") continue;
    const blocks = toBlocks(m.content);
    if (!blocks.length) continue;
    if (!out.length && m.role !== "user") continue; // the conversation starts with the user
    out.push({ role: m.role, content: blocks });
  }
  return { system, messages: out };
}

const jobs = new Map(); // id -> AbortController
const bridge = () => require("./glance-bridge.cjs");
const SCREEN_TOOLS = () => require("./hands-tools.cjs").TOOLS.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));
// Soleth's tools ask through the chat (the same Allow card and "Allow all in this chat" as Claude Code's steps)
function askersFor(send, chatKey) {
  const claude = require("./claude.cjs");
  return {
    ask: (card) => new Promise((resolve) => {
      if (claude.allowAllOn(String(chatKey)) && !card.risky) { send({ action: { title: card.title, state: "auto" } }); return resolve(true); }
      const rid = "glance-" + require("node:crypto").randomUUID();
      claude.registerAsk(rid, (ok) => resolve(!!ok));
      send({ ask: { rid, tool: "glance", title: card.title, detail: card.detail || "", why: card.why || "", ...(card.risk ? { risk: card.risk } : {}), ...(card.question ? { question: true } : {}) } });
    }),
  };
}

async function chat(e, id, body) {
  const send = (msg) => { if (!e.sender.isDestroyed()) e.sender.send("ai:chunk", { id, ...msg }); };
  const key = readKey();
  if (!key) return send({ done: true, error: "claude-api-nokey" });
  const m = MODELS.find((x) => x.id === body.model) || MODELS[0];
  const { system, messages } = convert(body.messages || []);
  const ctrl = new AbortController();
  jobs.set(id, ctrl);
  const params = { model: m.model, max_tokens: 16000, system, messages, ...effortFor(m, body.effort),
    ...(body.screen ? { tools: SCREEN_TOOLS() } : {}) };
  const Anthropic = sdk();
  const run = async (withFallback) => {
    const c = client(key);
    const stream = withFallback
      ? c.beta.messages.stream({ ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" }, { signal: ctrl.signal })
      : c.messages.stream(params, { signal: ctrl.signal });
    let wrote = false, started = false;
    for await (const ev of stream) {
      if (ev.type === "content_block_start" && ev.content_block?.type === "thinking") send({ thinking: true });
      else if (ev.type === "content_block_start" && ev.content_block?.type === "text" && wrote) send({ delta: "\n\n" });
      else if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta") { wrote = true; started = true; send({ delta: ev.delta.text }); }
    }
    const final = await stream.finalMessage();
    return { final, started };
  };
  try {
    let res, fallback = FALLBACK.has(m.model);
    const once = async () => {
      try { return await run(fallback); }
      catch (err) {
        // an account that can't use the fallback option: ask once more without it
        if (fallback && err instanceof Anthropic.BadRequestError && /fallback/i.test(err.error?.error?.message || err.message || "")) { fallback = false; return run(false); }
        throw err;
      }
    };
    res = await once();
    if (body.screen) { if (body.keepScreen) bridge().jobResume("chat"); else bridge().jobStart("chat"); }
    const askers = askersFor(send, body.chat ?? "");
    // screen tools: up to 40 steps, each result (a picture for screen_look) goes back to Claude
    for (let step = 0; body.screen && res.final.stop_reason === "tool_use" && step < 40 && !ctrl.signal.aborted; step++) {
      params.messages = [...params.messages, { role: "assistant", content: res.final.content }];
      const results = [];
      for (const b of res.final.content.filter((x) => x.type === "tool_use")) {
        send({ activity: { screen_read: "Reading your screen", screen_do: "Working in the app", screen_look: "Looking at your screen", screen_click: "Clicking", screen_type: "Typing", screen_key: "Pressing keys", screen_scroll: "Scrolling", screen_focus: "Switching windows" }[b.name] || b.name });
        const r = await bridge().handle("chat", b.name, b.input || {}, askers).catch((e) => ({ error: String(e.message || e) }));
        const content = [];
        if (r.image && !r.error) content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: r.image } });
        content.push({ type: "text", text: r.error || r.text || "Done." });
        results.push({ type: "tool_result", tool_use_id: b.id, content, ...(r.error ? { is_error: true } : {}) });
      }
      params.messages = [...params.messages, { role: "user", content: results }];
      res = await once();
    }
    if (res.final.stop_reason === "refusal") send({ done: true, error: "claude-api-refused" });
    else send({ done: true, toolCalls: [] });
  } catch (err) {
    const stopped = ctrl.signal.aborted;
    send({ done: true, error: stopped ? null : friendly(err), stopped });
  } finally {
    jobs.delete(id);
  }
}

function stopAll() { for (const c of jobs.values()) { try { c.abort(); } catch {} } }
function register() {
  ipcMain.handle("capi:status", () => {
    const k = readKey();
    return { hasKey: !!k, hint: hint(k), canStore: safeStorage.isEncryptionAvailable(), models: MODELS.map(({ id, name, note, older, credits }) => ({ id, name, note, older: !!older, credits: !!credits })) };
  });
  // Paste a key: it's checked with Anthropic first, and only saved if it works.
  ipcMain.handle("capi:setKey", async (_e, key) => {
    key = String(key || "").trim().replace(/^["']|["']$/g, "");
    if (!key) return { ok: false, error: "empty" };
    if (!/^sk-ant-/.test(key)) return { ok: false, error: "not-a-key" };
    const r = await check(key);
    if (!r.ok) return r;
    try { writeKey(key); } catch (e) { return { ok: false, error: e.message }; }
    return { ok: true, hint: hint(key) };
  });
  ipcMain.handle("capi:test", async () => { const k = readKey(); return k ? check(k) : { ok: false, error: "claude-api-nokey" }; });
  ipcMain.handle("capi:removeKey", () => { removeKey(); return { ok: true }; });
  ipcMain.handle("capi:chat", (e, id, body) => (fromChat(e) ? chat(e, id, body) : { error: "not-allowed" }));
  // (only Soleth's chat window)
  ipcMain.handle("capi:stop", (_e, id) => { jobs.get(id)?.abort(); });
  // one short answer (Soleth rewriting a message for a project, or summing up its reply)
  ipcMain.handle("capi:once", async (_e, model, system, text) => {
    const key = readKey();
    if (!key) return { ok: false, error: "claude-api-nokey" };
    const m = MODELS.find((x) => x.id === model) || MODELS[0];
    try {
      const res = await client(key).messages.create({ model: m.model, max_tokens: 4000, system, messages: [{ role: "user", content: text }], ...effortFor(m, "low") });
      if (res.stop_reason === "refusal") return { ok: false, error: "claude-api-refused" };
      return { ok: true, text: res.content.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim() };
    } catch (e) { return { ok: false, error: friendly(e) }; }
  });
}

module.exports = { register, MODELS };
