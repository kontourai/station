---
"@kontourai/station-contracts": minor
"@kontourai/station-sdk": minor
"@kontourai/station-cli": minor
---

Add the milestone feed (#5868), behind the `milestone-feed` Feature Preview. `station milestones [--follow] [--project] [--after] [--limit] [--json]` follows turns that ended, chats that need a person, pull request feedback that is waiting and scheduled runs that settled, across every chat you may read. `@kontourai/station-sdk/client` adds `readMilestones` and `pollMilestones` (an async iterator that follows by polling); `@kontourai/station-contracts/milestone-feed` adds the `Milestone` shape (ids and times only), its kinds, limits and parsers. The feed answers a person's own credential, by poll, on a self-hosted Station. It is bounded, kept in memory and partitioned by owner: a reader that falls behind in its own chats, or returns after the feed started over, is told it missed milestones. A milestone has no position and a cursor is opaque.
