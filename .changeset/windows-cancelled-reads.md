---
"@kontourai/station-cli": patch
---

On Windows the desktop app ends a cancelled request at once, also when the other Station is frozen or the network is gone. Before, such a request could keep its place until its time limit, and a live stream without one until the app was closed.
