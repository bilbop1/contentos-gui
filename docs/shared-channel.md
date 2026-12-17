# Shared channel boundary

The channel maintainer owns the shared checkout. This release is a read-only consumer. It never pulls, pushes, launches a game, renders from the checkout or appends a review there. Local draft comments stay in this desk. The portfolio shows HEAD. The shared feed uses episode_id in episodes/*.json until the maintainer supplies the following channel contract.

- contentos/channel.json holds a public brand card.
- contentos/episodes/<episode>.json holds episode, source (informational only), cuts (array of lowercase SHA-256 strings).
- contentos/cuts/<sha256>.json holds hash, bytes, width, height, fps, seconds, label, author and createdAt. Import matching media locally to play it. Media bytes never go into Git.
- contentos/reviews/<sha256>/<author>.jsonl holds append-only objects with id, cutHash, frame, fps, seconds, optional x and y, text, status (open or resolved), optional replyTo and relinkedFrom, and at. Each author owns their file. Resolution is a new line referencing the original id.
- contentos/blind/<testId>/<author>.jsonl holds verdicts and hashes only. Handoffs go in contentos/handoffs/<date>-<slug>.md.

The core never exports competitor assets, account settings, private channels or absolute paths. Partner synchronization and author writes require a later change by the channel owner.
