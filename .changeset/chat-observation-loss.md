---
'@kontourai/station-contracts': minor
'@kontourai/station-shared': minor
---

Keep a Session with a missing turn outcome Blocked across restart. Chat
keeps the partial reply and explains why to check the result before sending
more work. Use `canonicalTerminalOutcome` from the runtime events contract
and `currentTurnObservationLoss` from shared runtime event projection to
interpret the same receipts as Station.
