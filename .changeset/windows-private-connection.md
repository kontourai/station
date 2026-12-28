---
"@kontourai/station-cli": patch
---

The Station app can use its private connection on Windows. With the preview "Private connection for the Station app" on, the app found its own Station unreachable there, because the file that names the port was not marked as this user's alone. If starting that connection fails on Windows, Station now waits five minutes before it tries again, instead of standing still at every check.
