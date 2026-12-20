---
"@kontourai/station-cli": minor
---

`station registry install <id>` now previews the registry entry, prints what
it requires and contributes, and installs only after an approval (`--yes`, or
an interactive yes), carrying the operator's decision bound to the previewed
content digest and permission revisions. Entries that contribute code no longer
fail for lack of a decision.
