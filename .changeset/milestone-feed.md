---
"@kontourai/station-contracts": minor
"@kontourai/station-sdk": minor
"@kontourai/station-cli": minor
---

Add the milestone feed (#5868), behind the `milestone-feed` Feature Preview. `station milestones [--follow] [--project] [--after] [--limit] [--json]` lets the Station's operator follow turns that ended, chats that need a person and pull request feedback that is waiting, across their own chats. `@kontourai/station-sdk/client` adds `readMilestones` and `pollMilestones` (an async iterator that follows by polling); `@kontourai/station-contracts/milestone-feed` adds the `Milestone` shape (ids and times only), its kinds, limits and parsers. The feed has one reader, the Station's operator, by poll, on a self-hosted Station: it holds only the operator's own chats and any other credential is refused. It is bounded and kept in memory: a reader that falls behind, or returns after the feed started over, is told it missed milestones. A milestone has no position and a cursor is opaque.
