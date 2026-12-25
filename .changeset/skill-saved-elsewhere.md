---
'@kontourai/station-contracts': minor
'@kontourai/station-sdk': minor
---

Reading a skill returns its `revision`. Saving with `expectedRevision` is
refused with `skill-changed` when a newer version was saved in the meantime.
