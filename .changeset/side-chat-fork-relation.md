---
"@kontourai/station-contracts": minor
"@kontourai/station-sdk": minor
---

A fork can carry a side chat marker. `forkConversation` takes an optional `relation: 'side-chat'`, and the fork answer and the fork provenance (`ConversationForkProvenance`, which now also carries its optional `branchPointTurnId`, `sourceSessionId` and `continuation`) return it as `relation`. A side chat is an ordinary fork with that marker, and everything else about it is any fork's. A Station accepts the marker only while its Side chats preview, `SIDE_CHATS_PREVIEW`, is on and only on a person's own request (an agent credential that sends it is refused, and its ordinary forks are not), and refuses it otherwise. It returns the marker beside fork provenance on the conversation list rows and in the conversation point read, and only while the preview is on; `read_conversation` and every other read never carry it. A side chat is saved under an ordinary fork's title. A fork without `relation`, and every fork recorded before it, is an ordinary fork.

A side chat is recorded on the side chat itself: no fork fact is appended to its source's stream, so the source's events, history time and archive state stay as they were. A side chat is one level deep: asking one of a side chat is refused with `CONVERSATION_FORK_REFUSAL_CODES.sideChatOfSideChat`, and a 51st on one conversation with `.sideChatLimit`. A fork key already used for a fork of the other kind is refused with `CONVERSATION_FORK_REFUSAL_CODES.idempotencyConflict`.
