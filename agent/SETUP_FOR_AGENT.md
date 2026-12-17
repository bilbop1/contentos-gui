# Fit ContentOS GUI to a local computer

Use only a clean checkout of ContentOS GUI. Never copy another person's Git history, settings, database, credentials, or media. Keep everything machine-specific in gitignored `contentos.config.json` or `local/`. Work from the repository root and keep child processes hidden on Windows.

1. **Check prerequisites:** Verify Node 24+, Git, and optional FFmpeg/ffprobe. Ask before installing anything. Run `npm ci --ignore-scripts` (or `npm install --ignore-scripts`). Check that `git check-ignore local/config.json` and `git check-ignore contentos.config.json` succeed. Optionally enable the privacy hook with `git config core.hooksPath agent/hooks` if the repo has no existing hooks.
2. **Quick beginner path (recommended):** Run `npm run setup` to create a safe, empty `contentos.config.json` (loopback `127.0.0.1:4178`, note reader off, reminders off, all connectors disconnected), then run `npm start` and verify `http://127.0.0.1:4178/`. See [docs/QUICKSTART-PROMPT.md](../docs/QUICKSTART-PROMPT.md) for the full `proof-loop` beginner onboarding flow.
3. **Optional read-only discovery:** Ask once which folders to inspect (never scan without explicit approval). Run `node agent/discover.mjs --roots "<approved folder>" "<another approved folder>"` (add `--sessions` only if the user agrees to peek at recent agent session metadata, or `--probe` to sample media aspects with `ffprobe`). It reads approved folders up to depth 6 by default, detects editing projects and newest exports, skips cache/system directories, and writes `local/discovery.json`. Never move, edit, delete, or upload source files.
4. **Optional full overlay (`local/config.json`):** For multi-brand setups, create `local/answers.json` matching the shape of [the example](../local.example/answers.json) with the user's label, channel names, unique lowercase IDs, and confirmed public handles. Then run `node agent/init.mjs` once to create `local/config.json`, `local/brands/`, `local/denylist.txt`, and a fresh SQLite workspace. Leave server bound to loopback (`127.0.0.1`) with no platform credentials.
5. **Verify before handoff:** With the server stopped, run `node scripts/verify-setup.mjs` (if using `local/config.json`) or `npm run doctor`. Run `npm start` and verify the loopback address, setup status, and inbox. No account connection, posting, invitations, or public exposure.
6. **Upgrades:** Check `git status` is clean, back up `local/` and `contentos.config.json`, then run `git pull --ff-only`, `npm ci --ignore-scripts`, and `npm run doctor` before restarting.

## Optional platform access (disconnected by default)

Copy [the example](../local.example/oauth-apps.example.json) to gitignored `local/oauth-apps.json`. Remove providers you do not need. Each entry uses `clientId` and `clientSecret` (use the TikTok client key as its ID). Map local channel slugs to YouTube channel IDs or TikTok open IDs in `accounts`, and to Facebook Page IDs in `pages`.

Register the exact loopback callback for your port and provider, for example `http://127.0.0.1:4178/oauth/youtube/callback`. Restart the server after changing settings and connect from **Accounts**. Keep secrets, tokens, decisions, and local settings out of Git. Only the [shared channel manifest and permitted content](../docs/shared-channel.md) belong under a shared repo's `contentos/` directory.

## Optional dashboard import

From the ContentOS GUI folder, run `node scripts/import-publisher-dashboard.mjs "<SQLite backup>" "<workspace ID>"` once before startup to bring profile names, draft titles, captions, and hashtags into gitignored `local/publisher-import.json`. Drafts appear under **Still cooking** until you prepare a local package. Media, sign-ins, and approvals stay separate.
