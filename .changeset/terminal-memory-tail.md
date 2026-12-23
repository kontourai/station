---
'@kontourai/station-sdk': patch
---

`TerminalView` says "Some earlier output is no longer kept." when the host
resets a session because output it had yet to show was dropped. Before, the
screen was only cleared.
