// Builds electron/bin/glance-helper.exe from electron/helper/glance-helper.cs with the C# compiler that ships with
// Windows (.NET Framework 4). If that compiler isn't there, Soleth falls back to its PowerShell watcher at run time.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const root = path.join(__dirname, "..");
const src = path.join(root, "electron", "helper", "glance-helper.cs");
const out = path.join(root, "electron", "bin", "glance-helper.exe");
const csc = path.join(process.env.WINDIR || "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");

if (process.platform !== "win32" || !fs.existsSync(csc)) {
  console.log("C# compiler not found; skipping the helper (Soleth will use PowerShell instead)");
  process.exit(0);
}
fs.mkdirSync(path.dirname(out), { recursive: true });
// UI Automation (the screen as a list of buttons and fields) comes with Windows' .NET Framework, in its WPF folder
const wpf = path.join(path.dirname(csc), "WPF");
const refs = ["UIAutomationClient.dll", "UIAutomationTypes.dll", "WindowsBase.dll"].map((d) => "/r:" + path.join(wpf, d));
execFileSync(csc, ["/nologo", "/optimize+", "/target:exe", "/platform:anycpu", "/r:System.Drawing.dll", "/r:System.Web.Extensions.dll", ...refs, "/out:" + out, src], { stdio: "inherit" });
console.log("Built electron/bin/glance-helper.exe (" + Math.round(fs.statSync(out).size / 1024) + " KB)");
