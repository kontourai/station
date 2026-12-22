---
'@kontourai/station-contracts': minor
'@kontourai/station-shared': minor
---

Claude reads a message you send while a command or subagent is running: after
three seconds the running work moves to the background and keeps going. When
Codex loses its connection part-way through a reply and writes it again, the
abandoned text is removed. It is recorded as a `content.text-discarded` event.
