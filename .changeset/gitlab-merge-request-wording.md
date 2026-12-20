---
'@kontourai/station-contracts': minor
---

`pullRequestWording` gives a pull request link's number and noun by forge: a
GitLab merge request reads `!42` ("merge request", "MR"), a GitHub pull request
`#42`. GitLab links now read as `!42` in the Diff pane's pull request list,
its stack and current-branch lines, a chat's linked pull requests and the
declare pull request tool phrase. Other surfaces are unchanged.
