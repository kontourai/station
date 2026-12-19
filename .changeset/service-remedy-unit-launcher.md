---
"@kontourai/station-cli": patch
---

`station service status` builds the reinstall command for a service that runs
a source checkout or an archive copy from that copy's own launcher instead of
the `station` on PATH, and gives no command, with a reason, for a unit it does
not recognize. When a stale manifest's unit home has no readable manifest, the
start, stop and uninstall refusal names the installed unit's ports, host and
allowed origins a reinstall from this home would not keep.
