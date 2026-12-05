---
"@kontourai/station-contracts": minor
"@kontourai/station-sdk": minor
"@kontourai/station-cli": minor
---

Add the milestone feed (#5868), behind the `milestone-feed` Feature Preview. `station milestones [--follow] [--project] [--after] [--limit] [--json]` follows turns that ended, chats that need a person, pull request feedback that is waiting and scheduled runs that settled, across every chat you may read. `@kontourai/station-sdk/client` adds `readMilestones` and `streamMilestones`; `@kontourai/station-contracts/milestone-feed` adds the `Milestone` shape (ids and times only), its kinds, limits and parsers. The feed is bounded and kept in memory: a reader that falls behind, or returns after a restart, is told it missed milestones.
