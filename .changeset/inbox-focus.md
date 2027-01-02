---
'@kontourai/station-contracts': minor
'@kontourai/station-sdk': minor
---

The Inbox is one page: what needs you, what is running, and what finished with
its result. Every "Needs you" number now also counts chats and automations that
failed, until you open, continue or finish them on any device. A chat that a
restart cut off stays until you continue it, write in it or mark it done. Failures from
before the update do not count. Tasks that are blocked or up for review do not
count: Home and the Project show them. A follow-up that is due appears there while the
Work map preview is on.

An agent's question with choices is shown as a question, not as an approval, and a
connected engine goes by its own name.

The floating "Needs approval" button is gone: it lay on top of the page, and the
bell already says the same number. That number now pulses once when something new
needs you. It is red only when something that failed is among it.

Everything under **Needs you** is counted. Automations that Station can't run count
while that is so. A failure that is over stands under **Finished** with its time.
A chat counts once, however many things are open in it, and is one card that names
each of them. Every request in it keeps its own text and buttons, and the chat's
name opens it. A button that allows something takes no press while the list is
still moving. While Station can't be reached, requests can't be answered; words
in place of the buttons say so.

When somebody joins a Project with an invitation, its owner and the person who sent
the invitation see it under **For you**. It never interrupts.

The list of recent pop-up messages is gone. With quiet alerts, Station still tells
you when something you did failed.

A chat that asks something says **Question** everywhere: in the lists, in the open
chat, on Home, in the Inbox and in alerts. One that waits for you to allow or deny
something says **Needs approval**.

Adds `AUTOMATIONS_NOT_RUNNING`, `isAttentionRequest`, `readAttentionItem`, `NoticeAttentionItem`,
`AttentionItemBase.earlier`, `FollowUpDueAttentionItem`,
`automationsNeedingPerson`, `needsYouKey`,
`AttentionProjection.automationsNeedingYou`, `automationNeedsPerson`,
`isFollowUpDue` and `turnFilesChanged` to the contracts, and
`@kontourai/station-sdk/session-digest`. `isNeedsYouAttentionItem` now decides
what counts; use `isAttentionRequest` for entries that wait for an answer.

An entry counts only for someone who can act on it; `viewerCanAct: false` marks
one that waits for somebody else. The bell also lists the newest of "For you",
with a dot while one is new. Every notification leads to its place with one
press, and an engine that needs a sign-in is one entry with that step.
