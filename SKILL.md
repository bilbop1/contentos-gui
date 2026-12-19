---
name: contentos-gui
description: Set up a private local ContentOS GUI review workspace and check edit tools safely.
---

Read `AGENTS.md`, `docs/QUICKSTART-PROMPT.md`, and `docs/INSTALL_HARNESSES.md`. Check existing settings first. For a new studio, run `npm run setup` (or `scripts/setup.mjs`) inside the chosen folder so settings stay in gitignored `contentos.config.json`. Leave model reading, reminders, and platform connectors off until the user explicitly chooses them. Never install a CLI, sign in, connect an account, or scan folders without explicit permission. Verify the loopback URL (`http://127.0.0.1:4178/` by default), setup status, and inbox, and report missing tools cleanly without exposing private paths or credentials.

For guided installation, see [the setup prompt](docs/QUICKSTART-PROMPT.md). Its final section explains how to report an edit with `scripts/cut-status.mjs` after setup.
