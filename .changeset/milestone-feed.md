---
"@kontourai/station-contracts": minor
"@kontourai/station-sdk": minor
"@kontourai/station-cli": minor
---

Add the milestone feed (#5868), behind the `milestone-feed` Feature Preview. `station milestones --project=<slug> [--follow] [--interval] [--after] [--limit] [--json]` lets the Station's operator learn which of their own chats ended a turn or need a person. It is a read you repeat: Station answers each read at once from its event record and holds nothing open, and `--follow` asks again after a pause. `@kontourai/station-sdk/client` adds `listMilestones` and `followMilestones` (an async iterator over it); `@kontourai/station-contracts/milestone-feed` adds the `Milestone` row (a kind, a Session, an optional conversation and a time; no text, no turn id), the page shape, limits and parsers. Only the operator reads it, on a self-hosted Station; any other credential is refused. Pull request feedback is not in the feed.
