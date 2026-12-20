---
'@kontourai/station-contracts': minor
---

Add the `apiRouteAliasesV1` handshake capability. A host that advertises it
answers every API family once mounted at its root under `/api` as well
(`/api/scheduler`, `/api/notifications`, `/api/agent-runtime` for the root
`/agents` family, and the rest), with the same handlers, authorization and
scope. Add `RESERVED_NEW_TOOL_SERVER_IDS`, `isReservedNewToolServerId` and
`reservedToolServerIdMessage`: a new tool server may not take the id
`status`.
