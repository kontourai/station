---
'@kontourai/station-contracts': patch
---

If you pick a saved Claude or Codex account, Station now uses that account, also
when an API key is set in the shell it was started from. Claude usage limits
ignore spent extra-usage credits when working out the reset time, and a stopped
Claude gets time to exit before it is killed.
