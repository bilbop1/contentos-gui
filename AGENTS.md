# ContentOS GUI

Build a calm, local-only workspace where a creator can review cuts, leave timed timeline or voice notes, check destination details, and approve upload-ready packages before anything leaves their computer.

## Core boundaries

- Keep one writer per file. Read repository docs, Git state, and open tests before making changes.
- Keep real names, account identifiers, credentials, private content, media files, and local data out of Git. Use original fictional examples for committed fixtures.
- Keep discovery and imports strictly read-only, local, and authorized. Require explicit owner approval before connecting external accounts, spending money, sending messages, or publishing anything.
- Keep drafts separate from platform actions and keep analytics separate from estimates. Never assume approval and never add hidden telemetry or background auto-publishing.
- Run tests (`npm test`, `python -B -m pytest`, and `node scripts/privacy-check.mjs`) after changes and verify behavior on the real local server rather than guessing from code alone.

## One name: ContentOS GUI (Permanent UI Rule)

Everything a person can see calls this product **ContentOS GUI**: page titles, headers, walkthrough cards, backups, toasts, empty states, and every API message that reaches the screen. Plain, direct English only — no pipeline jargon.

## Pointer, Mouse, Trackpad & Touch-First (Permanent UI Rule)

ContentOS GUI is 100% Mouse, Trackpad, and Touch-First. Do not design around keyboard commands or display visible keycap badges (`<kbd>`), shortcut legends, or keybind instructions anywhere in the UI or `/tut`. Every primary action (deciding, undoing, scrubbing, comparing, cropping, switching takes, searching) should work naturally via click, right-click / two-finger click, press-and-hold, hover, drag, scroll, and tap.

## Portable setup and safe defaults

- Read `SKILL.md`, `docs/QUICKSTART-PROMPT.md`, and `docs/INSTALL_HARNESSES.md` for new installations.
- Keep machine-specific settings in ignored `contentos.config.json` or `local/`. Never copy another person's settings, history, or decisions into a fresh workspace.
- Leave optional note-reading models, reminders, and external platform connectors off and disconnected by default until the user explicitly opts in.
- Never install a CLI tool, sign in to an account, or create a background startup service without explicit owner permission.
