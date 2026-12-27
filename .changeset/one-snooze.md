---
'@kontourai/station-contracts': minor
'@kontourai/station-sdk': minor
---

Snoozing a chat or Task on Home, in the chat list or in the Inbox is now one
snooze. It is kept on your Station, holds on all your devices and lowers every
"Needs you" number; waking it anywhere brings it back everywhere. Snoozes you
already have are kept, and the later time wins. A new question or failure ends a
snooze at once; a finished answer does not. Until then the chat sends nothing to
your phone or computer.

A pinned chat or Task is pinned on all your devices too. Pins from a browser move
to your Station with the time you made them.

Adds `taskWorkKey` to the contracts, `keepsTasks` and `pins` to
`ConversationWorkState`, and a pin change to `setConversationWorkState`.
