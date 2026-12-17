# ContentOS GUI episode workspace

Open a video channel in the rail to see its episodes. The address carries the channel choice. All channels clears it. Use the star to pin a channel and the half-circle to switch themes. Calendar shows seven days in Central time. It also shows brands with dated drafts even if they have no review cards.

Watch & decide, Edit & yap and Publish share one player. A review decision concerns the original source. Edits preview on the timeline. For an edited upload, export first, choose Use for upload beside that export, then open Review this file. A draft or a private video still leaves the computer. Marking a cut ready never transfers anything.

## Voice

Auto stays selected across pauses, reloads and episode changes. On the desktop it uses the installed timed recorder. The existing countdown follows an actual watch. Apply now submits early. Hold to talk captures the press through release, including a cancelled pointer. Click to talk uses two clicks. Held notes refer to the frame just before the press to allow for reaction time. Off or leaving the editor cancels an unfinished manual selection.

The desktop window reader never advances the recorder's New cursor. The dock shows the recognized phrase as soon as the server has it. There are no guessed intermediate words. Speech detection lowers playback in Auto. Either manual mode lowers playback by 16 dB. A match to the source script may be held for review. Choose Dismiss or Use as notes. Use headphones for clips without a matching script. A mic level alone cannot identify a speaker.

A browser without the desktop recorder needs microphone permission after a voice action, MediaRecorder, and local Python with faster-whisper and its base.en model already cached. The server does not download a model. Browser Auto keeps a three-minute window. Apply before it rolls over to keep the current notes. Rollover alone never submits audio. The browser sends the recording to this desk for transcription. Raw audio is not written to the project. Recognized notes can be saved locally or routed to the configured team when the request needs work beyond the editor.

## Optional video connections

A fresh installation has no app credentials and makes no provider calls. Only the loopback desk accepts connection or upload actions. Configure apps in the ignored local/oauth-apps.json file on the host. Restart the supervisor's Node child after changing this file. Never put provider details in a tracked file.

Each top-level key names one app. The optional accounts maps use local channel IDs as keys and provider account IDs as values. A configured destination is checked again before upload.

| App | Local settings | Default delivery |
| --- | --- | --- |
| youtube | clientId, clientSecret if required, optional accounts | Private video |
| facebook | clientId, clientSecret and pages mapping each channel to one Page ID | Unpublished Page video draft |
| tiktok | clientId, clientSecret, optional accounts | Creator inbox for completion in the app |

Register the exact loopback URL for each provider. For the default port it is http://127.0.0.1:4178/oauth/youtube/callback with the platform segment changed to facebook or tiktok as appropriate. The provider must support the redirect, permission set and app type. Tokens are encrypted per account in the local SQLite store. On Windows, DPAPI wraps the vault key for the current user. Other hosts use an owner-only key file. Disconnect removes the local grant and retains the account binding. It does not revoke access on the provider.

Check before uploading hashes the chosen file and issues a short-lived confirmation only for a connected destination and approved source. Exports made before source, output and timeline hashes were recorded need a fresh export. A new upload requires a review check box and an explicit send. Public posting on YouTube and Facebook additionally requires typing the channel name twice, once to arm and again to confirm the exact file and settings. Arming expires after 30 minutes or on restart. Individual checks expire after two minutes. TikTok never receives a public post request. Instagram and X are unavailable.

If the platform may have received an upload and the response is missing, the local record remains outcome_unknown across restarts. Check the platform directly. There is no automatic retry for that file and account. An accepted response identifies the provider's receipt. Processing or public visibility may still be pending.

## Verification and boundaries

The static comparison favored channel grouping, stable media elements and pinned actions. A reference implementation that shares a video between tabs informed the player lifetime. Automatic posting and automatic approval were excluded. The reference project was never run. The independent visual comparison used matching partial desktop views of the prior and revised editor. Both reviewers favored the channel list. The split episode result prompted matching titles and a larger preview control. In a second blind round, both orders favored the revised screen for channel and episode clarity. Both favored the prior screen for preview size in the default layout. Two of three visible criteria therefore passed both orders against the prior editor. Neither crop established publishing safety or full editing performance. The larger preview mode was outside the ballot.

Tests use generated fixtures, isolated local storage and simulated provider responses. The real provider grants and uploads require separate owner authorization and have not been exercised. The live desktop and phone-sized checks use background Edge at fixed viewport sizes. They do not prove real phone hardware or live microphone accuracy.

Implementation references include [Google installed apps](https://developers.google.com/identity/protocols/oauth2/native-app), [YouTube resumable upload](https://developers.google.com/youtube/v3/guides/using_resumable_upload_protocol), [Page videos](https://developers.facebook.com/docs/graph-api/reference/page/videos/), [TikTok Login Kit](https://developers.tiktok.com/doc/login-kit-desktop/), [inbox drafts](https://developers.tiktok.com/doc/content-posting-api-reference-upload-video) and [media transfer](https://developers.tiktok.com/doc/content-posting-api-media-transfer-guide).
