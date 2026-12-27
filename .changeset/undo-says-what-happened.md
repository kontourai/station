---
'@kontourai/station-sdk': minor
---

Deleting or moving a Board also takes `requestScope` and `keepalive`, so the
write goes to the Station it was decided on and can outlive the page. Requests
accept `keepalive`.
