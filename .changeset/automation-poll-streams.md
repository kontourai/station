---
"@kontourai/station-contracts": minor
---

Add `streams` to the automation poll record: each stream a GitHub poll source looks at (workflow runs, new issues, new pull requests) reports its last look, its outcome, a typed reason when the look was not complete, `nextDueAt` (when Station looks again) and, for an incomplete new item stream, `behind` (how many numbers were still to be classified). The record's overall outcome is now the most severe of its streams. `AUTOMATION_POLL_STREAMS` is derived from the new `GITHUB_NEW_ITEM_EVENTS` table, one description per new item event type. Add the `clock_behind` refusal reason and stream reason, for an item dated beyond the tolerated skew after Station's clock. Add the `untrusted-marks-unavailable` start failure; a failed delivery's `reason` can now be a start failure. A rule's `repository` condition now ignores letter case for every event type.
