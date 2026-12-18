// Bridge to the AI on THIS computer: Soleth's own (llama.cpp, see localai.cjs; its address is "builtin"), or your own
// LM Studio, Ollama or anything OpenAI-compatible. For privacy, only localhost addresses are allowed.
const { ipcMain } = require("electron");
const localai = require("./localai.cjs");
const BUILTIN = "builtin";

const jobs = new Map(); // id -> AbortController

function checkLocal(baseUrl) {
  let u;
  try { u = new URL(baseUrl); } catch { throw new Error("That server address isn't valid."); }
  if (!/^https?:$/.test(u.protocol)) throw new Error("Use an http:// address.");
  if (!["localhost", "127.0.0.1", "[::1]", "::1"].includes(u.hostname)) {
    throw new Error("For privacy, Soleth only talks to an AI running on this computer (localhost).");
  }
  return u.origin + u.pathname.replace(/\/+$/, "");
}

/** Where to send a request, and with which key. Soleth's own AI is started first if it's resting (send() says so). */
async function target(baseUrl, send) {
  if (baseUrl !== BUILTIN) return { base: checkLocal(baseUrl), headers: {} };
  const r = await localai.ensure(send);
  return { base: r.base, headers: { Authorization: `Bearer ${r.key}` }, builtin: true };
}
// Thinking on or off: llama.cpp switches it in the model's own chat template.
const shape = (body, builtin) => builtin && body.reasoning_effort === "none" ? { ...body, chat_template_kwargs: { enable_thinking: false } } : body;
const failCode = (err) => err.code && /^local-/.test(err.code) ? err.code
  : err.name === "TimeoutError" || /fetch failed|ECONNREFUSED/i.test(String(err.message) + String(err.cause?.code)) ? "not-running" : String(err.message || err);

async function listModels(baseUrl) {
  if (baseUrl === BUILTIN) return localai.models();
  const base = checkLocal(baseUrl);
  const origin = new URL(base).origin;
  // LM Studio's own API tells us which models can see images ("vlm") and which are loaded.
  try {
    const r = await fetch(origin + "/api/v0/models", { signal: AbortSignal.timeout(4000) });
    if (r.ok) {
      const j = await r.json();
      return (j.data || [])
        .filter((m) => m.type !== "embeddings")
        .map((m) => ({ id: m.id, vision: m.type === "vlm", loaded: m.state === "loaded", context: m.max_context_length || null }));
    }
  } catch {}
  // Any OpenAI-compatible server.
  const r = await fetch(base + "/models", { signal: AbortSignal.timeout(4000) });
  if (!r.ok) throw new Error(`The AI server answered ${r.status}`);
  const j = await r.json();
  return (j.data || []).filter((m) => !/embed/i.test(m.id)).map((m) => ({ id: m.id, vision: null, loaded: true }));
}

// Where a local AI usually answers: LM Studio (1234) and Ollama (11434). The address you set is tried first.
const KNOWN = ["http://localhost:1234/v1", "http://localhost:11434/v1"];
const kindOf = (base) => { try { const p = new URL(base).port; return p === "1234" ? "LM Studio" : p === "11434" ? "Ollama" : "AI server"; } catch { return "AI server"; } };
async function detect(current) {
  if (current === BUILTIN) return { ok: true, baseUrl: BUILTIN, kind: "Soleth", models: localai.models() };
  for (const base of [...new Set([current, ...KNOWN].filter(Boolean))]) {
    try { const models = await listModels(base); return { ok: true, baseUrl: base, kind: kindOf(base), models }; } catch {}
  }
  return { ok: false };
}

function register(getWin) {
  // Finds a local AI by itself, so most people never see an address.
  ipcMain.handle("ai:detect", (_e, current) => detect(current));
  ipcMain.handle("ai:check", async (_e, baseUrl) => {
    if (baseUrl === BUILTIN) return { ok: true, baseUrl, kind: "Soleth", models: localai.models() };
    try { checkLocal(baseUrl); } catch (e) { return { ok: false, error: e.message }; }
    try { return { ok: true, baseUrl, kind: kindOf(baseUrl), models: await listModels(baseUrl) }; }
    catch (e) { return { ok: false, error: e.name === "TimeoutError" || /fetch failed|ECONNREFUSED/i.test(String(e.message) + String(e.cause?.code)) ? "not-running" : String(e.message || e) }; }
  });
  ipcMain.handle("ai:models", async (_e, baseUrl) => {
    try {
      return { ok: true, models: await listModels(baseUrl) };
    } catch (err) {
      const msg = err.name === "TimeoutError" || /fetch failed|ECONNREFUSED/i.test(String(err.message) + String(err.cause?.code))
        ? "not-running" : String(err.message || err);
      return { ok: false, error: msg };
    }
  });

  // Streams a chat completion; chunks are pushed to the window as "ai:chunk" events.
  ipcMain.handle("ai:chat", async (e, id, baseUrl, body) => {
    // Answer the window that asked (not whichever one happens to be focused).
    const send = (msg) => { if (!e.sender.isDestroyed()) e.sender.send("ai:chunk", { id, ...msg }); };
    const ctrl = new AbortController();
    jobs.set(id, ctrl);
    let t = null;
    try {
      t = await target(baseUrl, send);
      if (t.builtin) localai.busy(+1);
      if (ctrl.signal.aborted) throw new Error("stopped");
      const res = await fetch(t.base + "/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...t.headers },
        body: JSON.stringify({ ...shape(body, t.builtin), stream: true }),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        let detail = "";
        try { detail = (await res.json())?.error?.message || ""; } catch {}
        throw new Error(detail || `The AI server answered ${res.status}`);
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      const calls = []; // tool calls arrive in pieces: [{ id, name, arguments }]
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (data === "[DONE]") continue;
          try {
            const j = JSON.parse(data);
            const d = j.choices?.[0]?.delta || {};
            if (d.content) send({ delta: d.content });
            for (const tc of d.tool_calls || []) {
              const i = tc.index ?? calls.length;
              const c = (calls[i] ||= { id: "", name: "", arguments: "" });
              if (tc.id) c.id = tc.id;
              if (tc.function?.name && !c.name) c.name = tc.function.name;
              if (tc.function?.arguments) c.arguments += tc.function.arguments;
            }
            if (d.reasoning_content || d.reasoning) send({ thinking: true });
          } catch {}
        }
      }
      const toolCalls = calls.filter(Boolean).filter((c) => c.name).map((c, i) => ({ id: c.id || `call_${Date.now()}_${i}`, name: c.name, arguments: c.arguments }));
      send({ done: true, toolCalls });
      return { ok: true };
    } catch (err) {
      const aborted = ctrl.signal.aborted;
      const msg = t?.builtin && !err.code && /fetch failed|ECONNREFUSED|terminated|socket/i.test(String(err.message) + String(err.cause?.code)) ? "local-engine" : failCode(err);
      send({ done: true, error: aborted ? null : msg, detail: err.code === "local-engine" ? err.message : "", stopped: aborted });
      return { ok: false };
    } finally {
      jobs.delete(id);
      if (t?.builtin) localai.busy(-1);
    }
  });

  ipcMain.handle("ai:stop", (_e, id) => { jobs.get(id)?.abort(); });

  // A short, non-streamed answer (small background jobs, e.g. "is there a fact worth remembering here?").
  ipcMain.handle("ai:complete", async (_e, baseUrl, body) => {
    let t = null;
    try {
      t = await target(baseUrl);
      if (t.builtin) localai.busy(+1);
      const res = await fetch(t.base + "/chat/completions", {
        method: "POST", headers: { "Content-Type": "application/json", ...t.headers }, signal: AbortSignal.timeout(t.builtin ? 180000 : 60000),
        body: JSON.stringify({ ...shape(body, t.builtin), stream: false }),
      });
      if (!res.ok) return { ok: false, error: `The AI server answered ${res.status}` };
      const j = await res.json();
      return { ok: true, text: (j.choices?.[0]?.message?.content || "").replace(/<think>[\s\S]*?<\/think>/g, "").trim() };
    } catch (err) {
      return { ok: false, error: err.code ? err.code : String(err.message || err) };
    } finally {
      if (t?.builtin) localai.busy(-1);
    }
  });
}

/**
 * One short, non-streamed answer about an image (used to describe captures for search).
 * Only uses a vision model that is already loaded, so it never makes LM Studio load a big model by surprise.
 */
async function describeImage(baseUrl, preferredModel, dataUrl, prompt) {
  let base, headers = {}, model;
  if (baseUrl === BUILTIN) {
    // Soleth's own AI: only while it's already on (it's never started just for this).
    const r = localai.running();
    if (!r) return { ok: false, reason: "no-vision-model" };
    base = r.base; headers = { Authorization: `Bearer ${r.key}` }; model = { id: r.id };
  } else {
    base = checkLocal(baseUrl);
    const models = await listModels(baseUrl);
    model = models.find((m) => m.id === preferredModel && m.vision && m.loaded) || models.find((m) => m.vision && m.loaded);
    if (!model) return { ok: false, reason: "no-vision-model" };
  }
  const own = baseUrl === BUILTIN;
  if (own) localai.busy(+1);
  let res;
  try {
    res = await fetch(base + "/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    signal: AbortSignal.timeout(120000),
    body: JSON.stringify({ ...(own ? { chat_template_kwargs: { enable_thinking: false } } : {}),
      model: model.id, temperature: 0.2, max_tokens: 120, reasoning_effort: "none",
      messages: [{ role: "user", content: [{ type: "text", text: prompt }, { type: "image_url", image_url: { url: dataUrl } }] }],
    }),
    });
  } finally { if (own) localai.busy(-1); }
  if (!res.ok) return { ok: false, reason: `http ${res.status}` };
  const j = await res.json();
  const text = (j.choices?.[0]?.message?.content || "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  return { ok: !!text, text, model: model.id };
}

module.exports = { register, describeImage, listModels };
