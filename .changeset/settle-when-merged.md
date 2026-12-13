---
"@kontourai/station-sdk": minor
---

`getConversationWorkState` can now return `autoSettled`: per chat, when the host settled it because its pull requests merged (the `settle-when-done` Feature Preview, self-hosted hosts only). That settlement stands while the value equals the chat's `settled` time. The field is absent with the preview off.
