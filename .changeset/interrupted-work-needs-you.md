---
'@kontourai/station-contracts': minor
'@kontourai/station-sdk': minor
'@kontourai/station-shared': minor
'@kontourai/station-cli': patch
---

Work that a restart cut off stays under Needs you until its chat is continued,
written in or marked done, also after an orderly restart. Opening the chat is not
enough. The Inbox, Home, the chat, the alert on a phone and `station sessions wait` say
in the same words whether Station restarted or the agent stopped, before you answered
or while the work was running. Adds `isRecordedInterruption`,
`canMarkAttentionItemDone`, `NeedsInputAttentionItem.interrupted`,
`INTERRUPTION_SENTENCES`, `OrchestrationSessionSummary.interruptedWork` and
`interruptedTurn.work` in the wait's answer.
