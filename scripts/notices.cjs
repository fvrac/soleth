// Collects the licenses of the open-source parts Soleth ships into build/THIRD_PARTY_NOTICES.txt
// (shown in Settings → About). Run as part of "npm run build". Electron's own and Chromium's licenses are added
// to the installed app by electron-builder (LICENSE.electron.txt, LICENSES.chromium.html).
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const PACKAGES = [
  ["pdfjs-dist", "PDF reader engine"],
  ["pdf-lib", "PDF editing and saving"],
  ["@cantoo/pdf-lib", "PDF passwords"],
  ["@pdf-lib/fontkit", "Fonts in edited PDFs"],
  ["pako", "Compression"],
  ["tesseract.js", "Text recognition (OCR)"],
  ["tesseract.js-core", "Text recognition engine"],
  ["@tesseract.js-data/eng", "OCR language data (English, German, Russian, Turkish: same license)"],
  ["@huggingface/transformers", "Speech recognition runtime"],
  ["onnxruntime-web", "Speech recognition runtime"],
  ["mediabunny", "Video reading and conversion"],
  ["marked", "Formatting answers"],
  ["dompurify", "Keeping answers safe to show"],
  ["katex", "Maths in answers"],
  ["@fontsource/pixelify-sans", "Pixelify Sans font (Soleth)"],
];
const DOWNLOADED = `Downloaded only when you ask for them (not part of the installer):
- Speech model "whisper-small.en" (OpenAI Whisper, MIT License), converted by onnx-community: https://huggingface.co/onnx-community/whisper-small.en
- Wake phrase model "sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01" (k2-fsa / Next-gen Kaldi, Apache License 2.0;
  trained on the GigaSpeech dataset): https://github.com/k2-fsa/sherpa-onnx/releases/tag/kws-models
- Speech detection model "silero_vad" (Silero Team, MIT License): https://github.com/snakers4/silero-vad
- The AI models for "On this PC" (Settings → AI), each Apache License 2.0, as converted by LM Studio's community (lmstudio-community on Hugging Face):
  Gemma 4 E4B, Gemma 4 12B and Gemma 4 26B A4B (Google): https://huggingface.co/google
  Qwen3.5 9B (Alibaba Qwen team): https://huggingface.co/Qwen
`;

const out = [
  "Soleth: third-party notices",
  "=".repeat(60),
  "Soleth includes the open-source software listed below. Each part keeps its own license, reproduced here.",
  "",
  DOWNLOADED,
];
// Programs shipped as they are (not from npm): the AI engine
const VENDORED = [
  ["llama.cpp b13171 (llama-server and its libraries, Vulkan build)", "https://github.com/ggml-org/llama.cpp", "vendor/llama/LICENSE-llama.cpp.txt"],
  ["LLVM OpenMP runtime (libomp.dll, used by llama.cpp)", "https://openmp.llvm.org", "vendor/llama/LICENSE-LLVM-OpenMP"],
];
for (const [name, home, file] of VENDORED) {
  const p = path.join(root, file);
  if (!fs.existsSync(p)) { console.warn("notices: missing", file); continue; }
  out.push("-".repeat(60), name, `Home: ${home}`, "", fs.readFileSync(p, "utf8").trim(), "");
}
const licenseFile = (dir) => fs.readdirSync(dir).find((f) => /^(licen[cs]e|copying|notice)(\.(md|txt))?$/i.test(f));
// A package that names its license but ships no license file: the standard text, with its authors
const MIT = (who) => `Copyright (c) ${who}

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;
const APACHE = (who) => `Copyright ${who}

Licensed under the Apache License, Version 2.0 (the "License"); you may not use this file except in compliance with
the License. You may obtain a copy of the License at http://www.apache.org/licenses/LICENSE-2.0 (the full text is
also reproduced in this file, with @huggingface/transformers). Unless required by applicable law or agreed to in
writing, software distributed under the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS
OF ANY KIND, either express or implied. See the License for the specific language governing permissions and
limitations under the License.`;
function licenseText(dir, pkg, lic) {
  const file = licenseFile(dir);
  if (file) return fs.readFileSync(path.join(dir, file), "utf8").trim();
  const who = (typeof pkg.author === "string" ? pkg.author : pkg.author?.name) || `the ${pkg.name} authors`;
  if (/^MIT$/i.test(lic)) return MIT(who.replace(/\s*[<(].*$/, ""));
  if (/^Apache-2\.0$/i.test(lic)) return APACHE(who.replace(/\s*[<(].*$/, ""));
  return `(${lic}; no license file is included in the package.)`;
}
for (const [name, what] of PACKAGES) {
  const dir = path.join(root, "node_modules", ...name.split("/"));
  if (!fs.existsSync(dir)) { console.warn("notices: missing", name); continue; }
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  const lic = typeof pkg.license === "string" ? pkg.license : pkg.license?.type || "see below";
  const file = licenseFile(dir);
  out.push("-".repeat(60), `${name} ${pkg.version} (${what})`, `License: ${lic}`, pkg.homepage ? `Home: ${pkg.homepage}` : "", "");
  out.push(licenseText(dir, pkg, lic), "");
}
// Everything that ships inside the app as it is (package.json "dependencies" and what they use), found by walking
// node_modules, so a new library can't be left out of this list by accident.
const ROLE = { "sherpa-onnx-node": "Wake phrase listening", "sherpa-onnx-win-x64": "Wake phrase listening (Windows engine)",
  "@anthropic-ai/sdk": "Claude with an API key", "electron-updater": "Automatic updates" };
const listed = new Set(PACKAGES.map(([n]) => n)), seen = new Map(); // dir -> { name, via }
function findDir(name, from) {
  for (let d = from; ; d = path.dirname(d)) {
    const p = path.join(d, "node_modules", ...name.split("/"));
    if (fs.existsSync(path.join(p, "package.json"))) return p;
    if (d === root || path.dirname(d) === d) return null;
  }
}
(function walk(deps, from, via) {
  for (const name of Object.keys(deps || {})) {
    const dir = findDir(name, from);
    if (!dir || seen.has(dir)) continue;
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    seen.set(dir, { name, via, pkg });
    walk({ ...pkg.dependencies, ...pkg.optionalDependencies }, dir, via || name);
  }
})(require(path.join(root, "package.json")).dependencies, root, "");
for (const [dir, { name, via, pkg }] of [...seen].sort((a, b) => a[1].name.localeCompare(b[1].name))) {
  if (listed.has(name)) continue;
  const lic = typeof pkg.license === "string" ? pkg.license : pkg.license?.type || "see below";
  const file = licenseFile(dir);
  out.push("-".repeat(60), `${name} ${pkg.version} (${ROLE[name] || (via ? "used by " + via : "used by Soleth")})`, `License: ${lic}`, pkg.homepage ? `Home: ${pkg.homepage}` : "", "");
  out.push(licenseText(dir, pkg, lic), "");
}
fs.writeFileSync(path.join(root, "build", "THIRD_PARTY_NOTICES.txt"), out.filter((l, i, a) => !(l === "" && a[i - 1] === "")).join("\n"));
console.log("Wrote build/THIRD_PARTY_NOTICES.txt");
