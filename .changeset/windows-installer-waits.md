---
---

A Windows app update waits up to 40 seconds for Station's own server to end before it replaces any file. If the server is still there, the installer offers Retry or Cancel and leaves the installed version as it was. Before, an update could stop half-way with "Error opening file for writing" and leave files of two versions.
