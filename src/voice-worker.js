// Speech to text with Whisper small.en (English), entirely on this computer.
// WebGPU when the graphics card supports it, otherwise the CPU (WebAssembly).
// The model files are served by Soleth from its own folder; nothing is fetched from the internet here.
import { env, pipeline } from "@huggingface/transformers";
import ortWasm from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url";
import ortMjs from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url";

env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = "/voice-models/";
env.useBrowserCache = false; // the files are already on disk, don't copy them into the browser cache
env.useWasmCache = false;
env.backends.onnx.wasm.wasmPaths = { mjs: ortMjs, wasm: ortWasm }; // bundled with Soleth, never the CDN

const DTYPES = {
  gpu: { encoder_model: "fp16", decoder_model_merged: "q4" },
  cpu: { encoder_model: "q8", decoder_model_merged: "q8" },
};
let asr = null, loading = null, variant = null;

async function probe() {
  try {
    const a = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
    return a && a.features.has("shader-f16") ? "gpu" : "cpu";
  } catch { return "cpu"; }
}
function load(v) {
  if (loading && variant === v) return loading;
  variant = v;
  loading = (async () => {
    asr = await pipeline("automatic-speech-recognition", "whisper-small.en", { device: v === "gpu" ? "webgpu" : "wasm", dtype: DTYPES[v] });
    await asr(new Float32Array(16000)); // first run compiles the GPU shaders
    return true;
  })();
  loading.catch(() => { loading = null; asr = null; });
  return loading;
}

self.onmessage = async ({ data: m }) => {
  try {
    if (m.type === "probe") return self.postMessage({ id: m.id, variant: await probe() });
    if (m.type === "load") { const t = performance.now(); await load(m.variant); return self.postMessage({ id: m.id, ok: true, ms: performance.now() - t }); }
    if (m.type === "run") {
      await load(m.variant);
      const t = performance.now();
      const out = await asr(m.audio); // English-only model
      return self.postMessage({ id: m.id, text: out.text || "", ms: performance.now() - t });
    }
  } catch (e) {
    self.postMessage({ id: m.id, error: String(e?.message || e) });
  }
};
