---
'@kontourai/station-sdk': minor
---

`useAgentsQuery` looks again while an engine of a listed Agent has not answered
yet (`readiness: 'checking'`), and stops once it has.

After a sign-out, or a saved or removed engine key, that engine's Agents read
`checking` in the cached list at once, instead of what was true for the old account.
