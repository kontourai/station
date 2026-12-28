---
'@kontourai/station-contracts': minor
---

The engine capability matrix says that every engine you chat with takes a
person's commands: Station fills the command in and sends its text (the new
`message-text` delivery channel). An engine reached over ACP now gets the
filled-in text too, and `/engine:<name>` calls the engine's own command where
both have the same word.
