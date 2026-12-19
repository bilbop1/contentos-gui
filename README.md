# ContentOS GUI

A calm, **local-only** review desk, timeline/voice editor, and upload-ready gate for videos and social posts.

- **Nothing leaves your computer by default.** All connectors (YouTube, Facebook/Meta, TikTok), background reminders, and note-reading models ship **off and disconnected**.
- **Built for real review, not auto-publishing.** Watch cuts, drop timed edit notes or voice takes in `/edit`, check titles/thumbnails/captions against an upload-ready checklist, and decide with a 5-second undo window.
- **Mouse, trackpad, and touch-first.** Every primary action works cleanly with clicks, drags, hovers, and taps.

## Quick start

Requires **Node.js 24+**, plus **FFmpeg** and **FFprobe** on `PATH` for `/edit` video inspection, thumbnails, and timeline exports.
Optional local browser voice-to-text uses **Python 3.10+** with `pip install -r requirements.txt` (`faster-whisper`). Nothing downloads silently: with your explicit consent, set `CONTENTOS_ALLOW_WHISPER_DOWNLOAD=1` in your shell and run `python -B server/voice_window.py --download-model` once to cache the offline `base.en` speech model locally.

Copy this repository's HTTPS clone URL from the green Code menu. Replace the entire placeholder including brackets. Run each command on its own line (works in Windows PowerShell 5.1, cmd, bash, and zsh; use `npm install --ignore-scripts` only if `package-lock.json` is absent):

```text
git clone <HTTPS-URL-from-the-Code-menu>
cd contentos-gui
npm ci --ignore-scripts
npm run setup
npm start
```

Then open **[http://127.0.0.1:4178/](http://127.0.0.1:4178/)**.

- `npm run setup` creates one gitignored `contentos.config.json` inside this folder with safe local defaults (`127.0.0.1:4178`, `harness.provider: "off"`, `nudge.enabled: false`). It never touches files outside this folder and never installs background startup tasks.
- `npm run setup -- --check` or `npm run doctor` checks local tools and settings without installing anything, writing files, or signing into any account.
- Need a different port? Run `npm run setup -- --port 4200` (or start with `node server/index.mjs --port 4200`).

## Using ContentOS GUI with `proof-loop` (for beginners)

ContentOS GUI plugs straight into **proof-loop** so a coding agent can help organize projects, verify cuts, and keep work clean without running wild.

- **Want the full paste-ready beginner setup (tuned for a standard $20 single-chat plan)?** Open **[docs/QUICKSTART-PROMPT.md](docs/QUICKSTART-PROMPT.md)** and paste it straight into your local coding agent.
- **Calm 2-step flow:**
  1. **Start in Stage 1 (First Win):** Keep everything inside one sample or real channel folder first. Nothing auto-runs, nothing pushes, and no external accounts are touched.
  2. **Expand to Stage 3 when ready:** Once the desk feels comfortable, opt in to bringing 1-3 existing project or video folders into one workspace — linked in place, never copying huge media files.

### Short starter prompt

```text
Help me set up proof-loop and ContentOS GUI using the public clone_url fields at https://api.github.com/repositories/1494395767 and https://api.github.com/repositories/1500227969 respectively in lean mode (single chat).
Ask me Yes/No BEFORE installing Git/Node 24+/FFmpeg/faster-whisper, downloading the base.en voice model, or running npm ci --ignore-scripts, BEFORE scanning any other folders, and separately BEFORE reading recent AI sessions.
Start in proof-loop Stage 1 (First Win) inside this folder, leave all connectors/reminders/auto-schedules off, and open http://127.0.0.1:4178/ once started.
Ask before pushing to GitHub or enabling any external account.
```

## Sample mode and adding your own channels

- **Try sample mode right away:** Sample mode loads three fictional sample channels from `local.example/` whenever `contentos.config.json` is absent (for example, if you run `npm start` before `npm run setup`, or after removing `contentos.config.json`).
- **Take the built-in walkthrough:** Open **[http://127.0.0.1:4178/tut](http://127.0.0.1:4178/tut)** (or choose **Search -> Take the walkthrough**) for a look-only 8-step tour that never changes any data.
- **Add your own folders or channels:**
  - Click **+ Add channel** in the left rail inside ContentOS GUI, OR
  - Add local video folder paths to `watchFolders` in `contentos.config.json` (picked up automatically on refresh — no restart needed), OR
  - Run the read-only folder scanner after choosing which folders to inspect (all source folders stay strictly read-only; one gitignored summary is saved to `local/discovery.json` inside `contentos-gui`):
    ```text
    node agent/discover.mjs --roots "<approved folder>"
    ```
  - For shared multi-author channel repos, see **[docs/shared-channel.md](docs/shared-channel.md)** and **[agent/SETUP_FOR_AGENT.md](agent/SETUP_FOR_AGENT.md)**.

## Live timeline editor and voice recorder (`/edit`)

- Open **Edit** in the top bar (or `/edit`) to watch any video straight through and leave timestamped notes without pausing. Browser voice notes save raw audio to disk first, so even if `faster-whisper` isn't installed yet, every recording is safe to retry or download later.
- Open **Voice** (`/edit?tab=voice`) to record a clean mono 48 kHz voice-over take directly in the browser, punch in over a line, undo a take, and click **Export WAV**.
- All edits preview non-destructively from `timeline.json` (your original video file is strictly read-only). **Export final MP4** renders a new file into the ignored local data folder.
- Optional CLI note-interpreters (Codex CLI, Claude Code, Gemini CLI) are **off by default** (`harness.provider: "off"`). See **[docs/INSTALL_HARNESSES.md](docs/INSTALL_HARNESSES.md)**.

## Upload-ready gate and optional platform connectors

ContentOS GUI keeps half-finished items in **Still cooking** until the full upload package is complete (verified media hash, title, caption/description, tags, thumbnail/cover, rights/music check, and review status). Decided items move automatically into a tidy **Decided** drawer, and old or unwanted cuts can be hidden into **Archived** without touching files on disk. See **[docs/PACKAGE_SCHEMA.md](docs/PACKAGE_SCHEMA.md)** and **[docs/CUT_STATES.md](docs/CUT_STATES.md)**.

Optional publishing connectors ship **disconnected and dry-run by default**:

- **YouTube, Facebook Video, TikTok:** Configured only when you add your own credentials to gitignored `local/oauth-apps.json`. Desk approvals send private/unpublished drafts or creator-inbox uploads after the 5-second undo window.
  In **Publish** (`/edit?tab=publish`), you can send 1-click **Unlisted** or **Private** drafts (or use a confirmed **Post Unlisted/Private draft anyway** override for unfinished YouTube cuts without subscriber notifications), while any immediate **Public** upload requires three sequential confirmations tied to that exact cut and account (focus starts on **Cancel**). See **[docs/EPISODE_WORKSPACE.md](docs/EPISODE_WORKSPACE.md)**.
- **Facebook Page (official Meta Graph API):** Disconnected and dry-run by default (**Draft / Hold** selected initially). Future approvals save unpublished drafts or auto-schedule only after you explicitly enable that choice for the connected Page, and any immediate public post requires three sequential confirmations for that exact post and Page. See **[docs/META-GRAPH-SETUP.md](docs/META-GRAPH-SETUP.md)**.

## Development and verification

```text
npm test
python -B -m pytest
node scripts/privacy-check.mjs
npm run doctor
```

Additional references: **[docs/API.md](docs/API.md)**, **[docs/PACKAGE_SCHEMA.md](docs/PACKAGE_SCHEMA.md)**, **[docs/QUICKSTART-PROMPT.md](docs/QUICKSTART-PROMPT.md)**, **[AGENTS.md](AGENTS.md)**.

## License

[MIT](LICENSE)
