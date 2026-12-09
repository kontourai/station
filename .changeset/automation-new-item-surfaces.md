---
"@kontourai/station-contracts": minor
"@kontourai/station-sdk": minor
"@kontourai/station-cli": minor
---

Add the `rate_limited` and `forbidden` poll stream reasons. A new issue or pull request stream records `rate_limited`, with `retryAt` when GitHub gave a reset time, when GitHub's 403 or 429 said the request allowance was used up. Any other 403 is `forbidden`. Add `GITHUB_TRUSTED_AUTHOR_ASSOCIATIONS`, `isOutsideGitHubAuthor` and `admitsOutsideGitHubAuthors`. Add the `reset-stream` operator operation: `POST /automations/sources/:id/streams/:stream/reset`, `resetAutomationPollStream`, `useResetAutomationPollStream` and `station automation stream-reset`. It starts a stopped new item stream again from now, and items opened while it was stopped never start runs.
