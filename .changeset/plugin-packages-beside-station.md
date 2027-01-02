---
'@kontourai/station-shared': minor
---

`buildPlugin` no longer blocks the process while npm gets a plugin's packages,
waits up to five minutes, and says why npm failed. It accepts an `NpmRunner`. In
`dev` mode npm runs again only when `package.json` changed.
