---
'@kontourai/station-cli': patch
---

Listing or removing peers, resetting an environment, or rotating a credential
before the first start no longer leaves an incomplete Station folder. A peer
added before the first start remains available when Station starts.
