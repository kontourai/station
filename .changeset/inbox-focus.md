---
'@kontourai/station-contracts': minor
'@kontourai/station-sdk': minor
---

The Inbox is one page: what needs you, what is running, and what finished with
its result. Every "Needs you" number now also counts chats and automations that
failed, until you open, continue or finish them on any device. Failures from
before the update do not count. Tasks that are blocked, up for review or ask a
question count too, once each. A follow-up that is due appears there while the
Work map preview is on.

The list of recent pop-up messages is gone. With quiet alerts, Station still tells
you when something you did failed.

Adds `isAttentionRequest`, `isKnownAttentionKind`, `OPT_IN_ATTENTION_KINDS`,
`AttentionItemBase.earlier`, `FollowUpDueAttentionItem`,
`TaskWaitingAttentionItem`, `taskWaitsFor`,
`AttentionProjection.automationsNeedingYou`, `automationNeedsPerson`,
`isFollowUpDue` and `turnFilesChanged` to the contracts, and
`@kontourai/station-sdk/session-digest`. `isNeedsYouAttentionItem` now decides
what counts; use `isAttentionRequest` for entries that wait for an answer.
