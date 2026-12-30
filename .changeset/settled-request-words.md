---
'@kontourai/station-contracts': minor
'@kontourai/station-shared': minor
---

A chat says what became of a request also when it is opened later: a command that was
allowed reads "Allowed", one nobody decided in time "Expired" instead of "Canceled".
An answered question reads "Answered", because Station does not record who answered.
`approvalDecidedBy` and `InputRequestRecord.decidedBy` are shown where they are set.
