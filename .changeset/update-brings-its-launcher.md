---
'@kontourai/station-cli': patch
---

An update of a Station service now brings its own update launcher, which runs
from the service's next start. When it does not work, the one before takes over
by itself. Before, only `station service install` replaced it.
