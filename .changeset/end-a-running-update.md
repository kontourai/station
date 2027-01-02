---
'@kontourai/station-cli': patch
---

`station service recover --use=earlier` ends an update that still runs and goes
back to the data from before it. An update that keeps moving on goes back after
four hours in all. The command refuses
when the service you name isn't the one whose update it would end.
