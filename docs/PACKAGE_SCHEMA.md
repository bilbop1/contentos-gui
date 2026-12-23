# Upload packages

Put `package.json` beside the review file. In a directory with several posts or videos, use `<media stem>.package.json` per item, such as `river.package.json` for `river.mp4`. A named file takes precedence. Use UTF-8 and replace the file atomically. The adapter reads it again on refresh and the Desk checks again before accepting approval. Keep all real packages private.

```json
{
  "sha256":"REPLACE_WITH_FINAL_FILE_SHA256",
  "title":"Crossing the river",
  "description":"A ferry crosses the river at dusk.",
  "tags":["ferry","river crossing"],
  "categoryId":"22",
  "madeForKids":false,
  "thumbnail":"river-cover.png",
  "pinnedComment":"Which bank were you on?",
  "cutVerdict":{"receiptSha256":"REPLACE_WITH_CUT_RECEIPT_SHA256"},
  "packagingVerdict":{"receiptSha256":"REPLACE_WITH_PACKAGING_RECEIPT_SHA256"},
  "musicLicense":{"receiptSha256":"REPLACE_WITH_MUSIC_RECEIPT_SHA256"},
  "voiceStatus":"final",
  "readyForOwner":true
}
```

Use the lowercase SHA-256 of the final upload original, including for a paired master. A verified preview and master must still match. Any change to the upload bytes, thumbnail, caption or other upload fields requires fresh approval. A separately exported cut must enter review as its own file.

Use a JPEG or PNG inside the package directory up to 2 MiB. The desk checks bytes and locks the image hash. You can also provide `{"file":"river-cover.png","sha256":"..."}`. Only use `"thumbnail":"poster","posterApproved":true` for an explicitly approved frame with a fixed, in-range adapter `posterAt` in seconds. Shorts still require a cover decision, but the thumbnail upload is skipped. Finish the cover in the YouTube app, and add cards and end screens in Studio. The pinned comment is preparation copy and stays local.

For a locked picture waiting only on narration, set `pictureLocked` to true and `voiceStatus` to `guide_voice_pending_swap` and include optional `script.txt` and `Audacity-labels.txt` beside the media. The desk asks for the take and blocks approval until the final recording is in the verified cut.

## Video evidence

An independent verifier deposits records under `verifier-receipts/` in the private app data directory. This directory is trusted. Only the verifier should write there. ContentOS GUI checks consistency and hashes. The verifier authenticates reviewers, checks source media, identifies the strongest rival and enforces additional channel rules. Packages cannot supply paths or embed ballots. Name each file with the lowercase SHA-256 of its exact UTF-8 JSON bytes plus `.json` (256 KiB maximum). Each reference contains only `receiptSha256`. Adapter and disk packages require the same media digest.

Every record has `contract: "video-v2"`, `kind`, the full inbox ID as `item`, and different `writer` and `verifier` IDs. Use lowercase ASCII identifiers starting with a letter or digit, with optional dots, underscores or hyphens, up to 96 characters.

- A `cut` binds `scope: "master"`, `masterSha256`, `encodeSha256`, `derivation` and the complete `frames` count. The judged encode is the review file. Use `original` for identical bytes or `paired-review` for the independently pinned preview paired with the upload original. Both must have the same frame count.
- A `packaging` record binds `payloadSha256`. Use `packagingHash` in [video-proof.mjs](../server/video-proof.mjs) with the normalized post and review hash. The payload includes platform, account, trimmed title and description, ordered tags, category, audience, cover, comment and related video ID. A cover is the image digest or the exact review hash and frame time. Evidence references are excluded.
- A `music` record requires `masterSha256`, the post's `platform`, `cleared: true`, a `licenseId` and an `evidenceSha256` matching the document stored alongside it as `<evidenceSha256>.license` (4 MiB maximum). A matching on-disk verdict can also supply the music reference.

Both comparisons require `blind: true`, `unresolvedSplit: false`, `criticalVeto: false`, `strongestSha256` and a nonempty `pairs` array. Each pair identifies `reviewer`, `opponent`, `opponentSha256`, `subjectSha256` (encode or payload), `criticalVeto: false` and both picks. A win has `ab: "A"` and `ba: "B"`. Reversed picks lose. Two `neither` picks also lose. A split, veto, duplicate reviewer/rival or missing order holds the item. Require two distinct non-writer reviewers, at least 60% strict wins and a majority against the strongest rival.

For videos, a matching `BLIND-COUNCIL-VERDICT.json` can list specific problems in `blockingIssues`, an array of strings. Pin its `sha256` to the upload original. ContentOS GUI shows those notes in review and Publish. They cannot replace any of the three receipts. Changing the notes invalidates an open draft confirmation.

Each cut pair also records `framesReceived`, `continuous: true`, `audioOn: true`, `omissions: 0` and a `calibration` object with `samePicture: true`, the alternate `mutedSha256`, `ab: "A"` and `ba: "B"` for a successful sound check. See the fictional fixture in [inbox.test.js](../tests/inbox.test.js). The approval signature covers the contract, receipt digests, payload and both media hashes.

## Facebook posts

A Page may keep a different public name during a rename. Set the adapter's `post.pageId` or put a private mapping such as `{"New Brand":"12345"}` in `meta-page-aliases.json` under the app data directory before startup. An explicit ID takes precedence. Matching a destination never unlocks it.

For Facebook Page photos and text, use the same file convention with `sha256`, `caption`, `rights:"pass"`, `attributionRequired`, `pinnedComment` when attribution is required, `blindCouncilVerdict` and `readyForOwner`. The adapter supplies the Page name and whether this is a text post. For text, pin the source card. Photo posts require a JPEG or PNG. Required credits must be present before approval. Scheduled first comments wait in private SQLite. Once a minute the desk checks that the Page story is public before sending the saved comment once.
Cancellation removes it. Check Facebook before acting on an uncertain result.

For these non-video posts only, a lead records `pass` or `win` after comparing the post against real competition blind. A separate `BLIND-COUNCIL-VERDICT.json` or `<media stem>.BLIND-COUNCIL-VERDICT.json` may supply the verdict, with `{"verdict":"win","sha256":"..."}`. A contradictory or stale verdict blocks approval. The desk checks the recorded result. It does not independently judge creative work. Additional checks use `gate:[{"rule":"Photo credit","tone":"hold"}]`. A hold or failure keeps the item in Still cooking. Never ship private credentials with a package.

## What Approve does

The Desk and Watch wait five seconds. Undo cancels before saving. The decision includes the visible media hash and `packageHash` from `item.package.signature`. A changed package returns 409. Only a saved, matching approval starts work. A refresh, a reconnection and a restart cannot send old approvals. Use Retry on a waiting or failed decision. If a transfer may already have succeeded, check the platform before taking further action.

On approval, YouTube receives a Private video, Facebook Video receives an unpublished draft and TikTok receives an inbox upload. To choose one destination, approve without sending in Publish, then select a draft. Connecting an account later saves the waiting drafts from ordinary approvals only. It never sends a video approved without sending or one that is already posted. YouTube starts on Unlisted and also offers Private. A public upload is separate and needs three confirmations on the same approved cut and account. Existing drafts never become public through this action.

For Page photos and text, choose the approval setting in Accounts and enable it for the connected Page. Draft / Hold is selected by default. Auto-schedule reserves a slot at least 15 minutes ahead and spaces posts at least 3 hours apart. Cancel up to one minute before the slot. Draft / Hold saves an unpublished draft. Both choices persist across restarts. Changing the mode or disconnecting clears the opt-in. Immediate public posting always requires three confirmations.

## Saving an unfinished video

From Publish on the host computer, choose Unlisted or Private and use **Post Unlisted draft anyway** or **Post Private draft anyway**. Review the destination and unfinished checks, then confirm once. Anyone with an Unlisted link can watch. Subscriber notifications stay off. A hold can stay in place. Approval, public posting, scheduling and the other destinations stay locked. A sent-back or already posted cut is ineligible.

The client requests a single-use confirmation from `POST /api/publish/check` with `overrideIncomplete: true`, `visibility`, `sha256`, `packageSignature` and the exact `missing` list alongside the video and destination. It sends the same fields with `consent: true` and `confirmToken` to `POST /api/publish`. The private `draft_overrides` table records the owner confirmation and skipped checks against the upload job. This leaves the review decision and evidence untouched.

Provider references include the [Meta v25 Page API](https://github.com/facebook/facebook-python-business-sdk/blob/25.0.0/facebook_business/adobjects/page.py), [photo options](https://github.com/facebook/facebook-python-business-sdk/blob/25.0.0/facebook_business/adobjects/photo.py), [YouTube video fields](https://developers.google.com/youtube/v3/docs/videos) and [thumbnail upload](https://developers.google.com/youtube/v3/docs/thumbnails/set).

## Optional creative comparison

Include these fields in a package bound to the exact media hash.

~~~json
{
  "competitor_recipe": {
    "verified": true,
    "source": "Harbor Birds, Crossing the bay",
    "checked_at": "2026-01-04T15:00:00Z",
    "result": "85,000 views",
    "borrowed_mechanics": "Open at water level",
    "upgrades": "Hold one unbroken view through the full crossing"
  },
  "viral_edge_vs_rival": "The finish line stays visible during the entire chase",
  "anti_clone_genome_id": "crossing-04"
}
~~~

The card displays the producer's recorded comparison in creativeProof. It does not fetch a rival, independently verify views, compute structural uniqueness or replace blind review. Missing fields appear in doctor and channel diagnostics. The desk omits stale receipts, unverified recipes and private fields. The comparison cannot grant approval or remove a hold.

A producer can instead supply a passing checks.competitor_recipe_and_gravity record with source_url, observed_date, views, borrowed_mechanics and upgrades in competitor_recipe. Structured viral_edge_vs_rival records carry rival_ref, why_this_beats_rival and scroll_stop_hook. A genome_sha256 can supply the structure ID. A contradictory check suppresses the comparison.
