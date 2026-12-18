# Soleth

A little assistant that lives on your Windows screen. Talk to it, ask about what's on your screen, let it do things
in your apps (after you allow it), take screenshots and read PDFs.

<!-- demo video goes here -->

## What it does

- **Chat with an AI**: about anything, or about what's on your screen right now.
- **Uses your apps for you**: opens apps, clicks buttons, fills in forms and types, with your Allow first. In the chat,
  steps that delete, download, install, send or pay always ask, every time.
- **Voice**: say "Hey Jarvis" (or click the microphone on Soleth) and say what you want. You can change your mind
  while it's working.
- **Spaces**: talk to your Claude Code projects.
- **Reminders and timers**.
- **Screenshots**: with text recognition (OCR), so you can search your captures.
- **PDF reader**: tabs, highlights and comments, OCR for scanned pages, printing, making files smaller.

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/how-it-works-dark.svg">
  <img src="docs/how-it-works-light.svg" alt="How Soleth works: you talk to Soleth, it uses the AI you pick, and it asks you before anything happens on your PC" width="900">
</picture>

- **Your voice** is turned into text on your PC. Only the text goes to the AI you picked.
- **The AI** never touches your PC directly. Every action goes through Soleth, and Soleth asks you first. In the chat,
  some steps (deleting, downloading, installing, sending, paying) ask every single time, even if you said "Allow all".
- **Spaces** are for bigger jobs with Claude Code: there Claude decides most steps itself and only asks about some,
  and nothing is marked as "always ask". Use a Space for work you're happy to let Claude get on with.
- **Your data** (settings, chats, screenshots, models) stays in `%APPDATA%\Soleth` on your PC.

## Install

Download `Soleth Setup <version>.exe` from [Releases](../../releases) and run it. Windows 10 or 11, 64-bit.
No admin rights needed. After that Soleth updates itself (you can turn this off in Settings → About).

The installer isn't code-signed yet, so Windows may show "Windows protected your PC". Click **More info → Run anyway**.

## Pick an AI

Soleth needs an AI to answer. Choose in **Settings → AI** (or the first time you open the chat):

| | Cost | Online? | Can use your PC |
| --- | --- | --- | --- |
| **This PC** (built in) | Free | No, works offline | Opens apps and types |
| **Claude through Claude Code** | Your Claude plan (Pro or Max) | Yes | Everything, with your Allow |
| **Claude with an API key** | Pay per question (Anthropic credit) | Yes | Screen, chat and PDFs |

**This PC**: Soleth suggests a model that fits your computer and downloads it (a few GB, once). LM Studio and Ollama
work too (Settings → AI → Advanced).

### Connecting Claude Code (step by step)

Claude Code is Anthropic's app for Claude. Soleth uses it so Claude can answer with your own Claude plan.

1. **Have a paid Claude plan** (Pro or Max) at [claude.ai](https://claude.ai).
2. **Install Git for Windows** from [git-scm.com](https://git-scm.com/download/win) (the default options are fine).
   Claude Code works better with it.
3. **Install Claude Code.** Press Start, type `PowerShell`, open it, paste this line and press Enter:

   ```powershell
   irm https://claude.ai/install.ps1 | iex
   ```

   No admin rights needed. When it's done, close PowerShell.
4. **Sign in.** In Soleth: **Settings → AI → Claude, with your subscription → Sign in**. A Claude Code window opens
   and then your browser: sign in with your Claude account and allow access. Back in Soleth, click **Check again**:
   it should say **Signed in**.
5. **Pick Claude.** In Soleth's chat, open the model menu at the top and pick a Claude model. Haiku answers fastest,
   Opus is the smartest.

If Soleth still says **Not installed on this PC**, quit Soleth (right-click its tray icon → Quit Soleth) and open it
again, so it sees the new program. More help: [Claude Code setup](https://code.claude.com/docs/en/setup).

### Using an API key instead

Create a key at [console.anthropic.com](https://console.anthropic.com) (you need credit on the account), then paste it
in **Settings → AI → Claude, with an API key**. Soleth keeps it encrypted on your PC and only sends it to Anthropic.

## Voice

Turn on **Settings → Voice → Listen for the wake phrase**, then say **"Hey Jarvis, open Notepad"**.

"Hey Jarvis" doesn't catch every time, especially with a quiet microphone, music or a noisy room. If it doesn't
react, **click the microphone button on Soleth** and just talk: no phrase needed. It also helps to:

- say the phrase clearly, as one phrase, with a short pause after it;
- turn the microphone up in Windows (Settings → System → Sound → your microphone → Input volume);
- try **How easily it wakes → More often** in Settings → Voice, or pick your own phrase there.

To **type by voice** in the chat or in a Space, click the mic next to Send and talk: your words appear grey, click
the mic again to stop (then send or change the text), or say the send word ("abracadabra", changeable in Settings →
Voice) to send straight away.

While Soleth is working you can just keep talking: a new request updates the task it's doing, and "stop" stops it.

## Privacy

- Your settings, chats, captures and models stay on your PC, in `%APPDATA%\Soleth`.
- **Microphone**: only on if you turn on the wake phrase or click the mic. Listening for the phrase and turning
  speech into text both happen on your PC; no recording is kept or sent. Windows shows its mic icon while it listens.
- Nothing goes online unless you choose an online AI (Claude). Then your messages, and the screenshots you allow,
  go to Anthropic under your own account.
- Soleth looks for a new version of itself on GitHub now and then (Settings → About → Update automatically).
- Every screen action is written to `%APPDATA%\Soleth\screen-log.txt`, so you can see exactly what was done.

## Claude

Soleth works with Claude through your own Claude Code installation (signed in with your own account) or your own
Anthropic API key. Soleth is not made by or affiliated with Anthropic.

## Building from source

See [DEVELOPING.md](DEVELOPING.md).

## Built with

Soleth stands on these open-source projects. Thank you to everyone who works on them.

- [Electron](https://www.electronjs.org): the app itself
- [llama.cpp](https://github.com/ggml-org/llama.cpp): runs the AI on your PC
- [Gemma 4](https://huggingface.co/google) (Google) and [Qwen3.5](https://huggingface.co/Qwen) (Alibaba Qwen team): the downloadable AI models
- [Whisper](https://github.com/openai/whisper) (OpenAI), via [Transformers.js](https://github.com/huggingface/transformers.js): speech to text
- [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) and [Silero VAD](https://github.com/snakers4/silero-vad): the wake phrase
- [PDF.js](https://github.com/mozilla/pdf.js) and [pdf-lib](https://github.com/Hopding/pdf-lib): the PDF reader
- [Tesseract.js](https://github.com/naptha/tesseract.js): reading text in pictures (OCR)
- [Mediabunny](https://github.com/Vanilagy/mediabunny): watching screen recordings
- [marked](https://github.com/markedjs/marked), [DOMPurify](https://github.com/cure53/DOMPurify) and [KaTeX](https://katex.org): showing answers
- [Anthropic SDK](https://github.com/anthropics/anthropic-sdk-typescript) (Claude with an API key) and [electron-updater](https://www.electron.build/auto-update) (updates)

## License

[MIT](LICENSE). The open-source parts Soleth uses are listed in Settings → About → Licenses (and in
`THIRD_PARTY_NOTICES.txt` next to the installed app).
