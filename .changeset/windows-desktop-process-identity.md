---
"@kontourai/station-shared": patch
---

Use the packaged native process identity helper on Windows desktop to avoid cold PowerShell startup failures after updates. Desktop startup retries its own parent identity with a bounded budget while preserving short, fail-closed checks of foreign lock owners.
