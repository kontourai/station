---
'@kontourai/station-contracts': minor
'@kontourai/station-sdk': minor
---

A chat no longer stays blocked after its engine fails to start. When nothing of
the failed start is left running, the next message starts the engine again.
Otherwise the send is refused with `session_start_held`, and a person can resend
it with `startAgain` to continue the chat from its own history.
