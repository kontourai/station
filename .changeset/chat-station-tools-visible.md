---
"@kontourai/station-contracts": minor
---

A chat's Session summary says which Station tools it has. With the
`station-default-tools` Feature Preview on, the session resolver records the
tools it handed each start, or the one reason it handed none, as
`capabilityDelivery.stationTools`, and `OrchestrationSessionSummary.stationTools`
carries that fact folded with the engine's tool-server outcome. The new
`@kontourai/station-contracts/chat-station-tools` subpath holds the shapes, the
fold (`chatStationTools`) and the reason wording the Agent's Station tools row
shares (`stationToolsReasonMessage`).
