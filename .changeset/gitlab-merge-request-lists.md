---
'@kontourai/station-contracts': minor
---

`pullRequestListWording` names a list of pull request links by the forges it
holds: "Merge requests" for GitLab only, "Pull requests" for GitHub (or any
other provider) only and for an empty list, and "Pull and merge requests" for
both. `pullRequestWording` also gives `headingNoun` ("Merge request" or
"Pull request"). `linkedPullRequestDescription` and the Task lane details
number a GitLab merge request `!42` and count GitLab merge requests as MRs.
A Task lane card for a GitLab merge request also says MR in its word ("MR
open", "Draft MR", "MR merged", "MR status unavailable") and its action: the
`open-pull-request` next action's label can now be `Open MR`.
