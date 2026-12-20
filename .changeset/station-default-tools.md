---
"@kontourai/station-contracts": minor
"@kontourai/station-sdk": minor
---

With the `station-default-tools` Feature Preview on (it is off by default),
each chat a person starts gets a small set of Station tools on any Agent
(`STATION_DEFAULT_ORCHESTRATION_TOOLS`), decided when the conversation starts
and recorded as `stationSessionTools` in reserved start metadata.
`AgentTools.stationDefaults: false` opts an Agent out, and a foreground message
can carry `stationTools: 'none'` to start a conversation without them.

Muse Code and the GitHub Copilot SDK engine now receive that set too, as one
HTTP MCP server whose credential serves only those tools. Their capability
matrix `toolServers` cells are `session` with a `builtinStationControlDelivery`
carrying `scope: 'default-tools'`; `deliversAuthoredToolServers(matrix)` says
whether an engine delivers the tool servers an Agent names, which those two
do not.

That set is now one tool server on the Agent, **Station tools**
(`STATION_ORCHESTRATION_SERVER_ID`, `station-orchestration`). An Agent holds
it as `AgentTools.stationDefaults` (absent: added by Station; `false`:
removed; `true`: added back) and selects its tools with
`station-orchestration_<tool>` entries in `tools.available`.
`POST`/`DELETE /agents/:slug/tools` and Agent saves accept the id without
storing it in `tools.mcpServers`; a tool outside the set is a 409. New
contract types `AgentStationToolsConfig`, `AgentStationToolsView` and
`AgentStationToolsDraft`, `EnrichedAgentProjection.stationTools` on detail
reads, `GET /agents/:slug/station-tools`, and the SDK's
`useAgentStationTools` and `readAgentStationTools`
(`@kontourai/station-sdk/tool-library`).
