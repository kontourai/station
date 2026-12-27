---
'@kontourai/station-contracts': minor
---

A message sent while Station reads its agents again, as after a sign-in, now
waits for them and goes out once, instead of being refused. After about 25
seconds it is refused with the new code `agents_refreshing`
(`AGENTS_REFRESHING_CODE`), and nothing was sent.
