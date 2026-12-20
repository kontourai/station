---
'@kontourai/station-cli': patch
---

`station import` refuses to create a tool server with the id `status`, which
is reserved for a Station route, with the same message the server gives. A
`status` tool server stored before the reservation still updates on import.
