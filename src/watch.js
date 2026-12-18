// Soleth "watches" a screen recording so it can answer questions about it:
//  - a handful of frames, chosen where the picture actually changes (not just every N seconds),
//  - the text on each of those frames (read on this computer),
//  - what was said or played in it, if the recording has sound and the speech model is downloaded (Whisper, on this computer).
// Everything happens here, on this computer; only the result goes to the AI you picked, like a screenshot would.
import { Input, ALL_FORMATS, UrlSource, CanvasSink, AudioBufferSink } from "mediabunny";
import { transcribeLong, voiceVariant } from "./voice.js";

const fmt = (t) => { const m = Math.floor(t / 60), s = Math.floor(t % 60); return `${m}:${String(s).padStart(2, "0")}`; };
export const fmtTime = fmt;

// A small colour thumbnail of the frame, to tell how different two moments look. "Different" = how much of the
// picture changed clearly (a new dialog, page or slide), not the average brightness (blue → green slides can be equally bright).
const SIG_W = 96, SIG_H = 54;
function signature(canvas) {
  return canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height).data;
}
function difference(a, b) {
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > 32) changed++;
  }
  return changed / (a.length / 4); // share of the picture that changed
}

async function toJpeg(canvas) {
  const blob = canvas.convertToBlob ? await canvas.convertToBlob({ type: "image/jpeg", quality: 0.86 }) : await new Promise((r) => canvas.toBlob(r, "image/jpeg", 0.86));
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const url = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(blob); });
  return { url, bytes };
}

// The sound of the part you kept, as 16 kHz mono for Whisper: decoded piece by piece (never the whole file at once),
// mixed down to one channel and resampled. At most MAX_LISTEN seconds (a long talk would take minutes to transcribe).
const MAX_LISTEN = 20 * 60;
async function soundOf(audioTrack, start, end) {
  const to = Math.min(end, start + MAX_LISTEN);
  const out = new Float32Array(Math.ceil((to - start) * 16000) + 16000);
  let filled = 0;
  const sink = new AudioBufferSink(audioTrack);
  for await (const { buffer, timestamp } of sink.buffers(start, to)) {
    const ch = buffer.numberOfChannels, n = buffer.length, rate = buffer.sampleRate;
    const data = Array.from({ length: ch }, (_, c) => buffer.getChannelData(c));
    const at = Math.max(0, Math.round((timestamp - start) * 16000));
    const len = Math.floor((n * 16000) / rate);
    for (let i = 0; i < len && at + i < out.length; i++) {
      const p = (i * rate) / 16000, j = Math.floor(p), f = p - j;
      let v = 0;
      for (let c = 0; c < ch; c++) v += data[c][j] * (1 - f) + (data[c][Math.min(n - 1, j + 1)] || 0) * f;
      out[at + i] = v / ch;
    }
    filled = Math.max(filled, at + len);
  }
  return { audio: out.subarray(0, Math.min(filled, out.length)), cut: end - start > MAX_LISTEN };
}

/**
 * cap: the capture from the library. opts: { frames (how many at most), maxSide (frame size), ocrLangs, onProgress(text) }
 * Returns { duration, start, end, frames: [{ t, image, text }], transcript: [{ t, text }] | null, sound: "none"|"silent"|"heard"|"no-model" }
 */
export async function watchRecording(cap, { frames = 6, maxSide = 1024, ocrLangs = ["eng"], onProgress = () => {} } = {}) {
  const file = cap.file || "video.webm";
  const url = await window.api.lib.fileUrl(cap.id, file); // read from the file in pieces, not loaded whole
  const input = new Input({ formats: ALL_FORMATS, source: new UrlSource(url) });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error("This recording has no picture.");
    if (!(await track.canDecode())) throw new Error("This recording's video format can't be read here.");
    const duration = await input.computeDuration();
    const start = Math.max(0, Math.min(cap.trimStart || 0, duration)), end = Math.min(duration, cap.trimEnd || duration);
    const span = Math.max(0.1, end - start);

    // 1) Look through the recording quickly (tiny frames) and pick the moments where something changes.
    onProgress("Watching…");
    const candidates = Math.min(60, Math.max(frames * 3, Math.ceil(span * 1.5)));
    const times = Array.from({ length: candidates }, (_, i) => start + (span * (i + 0.5)) / candidates);
    const looks = [];
    const tiny = new CanvasSink(track, { width: SIG_W, height: SIG_H, fit: "fill", poolSize: 1 });
    let i = 0;
    for await (const wc of tiny.canvasesAtTimestamps(times)) {
      const t = times[i++];
      if (wc) looks.push({ t, sig: signature(wc.canvas) });
    }
    if (!looks.length) throw new Error("No frames could be read from this recording.");
    // greedy: the first moment, then each moment that looks clearly different from the last one kept
    let keep = [looks[0]];
    for (const l of looks.slice(1)) if (difference(l.sig, keep.at(-1).sig) > 0.02) keep.push(l); // over 2% of the screen changed
    if (keep.length > frames) { // more changes than frames: spread the picks evenly over them (always ending on the last)
      const step = (keep.length - 1) / (frames - 1);
      keep = Array.from({ length: frames }, (_, k) => keep[Math.round(k * step)]);
    } else if (keep.length < Math.min(frames, 3) && span > 6) { // almost nothing changes: still show beginning, middle, end
      for (const e of [looks[Math.floor(looks.length / 2)], looks.at(-1)]) if (!keep.includes(e) && keep.length < frames) keep.push(e);
      keep.sort((a, b) => a.t - b.t);
    }

    // 2) The chosen frames at a readable size, and the text on them.
    const k = Math.min(1, maxSide / Math.max(track.displayWidth, track.displayHeight));
    const big = new CanvasSink(track, { width: Math.round(track.displayWidth * k), height: Math.round(track.displayHeight * k), fit: "fill", poolSize: 1 });
    const out = [];
    let n = 0;
    for await (const wc of big.canvasesAtTimestamps(keep.map((x) => x.t))) {
      const t = keep[n++].t;
      onProgress(`Watching… ${n}/${keep.length}`);
      if (!wc) continue;
      const f = await toJpeg(wc.canvas);
      const ocr = await window.api.ocrImage(f.bytes, ocrLangs).catch(() => null);
      out.push({ t: t - start, image: f.url, text: (ocr?.text || "").trim() });
    }

    // 3) What can be heard in it (only with the speech model, and only the part you kept).
    let transcript = null, sound = "none", listenedTo = 0;
    const audioTrack = await input.getPrimaryAudioTrack();
    if (audioTrack && !(await audioTrack.canDecode())) sound = "unreadable";
    else if (audioTrack) {
      const st = await window.api.voice.status().catch(() => null);
      const variant = await voiceVariant().catch(() => null);
      if (!st || !variant || !st[variant]) sound = "no-model";
      else {
        onProgress("Listening…");
        const { audio, cut } = await soundOf(audioTrack, start, end);
        listenedTo = cut ? MAX_LISTEN : 0;
        // (times count from the start of the part you kept, like the frames)
        transcript = audio.length ? await transcribeLong(new Float32Array(audio), (p) => onProgress(`Listening… ${Math.round(p * 100)}%`)) : [];
        sound = transcript.length ? "heard" : "silent";
      }
    }
    return { duration: span, start, end, frames: out, transcript, sound, listenedTo };
  } finally {
    input.dispose?.();
  }
}

/** The recording described in words for the AI (the frames themselves go along as pictures, in this order). */
export function describeRecording(w, { withImages }) {
  const lines = [`Here is a screen recording I made (${fmt(w.duration)} long).`];
  lines.push(withImages
    ? `You get ${w.frames.length} frames from it as pictures, in order, taken where the screen changes:`
    : `Here are ${w.frames.length} moments from it, in order, taken where the screen changes:`);
  w.frames.forEach((f, i) => {
    lines.push(`\nFrame ${i + 1} at ${fmt(f.t)}` + (withImages ? ` (picture ${i + 1})` : "") + (f.text ? `. Text on screen (read automatically, may contain small mistakes):\n"""\n${f.text.slice(0, withImages ? 1200 : 2000)}\n"""` : ". (No readable text on screen.)"));
  });
  if (w.sound === "heard") lines.push(`\nWhat can be heard in it (speech turned into text, English only, may contain mistakes):\n` + w.transcript.map((s) => `[${fmt(s.t)}] ${s.text}`).join("\n") +
    (w.listenedTo ? `\n(Only the first ${fmt(w.listenedTo)} of the sound was turned into text.)` : ""));
  else if (w.sound === "unreadable") lines.push("\n(The recording has sound in a format that can't be read here.)");
  else if (w.sound === "silent") lines.push("\nThe recording has sound, but no speech in it.");
  else if (w.sound === "no-model") lines.push("\n(The recording has sound, but it wasn't turned into text: the speech model isn't downloaded.)");
  else lines.push("\nThe recording has no sound.");
  return lines.join("\n");
}
