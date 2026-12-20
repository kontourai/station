---
'@kontourai/station-contracts': minor
---

Handle the optional `turnObservationLost` receipt on Session summaries and
state changes. When Station cannot store the accepted turn's terminal, the
corresponding run can read `outcome_unknown`. Check the result before
sending more work.
