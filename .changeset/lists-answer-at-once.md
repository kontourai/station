---
'@kontourai/station-contracts': minor
'@kontourai/station-sdk': minor
---

The lists of engines, providers, Agents and Agents to hand work to no longer wait
for anybody to answer. A row has `readiness: 'checking' | 'no-answer'` until its
engine or provider has answered. Read it before `status` or `available`.
