# Cut status in ContentOS GUI

The Desk, editor and upload checks use the same append-only table in the private desk database. Each row identifies one inbox item and the SHA-256 of the exact review file. A matching upload original is recorded alongside it. An upstream note requests work even if delivery is still pending. The note's delivery receipt is separate.

## Reading and changing a cut from the host

Use the local server on 127.0.0.1. These two routes refuse forwarded requests.

- GET `/api/item-states` returns `version` and `items`. Each current video includes `itemId`, `projectId`, `sha256`, `state`, `label`, `reason`, `updatedAt` (Unix milliseconds), `updatedBy`, `activeWorker`, `blocked`, `rejected` and newest-first `history`. Add `?refresh=1` after replacing media to rebuild the catalog immediately.
- POST `/api/item-state` with JSON. Copy the exact `itemId` and `sha256` from the read. Supply `state`, a short `reason` (up to 240 characters), optional `updatedBy` (owner, lead or verifier) and optional `activeWorker` (up to 60 characters). Use a public-facing role for the worker. Keep private details out of both strings.
- A successful write returns the current cut with its history. A 409 means the file changed or the requested transition would reopen a blocked cut. Read again and check the file before doing anything else. Never transfer an old decision to the latest file automatically.

Use `working` for a requested change and `rejected` for a send-back. A rejected cut can be shown as working while the replacement is made. Both states permanently block those bytes for that item. Only a different review file can return to `ready`. A new preview paired with a rejected original still cannot upload. Replacing media must also satisfy the existing catalog checks. Update the adapter's expected hashes when it pins files.

`approved` and `posted` describe completed work. Writing a status grants no upload consent. Platform drafts do not count as published. The uploader still requires a matching owner decision, account checks and explicit confirmation.

Visible tabs check a small revision every 1.5 seconds. A status change preserves the player and unsent edit notes. If the actual file changes, reopen the new cut before deciding. The editor keeps earlier decisions in Cut history.
