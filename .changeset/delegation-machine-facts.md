---
"@kontourai/station-contracts": minor
"@kontourai/station-sdk": minor
---

Add `StationMachineFacts` and `parseStationMachineFacts` for the stable facts a
Station reports about its computer, and the optional `machine` field on saved
SSH and paired Station rows. `turn.completed` events can carry
`finalMessageStart`, where the turn's last message starts in `outputText`.
