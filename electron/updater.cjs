// Updates: a little after Soleth starts (and every 6 hours) it asks GitHub Releases (fvrac/soleth) for a newer
// version, downloads it in the background and installs it when you quit Soleth, or right away with "Restart now"
// (Settings → About, or the tray menu). "Update automatically" (Settings → About) turns the checks off.
// Only the installed app updates (not `npm start`). Tests point it at a local folder: GLANCE_UPDATE_URL, and
// GLANCE_UPDATE_NO_INSTALL=1 so quitting never runs the downloaded installer.
const { app, ipcMain } = require("electron");

const FIRST_MS = 60 * 1000, EVERY_MS = 6 * 60 * 60 * 1000;
let au = null, state = { status: "idle" }, deps = null, timer = null;
const testFeed = () => process.env.GLANCE_UPDATE_URL || "";
const can = () => app.isPackaged || !!testFeed();

function set(next) {
  state = next;
  deps.broadcast("update:state", state);
}
const short = (e) => {
  const m = String(e?.message || e || "");
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|net::ERR_/i.test(m)) return "No internet connection.";
  if (/\b40[34]\b/.test(m)) return "No public release to check yet.";
  return "Couldn't check for updates.";
};

function updater() {
  if (au) return au;
  ({ autoUpdater: au } = require("electron-updater"));
  au.autoDownload = true;
  au.autoInstallOnAppQuit = process.env.GLANCE_UPDATE_NO_INSTALL !== "1";
  au.allowPrerelease = false;
  au.logger = { info: (m) => deps.log("update:", m), warn: (m) => deps.log("update warning:", m), error: (m) => deps.log("update error:", m), debug() {} };
  if (testFeed()) au.setFeedURL({ provider: "generic", url: testFeed() });
  au.on("checking-for-update", () => set({ ...state, status: "checking" }));
  au.on("update-not-available", () => set({ status: "current", checkedAt: Date.now() }));
  au.on("update-available", (i) => set({ status: "downloading", version: i.version, percent: 0 }));
  au.on("download-progress", (p) => set({ status: "downloading", version: state.version, percent: Math.floor(p.percent || 0) }));
  au.on("update-downloaded", (i) => set({ status: "ready", version: i.version }));
  au.on("error", (e) => { if (state.status !== "ready") set({ status: "error", error: short(e), checkedAt: Date.now() }); });
  return au;
}

/** Looks for a newer version (nothing happens while one is downloading or waiting to be installed). */
async function check() {
  if (!can()) return state;
  if (state.status === "downloading" || state.status === "ready" || state.status === "checking") return state;
  try { await updater().checkForUpdates(); } catch (e) { if (state.status !== "ready") set({ status: "error", error: short(e), checkedAt: Date.now() }); }
  return state;
}
function schedule() {
  clearTimeout(timer); clearInterval(timer);
  if (!can() || deps.getSettings().autoUpdate === false) return;
  timer = setTimeout(() => { check(); timer = setInterval(check, EVERY_MS); timer.unref?.(); }, FIRST_MS);
  timer.unref?.();
}
/** Quit now and install the downloaded version; Soleth starts again by itself afterwards. */
function restartNow() {
  if (state.status !== "ready") return false;
  app.isQuitting = true;
  setImmediate(() => updater().quitAndInstall(true, true)); // quietly, then start Soleth again
  return true;
}

function init(d) {
  deps = d; // { getSettings, broadcast, log }
  ipcMain.handle("update:state", () => ({ ...state, current: app.getVersion(), can: can() }));
  ipcMain.handle("update:check", async () => ({ ...(await check()), current: app.getVersion(), can: can() }));
  ipcMain.handle("update:restart", () => restartNow());
  schedule();
}
/** For the tray menu: "Restart to update" while a downloaded version waits. */
const readyVersion = () => (state.status === "ready" ? state.version : null);

module.exports = { init, schedule, check, restartNow, readyVersion, get state() { return state; } };
