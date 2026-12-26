---
'@kontourai/station-sdk': patch
---

A Task agent request that Station already has with other content now returns `kind: 'refused'` with `reason: 'conflict'` instead of throwing an HTTP error.
