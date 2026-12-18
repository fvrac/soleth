// Talking to Soleth without typing. Two ways in: the wake phrase ("Hey Jarvis", heard by a separate listening
// process while it's on) and the talk button by Soleth. Either way the listening process says when you've finished
// talking; Whisper (on this PC) reads what you said, and onCommand gets the words without the wake phrase.
// The mic is open only while the wake phrase is on, or while you talk after pressing the button.
import { transcribeClip, voiceLoad } from "./voice.js";

const RATE = 16000, KEEP = 45 * RATE;
const letters = (t) => t.toLowerCase().normalize("NFD").replace(/[^\p{L}\p{N}]/gu, "");
function dist(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) { const cur = [i]; for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; }
  return prev[b.length];
}
/** The words after the wake phrase ("Hey, Jarvis. Open Notepad." -> "Open Notepad."). */
export function stripWake(text, phrase) {
  const words = [...text.matchAll(/\S+/g)];
  const pw = phrase.trim().split(/\s+/);
  const targets = [letters(phrase)]; if (pw.length > 1) targets.push(letters(pw.slice(1).join(""))); // "Jarvis, ..." without the hey
  for (const target of targets) for (let k = Math.min(words.length, pw.length + 1); k >= 1; k--) {
    const head = letters(words.slice(0, k).map((m) => m[0]).join(""));
    if (head && dist(head, target) <= Math.max(1, Math.floor(target.length * 0.3))) {
      const rest = k < words.length ? text.slice(words[k].index) : "";
      return rest.replace(/^[\s,.;:!?-]+/, "").trim();
    }
  }
  return text.trim();
}
// Whisper's usual inventions when it hears only noise
const NOISE = /^(thank you|thanks for watching|you|oh|um+|uh+|hmm+|\.+|music|applause)[.!?]*$/i;
/** Ends a conversation: "stop listening", "that's all", "bye". */
export const STOP = /^(please\s+)?(stop listening|stop|that'?s all|that is all|that'?ll be all|(thanks|thank you),? that'?s all|bye|goodbye|good bye|bye jarvis|go to sleep|you can stop)[\s,.!]*(jarvis|shii)?[.!]*$/i;
/** It sounds like you hadn't finished ("open the ...", "remind me to"). */
export const unfinished = (t) => /(,|\.\.\.|…|\b(and|or|but|so|the|a|an|to|of|for|with|my|your|um|uh|because|then|if|in|on|at|is|are|from|into|about|like|please|that)[.!?]?)\s*$/i.test(t.trim());

export function createListener({ phrase, stayOn = () => true, onState = () => {}, onLive = () => {}, onCommand = () => {}, onProblem = () => {} }) {
  let port = null, portWait = null, stream = null, ctx = null, tap = null, src = null;
  let lastEndAt = -1; // where the last request ended (what you said after it, while it was being read, is the next one)
  let sent = 0, offset = 0, chunks = []; // what the mic heard lately: [{ at, a }] (at = sample index)
  let wakeOn = false, state = "off"; // off (mic closed) | idle (waiting for the phrase) | listening | reading
  let cur = null; // this time you talk: { from, by: "wake"|"button", more: n, seq, spoke }
  // A conversation: after the phrase (or the button) Soleth keeps listening, no phrase needed, until you click the
  // button again or say "stop listening" (Settings → Voice can turn this off: then it's one request at a time).
  let session = false;
  let liveTimer = null, idleClose = null;

  window.addEventListener("message", (e) => {
    if (!e.data?.glanceListenPort || !e.ports?.[0]) return;
    port = e.ports[0];
    port.onmessage = ({ data }) => onProc(data);
    port.start?.();
    portWait?.(port); portWait = null;
  });
  window.api.listen.onRestart(() => { port = null; if (stream) connect().then(() => { if (session) rearm(); }).catch(() => {}); });

  // (both can be asked for twice at once, e.g. at start and by a settings change: one line, one mic)
  let connecting = null, opening = null;
  function connect() {
    if (port) return Promise.resolve(port);
    if (connecting) return connecting;
    connecting = (async () => {
      const got = new Promise((res, rej) => { portWait = res; setTimeout(() => rej(new Error("The listening process didn't answer.")), 8000); });
      const r = await window.api.listen.connect();
      if (!r.ok) { portWait = null; throw new Error(r.error === "missing" ? "missing" : r.error); }
      return got;
    })().finally(() => { connecting = null; });
    return connecting;
  }
  function openMic() {
    if (stream) return Promise.resolve();
    if (opening) return opening;
    opening = openMicNow().catch((e) => { closeMic(); throw e; }).finally(() => { opening = null; });
    return opening;
  }
  async function openMicNow() {
    // Noise suppression on: with a quiet mic in a room with a fan or a hum, the wake phrase is caught far more often
    // (tested 1 of 12 -> 5 of 12). It was off before 2.16.2, when the wake model also missed the phrase after a quiet
    // stretch; the fresh start every 0.8 s of quiet (listen-proc.cjs) fixed that, and normal voices still pass.
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    ctx = new AudioContext({ sampleRate: RATE });
    await ctx.audioWorklet.addModule(new URL("/voice-worklet.js", location.href).href);
    src = ctx.createMediaStreamSource(stream);
    tap = new AudioWorkletNode(ctx, "voice-tap");
    tap.port.onmessage = ({ data }) => {
      chunks.push({ at: sent, a: data });
      while (chunks.length && sent - chunks[0].at > KEEP) chunks.shift();
      port?.postMessage({ t: "audio", a: data }); // (copied; Electron can't take a transferred buffer here)
      sent += data.length;
    };
    src.connect(tap);
  }
  function closeMic() {
    try { src?.disconnect(); tap?.port.close(); } catch {}
    for (const t of stream?.getTracks() || []) t.stop();
    ctx?.close().catch(() => {});
    stream = ctx = src = tap = null; chunks = [];
  }
  // the samples between two moments the listening process named (its count runs ahead of ours by `offset`)
  function slice(from, to) {
    from -= offset; to -= offset;
    const parts = chunks.filter((c) => c.at + c.a.length > from && c.at < to);
    const out = new Float32Array(Math.max(0, Math.min(to, sent) - Math.max(from, parts[0]?.at ?? from)));
    let o = 0;
    for (const c of parts) { const s = Math.max(0, from - c.at), e = Math.min(c.a.length, to - c.at); out.set(c.a.subarray(s, e), o); o += e - s; }
    return out.subarray(0, o);
  }
  const setState = (s, extra = {}) => { state = s; onState(s, { session, ...extra }); };
  const procNow = () => sent + offset;

  async function read(from, to) {
    // Whisper reads at most 30 s at once (the rest would be dropped): longer talk is read in pieces, each cut at
    // the quietest moment of its last third, so no word is split
    let a = slice(from, to).slice(), t = "";
    const MAX = 29 * RATE, WIN = RATE / 5;
    while (a.length > MAX) {
      let cut = MAX, low = Infinity;
      for (let s = Math.round(MAX * 0.66); s + WIN <= MAX; s += WIN / 2) {
        let e = 0; for (let i = s; i < s + WIN; i++) e += a[i] * a[i];
        if (e < low) { low = e; cut = s + WIN / 2; }
      }
      t += (await transcribeClip(a.slice(0, cut))) + " ";
      a = a.slice(cut);
    }
    t = (t + (await transcribeClip(a))).replace(/\s+/g, " ").trim();
    const words = stripWake(t, phrase());
    return NOISE.test(words) ? "" : words;
  }
  function startLive() {
    clearInterval(liveTimer);
    let busy = false;
    liveTimer = setInterval(async () => {
      if (busy || !cur?.spoke || state !== "listening") return; // (only once you're talking)
      busy = true;
      const c = cur;
      try { const t = await read(c.from, procNow()); if (cur === c && state === "listening") onLive(t); } catch {}
      busy = false;
    }, 1000);
  }
  // in a conversation: straight back to listening for the next thing you say (no phrase needed)
  function rearm() { const since = lastEndAt >= 0 ? (procNow() - lastEndAt) / RATE : 0; port?.postMessage({ t: "listen", wait: 1e12, back: Math.min(12, Math.max(1.5, since)) }); } // (with the last moment: you may have started already)
  function finish(kind) {
    clearInterval(liveTimer);
    cur = null;
    if (session) { setState("waiting", { kind }); rearm(); return; }
    if (wakeOn) setState("idle", { kind });
    else { setState("off", { kind }); scheduleClose(); }
  }
  function endSession() {
    session = false;
    clearInterval(liveTimer);
    cur = null;
    port?.postMessage({ t: "cancel" });
    if (wakeOn) setState("idle", { kind: "ended" });
    else { setState("off", { kind: "ended" }); scheduleClose(); }
  }
  function scheduleClose() {
    clearTimeout(idleClose);
    idleClose = setTimeout(() => { if (!wakeOn && state === "off") { closeMic(); port?.close?.(); port = null; window.api.listen.release(); } }, 20000);
  }

  async function onProc(m) {
    if (m.t === "ready") { offset = m.at - sent; return; }
    if (m.t === "wake" || m.t === "listening") {
      const by = m.t === "wake" ? "wake" : cur?.by || (session ? "session" : "button");
      if (!session) session = stayOn(); // the phrase or the button starts a conversation
      cur = { from: m.at, by, more: 0, seq: 0, spoke: m.t === "wake" };
      setState(session && m.t === "listening" && by === "session" ? "waiting" : "listening", { by, start: m.t === "wake" || by === "button" });
      voiceLoad().catch(() => {}); // Whisper gets ready while you talk
      // (no reading along while you talk: Whisper reads once, when you've finished. Reading along every second kept
      //  the graphics card busy and could make the whole PC stutter during long talking or music)
      return;
    }
    if (m.t === "speech") { if (cur) { cur.spoke = true; if (m.from != null) cur.from = m.from; if (state === "waiting") setState("listening", { by: cur.by }); } return; }
    if (m.t === "again") { if (cur) { cur.seq++; setState("listening", { by: cur.by }); } return; } // you went on talking
    if (m.t === "timeout") { port?.postMessage({ t: "done" }); finish("nothing"); return; }
    if (m.t === "end") {
      const c = cur; if (!c) { port?.postMessage({ t: "done" }); return; }
      lastEndAt = m.at;
      const seq = ++c.seq;
      setState("reading");
      let text = "";
      try { text = await read(m.from ?? c.from, m.at); } catch (e) { onProblem(e); }
      if (cur !== c || c.seq !== seq) return; // you started talking again meanwhile
      if (!text && c.by === "wake" && c.more === 0) { c.more++; port?.postMessage({ t: "more", ms: 900, wait: 5 * RATE }); setState("listening", { by: c.by, waiting: true }); return; } // only the name so far
      if (text && unfinished(text) && c.more < 2) { c.more++; port?.postMessage({ t: "more", ms: 1500 }); setState("listening", { by: c.by }); onLive(text); return; }
      port?.postMessage({ t: "done" });
      // "stop listening", "that's all": the conversation ends
      if (session && STOP.test(text)) { endSession(); onCommand("", { stop: true }); return; }
      finish(text ? "heard" : "nothing");
      if (text) onCommand(text, { by: c.by, session });
    }
  }

  return {
    get state() { return state; },
    get session() { return session; },
    /** The wake phrase on or off (the mic stays open while it's on). */
    async setWake(on) {
      wakeOn = !!on;
      if (wakeOn) {
        clearTimeout(idleClose);
        await connect(); await openMic();
        if (state === "off") setState("idle");
      } else if (state === "idle") { setState("off"); scheduleClose(); }
    },
    /** The talk button. In a conversation it ends it (what you were saying is still done); otherwise it listens
     *  now (no phrase needed), and pressed again while you talk: done talking. */
    async talk() {
      if (session) { endSession(); return; } // stop means stop, right away (even while it's reading)
      if (state === "listening" && cur) { port?.postMessage({ t: "done" }); return onProc({ t: "end", at: procNow() }); }
      if (state === "reading") return;
      clearTimeout(idleClose);
      await connect(); await openMic();
      port.postMessage({ t: "listen" });
    },
    stop() { if (session) endSession(); else if (cur) { port?.postMessage({ t: "cancel" }); finish("cancelled"); } },
    cancel() { if (!cur) return; port?.postMessage({ t: "cancel" }); finish("cancelled"); },
    /** While the chat's own mic types for you, listening rests. */
    pause(on) { port?.postMessage({ t: "pause", on: !!on }); if (!on && session && !cur) rearm(); },
    _test: { onProc, slice, sent: () => sent },
  };
}
