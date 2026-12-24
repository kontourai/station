---
'@kontourai/station-cli': patch
---

An agent always works with the current skills. Before, one that was saved while
Station was reading the skills again could lose a skill, and a changed skill
reached an agent only after a restart or after saving the agent.
