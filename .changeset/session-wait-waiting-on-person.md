---
'@kontourai/station-cli': patch
'@kontourai/station-sdk': patch
---

`station sessions wait` carries the wait route's `waitingOnPerson` when a
running Session is blocked on an unanswered approval or question, names
those requests on stderr, and keeps its exit codes. The SDK's
`SessionWaitAnswer` types the field.
