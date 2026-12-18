# Developing Soleth

Soleth is an Electron app for Windows 10/11 (64-bit): an assistant on your screen, screenshots and a PDF reader.
Soleth was called Glance before; many file names and the `GLANCE_` test switches below still use the old name.

## Build and run

```
npm install
npm start          # builds, then opens Soleth
npm run dist       # builds the installer into release\
```

`npm run build` does four things: copies the PDF and OCR engines out of `node_modules` into `public/`
(scripts/copy-assets.cjs), compiles the small Windows helper `electron/bin/glance-helper.exe` from
`electron/helper/glance-helper.cs` with the C# compiler that comes with Windows (scripts/build-helper.cjs),
collects the open-source licenses into `build/THIRD_PARTY_NOTICES.txt` (scripts/notices.cjs) and runs Vite.
All of these are made at build time and are not in the repository.

### The built-in AI (llama.cpp)

The Windows programs of [llama.cpp](https://github.com/ggml-org/llama.cpp) are not in the repository (about 90 MB).
Download release **b13171**, the Windows x64 **Vulkan** build (`llama-b13171-bin-win-vulkan-x64.zip`), and unpack
`llama-server.exe` and its `.dll` files into `vendor/llama/`. The two license files there are in the repository.
The AI models themselves are downloaded by Soleth when the user picks one (Settings → AI).

## Version and release

1. Change `"version"` in `package.json` and commit.
2. `npm run dist` builds `release\Soleth Setup <version>.exe` to try out locally (nothing is uploaded).
3. `npm run release` pushes, builds and publishes it on GitHub as release `v<version>` (scripts/release.cjs; needs
   `gh auth login`). It refuses if there are uncommitted changes or the version is already released.
4. Without a code-signing signature Windows shows "Windows protected your PC" (SmartScreen). electron-builder signs
   once `win.azureSignOptions` (Azure Trusted Signing) or `CSC_LINK` (a certificate) is set.

### Automatic updates

Installed copies of Soleth (electron/updater.cjs, with electron-updater) look at the repository's GitHub Releases a
minute after starting and every 6 hours. A newer version downloads in the background and installs when Soleth quits,
or at once with Restart now (Settings → About, the tray menu, Soleth's right-click menu). Settings → About → Update
automatically turns the checks off. This only works while the repository is **public**: GitHub doesn't show a private
repository's releases to the app (it then says "No public release to check yet").

## Safety rules (where they live)

- `electron/glance-bridge.cjs`: Claude Code reaches Soleth's tools through a small MCP server
  (`electron/glance-mcp.cjs`) over a named pipe with a random name; every request must carry a random secret that
  only lives for one run of Soleth. Screen use and "about you" always need the user's Allow first.
- `electron/hands.cjs`: the screen. Never inside Soleth itself, password managers or banking pages; mail's send
  shortcuts are refused. In the chat, buttons that send, delete, pay, post, install and the like, risky keys
  (Delete, Alt+F4…), and Enter in a terminal or the Run box always ask, every time, with the mouse on the button
  (in a Space they just go ahead, see below). Opening program
  files, scripts and download links is refused. Every step is logged to `%APPDATA%\Soleth\screen-log.txt`.
- `electron/claude.cjs` (`riskOf`): Claude Code's commands in the chat. Red steps (delete, download, run a program,
  install, registry, system settings…) always ask, even after "Allow all in this chat".
- Spaces (`projects.cjs`) run Claude Code in its auto mode and have no red steps, by the user's choice: Claude Code
  decides most steps itself; what it asks about shows as a normal card (`spaceRisk`), which "Always in this space"
  can cover, and Soleth's own risky screen steps go ahead there without a card.
- Only Soleth's chat window may start the AI, answer Allow cards, run a Space or act on the screen (`fromChat` in
  `claude.cjs`, `claudeapi.cjs`, `projects.cjs`; `screen:basic` in `main.cjs`).
- `electron/folio.cjs`: the PDF reader only writes to files and folders picked in its Save / Open / folder dialogs,
  or back to a PDF that's open in it.
- `electron/main.cjs`: every window is sandboxed with context isolation; pages can't navigate to websites (links
  open in the browser); only Soleth's own pages get the microphone and other permissions; the pages' Content
  Security Policy allows no inline scripts. AI answers are shown through DOMPurify (`src/markdown.js`).
- Electron fuses (`build.electronFuses`): NODE_OPTIONS is ignored, the app only loads from its checked app.asar.
  RunAsNode stays on: Claude Code starts Soleth's MCP server that way.
- Updates come from this repository's GitHub Releases, so the GitHub account must have two-factor sign-in on.

## Test switches

Environment variables that only tests use. They change nothing unless set. Anyone who can set environment variables
for your account can already run programs as you, so they open no new door; they are listed here so nothing is
hidden.

| Variable | What it does |
| --- | --- |
| `GLANCE_HANDS_DRY=1` | Screen actions are planned and logged but nothing is clicked, typed or opened. |
| `GLANCE_UI_OFFSCREEN=1` | The helper also lists windows placed off the screen (test windows sit there). |
| `GLANCE_UI_NOINPUT=1` | The helper never moves the real mouse or keyboard. |
| `GLANCE_FAKE_CLAUDE=<script>` | A stand-in script instead of the real Claude Code. |
| `GLANCE_CLAUDE_PROJECTS_DIR=<dir>` | Where Spaces looks for Claude Code projects (instead of `~/.claude/projects`). |
| `GLANCE_CLAUDE_API_BASE=<url>` | A local stand-in for Anthropic's API. |
| `GLANCE_FAKE_LLAMA=<script>` | A stand-in script instead of `llama-server.exe`. |
| `GLANCE_TEST_CATALOG=<json>` | A list of tiny stand-in models instead of the real ones. |
| `GLANCE_MODEL_BASE=<url>` | Where models are downloaded from (instead of Hugging Face). |
| `GLANCE_MODELS_DIR=<dir>` | Where models are kept. |
| `GLANCE_FAKE_HW=<json>` | Pretend RAM / graphics card, for the "fits your PC" check. |
| `GLANCE_IDLE_TICK_MS=<ms>` | How often the built-in AI checks whether it can be closed. |
| `GLANCE_NO_LMSTUDIO=1` | Don't look for LM Studio or Ollama. |
| `GLANCE_FAKE_OFFLINE=1` / `0` | Pretend to be offline / online without asking the internet. |
| `GLANCE_QUIET_MS=<ms>` | How long without internet counts as offline. |
| `GLANCE_VOICE_DIR=<dir>` | Where the voice-typing model is kept. |
| `GLANCE_LISTEN_DIR=<dir>` | Where the "Hey Jarvis" model is kept. |
| `GLANCE_LISTEN_LOG=<file>` | Writes what the wake-word listener hears (levels, near misses) to a file. |
| `GLANCE_MAX_BOOST=<n>` | Most the listener may turn up a quiet microphone (default 10; `1` = off). |
| `GLANCE_KWS2=<a,b>` | The second-chance wake-word check's settings (score, threshold). |
| `GLANCE_NO_ALT=1` | Only the exact wake phrase (no "Jervis" / "Jarvi"). |
| `GLANCE_UPDATE_URL=<url>` | Look for updates in this folder on a local web server instead of GitHub (also in `npm start`). |
| `GLANCE_UPDATE_NO_INSTALL=1` | A downloaded update is never installed when Soleth quits. |

`GLANCE_PIPE`, `GLANCE_TOKEN`, `GLANCE_ASKER` and `GLANCE_TOOLS` are not switches: Soleth hands them to its own MCP
server when it starts Claude Code.

Test hooks inside the app: `global.__glance` in the main process and `window.glanceShii` in Soleth's window. Only a
test runner attached to Soleth (Playwright) can reach them; pages can't, and they skip none of the Allow cards.
