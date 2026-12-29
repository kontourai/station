---
---

Before it replaces any file, a Windows app update now looks whether the app or Station's own server is still running, and waits up to 40 seconds for the server to end. If one is still there, the installer offers Retry or Cancel, and Cancel changes nothing. Before, an update could stop half-way with "Error opening file for writing" and leave files of two versions. That can still happen if you open Station while its files are being replaced.
