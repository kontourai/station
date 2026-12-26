---
---

Station starts without voice when another program has the voice port, says so,
and turns voice on by itself once the port is free. `station environment show`
and `station environment credential show` only read: on a Station that never
started they no longer create an identity, which kept the first saved Station
from being stored. Homes where that already happened can save Stations again.
