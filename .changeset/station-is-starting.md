---
'@kontourai/station-cli': patch
---

A Station that is starting says so and opens by itself, instead of showing
"Reconnecting". A start with much to restore is no longer ended while it moves
on. One that stands still is ended, and the page, `station doctor` and
`station service status` name the step. Commands that need a Station's identity
wait for one that is starting.
