---
"@kontourai/station-contracts": minor
---

Add `AppConfig.pullRequestAgentFeedback` and `AppConfig.taskTrackerFollowUps`
and their settings registry entries (Station scope, default off). They
replace the `pull-request-agent-feedback`, `pull-request-head-review`,
`settle-when-done` and `task-tracker-follow-ups` Feature Previews, retired on
December 21, 2026 by the owner's decision. A saved preview choice of on is
carried into the setting once at startup. `PULL_REQUEST_FEEDBACK_PREVIEW_ID`
and `PULL_REQUEST_HEAD_REVIEW_PREVIEW_ID` now name `graduated` catalog
entries that read as the agent feedback setting.
