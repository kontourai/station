---
"@kontourai/station-contracts": minor
"@kontourai/station-sdk": minor
"@kontourai/station-cli": minor
---

Add the `rate_limited`, `forbidden`, `not_found` and `credential_unresolved` poll stream reasons. A new issue or pull request stream records `rate_limited` when GitHub's 403 or 429 said the request allowance was used up, with `retryAt` when GitHub gave a reset time (never more than an hour away). Any other 403 is `forbidden`. A 404 is `not_found`: the repository does not exist, or the credential cannot see it. `unauthorized` now means only that GitHub refused the credential; `credential_unresolved` means the source's credential binding could not be resolved, so no request was sent. The workflow-run stream records `not_found` and `credential_unresolved` too. These reasons widen `AUTOMATION_POLL_STREAM_REASONS` and `AutomationPollStreamReason`, so a consumer with an exhaustive record over that list must add them.

Add `GITHUB_TRUSTED_AUTHOR_ASSOCIATIONS`, `isOutsideGitHubAuthor`, `admitsOutsideGitHubAuthors`, `sourceGrantsRuleAction` (whether a source's grants allow a rule's action now) and `armedAutomationPollStreams` (which streams of a source the poller looks at). A rule proposal's description gains `outsideAuthors`: who outside the repository can start the rule, in words.

A chat an automation rule started is held. The rule's runtime records the start on the Session before the Agent starts, and the hold reads that record through the conversation, so a later Session of the same chat is held too. A chat the held chat's Agent delegated to is held with it and counts as its own. A person who starts the rule's Task starts an ordinary chat. For a held chat, the server refuses each of these with 403:

- a fork, a side chat, and an edit and resend;
- a new Task shaped from it, and a reference to it on another Task;
- a share link for its answers;
- continuing it on another Station.

**New chat from this message** and **Save to Project** are withheld only in the app: the first sends nothing that names the chat, and the server refuses the link Save to Project would make back to it. The fork route answers `conversation_fork_automation_held`, added to `CONVERSATION_FORK_REFUSAL_CODES`. That widens the record for an exhaustive consumer. The Task, share and handoff routes answer `automation_chat_held` (`AUTOMATION_CHAT_HELD_CODE`) with `AUTOMATION_CHAT_HELD_MESSAGE`.

Another chat's Agent can't read a held chat or send it work. Reading its transcript, messages, events, digest, a turn's basis, the Task basis, its delegated task or that task's events, or a message found in search; waiting on it; reading an answer to assess, or writing an assessment or narrative of its turns; and sending it work or a thread command (a steer, an interrupt, a stop, an approval) answer 403 `automation_chat_held` with `AUTOMATION_CHAT_HELD_READ_MESSAGE`, decided after the caller's own read. Searches, knowledge search included, leave the held chat's rows out, its knowledge records read as absent, monitoring leaves out its rows, a coordinator's wake names it without its title, and another Session's Task brief keeps the held chat's line and state but not its last request or outcome. A request a paired Station forwarded is refused the same way, and an outside Agent's search, active work and Project activity leave the held chat out. The held chat's own Agent, its delegates and a person in the app are not refused.

A held chat's own Agent, and its delegates' Agents, can't send work into, start, interrupt or rename a conversation other than their own chat and its delegates, here or on another Station: those answer 403 `automation_chat_held` with `AUTOMATION_CHAT_HELD_SEND_MESSAGE`. Deleting another conversation, or writing an assessment or narrative of another chat's turn, answers 403 with the new `AUTOMATION_CHAT_HELD_CHANGE_MESSAGE`. They also can't add, edit, enable or run a scheduled job whose runs would land outside their chat, or request an independent review: those answer 403 with the new `AUTOMATION_CHAT_HELD_START_MESSAGE`. It may still write its own Task's summary, records and thread replies, Project memory and the library, and send notifications. Not held: chat titles and state in lists, the session inventory, the person's own export and whole-home transfer.

Add `AutomationChatHold` and `GET /api/orchestration/sessions/:threadId/automation-hold`, read with `readSessionAutomationHold`. It returns `{ held }`. Add `AUTOMATION_CHAT_HELD_REASON`, the one sentence the app shows beside the **Automation chat** chip and as the reason a refused action shows as unavailable, and `isTaskSessionIdShape`, which says whether a Session id has the shape of a Task's dispatched Session.

Add the `reset-stream` operator operation: `POST /automations/sources/:id/streams/:stream/reset`, `resetAutomationPollStream`, `useResetAutomationPollStream` and `station automation stream-reset`. It starts a stopped new item stream again from now, and items opened while it was stopped never start runs.
