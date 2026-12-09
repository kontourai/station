---
"@kontourai/station-contracts": minor
---

Add `streams` to the automation poll record: each stream a GitHub poll source looks at (workflow runs, new issues, new pull requests) reports its last look, its outcome and a typed reason when the look was not complete. The record's overall outcome is now the most severe of its streams. Add `GITHUB_NEW_ITEM_EVENTS`, one description per new item event type, and the `untrusted-marks-unavailable` start failure, which a failed delivery now also carries as its `reason`. A rule's `repository` condition now ignores letter case for every event type.
