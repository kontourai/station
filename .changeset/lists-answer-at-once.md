---
'@kontourai/station-contracts': minor
'@kontourai/station-sdk': minor
---

The lists of engines, providers, Agents and Agents to hand work to no longer wait
for anybody to answer. A row has `readiness: 'checking' | 'no-answer'` until its
engine or provider has answered. Read it before `status` or `available`.

A prerequisite has `reason: 'timed_out'` when an engine's program said nothing in its
30 seconds. It is then silent, not broken.
