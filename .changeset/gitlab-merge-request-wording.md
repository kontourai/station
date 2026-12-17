---
'@kontourai/station-contracts': minor
---

`pullRequestWording` gives a pull request link's number and noun by forge: a
GitLab merge request reads `!42` ("merge request", "MR"), a GitHub pull request
`#42`. The Diff pane's pull request list, its current-branch line and a chat's
linked pull requests now use it, so GitLab links no longer read as `#42`.
