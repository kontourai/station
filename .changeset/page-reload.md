---
'@kontourai/station-shared': minor
---

Add `@kontourai/station-shared/page-reload`. `pageReloads(window)` decides about every reload for a missing file that nobody pressed: only when the page itself can be fetched, never while typed text or a chosen file would be lost, three times in a run, and then once more when ten minutes are over or the network or the person is back.
