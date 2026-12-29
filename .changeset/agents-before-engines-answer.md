---
'@kontourai/station-sdk': minor
---

`useAgentsQuery` and the engine, provider and model picker lists look again while
something in them has not answered yet (`readiness: 'checking'`), and stop once it has.

After a sign-out, or a saved or removed engine key, that engine's Agents read
`checking` in the cached list at once, instead of what was true for the old account.
