---
'@kontourai/station-contracts': minor
---

Handle the new nonterminal `request_unavailable` run status when a Station
cannot answer an open blocking request. The orchestration response keeps
its `answerability` observation and the generic run carries it in
`metadata.answerability`.
