---
"@kontourai/station-cli": patch
---

With Nearby discovery and Dynamic HTTPS routes on, Station no longer starts the `tailscale` program twice every five seconds. Once its address stays the same it asks once a minute, and at once after Station itself changed the Tailscale Serve mapping.
