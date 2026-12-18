/* Is there internet? Claude Code keeps retrying quietly when the connection is gone, so without this a message
   would show "working" forever. A chat starts a watch: it checks right away, and again whenever Claude has been
   quiet for a while. When Anthropic can't be reached twice in a row, the chat ends with "claude-offline". */
const { net } = require("electron");

async function reachable() {
  if (process.env.GLANCE_FAKE_OFFLINE === "1") return false;
  if (process.env.GLANCE_FAKE_OFFLINE === "0") return true; // tests: never ask the real internet
  if (!net.isOnline()) return false;
  try {
    // any answer at all (even "not found") means the connection works
    await net.fetch("https://api.anthropic.com/", { method: "HEAD", signal: AbortSignal.timeout(5000), cache: "no-store" });
    return true;
  } catch { return false; }
}
async function online() {
  if (await reachable()) return true;
  await new Promise((r) => setTimeout(r, 1500)); // one more try: a single slow answer isn't "offline"
  return reachable();
}

/** Watches one running request. alive() whenever something arrives; stop() when it ends. onOffline runs at most once. */
function watch(onOffline, { quietMs = Number(process.env.GLANCE_QUIET_MS) || 12000, everyMs = 5000 } = {}) {
  let last = Date.now(), over = false, checking = false;
  const check = async () => {
    if (over || checking) return;
    checking = true;
    const ok = await online().catch(() => true);
    checking = false;
    if (over || ok) return;
    over = true; clearInterval(timer); onOffline();
  };
  const timer = setInterval(() => { if (Date.now() - last >= quietMs) check(); }, Math.min(everyMs, quietMs));
  check(); // most of the time "offline" is known before Claude even starts
  return { alive() { last = Date.now(); }, stop() { over = true; clearInterval(timer); } };
}

module.exports = { online, watch };
