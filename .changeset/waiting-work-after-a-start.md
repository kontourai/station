---
'@kontourai/station-cli': patch
---

An automation that was due while Station was off runs when Station is back.
Before, it could start a moment too early, fail with "Station could not send
this message" and never run. Waiting messages, check-backs and results of
delegated work now wait for the same moment.
