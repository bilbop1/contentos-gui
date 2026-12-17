# Connect a Facebook Page through the official Meta Graph API

The desk can post to your own Facebook Page through Meta's official Graph API. There is no monthly publishing subscription and no browser automation, so nothing here can trip Meta's bot detection. Out of the box the connector is **disconnected** and every call is a dry run that touches no network.

Status of this build: proven end to end against a local stand-in for the Graph API. It has not yet made a real call to Meta. Your first connection and first approved post are the live proof.

## The one-time setup, about two minutes of clicks

Meta renames its developer screens often. The labels below are the ones to look for.

1. **Create the app.** Open [developers.facebook.com/apps](https://developers.facebook.com/apps/) and choose **Create app**. Pick the use case for managing a Page and the **Business** app type. Any name works. Nobody else will ever use this app.
2. **Copy two values.** In the app dashboard open **App settings**, then **Basic**. Copy the **App ID** and reveal and copy the **App Secret**.
3. **Generate a login.** Open the [Graph API Explorer](https://developers.facebook.com/tools/explorer/). Choose your app, choose **Get User Access Token** and tick these four permissions:

   | Permission | Why |
   | --- | --- |
   | `pages_show_list` | Find your Page |
   | `pages_read_engagement` | Read the Page it posts to |
   | `pages_manage_posts` | Publish the post |
   | `pages_manage_engagement` | Add the first comment as the Page |

   Press **Generate Access Token**, approve the popup and tick the Page you want. Copy the long string it shows. It only lasts about an hour, so do the next step right away.
4. **Paste them into the desk.** Open **Search** in the top bar, choose **Connect Facebook Page (Meta Graph API)** and paste the App ID, the App Secret and that string. Press **Connect Page**. If your login manages more than one Page, pick one.

The drawer then reads **Connected · Dry run**. The desk swapped your one-hour login for a long-lived one, asked Meta for the Page's own credential (which does not expire) and sealed it on this machine. The pasted values are discarded.

## Before the first real post: switch the app to Live

This step is easy to miss. Meta's documentation says: "Any data generated while an app is in Development mode, such as test posts, can only be seen by role users." A post made while the app is in **Development** mode would be invisible to the public.

Use the mode toggle in the app dashboard toolbar to switch to **Live**. Meta asks for a privacy policy address under **Basic** first. No public App Review is expected, because the only person using the app is you, an admin of both the app and the Page. That expectation comes from Meta's documentation and is not yet proven here. After the first live post, open it in a private browser window to confirm that a stranger can see it.

## What is stored, and where

| Stored | Where | Protection |
| --- | --- | --- |
| App ID, Page ID, Page name | `data/secrets/meta-graph.json` | Local file, ignored by Git |
| App Secret, Page credential | Same file, sealed | Windows: encrypted for your Windows user (DPAPI) in a folder only that user can open. Other systems: owner-only file permissions, not encrypted |
| Every preflight, dry run, refusal and post | `data/connectors.sqlite` | Local file, ignored by Git. Never holds a credential |

No endpoint returns a credential, a prefix of one or its length. The drawer shows dots. **Disconnect** erases the stored file. To cut access on Meta's side as well, remove the app under your Facebook **Business integrations** settings or reset the App Secret.

Use the host computer to change settings or send a post. Keep local network access tight.

## What happens on approval

Choose **Draft / Hold** or **Auto-schedule**, then enable the choice for the named Page. The default selection is **Draft / Hold**, and the initial selection alone sends nothing. Only later approvals use the saved choice. Undo within five seconds to stop the transfer. Scheduled posts are at least 15 minutes ahead. Cancel from Decided up to a minute before the slot. Drafts stay unpublished. Changing the setting or disconnecting clears the opt-in. Approve cannot post immediately.

## Checks for a separate manual live post

All of these are enforced by the server, not just the screen:

1. A Page is connected and its last health check did not fail.
2. The post has an owner approval on record for the exact file. Approving a different take, undoing the approval or changing the file afterwards voids it.
3. The Operator Gate is clear. A held post cannot be approved or published.
4. The post is addressed to the connected Page by name. A post written for another account is refused.
5. The file is a real JPEG or PNG under 10 MB and still matches its SHA-256.
6. The server checks three separate confirmations in order. Each consumes a fresh challenge for this exact post and Page. The chain expires after two minutes.
7. The final request must have the one-use confirmation and a matching idempotency key. A repeated request cannot create a second post.

## How a manual live post goes out

In the Facebook Page drawer, expand **Public posting** and choose **Make Public...** beside an approved, unsent post. Check the title and Page. Cancel is selected first. Confirm three times to publish. Closing the dialog discards progress. See the [API details](API.md#meta-connector).

The photo goes up as a binary upload from the local file. No public address or tunnel is involved. As soon as Meta returns the post ID the first comment is posted as the Page, and the receipt records the post ID, the photo ID and the comment ID.

## Limits to know

- **Pinning.** The Graph API can post the first comment. It cannot pin it. Pin it by hand on the post.
- **Scheduling.** A scheduled time must be 10 minutes to 30 days ahead. The desk saves the first comment locally. Keep the desk running and the Page connected. It checks every minute after the slot and sends the comment once Facebook confirms the post is public. If the result is uncertain, check Facebook before adding anything yourself.
- **Formats.** This drawer handles photos, text and links. Use Publish in the episode workspace for Facebook video drafts.
- **Instagram.** Scaffolded on the same client and reachable from no route. Instagram takes media by public address or resumable upload, so it needs its own design before it can post.
- **Unknown outcome.** If the connection drops mid-upload the post may or may not exist. The key stays locked and nothing is retried until someone checks the Page.
- **Health.** The Page credential does not expire, but Meta invalidates it if you change your Facebook password, lose your role on the Page or reset the App Secret. **Test token** in the drawer asks Meta directly.

## Troubleshooting

| Message | Fix |
| --- | --- |
| Meta refused the connection | The one-hour login expired or was copied short. Generate a new one in the Explorer |
| Missing permissions | Tick the named permissions in the Explorer and generate again |
| This login manages no Page the app can see | Tick the Page in the Facebook popup |
| This post is addressed to another account | The post's account and the connected Page differ. Fix the post or connect the right Page |
| An earlier attempt is in flight or has an unknown outcome | Look at the Page first. The lock is deliberate |
