---
"@kontourai/station-contracts": minor
"@kontourai/station-sdk": minor
---

A fork can be recorded as a side chat of its source. `forkConversation` takes an optional `relation: 'side-chat'`, and the fork answer, `ConversationForkProvenance` (now also carrying `branchPointTurnId`, `sourceSessionId` and `continuation`) and the `conversation.forked` runtime event carry it back as `relation`. A Station accepts it only while its Side chats preview, `SIDE_CHATS_PREVIEW`, is on, and refuses it otherwise with `feature_preview_disabled`. A fork without `relation`, and every fork recorded before it, is an ordinary fork.

A side chat is recorded on the side chat itself: nothing is appended to its source's stream, so the source's events, history time and archive state stay as they were, and the source's list of forks is read from the side chats' own records. A side chat is one level deep and stays in its conversation's Project: asking one of a side chat is refused with `CONVERSATION_FORK_REFUSAL_CODES.sideChatOfSideChat`, one in another Project with `.sideChatOtherProject`, and a 51st on one conversation with `.sideChatLimit`. A side chat's link is shown only to a reader who may read both ends. A fork key already used for a fork of the other kind is refused with `CONVERSATION_FORK_REFUSAL_CODES.idempotencyConflict`.
