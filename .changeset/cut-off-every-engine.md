---
"@kontourai/station-contracts": minor
---

OpenCode and Copilot now report a reply stopped at the output limit, and Claude Code also reports a context-window stop, so these cut-off replies read "Cut off" instead of "Done". A finished delegated task whose latest reply was cut off carries `ChildWorkItem.cutOff` beside its `completed` status (`childWorkCutOff`), and its Agents row and background-task chip read "Cut off". The chat's sub-agent card reads "Cut off" for any completed child that carries the fact, though no producer sends it one yet. The push for such a turn reads "Your agent's reply was cut off" instead of "Your agent finished". Codex and Muse Code report no stop reason on a completed turn, so their cut-off replies still read "Done". Absent on older hosts.
