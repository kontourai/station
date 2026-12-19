---
'@kontourai/station-contracts': minor
---

`pullRequestListWording` names a list of pull request links by the forges it
holds: "Merge requests" for GitLab only, "Pull requests" for GitHub (or any
other provider) only and for an empty list, and "Pull and merge requests" for
both. `pullRequestWording` also gives `headingNoun` ("Merge request" or
"Pull request"). `linkedPullRequestDescription` and the Task lane details
number a GitLab merge request `!42` and count GitLab merge requests as MRs.
