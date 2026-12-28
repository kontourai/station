---
'@kontourai/station-contracts': minor
---

Work that waits for a usage limit isn't resumed once the device or Station it is
for has no access any more. That includes a guest account with its sign-in
disabled, and a Tailscale sign-in that is somebody else's once none of their
devices is left. Adds the outcome reason `access-ended`.
