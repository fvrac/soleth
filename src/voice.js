// Voice typing: the mic is on only between start() and stop()/cancel().
// While you talk, the audio so far is re-read about every second, so the text grows live (shown grey).
// Whisper reads at most 30 s at once, so longer talking is cut at a quiet moment and the first part is kept.
const RATE = 16000;
const IDLE_UNLOAD_MS = 3 * 60 * 1000; // frees the model (and GPU memory) when you stop talking for a while
const MAX_WINDOW = 22 * RATE, MIN_CUT = 14 * RATE;

let worker = null, seq = 0, unloadTimer = null, variant = null;
const waiting = new Map();
export const voiceLog = []; // timings, for tests
globalThis.__voiceLog = voiceLog;
function getWorker() {
  if (!worker) {
    worker = new Worker(new URL("./voice-worker.js", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }) => { const w = waiting.get(data.id); if (w) { waiting.delete(data.id); data.error ? w.reject(new Error(data.error)) : w.resolve(data); } };
    worker.onerror = (e) => { for (const w of waiting.values()) w.reject(new Error(e.message || "Voice engine crashed")); waiting.clear(); worker = null; };
  }
  clearTimeout(unloadTimer);
  return worker;
}
function ask(msg, transfer) {
  const id = ++seq;
  return new Promise((resolve, reject) => { waiting.set(id, { resolve, reject }); getWorker().postMessage({ ...msg, id }, transfer || []); });
}
function scheduleUnload() {
  clearTimeout(unloadTimer);
  unloadTimer = setTimeout(() => { worker?.terminate(); worker = null; }, IDLE_UNLOAD_MS);
}
export function unloadVoice() { clearTimeout(unloadTimer); worker?.terminate(); worker = null; }

/** Which model files this computer needs: "gpu" (WebGPU) or "cpu". */
export async function voiceVariant() {
  if (!variant) variant = (await ask({ type: "probe" })).variant;
  return variant;
}
export async function voiceLoad() { const r = await ask({ type: "load", variant: await voiceVariant() }); voiceLog.push({ load: Math.round(r.ms) }); }

// Talking or silence? Whisper invents words ("Thank you.") when it only hears silence, so silence is never sent.
function hasSpeech(a) {
  const frame = 320; let loud = 0;
  for (let i = 0; i + frame <= a.length; i += frame) {
    let s = 0; for (let j = i; j < i + frame; j++) s += a[j] * a[j];
    if (Math.sqrt(s / frame) > 0.012) loud++;
  }
  return loud * frame >= 0.25 * RATE;
}
// the quietest 0.3 s between `from` and `to` (where to cut long talking)
function quietest(a, from, to) {
  const frame = 0.3 * RATE; let best = to, bestE = Infinity;
  for (let i = from; i + frame <= to; i += 800) {
    let s = 0; for (let j = i; j < i + frame; j += 4) s += a[j] * a[j];
    if (s < bestE) { bestE = s; best = i + frame / 2; }
  }
  return Math.round(best);
}
const clean = (t) => t.replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, " ").replace(/\s+/g, " ").trim();
const join = (a, b) => (a && b ? a + " " + b : a || b);

/** One short clip (16 kHz mono) to text; "" when it's only silence. Used by the wake phrase and the talk button. */
export async function transcribeClip(a) {
  if (!a.length || !hasSpeech(a)) return "";
  const v = await voiceVariant();
  const secs = +(a.length / RATE).toFixed(1);
  const r = await ask({ type: "run", variant: v, audio: a }, [a.buffer]);
  voiceLog.push({ clip: secs, ms: Math.round(r.ms) });
  scheduleUnload();
  return clean(r.text);
}

export class Dictation {
  constructor({ onText, onError } = {}) { this.onText = onText || (() => {}); this.onError = onError || (() => {}); }

  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    this.ctx = new AudioContext({ sampleRate: RATE });
    await this.ctx.audioWorklet.addModule(new URL("/voice-worklet.js", location.href).href);
    this.src = this.ctx.createMediaStreamSource(this.stream);
    this.tap = new AudioWorkletNode(this.ctx, "voice-tap");
    this.chunks = []; this.len = 0; this.readLen = 0; this.committed = ""; this.interim = ""; this.busy = null; this.ended = false;
    this.tap.port.onmessage = ({ data }) => { this.chunks.push(data); this.len += data.length; };
    this.src.connect(this.tap);
    this.v = await voiceVariant();
    this.timer = setInterval(() => this.tick(), 800);
  }
  audio() {
    const a = new Float32Array(this.len); let o = 0;
    for (const c of this.chunks) { a.set(c, o); o += c.length; }
    return a;
  }
  async read(a) {
    if (!hasSpeech(a)) return "";
    const secs = a.length / RATE;
    const r = await ask({ type: "run", variant: this.v, audio: a }, [a.buffer]);
    voiceLog.push({ audio: +secs.toFixed(1), ms: Math.round(r.ms) });
    return clean(r.text);
  }
  tick() {
    if (this.busy || this.ended || this.len - this.readLen < 0.5 * RATE) return;
    this.busy = (async () => {
      let a = this.audio();
      if (a.length > MAX_WINDOW) {
        // keep the first part for good, keep listening with the rest
        const cut = quietest(a, MIN_CUT, a.length - RATE);
        const rest = a.slice(cut);
        const head = await this.read(a.slice(0, cut));
        this.committed = join(this.committed, head);
        this.chunks = [rest]; this.len = rest.length;
        a = rest.slice();
      }
      this.readLen = this.len;
      const t = await this.read(a);
      if (!this.ended) { this.interim = t; this.onText(join(this.committed, this.interim)); }
    })().catch((e) => this.onError(e)).finally(() => { this.busy = null; });
  }
  stopMic() {
    clearInterval(this.timer);
    this.ended = true;
    try { this.src?.disconnect(); this.tap?.port.close(); } catch {}
    for (const t of this.stream?.getTracks() || []) t.stop();
    this.ctx?.close().catch(() => {});
    this.stream = null;
  }
  /** Stops the mic and returns everything you said. */
  async stop() {
    this.stopMic();
    await this.busy;
    let text = this.committed;
    try {
      if (this.len) {
        // The final read hears everything, so it is usually best. But Whisper sometimes returns only a word or two
        // (trailing silence); then the live text you already saw is kept.
        const fin = await this.read(this.audio());
        text = join(this.committed, fin.length < this.interim.length * 0.6 ? this.interim : fin);
      }
    }
    catch (e) { this.onError(e); text = join(this.committed, this.interim); }
    scheduleUnload();
    return text;
  }
  cancel() { this.stopMic(); scheduleUnload(); }
}

/**
 * Transcribes a long clip (16 kHz mono), e.g. the sound of a screen recording: in pieces of up to ~25 s, cut at quiet
 * moments, silent pieces skipped (Whisper invents words in silence). Returns [{ t: start seconds, text }].
 */
export async function transcribeLong(audio, onProgress = () => {}) {
  const v = await voiceVariant();
  const out = [];
  let pos = 0;
  while (pos < audio.length - 0.5 * RATE) {
    let end = Math.min(audio.length, pos + 25 * RATE);
    if (end < audio.length) end = quietest(audio, pos + 15 * RATE, end);
    const piece = audio.slice(pos, end);
    if (hasSpeech(piece)) {
      const r = await ask({ type: "run", variant: v, audio: piece }, [piece.buffer]);
      const text = clean(r.text);
      if (text) out.push({ t: pos / RATE, text });
    }
    pos = end;
    onProgress(pos / audio.length);
  }
  scheduleUnload();
  return out;
}

/** Tests: read a whole clip (16 kHz mono samples) at once. */
export async function transcribe(audio) { const r = await ask({ type: "run", variant: await voiceVariant(), audio }, [audio.buffer]); return r.text; }
