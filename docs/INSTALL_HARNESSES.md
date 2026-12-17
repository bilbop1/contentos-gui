# ContentOS GUI on another computer

Start from the tracked files only. Keep each person's settings, approvals, clips and database on their own computer. Use Node 24 or newer. Install the locked project dependencies with `npm ci` from the checkout. FFmpeg and FFprobe must be on the local PATH to inspect, preview and export video.

## New studio

Run `npm run setup` in a fresh checkout, or run the checkout's `scripts/setup.mjs` with Node from an empty working directory. Start the checkout's `server/index.mjs` with Node from that same working directory. The default address is [the local studio](http://127.0.0.1:4178/). The checkout also supports `npm start` and `npm run doctor` when the working directory is the checkout itself. Run the doctor script from the selected working directory for a separate workspace.

The installer refuses to overwrite existing settings. It creates private `contentos.config.json`. Name folders with repeated `--folder` options at setup or edit `watchFolders` afterward. Restart after changing settings. The studio reads video files up to three folders deep and lists up to 60 per folder. Leave the list empty for an empty inbox. No demo or private adapters load through this setup. Use separate folders for sources and studio data.

## Notes

The default is `off`. Simple edits still work. The doctor checks the running server at `GET /api/setup/status`, or checks locally if it is down. It reports optional tools, sign-in clues and choices. A successful detection doesn't prove a model call succeeded.

| Host or reader | How to use it |
| --- | --- |
| T3 Code | Ask it to read AGENTS.md and SKILL.md. It can manage setup. Choose a separate CLI to read notes. |
| Claude Code | Select `claude-cli` to use the installed Claude command. |
| Codex | Select `codex-cli` to use the installed Codex command. |
| Gemini CLI | Select `gemini-cli` to use the installed Gemini command. |

Set `harness.provider` or pass `--provider` at setup. Choosing `auto` permits the first signed-in tool detected in the order Codex, Claude Code, Gemini CLI. A specific choice never switches providers. A private operator's existing edit command takes precedence. Notes, timing and video context can go to the chosen provider and use its allowance. Get permission before enabling it. On a GUI-only machine, show the choices and request explicit permission for the selected installation. Setup and doctor never install a CLI or sign in.

## Reminders

Reminders are off on a fresh install. A Windows host can enable them in `nudge` with `enabled`, a `governor` path to the local gaming status, and optional `mac` SSH destination for a paired Mac running Hammerspoon with IPC and the hs CLI. The first private Serve hostname in `server.allowedHosts` is the Mac return address. Existing operators can set just the nudge section beside their private overlay. No scheduled task is created.

The running server checks once a minute. It keeps the last interaction time, snooze and delivery times, plus a first-seen time keyed by a hash for each open item. Reading a page or leaving it open does not count. A video awaiting review or an urgent decision must have waited two hours. A device must have had input within five minutes. Missing or stale gaming status blocks delivery. A locked screen, Windows quiet mode or a fullscreen window pauses reminders on that device only. The default quiet hours are 1 AM to 10 AM CT. Change `quietStart` and `quietEnd` using whole hours on a 24-hour clock. Set `nudge.useModel` to let your chosen command-line tool write a closing line using counts and elapsed hours only. It uses the tool’s default model unless you set `nudge.model` in your private settings. With model help off or unavailable, the server writes the line locally. The server adds the actual names locally.

Open **Needs you** and choose **Preview reminder** to read the text or snooze. A Windows toast opens the local studio. Its snooze button opens the studio to apply a three-hour snooze. The Mac notification opens the private studio when clicked. Use `POST /api/nudge/test` with an empty JSON object for a silent preview. Only an explicit `dryRun: false` requests native delivery and all normal guards still apply. The shared cooldown includes uncertain deliveries. No success response can confirm a person saw it.

## Microphone indicator

On Windows, an existing ExternalDeck installation configured through `editCapture` can show five bars beside Auto-capture. Hover to check the mic. Green bars follow the default input's peak level. Sound alone cannot confirm words. The tooltip reports transcription separately when the worker is busy or confirms a completed edit. Amber means the mic is muted, the buffer stopped updating, or transcription needs attention. Auto-capture controls the countdown at the end of playback. The deck can still listen for a manual request with that countdown off.

The helper uses the installed Python environment with `pycaw`, the deck's status reader and its existing Mac health check. It opens no audio stream and never requests a clip. Only the state and a coarse level reach the page. The helper stops after the last viewer disconnects. A fresh workspace shows Mic off and needs no extra software. Check `GET /api/edit/mic-status` for the current state without advancing the recording cursor.

## Verification and rollback

Check the inbox, open a local clip in Edit and compare original and preview. Export always reads the original. A file-specific `<stem>.fix-markers.json` wins over the folder's `fix-markers.json`. An adapter may point to a separate marker file for a specific cut. Mismatched video names and version numbers are rejected. Back up settings before changing them. Turn reminders off and restart to stop checks. Choose **Play the original** to bypass the preview. Reverting the code does not require deleting any local media or decisions.

## Why the review works this way

The [Frame.io walkthrough](https://www.youtube.com/watch?v=MNwNTGkNwdw&t=214s) showed a discussion beside a viewer in the sample at 214.33 seconds. Its captions describe timed feedback. A pin should stay beside the picture, but a new lead-in changes the meaning of the same timestamp. Check the version before reusing markers.

The [Later walkthrough](https://www.youtube.com/watch?v=Tm6AAa_oWxc&t=71s) showed a post and calendar together in the sample at 71.56 seconds. Its captions describe pending work. Naming the pending cut saves a trip to the inbox, but an open desktop can expose account details. Shorten titles locally and keep billing details off the notification.

These are sample observations from the project research, with design inferences. They do not establish continuous playback or a measured win over either product.

For a repeatable playback comparison, use the same source, timeline and seek targets in a scratch workspace on both builds. Record seek completion separately from decoded drops, video callbacks and animation frame intervals. Background throttling can leave the decoder running while screen callbacks nearly stop. Reject those intervals as evidence of foreground smoothness. Keep recordings and raw metrics outside Git.

### Send editor feedback to a local T3 thread

This is optional. Without a destination the editor says the note is saved locally and offers **Copy note**. In the active private configuration file, set `leadDelivery.targetThreadId` to the chosen thread, `leadDelivery.cli` to the installed desktop CLI launcher, and `leadDelivery.database` to that same installation's local state database. Keep these values out of shared files. Review unsent notes before enabling the connection. Restart the supervised app after changing the settings.

The desktop CLI takes the note on standard input and queues it when the thread is busy. The bridge checks T3's local message history read-only before sending and again afterward. It only accepts the matching user message in the configured thread, including the saved reference. A missing receipt leaves an amber retry button. The running server retries after 30 seconds, doubling up to 15 minutes, and resumes on startup. No separate scheduled task is needed. A changed destination or an older note with no verified history requires review. The editor will not silently forward those notes to a new team.
