---
"@kontourai/station-contracts": minor
---

OpenCode and Copilot now report a reply stopped at the output limit, and Claude Code also reports a context-window stop, so these cut-off replies read "Cut off" instead of "Done". A finished delegated task whose latest reply was cut off carries `ChildWorkItem.cutOff` beside its `completed` status (`childWorkCutOff`), and its card and Agents row read "Cut off". The push for such a turn reads "Your agent's reply was cut off" instead of "Your agent finished". Codex and Muse Code report no stop reason on a completed turn, so their cut-off replies still read "Done". Absent on older hosts.
