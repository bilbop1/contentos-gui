# Beginner All-in-One Setup Prompt (ContentOS GUI + proof-loop)

Paste the prompt below into a local coding agent (such as Claude Code, Codex CLI, Gemini CLI, Cursor, Windsurf, or T3 Code). It is tuned for a standard **$20 single-chat plan** in lean mode: one chat, one lightweight discovery script, no multi-agent swarms, no background polling, and no extra model burn.

All source folders stay strictly **read-only**: nothing is moved, edited, deleted, uploaded, or auto-published. Every account connector, reminder, and model reader stays **off and disconnected** unless you explicitly ask to turn it on later.

---

## Paste-ready prompt

```text
Please set up ContentOS GUI and proof-loop on my computer in lean mode (single chat, no multi-agent swarms, no background polling, and no extra model runs).

Follow these exact steps in order and wait for my explicit Yes/No at each consent gate:

1. Check local access first:
   - If you do NOT have local terminal and file access (for example, if we are in a plain web chat), stop right here and tell me in one clear sentence to open a local coding agent on my computer instead.

2. Check prerequisites (Consent Gate 1):
   - Check whether Git, Node.js 24+, and (optionally) GitHub CLI (gh) are installed.
   - GitHub sign-in is completely optional: cloning the two public repos works even before logging in. Only help me sign in with gh if I ask.
   - Ask me a plain Yes / No BEFORE installing missing Git or Node.js 24+ (noting Windows may show one standard permission popup) and BEFORE running `npm install`.

3. Clone and start ContentOS GUI locally (only after I say Yes):
   - Clone these two public repos into my chosen projects folder:
     - https://github.com/bilbop1/proof-loop
     - https://github.com/bilbop1/contentos-gui
   - Inside contentos-gui, run:
     npm install && npm run setup && npm start
   - Open http://127.0.0.1:4178/ so I can see ContentOS GUI running locally.
   - Leave all external connectors, reminders, auto-schedules, and background note readers OFF and disconnected.

4. Optional folder scan (Consent Gate 2 - strictly read-only on source folders):
   - List the exact default folders you plan to check: Desktop, Documents, Videos, Downloads, and Projects.
   - Ask if I want to include any extra drive letters or folders, and ask for a plain Yes / No BEFORE scanning them.
   - Tell me clearly that all source folders are strictly read-only (nothing moved, edited, deleted, copied, or uploaded), and that the scan saves one gitignored summary file at `local/discovery.json` inside `contentos-gui`.

5. Optional recent AI session peek (Consent Gate 3 - separate Yes / No):
   - Ask a SEPARATE plain Yes / No before adding `--sessions`, listing the exact standard local folders it checks if present: `~/.claude/projects`, `~/.codex/sessions`, `~/.gemini`, and `~/.t3`.
   - Confirm it reads only transcript metadata (short snippets <= 200 chars) and never reads `.env`, `oauth_creds.json`, `settings.json`, cookies, or tokens.
   - After my answers to Gates 2 and 3, run ONE fast scan inside `contentos-gui`:
     node agent/discover.mjs --roots <my-approved-folders>
     (append `--sessions` ONLY if I answered Yes to Gate 3).

6. Show me a clean visual Welcome Board:
   - If your chat UI supports rendering inline HTML, render the board inline; otherwise write a clean local dark/light-mode HTML page to `local/welcome-board.html` inside `contentos-gui` and open it in my browser.
   - Include clickable file:/// links grouped into these five sections:
     a) Best projects to pick back up first
     b) Editing & remaster projects (pair each .prproj / .drp / .aep / CapCut / editing project with its matching newest .mp4/.mov export, or clearly flag if it has not been exported yet)
     c) Other repos and folders
     d) Recent unfinished AI sessions (only if I approved Gate 3; short snippets only)
     e) What couldn't be checked (permissions or skipped folders)

7. Plug in 1-3 projects in place:
   - Ask me which 1-3 projects or channels I want to plug into ContentOS GUI right now.
   - Link them IN PLACE via `watchFolders` in `contentos.config.json` (never copy large video files, never touch external accounts, and never auto-publish anything).
   - For proof-loop, start me in Stage 1 (First Win) inside one chosen folder first so nothing auto-runs until I opt in later.

8. Quick creative interview (encourage me to yap over my mic!):
   - Once my desk is up, run a relaxed 2-minute interview - one short batch of plain, friendly questions - and invite me to hit my mic / voice dictation and just ramble naturally (messy thoughts, zero formatting needed, talking beats typing here!).
   - Ask about:
     a) The dream videos, remasters, or series I actually want to make next.
     b) 2-3 creators or videos whose pacing, style, or vibe I want to match or beat.
     c) What usually slows me down or makes me drop a project halfway through.
     d) What "a win this week" looks like for me (and whether I want to keep my style fast/chill/hype/funny/cinematic).
   - Distill my answers (only what I actually said, no invented facts) into a short gitignored `local/creative-brief.md` inside `contentos-gui`, then suggest the single easiest first win to tackle together.
```

---

## What happens next?

- **Start small (Stage 1 - First Win):** Work inside one folder in `proof-loop` + **ContentOS GUI** until the review desk, `/edit` timeline, and voice recorder feel natural.
- **Scale up only when ready (Stage 3):** When you want multiple existing folders or channels in one workspace, opt in explicitly - your source videos stay in place on disk and every approval still stays local unless you connect an account yourself.
