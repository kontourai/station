---
'@kontourai/station-sdk': minor
---

Remove the generic Agent presets and the SDK's `useAgentTemplatesQuery` and
`AgentTemplate` exports. Use `useTemplatesQuery('agent')` for saved Agent
templates on the updated host. Read `name` and `config` in place of `label`
and `form`. Filtering by type now returns only matching saved templates.
