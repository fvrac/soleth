// Windows' built-in OCR (Windows.Media.Ocr, the engine behind PowerToys Text Extractor).
// Made for screen text, fully local. Called through PowerShell's WinRT bridge, no extra binaries.
const { ipcMain, app } = require("electron");
const { execFile } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs/promises");

// Tesseract codes (used in settings) → Windows language tags
const TAGS = { eng: ["en-US", "en-GB", "en"], deu: ["de-DE", "de"], rus: ["ru-RU", "ru"], tur: ["tr-TR", "tr"] };

const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation${"`"}1' })[0]
function Await($op, $type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(-1) | Out-Null; $t.Result }
[void][Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
[void][Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
[void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
[void][Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]
if ($Mode -eq 'langs') { ([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | ForEach-Object { $_.LanguageTag }) -join ','; return }
$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($ImagePath)) ([Windows.Storage.StorageFile])
$stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$out = @()
foreach ($tag in $Langs) {
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new($tag))
  if (-not $engine) { continue }
  $res = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
  $lines = @()
  foreach ($l in $res.Lines) {
    $words = @($l.Words | ForEach-Object { @{ t = $_.Text; x = $_.BoundingRect.X; y = $_.BoundingRect.Y; w = $_.BoundingRect.Width; h = $_.BoundingRect.Height } })
    $lines += ,@{ text = $l.Text; words = $words }
  }
  $out += ,@{ lang = $tag; lines = $lines }
}
$stream.Dispose()
# Written as UTF-8 to a file: the console code page would mangle symbols like arrows.
[IO.File]::WriteAllText($OutPath, (ConvertTo-Json -InputObject $out -Depth 6 -Compress), [Text.UTF8Encoding]::new($false))
`;

function run(vars, timeout = 30000) {
  const head = Object.entries(vars).map(([k, v]) =>
    Array.isArray(v) ? `$${k} = @(${v.map((x) => `'${String(x).replace(/'/g, "''")}'`).join(",")})` : `$${k} = '${String(v).replace(/'/g, "''")}'`).join("\n");
  const encoded = Buffer.from(head + "\n" + SCRIPT, "utf16le").toString("base64");
  return new Promise((resolve, reject) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
      { windowsHide: true, timeout, maxBuffer: 64 * 1024 * 1024 },
      (err, stdout, stderr) => (err ? reject(new Error((stderr || err.message).trim().split("\n")[0])) : resolve(stdout.trim())));
  });
}

let langCache = null;
async function available() {
  if (process.platform !== "win32") return [];
  langCache ||= run({ Mode: "langs" }, 15000).then((s) => s.split(",").filter(Boolean)).catch(() => []);
  return langCache;
}

/** Picks the Windows languages matching the user's OCR languages. */
async function tagsFor(langs) {
  const have = await available();
  const tags = [];
  for (const l of langs) {
    const want = TAGS[l] || [];
    const hit = have.find((h) => want.some((w) => h.toLowerCase() === w.toLowerCase() || h.toLowerCase().startsWith(w.toLowerCase() + "-")));
    if (hit && !tags.includes(hit)) tags.push(hit);
  }
  return { tags, missing: langs.filter((l) => !(TAGS[l] || []).some((w) => have.some((h) => h.toLowerCase().startsWith(w.toLowerCase())))) };
}

async function recognize(png, langs) {
  const { tags, missing } = await tagsFor(langs);
  if (!tags.length) return { ok: false, reason: "no-language", missing };
  const stamp = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const file = path.join(app.getPath("temp"), `glance-ocr-${stamp}.png`);
  const outFile = path.join(app.getPath("temp"), `glance-ocr-${stamp}.json`);
  await fs.writeFile(file, Buffer.from(png));
  try {
    await run({ Mode: "ocr", ImagePath: file, OutPath: outFile, Langs: tags });
    const raw = (await fs.readFile(outFile, "utf8")).replace(/^\uFEFF/, "");
    const results = [].concat(JSON.parse(raw || "[]"));
    // With several languages, keep the reading that recognized the most letters.
    const score = (r) => (r.lines || []).reduce((n, l) => n + (l.text.match(/[\p{L}\p{N}]/gu) || []).length, 0);
    const best = results.sort((a, b) => score(b) - score(a))[0];
    return { ok: true, lang: best?.lang, lines: best?.lines || [], missing };
  } finally {
    fs.rm(file, { force: true }).catch(() => {});
    fs.rm(outFile, { force: true }).catch(() => {});
  }
}

function register() {
  ipcMain.handle("ocr:windows", async (_e, png, langs) => {
    try { return await recognize(png, langs); } catch (e) { return { ok: false, reason: "error", error: e.message }; }
  });
  ipcMain.handle("ocr:windowsLangs", () => available());
}

module.exports = { register, recognize, available };
