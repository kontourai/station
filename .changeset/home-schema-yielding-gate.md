---
"@kontourai/station-shared": patch
---

Add `ensureStationHomeSchemaAsync`, which waits for the Station home schema lock without blocking the event loop and stops waiting when its abort signal fires.
