---
'@kontourai/station-cli': patch
---

The list of skills stays complete while Station reads them again. Before, it was
empty for a moment after every change to a skill, and an agent saved at that moment
could lose a skill until it was saved again.
