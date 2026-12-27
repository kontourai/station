---
'@kontourai/station-sdk': patch
---

**Changes** works in repositories of any size. It refused every folder with more
than 4,096 files or 128 subfolders in one place, or 16,384 files together. What
doesn't fit is named in `undrawn`, changed files included, with a reason in
`undrawnReasons`. While an agent writes there, Station reads again instead of
showing an error, and says `changing` when that never ends. `unnamed` counts
files whose name is no text.
