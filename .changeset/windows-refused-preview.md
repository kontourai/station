---
"@kontourai/station-cli": patch
---

On Windows the browser preview says "refused" when nothing listens on a port. Before it said "unreachable", because Windows takes about two seconds to refuse. The window no longer stands still during the check.
