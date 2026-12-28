---
'@kontourai/station-contracts': minor
---

Work that a restart cut off stays under Needs you until its chat is continued,
written in or marked done, also after an orderly restart. Opening the chat is not
enough. The Inbox, Home, the chat and the alert on a phone say in the same words
whether Station restarted while it was running or before you answered, or the agent
stopped. Adds
`isRecordedInterruption`, `canMarkAttentionItemDone` and
`NeedsInputAttentionItem.interrupted`.
