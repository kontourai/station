---
'@kontourai/station-contracts': minor
'@kontourai/station-connect': minor
'@kontourai/station-cli': minor
---

Approving a new device leaves **Run commands** and **Skip approval prompts** off
unless somebody ticks them, names them with `--scope`, or put them in the
pairing code. An older app that approves without naming permissions leaves them
out too. Your own device that may open a terminal can do both either way, and
the approval says so.
