---
'@kontourai/station-contracts': patch
---

A session summary whose latest turn ended on a process-level error now carries
that error's own `lastTurnTerminalSequence`, with no terminal turn id, so
clients order it by the host's sequence instead of by time.
