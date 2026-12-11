---
"@kontourai/station-contracts": minor
---

Add the optional `delegationAttemptSettlement` handshake capability. A personal Station advertising it can return the original accepted turn's result to the paired Station that owns the delegation attempt. A sender using Remote delegation recovery checks for this capability and `delegationAttemptClaims` before forwarding.
