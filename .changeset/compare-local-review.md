---
'@kontourai/station-cli': patch
---

Compare a local review with an upstream revision using `station plugin share --base=original --upstream=incoming`. The CLI now reads the original review directory without treating it as a Station home.

The restore preview explains when to wait for running turns. Updated Stations refuse review changes that would interrupt those turns.
