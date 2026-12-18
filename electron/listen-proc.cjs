// Soleth's ears (a separate process, so listening never slows the app): it hears the mic's samples (16 kHz) from
// Soleth's window, spots the wake phrase, then follows the speech after it and says when you've finished talking.
// Nothing is saved and nothing leaves the PC; the words themselves are read by Whisper in Soleth's window.
const sherpa = require("sherpa-onnx-node");
const fs = require("node:fs");
const path = require("node:path");

const RATE = 16000, WIN = 512; // the speech detector reads 32 ms at a time
let kws = null, kwStream = null, vad = null, cfg = null, port = null;
// Second chance: the always-on spotter sometimes misses the phrase (quiet voice, a long quiet stretch before it).
// When a short bit of talk ends without a wake, it's checked again from scratch by a more lenient spotter.
let kws2 = null, hist = new Float32Array(0), segStart = -1, segWoke = false;
const HIST = 8 * 16000;
let total = 0; // samples heard since start (the window counts the same, so both can point at a moment)
let mode = "wait"; // wait: only the wake phrase counts; cmd: following what you say; hold: waiting for the window's verdict
let lastTalkW = 0, lastResetW = 0, ring = new Float32Array(0); // waiting for the phrase: last talking, last fresh start, the last 0.4 s
let speechMs = 0; // how much of this was really talking (a cough or a click is too short to read)
let cmdStart = 0, spoke = false, lastVoice = 0, silenceNeed = 700, waitUntil = 0, vadBuf = new Float32Array(0), paused = false;
let levelAcc = 0, levelN = 0;

const send = (m) => { try { port?.postMessage(m); } catch {} };
const log = (...a) => { if (process.env.GLANCE_LISTEN_LOG) fs.appendFileSync(process.env.GLANCE_LISTEN_LOG, a.join(" ") + "\n"); };

// The wake phrase, as the model's word pieces (best-scoring split, like sentencepiece's own)
function pieces(vocab, phrase) {
  const s = "▁" + phrase.toUpperCase().replace(/[^A-Z' ]/g, " ").trim().split(/\s+/).join("▁");
  const n = s.length, best = new Array(n + 1).fill(-Infinity), from = new Array(n + 1).fill(-1);
  best[0] = 0;
  for (let i = 0; i < n; i++) {
    if (best[i] === -Infinity) continue;
    for (let j = i + 1; j <= Math.min(n, i + 16); j++) { const sc = vocab[s.slice(i, j)]; if (sc !== undefined && best[i] + sc > best[j]) { best[j] = best[i] + sc; from[j] = i; } }
  }
  if (best[n] === -Infinity) return null;
  const out = []; for (let j = n; j > 0; j = from[j]) out.unshift(s.slice(from[j], j));
  return out.join(" ");
}

function setup(c) {
  cfg = c;
  const M = c.kwsDir;
  const vocab = JSON.parse(fs.readFileSync(path.join(__dirname, "kws-vocab.json"), "utf8"));
  const kw = pieces(vocab, c.phrase);
  if (!kw) throw new Error("That wake phrase can't be used. Use English letters.");
  const kwFile = path.join(c.tmpDir, "glance-wake.txt");
  // the score makes the phrase easier to catch, the threshold makes it stricter (sensitivity in Settings)
  const sens = { low: [1.0, 0.35], normal: [1.5, 0.25], high: [2.0, 0.18] }[c.sensitivity] || [1.5, 0.25];
  // "hey jarvis" also wakes on just "jarvis, ..." (many people say it that way), when that part is long enough
  const rest = c.phrase.trim().replace(/^(hey|hi|ok|okay|yo)\s+/i, "");
  const kw2 = rest !== c.phrase.trim() && rest.replace(/[^a-z]/gi, "").length >= 5 ? pieces(vocab, rest) : null;
  // How the model often hears a real "Jarvis" (from a user's recordings): "Jervis", and without the last s
  const alt = !process.env.GLANCE_NO_ALT && /\bjarvis\b/i.test(c.phrase) ? ["jervis", "jarvi"].map((w) => pieces(vocab, c.phrase.replace(/jarvis/i, w))).filter(Boolean) : [];
  const altLines = (sc, th) => alt.map((k) => `${k} :${sc} #${th} @wake\n`).join("");
  fs.writeFileSync(kwFile, `${kw} :${sens[0]} #${sens[1]} @wake\n` + (kw2 ? `${kw2} :${sens[0]} #${Math.min(0.4, sens[1] + 0.05)} @wake\n` : "") + altLines(sens[0], Math.min(0.4, sens[1] + 0.03)));
  kws = new sherpa.KeywordSpotter({
    featConfig: { sampleRate: RATE, featureDim: 80 },
    modelConfig: { transducer: { encoder: path.join(M, "encoder.int8.onnx"), decoder: path.join(M, "decoder.int8.onnx"), joiner: path.join(M, "joiner.int8.onnx") }, tokens: path.join(M, "tokens.txt"), numThreads: 1, provider: "cpu", debug: 0 },
    keywordsFile: kwFile, keywordsScore: sens[0], keywordsThreshold: sens[1], numTrailingBlanks: 1, maxActivePaths: 4,
  });
  kwStream = kws.createStream();
  const k2 = (process.env.GLANCE_KWS2 || "").split(",").map(Number);
  const s2 = [k2[0] || Math.max(2.0, sens[0] + 0.5), k2[1] || Math.max(0.06, sens[1] - 0.12)];
  const kwFile2 = path.join(c.tmpDir, "glance-wake2.txt");
  fs.writeFileSync(kwFile2, `${kw} :${s2[0]} #${s2[1]} @wake\n` + (kw2 ? `${kw2} :${s2[0]} #${s2[1] + 0.04} @wake\n` : "") + altLines(s2[0], s2[1] + 0.02));
  kws2 = new sherpa.KeywordSpotter({
    featConfig: { sampleRate: RATE, featureDim: 80 },
    modelConfig: { transducer: { encoder: path.join(M, "encoder.int8.onnx"), decoder: path.join(M, "decoder.int8.onnx"), joiner: path.join(M, "joiner.int8.onnx") }, tokens: path.join(M, "tokens.txt"), numThreads: 1, provider: "cpu", debug: 0 },
    keywordsFile: kwFile2, keywordsScore: s2[0], keywordsThreshold: s2[1], numTrailingBlanks: 1, maxActivePaths: 4,
  });
  vad = new sherpa.Vad({ sileroVad: { model: c.vadModel, threshold: 0.5, minSilenceDuration: 0.25, minSpeechDuration: 0.1, windowSize: WIN, maxSpeechDuration: 30 }, sampleRate: RATE, numThreads: 1, provider: "cpu", debug: 0 }, 30);
  log("ready", c.phrase, kw);
}

let why0 = "";
function startCmd(from, why, wait) {
  why0 = why;
  mode = "cmd"; cmdStart = from; spoke = false; speechMs = 0; agains = 0; lastVoice = total; silenceNeed = 700; waitUntil = total + (wait || 5 * RATE);
  vad.reset(); vadBuf = new Float32Array(0);
  send({ t: why, at: from });
}
let holdAt = 0, agains = 0; // (a request goes on after a pause at most twice: then it is read as it is)
function endCmd(kind) {
  mode = kind === "end" ? "hold" : "wait";
  holdAt = total;
  send({ t: kind, from: cmdStart, at: total });
  if (mode === "wait") kws.reset(kwStream);
}

// the talk from `from` until now, heard again by the lenient spotter on its own (with a moment of quiet after it)
function secondChance(from) {
  if (!kws2) return false;
  const n = total - from; if (n <= 0 || n > hist.length) return false;
  const clip = new Float32Array(n + Math.round(0.6 * RATE)); clip.set(hist.subarray(hist.length - n));
  const st = kws2.createStream();
  st.acceptWaveform({ samples: clip, sampleRate: RATE });
  while (kws2.isReady(st)) { kws2.decode(st); if (kws2.getResult(st).keyword) return true; }
  return false;
}

// Quiet microphones: some mics (or Windows' input level) give speech that peaks around 0.03-0.06, where the wake
// model hears nothing. The loudest moment of the last 15 s sets a boost (up to 10x) for the speech detector and the
// wake model only; what Whisper reads is the original sound.
const peaks = []; let boost = 1;
function louder(a) {
  let mx = 0; for (let i = 0; i < a.length; i++) { const v = Math.abs(a[i]); if (v > mx) mx = v; }
  peaks.push(mx); if (peaks.length > 150) peaks.shift();
  const top = Math.max(0.02, ...peaks);
  const want = Math.max(1, Math.min(+(process.env.GLANCE_MAX_BOOST || 10), 0.35 / top));
  boost = want < boost ? want : boost + (want - boost) * 0.2; // down at once (no clipping), up gently
  if (boost <= 1.01) return a;
  const out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = Math.max(-1, Math.min(1, a[i] * boost));
  return out;
}

hear.n = 0;
function hear(a) {
  if (process.env.GLANCE_MAX_BOOST !== "1") a = louder(a);
  const start = total; total += a.length;
  if (process.env.GLANCE_LISTEN_LOG) { let mx = 0; for (let i = 0; i < a.length; i++) mx = Math.max(mx, Math.abs(a[i])); if (mx > 0.05 || total % (RATE * 5) < a.length) log("heard", (total / RATE).toFixed(1) + "s", "peak " + mx.toFixed(3), mode, paused ? "paused" : ""); }
  if (paused) return;
  // a soft level for the orb while you talk
  if (mode !== "wait") { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * a[i]; levelAcc += Math.sqrt(s / a.length); if (++levelN >= 1) { send({ t: "level", v: Math.min(1, levelAcc / levelN * 8) }); levelAcc = 0; levelN = 0; } }
  if (mode === "wait") {
    { const all = new Float32Array(Math.min(HIST, hist.length + a.length)); const keep = all.length - a.length; all.set(hist.subarray(hist.length - keep)); all.set(a, keep); hist = all; }
    // The wake model misses the phrase after a long quiet stretch (it hears "hey jarvis" after 1 s of quiet, not
    // after 3 s). So while it's quiet it starts fresh every 0.8 s, and gets the last 0.4 s of sound again, so the
    // start of the phrase is never lost.
    const buf = new Float32Array(vadBuf.length + a.length); buf.set(vadBuf); buf.set(a, vadBuf.length);
    let o = 0;
    for (; o + WIN <= buf.length; o += WIN) { vad.acceptWaveform(buf.subarray(o, o + WIN)); if (vad.isDetected()) { if (segStart < 0) { segStart = Math.max(0, total - a.length - Math.round(0.35 * RATE)); segWoke = false; } lastTalkW = total; } while (!vad.isEmpty()) vad.pop(); }
    vadBuf = buf.slice(o);
    if (segStart >= 0 && total - lastTalkW > 0.45 * RATE) { // a bit of talk just ended
      const from = segStart; segStart = -1;
      if (!segWoke && total - from <= 7 * RATE && secondChance(from)) { log("wake (second chance)", total); kws.reset(kwStream); startCmd(from, "wake"); spoke = true; speechMs = 1000; lastVoice = total - Math.round(0.45 * RATE); return; }
    }
    if (total - lastTalkW > 0.8 * RATE && total - lastResetW > 0.8 * RATE) {
      kws.reset(kwStream); lastResetW = total;
      if (ring.length) kwStream.acceptWaveform({ samples: ring, sampleRate: RATE });
    }
    kwStream.acceptWaveform({ samples: a, sampleRate: RATE });
    const keep = Math.min(Math.round(0.4 * RATE), ring.length + a.length), all = new Float32Array(ring.length + a.length);
    all.set(ring); all.set(a, ring.length); ring = all.slice(all.length - keep);
    while (kws.isReady(kwStream)) {
      kws.decode(kwStream);
      if (kws.getResult(kwStream).keyword) { segWoke = true; segStart = -1; kws.reset(kwStream); log("wake", total); startCmd(Math.max(0, total - Math.round(1.8 * RATE)), "wake"); return; }
    }
    return;
  }
  // cmd / hold: is someone talking?
  const buf = new Float32Array(vadBuf.length + a.length); buf.set(vadBuf); buf.set(a, vadBuf.length);
  let o = 0;
  for (; o + WIN <= buf.length; o += WIN) {
    vad.acceptWaveform(buf.subarray(o, o + WIN));
    const talking = vad.isDetected();
    while (!vad.isEmpty()) vad.pop();
    const at = start - vadBuf.length + o + WIN;
    if (talking) { lastVoice = at; if (mode === "cmd") speechMs += 32; if (!spoke) { spoke = true; if (mode === "cmd") send({ t: "speech", from: cmdStart }); } if (mode === "hold" && at - holdAt < RATE && agains < 2) { agains++; mode = "cmd"; send({ t: "again" }); } }
  }
  vadBuf = buf.slice(o);
  if (mode !== "cmd") return;
  if (!spoke) cmdStart = Math.max(cmdStart, total - Math.round(1.5 * RATE)); // nothing said yet: keep only a moment before you start
  if (!spoke && total > waitUntil) return endCmd("timeout");
  if (spoke && (total - lastVoice) / RATE * 1000 >= silenceNeed) {
    // under half a second of talking: a cough, a click, a word from the next room. Not read; keep listening.
    if (speechMs < 280 && why0 !== "wake") { spoke = false; speechMs = 0; cmdStart = Math.max(cmdStart, total - Math.round(1.5 * RATE)); vad.reset(); return; }
    return endCmd("end");
  }
  // a request is at most 29.5 s: Whisper reads 30 s of sound at once and drops anything after that
  if (total - cmdStart > 29.5 * RATE) { agains = 2; return endCmd("end"); } // (what you say after that is the next request)
}

process.parentPort.on("message", (e) => {
  const m = e.data;
  if (m.type === "setup") {
    try { setup(m.cfg); process.parentPort.postMessage({ type: "ready" }); }
    catch (err) { process.parentPort.postMessage({ type: "error", error: String(err.message || err) }); }
    return;
  }
  if (m.type === "port") {
    port = e.ports[0]; log("port", !!port);
    port.on("message", (ev) => {
      const d = ev.data;
      if (process.env.GLANCE_LISTEN_LOG && (d.t !== "audio" || !hear.n++)) log("msg", d.t, d.a ? d.a.constructor.name + " " + d.a.length : "");
      if (!kws) return;
      if (d.t === "audio") return hear(d.a);
      if (d.t === "listen") return startCmd(Math.max(0, total - Math.round((d.back || 0) * RATE)), "listening", d.wait); // the talk button, or the next thing in a conversation: no wake phrase needed
      if (d.t === "more") { if (mode === "hold" || mode === "cmd") { mode = "cmd"; silenceNeed = d.ms || 1500; if (d.wait) { spoke = false; waitUntil = total + d.wait; } } return; } // you hadn't finished
      if (d.t === "done" || d.t === "cancel") { mode = "wait"; kws.reset(kwStream); return; }
      if (d.t === "pause") { paused = !!d.on; if (paused) { mode = "wait"; kws.reset(kwStream); } return; }
    });
    port.start();
    send({ t: "ready", at: total });
  }
});
