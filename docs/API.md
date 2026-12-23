# Backend handoff

The existing visual client remains the control. New workflows are available over same-origin HTTP. All operations stay local. Anyone with access to the desk is a trusted operator. Blind presentation hides identities, with no authentication or isolation from other operator endpoints.

Use GET /api/state for rev and send If-Match with its decimal value for mutations. Success returns {rev,result}. On 409 reload the authoritative version and keep unsaved input. Never retry an uncertain mutation automatically. Errors carry error. All paths below start with /api.

## Projects and planning

- GET /config returns display labels only. GET /portfolio returns selected project fields and a queue sample. GET /shared returns episodes, cut fingerprints and per-author review records. See [shared contract](shared-channel.md).
- GET /executive returns asOf, verticals, nodes, decisions. The GPU pulse reports scheduler slots, never measured hardware utilization. Output counters use the configured local adapter. A null count means unknown. Milestone file counts, local approvals and distinct operator-reported posts are separate.
- GET /pipeline?brand=ID includes unscheduled rows, lane, handle, target, collision counts, hidden conflicts and beforeMaster. Omit the filter for all brands. GET /calendar lists timed rows. GET /reminders lists open due and missed targets and the number still ahead. Nothing triggers publication or sends alerts externally.
- POST /drafts/ID/PLATFORM/move takes brand, version, handle, confirm true, before (old when), when (Central YYYY-MM-DDTHH:mm or empty) and lane (Draft, Needs check, In review, Changes, Scheduled-local). Use fold 0 or 1 for the repeated fall hour. Spring gaps fail. A move clears only that destination's check, decision and reminder closure. Approval requires a separate review.
- POST /drafts/ID/PLATFORM/reminder takes brand, version, handle, when and closed.

## Media

- POST /media?brand=ID&name=FILE takes raw bytes with Content-Length. GET or HEAD /media/ID streams ranges. GET /media/ID/metadata returns hash, rate, frame count, codec, audio, loudness, warnings and strip length. POST /media/ID/analyze with {} backfills an existing file. GET /thumb/ID/N serves zero-based second N. Strip, loudness and frame signatures share a hash cache. Queue work completes before the save. Keep the request open. GET /safe-zones returns normalized estimated UI rectangles, pending actual app measurements.
- GET /notes lists local frame notes. POST /notes takes draft, platform, media, integer frame, text and optional normalized x,y. The server derives hash, fps, seconds and author. Constant rate only. GET /suggest/NOTE/NEW_MEDIA returns a candidate frame or null. Compare the images before POST /notes with from, media, frame and accept true. A match must still be unique. The original note stays on the original cut. POST /notes with resolve set to the note ID records resolution.
- POST /drafts/ID/generate takes platforms (shorts, reels, tiktok) and optional start,end in seconds. Requires a long master and configured destinations. Repeating identical settings reuses existing variants. Different settings never overwrite a destination. Identical outputs share a blob. GET /hooks/BRAND returns the four charter lines plus four editorial checks. POST /drafts/ID/PLATFORM/hooks takes brand, version, handle, checks (indices 0 through 7) and copyReady. Copy review is a manual attestation. This endpoint never generates copy or authorizes a release.

## Artifacts and decisions

- GET /tut and GET /?tut=1 serve the same studio page. The page reads its own address and starts the walkthrough, which sends only reads.
- The studio at / is the decision surface. The previous form-based client lives at /studio/legacy.html and opens from the command palette.
- Set artifacts in the local overlay to a trusted module whose async read() returns verticals, items (id, vertical, title, file, optional takes, markers, status, receipt, verdict, receipts, recommendation, ifSkipped, owner, perimeter, blocked, post, compare) and agents. verdict is the one plain sentence the stage shows first; receipts stay behind a disclosure. Write every line the way a producer talks to a teammate. audit(result) from server/voice.mjs returns each owner-facing field that carries a banned internal phrase, and clean(line) tells
  an adapter whether a line quoted from someone else's notes is safe to show. post carries the complete copy and an optional pinned comment. An agent row may carry at in epoch milliseconds so the desk can show its real age. A fresh install uses the fictional sample in local.example. Files are read in place and keyed by SHA-256. No location reaches the browser.
- GET /artifacts lists every indexed file with hash, kind, size and poster and stream URLs. GET /artifacts/HASH/poster returns a cached single-frame JPEG (one thread, generated once under the data folder; SVG is served as is). GET or HEAD /artifacts/HASH/stream serves byte ranges. A file that changed after indexing returns 409 until the next index.
- GET /inbox merges artifacts, same-handle clashes from the workspace, shared-channel status and open blind rooms into lanes ordered by priority. owner counts items that need the operator and have no live decision. week lists dated rows by Central day with conflicts, hiddenConflicts and beforeMaster.
- POST /inbox/ID/decide takes action (approve, fix, hold or note), an idempotency key, note (required for fix and note), optional seconds, x, y and the hash of the take. If-Match is the item's rev from /inbox. Approval of a blocked item is refused. DELETE /inbox/ID/decision with If-Match set to the current decision revokes only that decision; the item returns to undecided and an earlier approval never revives. Decisions are stored beside the workspace, so /undo and backup restore never touch them. The studio waits five seconds before saving, so U cancels without a request.
- The same route takes action crop to keep a local 9:16 framing preset for one take: x is the focal point from 0 to 1 and hash names the take. It needs no matching revision, never changes rev, owner or a decision, and renders, exports and sends nothing. /inbox returns the latest preset per take under crops, keyed by hash.
- GET /api/blockers is the read-only "Needs you" feed. The overlay names the list with blockers.path and may list copy-paste folders or files in blockers.packets as { path, for: [row ids] }. The list is JSON with a blockers array of rows (id, bucket hands_on, eyes_on or greenlight, priority P0 to P3, title, why, target, optional deadline and details, status). Only rows whose status is open are returned, grouped into plain buckets and sorted most urgent first, with counts, the top row, a stamp that changes when anything changes and left, the
  number of sentences dropped for carrying a banned phrase. Every line is stripped of markup, code names and locations before it leaves the server, https addresses come back as links, and personal_reminders come back as reminders. A missing, unreadable or unconfigured list answers 200 with available false and a plain note. GET /api/blockers/packets/{id} returns the text of one pack and its labelled copy blocks. An id only ever maps to a .txt or .md file of at most 256 KB found directly inside a listed folder; secret-looking names are skipped
  and a file that looks like it holds a password or key is refused with 422. Neither address accepts a write.
- Live edit studio, all under /api/edit. None of these need If-Match. POST /heartbeat takes { sessionId, projectId, projectTitle, videoTimeSec, frame, fps, shotId, playing, visible, wallClockMs, host } from the /edit tab every 250 ms; the server keeps five minutes of them per session. GET /active?windowStartMs&windowEndMs answers { active: true, sessionId, projectId, projectTitle, videoTimeSec, frame, fps, shotId, lastHeartbeatAgeMs, matchedOverlapMs } when a tab is visibly on screen with a report under 5 s old, or was visibly on screen inside
  the window within the last 30 s, and { active: false } otherwise. POST /yap takes { text, windowStartMs, windowEndMs, segments?: [{ startWallMs, endWallMs, text }], source?: external-deck | autocapture | manual, projectId? }. With no editor on screen and no projectId it answers 200 { ok: true, applied: false, fallback: "assistant", reason: "no_active_editor_on_screen" }. Otherwise it sends autocapture_cancelled, drops segments said before the watch began (returned as ignored, with reason "said_before_watching" when nothing is left), stamps each
  remaining line at the playhead 0.8 s before it was said, has the configured model plan the notes (job_thinking is sent while it reads), carries the plan out in one batch with one undo step and answers { ok, applied, jobId, projectId, projectTitle, itemCount, postCount, upstreamCount, doneCount, items, durationSec, elapsedMs, planner: model | rules | rules_model_busy, ignoredCount, ignored, captureId }. The caller is always answered inside 10 seconds: when the model is slower the answer is { ok: true, recorded: true, applied: false, pending:
  true, jobId, itemCount: 0, items: [] } and the job finishes behind it. When the model did not answer, saved: true, modelBusy and waitingText say which words are waiting, and POST /api/edit/autocapture/retry reads only those. Items also carry heard (the tidy reading) and brief (the ask for the lead). Each item is { id, videoTimeSec, shotId, rawText, intent, kind: post | upstream, status: pending | running | done | upstream_flagged | error, progressPct, diffSummary }. Empty text answers { ok: true, applied: false, reason: "empty" }; speech with
  no edit in it answers applied false with reason "nothing_to_change".
- GET /api/edit/events is a server-sent stream: hello, autocapture_cancelled, autocapture_empty, job_started { jobId, projectId, items }, item { jobId, projectId, item }, timeline { projectId, rev, durationSec }, job_done (the same body POST /yap returns), export_started, export_done { name, path, url, durationSec, frames }, export_failed. job_thinking { jobId, projectId, heard } comes before job_started when a model is reading, and job_failed if a batch hits a snag. A client that reconnects reads GET /api/edit/projects/{id} again: it carries
  the timeline with its markers, pipelineMarkers read from a fix-markers.json beside the video ({ pass?, markers: [{ id, t, shotId, intent, rawText, kind, status, diffSummary }] }, de-duplicated by id), the last job with the lines it was given, and any notes still waiting.
- POST /api/edit/autocapture/run runs the configured recorder with --json and expects { ok, empty } or { ok, empty: false, text, windowStartMs, windowEndMs, segments }. The words are written to disk before they are used, because the recorder hands its audio over only once; POST /api/edit/autocapture/retry applies the newest saved notes that were never applied. A missing recorder answers reason "capture_unavailable" and silence answers reason "empty". POST /api/edit/autocapture/cancel tells every open tab to put the countdown away.
- GET /api/edit/projects lists the set-up videos and every video on the desk (item-{desk id}). GET /api/edit/projects/{id} returns { project, timeline, durationSec, canUndo, canRedo, exports, exporting, job, waitingNotes }. GET /api/edit/media/{id} streams the source in ranges. POST /api/edit/projects/{id}/undo and /redo step one batch. POST /api/edit/projects/{id}/export starts ffmpeg and answers 202; the result arrives as export_done and in exports, and GET /api/edit/exports/{id}/{name} streams it. POST
  /api/edit/projects/{id}/markers/{markerId}/lead retries an existing note under its original reference. It never creates a second note. A copyable note is returned even if the route is unavailable.

### Feedback for the team

An upstream note or a local edit with a request for the team is saved in `edit-studio/lead-notes.jsonl` before the timeline is committed. The job and marker carry `deliveryStatus` (pending, failed or delivered), `clientRequestId`, `targetThreadId`, `messageId`, `deliveredAt` (epoch milliseconds) and `deliveryError`. The project lists unresolved notes in `unsent`, even after Undo. Undo changes the video only. The server sends `lead_delivery` events as receipts change. A job with a handoff uses `delivery_pending`, `delivery_failed` or
`delivered`. A delivered note has reached the thread. It may still be queued. It does not count as a finished edit.

The physical deck uses `applied: true` as a legacy acknowledgment to avoid pasting the same words into a second destination. For that caller alone, `pending: true` with `timelineChanged` distinguishes accepted input from local edits. Use the receipt fields for delivery, never this acknowledgment or the end of the local job.

Auto-capture checks the adapter's optional local `scriptFile`. Nine consecutive matching words hold the entire recording for review, including any real comments. Use the notes after review or dismiss that exact capture with POST `/api/edit/autocapture/discard` and its projectId and captureId. Typed notes and explicit deck notes bypass this check. Use headphones or disable Auto-capture on speakers, especially without a matching script.
- The Now view lists calls first, then blocked items, work still in progress and saved decisions. The headline number equals the numbered call cards. Actions sit under the artwork, never on it. On every surface the filled button is the item's own recommendation and Enter triggers it; A, R and H stay direct shortcuts and the line under the button says what happens if it is skipped. A call with no default needs the same key or click twice. A still shows no Cut or Crop tab.

## Video uploads

Use Publish on the host computer. POST `/inbox/{id}/approve-only` with `If-Match`, action `approve`, hash and packageHash records approval for a ready video without sending it. Regular Desk and Watch approvals still start private drafts after Undo. Neither approval can publish immediately.

POST `/publish/check` with item, hash, masterHash when paired, channel, platform, account and mode. A draft on YouTube accepts only `draftPrivacy` values `unlisted` or `private`. Publish selects Unlisted initially. Omitting the field keeps older clients and Desk approvals private. Other drafts go to the Facebook unpublished queue or TikTok inbox. A successful draft check returns a one-use confirmToken.

For a public upload, mode `live` returns a challenge instead. POST the same fields to `/publish/step` with the latest challenge and numeric step 1, 2 and 3 in order. Only step 3 yields a confirmToken. The whole sequence expires after two minutes. TikTok accepts drafts only.

POST `/publish/confirm` with the checked fields, confirmToken and `consent: true`. A changed cut, rejected file or incomplete package blocks sending. GET `/oauth/status` lists uploads by media digest. YouTube job modes are `draft` (Private), `unlisted` and `live` (Public). Check the platform before retrying an uncertain result.

## Meta connector

Official Graph API publishing for one Facebook Page. Disconnected by default and dry run unless every interlock passes. Owner steps are in [Meta setup](META-GRAPH-SETUP.md). These routes take no If-Match and all start with /connectors/meta.

- GET /status returns state (disconnected or connected), label, mode (dry_run, draft or schedule), the Graph host and version, the App ID, the Page ID and name, and a credential summary with stored, protection, expires and valid. It never returns a credential, a prefix or a length. GET /audit returns the latest 50 attempts.
- POST /connect takes appId, appSecret, userToken (a short-lived user login) and optional pageId. It exchanges the login for a long-lived one, reads the Page credential from /me/accounts, confirms it with /debug_token and seals it locally. Several Pages and no pageId returns 409 with their names. Missing permissions return 422 and store nothing.
- POST /verify asks Meta whether the stored credential is still valid. POST /disconnect erases it. Both return the masked status.
- POST /mode takes `mode` (schedule or draft). Include the connected `page` ID and `enabled: true` to opt in for future approvals. A mode change without opt-in or a disconnect clears that choice. See [approval behavior](PACKAGE_SCHEMA.md).
- POST /preflight takes item and optional scheduleAt (epoch milliseconds or ISO). It checks the post without network access. A ready post receives an idempotencyKey and a challenge under confirm. An opted-in schedule gets a single-use confirmation for the exact time instead.
- For instant public posts, POST /step with item, idempotencyKey, the latest challenge and numeric step 1 through 3 in sequence. Each step consumes the previous challenge. Only step 3 returns confirmToken. The sequence expires after two minutes.
- POST /publish defaults to dry_run. Sending requires mode live, matching item, idempotencyKey, confirmToken and the same scheduleAt if scheduling. Missing approval returns 403, a held post or changed confirmation returns 409, and a disconnected Page returns 412. Reusing a receipt never sends the post again.
- A live photo post is one multipart upload of the local file to /{page_id}/photos with caption, then /{post_id}/comments for the first comment. A text post goes to /{page_id}/feed. The receipt carries postId, photoId, commentId and the comment state (pending_due, sending, posted, cancelled, skipped, failed or uncertain). When Meta refuses the post the key is released. When the outcome is unknown the key stays locked. A refused first comment can be retried alone with a fresh preflight.
- post.format text and an https post.link in the artifact adapter select a text or link post. Everything published comes from the approved item. The request supplies only the schedule.
- Tests set the Graph address through the meta option of createDesk. The CONTENTOS_META_GRAPH_URL variable does the same for a process and accepts loopback addresses only. CONTENTOS_META_GRAPH_VERSION selects a version from v21.0 up.

## Blind comparisons

POST /rooms with brand, maker, element (title, hook, thumbnail or cut), candidate and opponents (array of {name,value}, strongest first). Supply card text or local media IDs for both sides. Use previous and a changed candidate to retest. GET /rooms returns summaries.

POST /rooms/ID/ballot with judge to begin or resume. Present only the returned choices as A and B. Media URLs expire when that ballot advances. Submit session, ticket, pick (A, B or neither) and reason to the same endpoint until done. A strict win requires both orders. Passing requires every started pair complete, at least 60% strict wins and a strict majority against the first rival. Three non-improving retests end the chain. Judges are self-identified.

- GET /api/repurpose/{id} answers { item, hash, eligible, reason, kit, current } for one desk item. kit is the saved plan or null, and current is false when the item has changed since. POST /api/repurpose/{id}/plan takes the exact hash and optional slots { interrupt, payoff, cta } of up to 200 characters, on this computer only. It writes repurpose/{id}.{first 16 of hash}/repurpose-kit.json under the data folder and answers 201 { ok, created: true, kit }, or 200 with the same kit when nothing changed. Lines left out of slots keep their saved text. It plans
  four formats (instagram_reels_9x16, youtube_shorts_9x16, tiktok_9x16, x_native_clip) with estimated safe zones and length ceilings, timed hook slots, a HyperFrames template name with flat props, and a seven-day checklist to work through by hand. Nothing is rendered, uploaded or scheduled. A file that was ever sent back, on any item and as either the review file or the upload original, is refused with 409, as is anything unfinished. Asking for a sent-back item also removes a kit saved earlier; a kit nobody asks about again stays on disk, so other tools must
  read it through this address. Set hyperframes in the local overlay to a HyperFrames project folder. render.status is ready only when compositions/{template}.html exists there, otherwise template_missing or not_set_up.
- GET /api/outliers reads the rival list of every connected channel and answers { asOf, timeZone, maxAgeDays, summary, channels }. Each channel carries status (fresh, stale, undated, empty, missing or unreadable), needsRefresh, note, ageDays, rivals, freshRivals, metric, archetypes and top. A list is stale when its newest rival is more than seven days old; the file's own date counts only when no rival has one. Lists are found beside each source as rival-pool.json, benchmark.json or benchmarks.json, in the folder itself or in data, contentos, benchmarks or research.
  Name another file with rivalPools [{ id, path }] in the local overlay. Rows sit under rivals, outliers, winners or videos and may carry post or title, page or channel, format, logged_at, post_url and one of multiple, views, shares or reactions. Nothing is fetched.

## Retired concepts and channel health

The private overlay can set `killedConcepts` to a version 1 JSON registry. A portable installation can place that file at the workspace root as `KILLED-CONCEPTS.json` or put a private copy in `local/KILLED-CONCEPTS.json`. Set `killedConceptsSnapshot` to choose a different fallback. Refresh that copy when the policy changes. Never commit operator policies.

A registry has a nonempty `killed_concepts` array. Each rule has an `id`, a channel `scope` (default `global`) and one or more exact IDs in `banned_ids`, case-insensitive expressions in `banned_patterns` or full SHA-256 values in `banned_hashes`. The desk also checks the concept ID. For example, this fictional rule retires a map design in one channel.

~~~json
{"schema_version":1,"killed_concepts":[{"id":"cold-map","scope":"harbor","banned_ids":["map-2"],"banned_patterns":["frozen atlas"]}]}
~~~

Only absence permits a fallback. Unreadable or invalid configured rules suspend review. An installation without either file reports `unconfigured`. Retirements precede automatic Ready events, owner decisions and linked media access. They preserve historical decisions. Use GET /api/inbox?archived=1 to inspect withheld entries. A retired item has no active media link. Its old approval URL returns 404 and a stale cut transition returns 409.

GET /api/channel-health reports `channels`, `concepts` and `diagnostics.missingProof`. The same information appears in GET /api/inbox under `verticals`, `concepts` and `diagnostics`. No diagnostic makes a post publishable or schedules work.

For optional local yield data set `yieldLedgers` to an array such as `[{"id":"harbor","path":"local/attempts.jsonl"}]`. Otherwise the desk checks each configured channel root, then its data and contentos folders for yield_ledger.json, yield-ledger.json, their JSONL equivalents, attempts.jsonl, attempt_log.jsonl, attempts.json or attempt_log.json. The first file wins. Files are capped at 4 MiB. Write one row per start, oldest first, as JSON lines, an array, or an object with an attempts array. Include unfinished, failed and crashed starts. Example rows follow.

~~~json
{"attempts":[{"outcome":"win"},{"status":"crashed"},{"passed":true,"retry":true},{"passed":false}]}
~~~

The last 12 starts count, including a partial window. Mark every retry with `retry:true` or a per-piece `attempt_number` above 1. A win needs a positive recorded result. A missing result contributes zero wins. The example reports 1 of 4, rate 0.25. Below one third, yieldHealth.status is FACTORY_OVERHAUL_REQUIRED. Exactly one third qualifies as OK. Missing optional logs omit the field. Invalid logs and empty windows report UNKNOWN. The rate reflects only recorded starts.

For individual starts, first_attempt_passed is a strict boolean. False remains a loss even when a later retry passes. A batch ledger can instead provide runs with batch_date, planned, first_attempt_ready and optional final_ready. The desk sums counts over the latest window_runs batches (default three). It reports finalWins and finalRate separately. It never credits a later recovery as a first-pass win. A channel can use a different production threshold. These diagnostics leave its controls alone.

## Viewer results and production status

GET /api/channel-health and GET /api/inbox read the same optional files on each request. The visible desk refreshes during idle review. These readings are advisory. They never approve an item or change a production control.

A private configuration can use this example.

~~~json
{
  "attentionLedger": "local/viewers.json",
  "yieldLedgers": [{"id":"harbor","path":"local/runs.json","snapshot":"local/previous-health.json"}]
}
~~~

The viewer ledger uses schema_version 1, generated_at and a channels object keyed by desk channel ID or unique display label. Each entry has a status, analysis, optional facts and published records. The JSON is authoritative. The Markdown report is for reading. Top-level attention reports available with generatedAt, unconfigured for an absent file, or unavailable for invalid input. Each matched channel exposes attention with measured counts, optional ctrPct and ret30Pct, and flags. The desk prefers channel totals. It sums counts only for complete published sets and never averages percentages across posts. The ledger time can be later than the measurement time.

AI_BLIND_SPOT, FORMULA_FATIGUE and PRE_LAUNCH_PERFECTIONISM_ALERT are advisory. If viewer checks refute every decided prediction, derivedFlags identifies the extra AI_BLIND_SPOT warning separately from the producer's analysis. Pending checks are excluded. The API omits notes, source paths, unpublished titles and raw records.

When a batch file includes health, its status and circuit_open govern. The counts, dates and number of batches must agree with the reported window. Certified resets exclude batches through overhaul_after_date. POST_OVERHAUL_PROBATION can have no runs yet. latestBatch shows the newest contributing date and first and final counts. Older files without health retain the rolling calculation described above.

Only a missing configured live yield file can use the optional snapshot, a saved channel-health response matched by exact channel ID. The desk labels this source snapshot and shows its file time. An invalid live file reports UNKNOWN. Missing optional inputs never require a network connection.

## Additional retirement rules and channel filters

An operator can set `killedConceptsLocal` to a private supplemental registry in the same format. It adds restrictions to the primary list and its snapshot. If this extra file is configured, a missing or invalid copy suspends review. Refresh the private snapshot separately after changing the shared list.

A hash rule follows the exact bytes of an item, master or take even when its title, filename and ID change. Each channel scope still applies. Recoded files have different hashes. Supply the actual format, renderer, card template and overlay details with the source metadata so a new render can be checked. A filename alone cannot establish how an image was produced.

GET /api/inbox?channel=harbor selects an exact channel ID or a unique lowercase display label with punctuation and spaces replaced by hyphens. An unknown or ambiguous selection returns 404. The filter also applies to /api/channel-health. Withheld history requires archived=1 and has no active review actions or stream.
