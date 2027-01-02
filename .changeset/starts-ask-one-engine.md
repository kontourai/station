---
'@kontourai/station-contracts': minor
---

A start asks only the Agent's own engine and waits up to 25 seconds for it. It is
refused with `engine_no_answer` when the engine stays silent and with
`engine_not_ready`, naming what is missing, when it can't run. Nothing was sent then.
