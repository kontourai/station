---
"@kontourai/station-contracts": minor
"@kontourai/station-sdk": minor
"@kontourai/station-cli": minor
---

Add the `rate_limited`, `forbidden`, `not_found` and `credential_unresolved` poll stream reasons. A new issue or pull request stream records `rate_limited` when GitHub's 403 or 429 said the request allowance was used up, with `retryAt` when GitHub gave a reset time (never more than an hour away). Any other 403 is `forbidden`. A 404 is `not_found`: the repository does not exist, or the credential cannot see it. `unauthorized` now means only that GitHub refused the credential; `credential_unresolved` means the source's credential binding could not be resolved, so no request was sent. The workflow-run stream records `not_found` and `credential_unresolved` too. These reasons widen `AUTOMATION_POLL_STREAM_REASONS` and `AutomationPollStreamReason`, so a consumer with an exhaustive record over that list must add them.

Add `GITHUB_TRUSTED_AUTHOR_ASSOCIATIONS`, `isOutsideGitHubAuthor`, `admitsOutsideGitHubAuthors`, `sourceGrantsRuleAction` (whether a source's grants allow a rule's action now) and `armedAutomationPollStreams` (which streams of a source the poller looks at). A rule proposal's description gains `outsideAuthors`: who outside the repository can start the rule, in words.

A chat an automation rule started, while its conversation is marked as having read untrusted content, cannot be forked, opened as a side chat, resent from an edit, turned into a new chat or Task, added to another Task, saved to a Project, or shared by link: the rule's approval and budget apply to that one conversation. The server refuses each with 403. The fork route answers `conversation_fork_automation_held`, added to `CONVERSATION_FORK_REFUSAL_CODES`, which widens that record for an exhaustive consumer; the Task and share routes answer `automation_chat_held` (`AUTOMATION_CHAT_HELD_CODE`). Add `AutomationChatHold` and `GET /api/orchestration/sessions/:threadId/automation-hold`, read with `readSessionAutomationHold`, which says whether a rule started a chat's Task and whether the chat is held.

Add the `reset-stream` operator operation: `POST /automations/sources/:id/streams/:stream/reset`, `resetAutomationPollStream`, `useResetAutomationPollStream` and `station automation stream-reset`. It starts a stopped new item stream again from now, and items opened while it was stopped never start runs.
