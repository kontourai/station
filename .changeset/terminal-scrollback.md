---
'@kontourai/station-sdk': patch
---

`TerminalView` scrolls back at least 5,000 rows at any width. It used the
engine's default before, which kept about 2,000 rows on a phone and 450 at 200
columns.
