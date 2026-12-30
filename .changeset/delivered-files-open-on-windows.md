---
'@kontourai/station-sdk': patch
---

`useSessionOutputInspection` keeps its query when Station answers 503, so a
caller can show why a delivered file could not be read and offer Retry. The
error's `code` is `session-output-changed` when the file was changed, moved or
deleted since the agent delivered it.
