---
'@kontourai/station-contracts': minor
'@kontourai/station-shared': minor
'@kontourai/station-sdk': minor
'@kontourai/station-cli': patch
---

Claude reads a message you send while a command or subagent is running. After
three seconds the running work moves to the background and keeps going, and
stopping the turn stops it too. Messages other agents send into a running chat
work the same way.

When Codex loses its connection part-way through a reply and writes it again,
the abandoned text is removed. It is recorded as a `content.text-discarded`
event; clients from before this release still show both attempts. `station chat`
no longer ends with an error while Codex reconnects.
