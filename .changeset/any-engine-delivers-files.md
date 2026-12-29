---
'@kontourai/station-contracts': patch
---

An agent on any engine (Claude Code, Codex, ACP) can hand over a finished file
with the new Station Control tool `declare_file`. Station keeps it with the chat,
as it does for its own engine's `declare_output`. `stationToolPhrase` words the
call, such as "Delivered report.html".
