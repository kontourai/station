---
'@kontourai/station-shared': patch
---

A tool call whose approval was denied, cancelled or retired by its turn's end
now records when that happened as its `completedAt`, so a settled tool group
that includes it shows its duration again.
