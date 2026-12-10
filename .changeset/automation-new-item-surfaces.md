---
"@kontourai/station-contracts": minor
"@kontourai/station-sdk": minor
"@kontourai/station-cli": minor
---

Add the `rate_limited`, `forbidden`, `not_found` and `credential_unresolved` poll stream reasons. A new issue or pull request stream records `rate_limited` when GitHub's 403 or 429 said the request allowance was used up, with `retryAt` when GitHub gave a reset time (never more than an hour away). Any other 403 is `forbidden`. A 404 is `not_found`: the repository does not exist, or the credential cannot see it. `unauthorized` now means only that GitHub refused the credential; `credential_unresolved` means the source's credential binding could not be resolved, so no request was sent. The workflow-run stream records `not_found` and `credential_unresolved` too. These reasons widen `AUTOMATION_POLL_STREAM_REASONS` and `AutomationPollStreamReason`, so a consumer with an exhaustive record over that list must add them.

Add `GITHUB_TRUSTED_AUTHOR_ASSOCIATIONS`, `isOutsideGitHubAuthor`, `admitsOutsideGitHubAuthors`, `sourceGrantsRuleAction` (whether a source's grants allow a rule's action now) and `armedAutomationPollStreams` (which streams of a source the poller looks at). A rule proposal's description gains `outsideAuthors`: who outside the repository can start the rule, in words.

A chat an automation rule started is held: it cannot be copied, and another chat's Agent cannot read it. The rule's approval and budget apply to that one conversation. For a held chat, the server refuses each of these with 403:

- a fork, a side chat, and an edit and resend;
- a new Task shaped from it, and a reference to it on another Task;
- a share link for its answers;
- its handoff to another Station.

**New chat from this message** and **Save to Project** are not offered for a held chat. The server refuses the link from a saved Task back to the chat. The fork route answers `conversation_fork_automation_held`, added to `CONVERSATION_FORK_REFUSAL_CODES`. That widens the record for an exhaustive consumer. The Task, share and handoff routes answer `automation_chat_held` (`AUTOMATION_CHAT_HELD_CODE`) with `AUTOMATION_CHAT_HELD_MESSAGE`.

Another conversation's Agent can't read a held chat or send it work. Reading the chat, its messages, its events, its digest or a turn's basis answers 403 `automation_chat_held` with `AUTOMATION_CHAT_HELD_READ_MESSAGE`. So do reading a message found in search, reading an answer to assess, and sending the chat work, including continuing it. Searches leave the held chat's rows out. The chat's own Agent and a person in the app are not refused.

Add `AutomationChatHold` and `GET /api/orchestration/sessions/:threadId/automation-hold`, read with `readSessionAutomationHold`. It says whether a rule started a chat's Task and whether the chat is held; both are true for every chat a rule started. Add `isTaskSessionIdShape`, which says whether a Session id has the shape of a Task's dispatched Session.

Add the `reset-stream` operator operation: `POST /automations/sources/:id/streams/:stream/reset`, `resetAutomationPollStream`, `useResetAutomationPollStream` and `station automation stream-reset`. It starts a stopped new item stream again from now, and items opened while it was stopped never start runs.
