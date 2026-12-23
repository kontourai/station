---
"@kontourai/station-sdk": patch
---

Read personal chat snoozes through `getConversationWorkState` and conditionally snooze or wake a chat with `setConversationWorkState`. A chat snooze is kept with the chat on the Station, so it follows the chat to each of your devices. It is separate from an Inbox snooze, which applies only to the device sign-in that made it.
