---
"@kontourai/station-contracts": minor
---

Remove `prerequisite: 'first-run-completed'` from `StarterWorkCatalogEntry` (`@kontourai/station-contracts/starter-work`). A Starter launch no longer waits for the home's first-run decision, because Home no longer has a first run to complete; only the Agent's readiness gates it. Compatibility: a client that read `prerequisite` from `GET /api/starter-work` sees the field absent. The field had a single value, and no Station client reads it.
