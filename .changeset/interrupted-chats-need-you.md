---
'@kontourai/station-contracts': patch
---

A chat whose turn a restart cut off now reads "Interrupted" and "Needs attention" in every list. Its session is closed when Station stops, and the shared rule took every closed session for finished. The session summary carries `interruptedBy.restartId`, the same for every chat one restart cut off.
