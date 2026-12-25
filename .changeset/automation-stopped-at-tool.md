---
"@kontourai/station-contracts": minor
"@kontourai/station-sdk": minor
"@kontourai/station-shared": patch
---

A scheduled run that needed a tool nobody was there to allow is failed with the
code `tool_not_allowed` and a sentence a person can read. Its job carries
`stoppedAtTool` until somebody moves, changes or pauses it or a run works, and
the attention feed shows it once as `automation-stopped`. `useEditJob` takes
`changes`, so the place an automation runs in can be changed. Focus that returns
to an area no longer scrolls the page.
