// `npm run release`: builds the installer and puts it on GitHub as release v<version> (fvrac/soleth), with the
// latest.yml file installed copies of Soleth read to find it. Raise "version" in package.json first.
// Needs the GitHub CLI signed in (`gh auth login`); its token is used for the upload and never stored.
const { execSync } = require("node:child_process");
const path = require("node:path");
const root = path.join(__dirname, "..");
const run = (cmd, env) => execSync(cmd, { cwd: root, stdio: "inherit", env: { ...process.env, ...env } });
const out = (cmd) => execSync(cmd, { cwd: root, encoding: "utf8" }).trim();

const { version } = require("../package.json");
// the code on GitHub has to match what's released
if (out("git status --porcelain")) { console.error("Commit your changes first (git status isn't clean)."); process.exit(1); }
let tags = "";
try { tags = out(`gh release view v${version} --json tagName`); } catch {}
if (tags) { console.error(`v${version} is already released. Raise "version" in package.json first.`); process.exit(1); }
let token;
try { token = out("gh auth token"); } catch { console.error("Sign in to GitHub first: gh auth login"); process.exit(1); }

run("git push");
run("npm run build");
run("npx electron-builder --win --publish always", { GH_TOKEN: token });
console.log(`\nReleased v${version}. Installed copies of Soleth pick it up within about 6 hours (or with Check now in Settings → About).`);
