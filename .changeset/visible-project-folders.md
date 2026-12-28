---
'@kontourai/station-contracts': minor
'@kontourai/station-sdk': minor
'@kontourai/station-cli': minor
---

Station makes a new Project's folder where people find it, in `~/Station`, or
where they say. Automations with Codex, and agents that hand work on to Codex by
themselves, can now run in a Project whose folder Station made. Creating a Project and cloning a repository take
`parentDirectory`, a clone takes `projectName`, and `NewProjectFolder` says
beforehand where the folder goes. In a container the folders stay on the data
volume.

`station home backup` holds Station's own data only. It now ends with the Projects
whose files lie elsewhere, so that you can back up those folders as well.
