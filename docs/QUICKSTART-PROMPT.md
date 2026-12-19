# Beginner All-in-One Setup Prompt (T3 Code + ContentOS GUI + proof-loop)

Paste the prompt below into a brand-new **T3 Code** window (or any local coding agent with terminal access, such as Claude Code, Codex CLI, Gemini CLI, Cursor, or Windsurf).
It is tuned for a standard **$20 single-chat plan** in lean mode: warm plain-English guidance, one lightweight read-only discovery pass, zero multi-agent swarms, zero background polling, and zero wasted quota.

All of your existing folders stay strictly **read-only**: nothing is moved, edited, deleted, copied, uploaded, or auto-published.
Every social account connector, reminder, auto-schedule, and background note reader stays **off and disconnected** unless you explicitly ask to turn it on later.

---

## Paste-ready prompt

```text
Hey! Please help me set up ContentOS GUI and proof-loop on my computer in lean mode (single chat, tuned for a $20 plan - no multi-agent swarms, no background polling, and no extra model burn).

Start with a warm, plain-English hello, check that you have local terminal and file access (if we are in a browser-only web chat with no local access, tell me in one friendly sentence to open T3 Code or another local coding agent on my computer and stop), and walk me through Steps 1 to 5 below one consent gate at a time. Run every terminal command on its own separate line without `&&` or Unix-only `VAR=value cmd` prefixes so everything works cleanly in Windows PowerShell 5.1, cmd, bash, and zsh:

If I already have a ContentOS GUI checkout, use it in place of contentos-gui throughout these steps. Skip the duplicate clone and preserve my existing configuration. Treat local/ paths as relative to that checkout.

Step 1 - Check tools, clone, and open ContentOS GUI (Consent Gate 1):
- Check whether these local tools are already installed:
  - Git and Node.js 24+ (required)
  - FFmpeg and ffprobe on PATH (required for `/edit` video playback inspection, thumbnails, and timeline exports)
  - Local voice transcription: Python 3.10+, `faster-whisper` (`requirements.txt`), and the offline `base.en` model so `/edit` voice yaps transcribe out of the box (note that even without transcription installed, browser recordings still save safely to disk as raw audio to retry or download later)
  - GitHub CLI (`gh`) is completely optional because both repos below are public - only help me sign in with `gh` if I ask.
- Tell me clearly what is already installed and ask ONE plain Yes / No BEFORE installing anything, downloading any model, cloning repos, or starting the server:
  1) installing any missing Git, Node.js 24+, FFmpeg (`ffmpeg` + `ffprobe`), or Python 3.10+ (noting that Windows may show one standard permission popup),
  2) cloning proof-loop and contentos-gui into my chosen projects folder. Read clone_url from https://api.github.com/repositories/1494395767 and https://api.github.com/repositories/1500227969 respectively. Check each name and confirm both are public GitHub HTTPS URLs before cloning,
  3) running setup inside `contentos-gui` as separate single-line commands:
     - `npm ci --ignore-scripts` (or `npm install --ignore-scripts` only if `package-lock.json` is absent)
     - `npm run setup`
     - if I approved local voice transcription: `pip install -r requirements.txt`, then set `CONTENTOS_ALLOW_WHISPER_DOWNLOAD` to `1` in the current shell and run `python -B server/voice_window.py --download-model` once so the offline `base.en` voice model is cached locally,
  4) starting `npm start` detached as a background server process (never blocking your shell turn; if port 4178 is busy, pass `--port 4200` via `node server/index.mjs --port 4200`), and
  5) opening `http://127.0.0.1:4178/` so I can see ContentOS GUI live.
- Leave all external account connectors, reminders, auto-schedules, and background note readers OFF and disconnected.

Step 2 - Read-only folder sweep + optional past AI chat match (two separate Yes / No gates):
- Explain clearly in plain English and ask me TWO separate Yes / No questions before scanning anything:
  - Folder Gate (Yes / No): Ask before doing a fast, strictly read-only sweep of my common project and media folders (`Desktop`, `Documents`, `Videos`, `Downloads`, and `Projects`),
    and ask if I also want to include any extra drives or folders (for example `D:` or `E:`).
    Promise clearly that my source folders stay 100% read-only (nothing moved, edited, deleted, copied, or uploaded).
  - Chat History Gate (separate Yes / No): Ask separately before adding `--sessions` to do a strictly read-only scan of my previous local AI chat history
    (`~/.claude` including `projects` and `history.jsonl`, `~/.codex` including `sessions` and `history.jsonl`, `~/.gemini`, `~/.t3`, plus Claude Desktop local chat transcripts if installed)
    so you can reconnect half-finished ideas to my folders.
    Confirm that you skip `.env`, `oauth_creds.json`, `settings.json`, `chatPreferences.json`, cookies, and auth tokens, read only short safe snippets (`<= 200` chars),
    and save only one small gitignored summary at `contentos-gui/local/discovery.json`.
- Once I answer both gates, run `node agent/discover.mjs --roots <my-approved-folders>` inside `contentos-gui` on its own line
  (appending `--sessions` ONLY if I said Yes to the Chat History Gate, plus a read-only topic check of `~/.claude/history.jsonl` or Claude Desktop local transcripts if approved and present).

Step 3 - Show me an impressive visual Welcome Board:
- Render a crisp, easy-to-scan visual Welcome Board inline in chat (if T3 Code or this UI supports inline HTML previews)
  or save a clean dark/light-mode page to `contentos-gui/local/welcome-board.html` and open it in my browser.
- Include clickable `file:///` links for every folder and file, grouped into five clear sections:
  a) Best things to pick back up first (matching my past chats and recent work to real folders and what I was trying to finish)
  b) Video, editing, and remaster projects (Premiere `.prproj`, DaVinci Resolve `.drp`, After Effects `.aep`, CapCut, and other edit projects
     paired with their matching newest `.mp4` or `.mov` export, or clearly flagged if unexported)
  c) Other code and creative folders
  d) Unfinished ideas and goals from old AI chats (only if I approved the Chat History Gate)
  e) Anything unreadable or skipped (permissions or excluded folders)

Step 4 - Set up my top 2-3 starter projects in ContentOS GUI and T3 Code, then smoke-check:
- Recommend the top 2-3 projects for me to pick up first (with one plain sentence on why each is a great starting point) and ask me to confirm which 2-3 I want.
- Link any confirmed video, editing, or media folders IN PLACE into ContentOS GUI via `watchFolders` in `contentos.config.json`
  (never copy huge video files, never connect external accounts, and never auto-publish).
  `watchFolders` hot-reloads automatically on the next inbox refresh (or restart the background server cleanly if you changed port settings).
- Before telling me "you're ready!", run BOTH verification checks on separate lines:
  1) `npm run doctor`
  2) `GET http://127.0.0.1:4178/api/inbox` (confirming HTTP 200 and that my linked folders loaded cleanly).
- If we are inside T3 Code, register those confirmed 2-3 projects in my T3 Code workspace and create ONE clean dedicated starter session/thread per project,
  pre-seeded with a short summary of its key files and past intent - do NOT blast all of them running at once on a $20 plan;
  keep them ready and waiting for when I click in (if we are in another coding agent, save a short gitignored starter note per project instead).
- Start our active work in `proof-loop` Stage 1 (First Win) on my #1 chosen project so everything stays simple, verifiable, and under my control.

Step 5 - Fun 2-minute creative interview (invite me to hit my mic and yap!):
- Once my desk and starter projects pass the smoke check, run a relaxed 2-minute creative interview in one short, friendly message.
  Encourage me to hit my microphone / voice dictation button and just ramble naturally - messy thoughts, half-baked ideas, and stream-of-consciousness talking are way better than typing!
- Ask me about:
  a) Dream videos, remasters, channels, or projects I actually want to make next.
  b) 2-3 favorite creators, channels, or videos whose pacing, style, or vibe I admire.
  c) What usually slows me down, drains my energy, or makes me stall out halfway through a project.
  d) What a real win this week looks like for me (and what vibe fits me best - fast, chill, funny, cinematic, educational, etc.).
- Save a tight, honest summary (only what I actually said, zero made-up details) to gitignored `contentos-gui/local/creative-brief.md`,
  then suggest the single easiest first win we can knock out together right now.
```

---

## What happens next?

- **Start focused (`proof-loop` Stage 1 - First Win):** Knock out one real edit, voice take, or project milestone inside your top folder while learning **ContentOS GUI** (`/`, `/tut`, and `/edit`) without burning extra tokens.
- **Switch projects whenever you want:** Your 2-3 starter threads and linked `watchFolders` stay ready in place on disk, and every draft or publish action stays 100% local unless you explicitly connect an account yourself.

## Reporting an edit

When a revision arrives, use the commands attached to that request on the computer running ContentOS GUI. The helper is not an installation step. It uses the server port configured in the checkout.

```text
node scripts/cut-status.mjs REQUEST_ID ITEM_ID SHA256 working "THREAD_OR_RUN_ID"
node scripts/cut-status.mjs REQUEST_ID ITEM_ID SHA256 paused "Waiting for the source clip"
node scripts/cut-status.mjs REQUEST_ID ITEM_ID SHA256 done
```

Run only the line that matches the current state. Use the exact request ID, item ID and file hash from the handoff. Supply a live worker ID for pickup. The page shows "Being fixed" only while it can verify activity. If work stops, explain why it paused. Mark it done when changes are finished. A new cut still needs review. An unanswered request gets one automatic reminder. Use "Ping again" for another follow-up.
