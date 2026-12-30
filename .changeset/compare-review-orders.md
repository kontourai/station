---
'@kontourai/station-contracts': minor
'@kontourai/station-cli': minor
---

Compare blocked Tasks by recorded wait time and by the number of readable
chats waiting on linked changes. Use the same Project observation with
`station plugin review --check-host --compare=private` or `--compare=room`.

Remove the Orbit starter picker and the contracts exports
`STANDING_AGENT_STARTERS`, `StandingAgentStarter` and `standingAgentStarterDraft`.
Use `standingAgentDraft(intent, agentSlug)` for an editable local draft.
Existing Orbit chats, instructions and routines stay in place.
