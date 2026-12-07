---
"@kontourai/station-contracts": minor
"@kontourai/station-sdk": minor
"@kontourai/station-cli": minor
---

Add the milestone feed (#5868), behind the `milestone-feed` Feature Preview. `station milestones --project=<slug> [--follow] [--interval] [--after] [--limit] [--json]` lets the Station's operator learn which of their own chats ended a turn or need a person. It is a read you repeat: Station answers each read at once from its event record and holds nothing open, and `--follow` asks again after a pause. `@kontourai/station-sdk/client` adds `listMilestones` and `followMilestones` (an async iterator over it, with an interval from 1000 to 3,600,000 ms and a 30 s deadline on every read); `@kontourai/station-contracts/milestone-feed` adds the `Milestone` row (a kind, a Session and a time; no text, no conversation, no turn id), the page shape, limits and parsers. A turn is one row, even when a Stop is followed by the engine's own cancelled completion. Only the operator reads it, on a self-hosted Station; any other credential is refused. It covers the events still in Station's live record, and pull request feedback is not in it.
