---
'@kontourai/station-contracts': minor
---

Station removes saved Station-wide step and output limits. A custom Agent without
its own limit can now take up to 200 steps on VoltAgent, which may cost more.
The Assistant uses the framework’s limit and answers use the model’s output limit.
Each Agent’s own limits still apply. Remove `defaultMaxTurns` and
`defaultMaxOutputTokens` from managed policy before upgrading.
