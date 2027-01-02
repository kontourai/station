# @kontourai/station-contracts

## 0.16.0

### Minor Changes

- 1cff242: Project admins can accept an exact published answer in a shared Task.
  Contributors can reopen the decision with current access. Requires the
  Shared Task agents and Task review previews.
- 13f33ec: Station removes saved Station-wide step and output limits. A custom Agent without
  its own limit can now take up to 200 steps on VoltAgent, which may cost more.
  The Assistant uses the framework’s limit and answers use the model’s output limit.
  Each Agent’s own limits still apply. Remove `defaultMaxTurns` and
  `defaultMaxOutputTokens` from managed policy before upgrading.
- e0193a7: Name a maintainer for a Project Agent, suspend and resume it, and hand it over
  to someone who accepts. Save teams of Project Agents. Requires the Task
  collaboration preview. `agentStewardship` in the public handshake says whether
  a Station serves these routes.
- c02a540: `useAuth()` has two more states, `checking` and `no-answer`, while the app that
  shows a sign-in has not answered Station, and `checkAgain()` to ask it again. The
  badge says so and has no lock any more: this sign-in is for showing only.
- 2cd7055: An open request inspection carries the session choices the engine and viewer
  allow, labelled "Allow once" for the single answer, plus a bounded one-line
  `toolName` and `preview` of the call. OpenCode approvals offer their session
  grants again.
- 6233ae5: Add `ATTACHMENT_DISK_LOW_CODE`, `ATTACHMENT_LIMIT_REACHED_CODE` and
  `PROJECT_ROOM_DISK_LOW_CODE`, for a file Station didn't add. `CHAT_ATTACHMENT_MAX_STORE_ENCODED_BYTES` is gone: all chats
  together have no fixed total any more.
- d7275ca: Add the `rate_limited`, `forbidden`, `not_found` and `credential_unresolved` poll stream reasons. A new issue or pull request stream records `rate_limited` when GitHub's 403 or 429 said the request allowance was used up, with `retryAt` when GitHub gave a reset time (never more than an hour away). Any other 403 is `forbidden`. A 404 is `not_found`: the repository does not exist, or the credential cannot see it. `unauthorized` now means only that GitHub refused the credential; `credential_unresolved` means the source's credential binding could not be resolved, so no request was sent. The workflow-run stream records `not_found` and `credential_unresolved` too. These reasons widen `AUTOMATION_POLL_STREAM_REASONS` and `AutomationPollStreamReason`, so a consumer with an exhaustive record over that list must add them.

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
- aaf6158: Add `streams` to the automation poll record: each stream a GitHub poll source looks at (workflow runs, new issues, new pull requests) reports its last look, its outcome, a typed reason when the look was not complete, `nextDueAt` (when Station looks again) and, for an incomplete new item stream, `behind` (how many numbers were still to be classified). The record's overall outcome is now the most severe of its streams. `AUTOMATION_POLL_STREAMS` is derived from the new `GITHUB_NEW_ITEM_EVENTS` table, one description per new item event type. Add the `clock_behind` refusal reason and stream reason, for an item dated beyond the tolerated skew after Station's clock. Add the `untrusted-marks-unavailable` start failure; a failed delivery's `reason` can now be a start failure. A rule's `repository` condition now ignores letter case for every event type.
- 53f5679: An automation rule can run in steps and wait for a person between them
  (the `automation-steps` Feature Preview, off by default). A rule in steps
  needs an Agent that runs on Station's own engine with a model from an Ollama
  or Amazon Bedrock provider. Its run answers in text and cannot use tools: it
  can draft, summarise and ask, and cannot change files or run commands. The
  Agent's instructions and model reach the model; its tools, skills, memory
  and workspace access do not. A rule whose Agent does not qualify is refused
  when it is written (400 `automation_step_engine_unsupported`) and when a run
  starts (`step_engine_unsupported`). A run stays on the provider it started
  on (`AutomationActionIntent.stepEngine`, `AutomationStepEngine`): a provider
  edited, turned off or removed while it waits ends the run. A stepped rule
  states no `approvalMode` (400 `automation_step_approval_mode_stated`).

  A `dispatch-task` action gains optional `steps` (`AutomationStep`,
  `AutomationStepChoice`); `AutomationActionIntent.state` adds `waiting`, with
  `stepIndex`, `wait` (`AutomationStepWait`, whose opaque `id` names the
  question in every answer), `stepAnswers`, a write-once `firstTurnId` and
  `slotReleasedAt` (set when a stepped run with an unknown outcome stops
  holding an execution slot); a Task read's `automation` gains `steps`
  (`AutomationTaskStepsProjection`) with the open question, its `waitId` and
  every recorded answer. `AUTOMATION_OPERATOR_SURFACE` adds `answer-step`
  (`POST /automations/runs/:target/answer` with `{ waitId, choiceId }`), which
  only the operator in person may call; `AUTOMATION_REVOCATION_CAUSES` adds
  `steps-preview-disabled`; `AUTOMATION_SUPPRESSION_REASONS` and
  `AutomationStartFailure` add `step-wait-limit`;
  `AUTOMATION_EXECUTION_LIMITS` adds the step limits and the caps on open
  stepped runs (`maxWaitingRunsPerRule`, `maxWaitingRuns`). Task memory marks
  a question an automation run wrote (`TaskMemoryRecord.automation`,
  `TaskRecordAutomationMark`): an ordinary write to a marked question is
  refused with the new `automation-question` refusal, and no other question is
  affected. The SDK adds `answerAutomationStep` and `useAnswerAutomationStep`,
  and the CLI adds `station automation answer-step <run-id> <wait-id>
  <choice-id>`. A rule without `steps` is unchanged.

  A proposed rule's description keeps Station's sentences about steps apart
  (`AutomationProposalDescription.opensSteps` and `authoritySteps`), so a
  surface shows them only while the preview is on; with it off the server
  leaves them out.

  The automation tick now picks up the oldest pending run of every rule before
  any rule's second, with the preview on or off. Before, pending runs were
  read oldest first across all rules, so one rule's backlog could delay
  another rule's run.

  An automation action's turn limit (`budget.maxTurns`) is now enforced
  whether or not its turns report token usage. Before, an engine that reported
  no token totals had no turn limit at all, with or without steps.
- e9ca102: A scheduled run that needed a tool nobody was there to allow is failed with the
  code `tool_not_allowed` and a sentence a person can read. Its job carries
  `stoppedAtTool` until somebody moves, changes or pauses it or a run works, and
  the attention feed shows it once as `automation-stopped`. `useEditJob` takes
  `changes`, so the place an automation runs in can be changed. Focus that returns
  to an area no longer scrolls the page.
- f6195b6: Add bounded, parsed agent activity records to the live-surface contract. Viewers
  negotiate version 2 for activity messages; version 1 keeps its geometry-only
  payload. Activity records contain no typed text, app identifiers or URLs.
- 0d9cd00: The Browser's page fits the screen of whoever takes control, and follows it when a phone is turned or a pane changes. **Fit to my screen** is in the bar while the page is another size; it takes control and fits the page. A preset or a size an agent set stays until you press it.

  Agents can give `browser_resize` a width and height, or ask it to fit the person's screen.

  `BrowserSessionView` has two new optional fields: `fixedSize` says who chose the page's size, and `followedPane` which pane it follows.
- c9f3c7a: Add the `chatServerLogApproval` app setting, which replaces the
  `chat-server-log-approval` Feature Preview (owner decision, December 18, 2026).
  When on, agents on a personal Station can ask in their chat to read the server
  logs. A standing `diagnostics-session` grant is separate and unaffected.
- ef68cdf: Find chats across Sessions and inspect their activity, lineage and execution history through the paired Station MCP server. Control clients can manage chats, delegate work, fork a discussion and send selected results back to its parent. Existing conversation and Session tools remain available.
- d7f2dfe: Keep a Session with a missing turn outcome Blocked across restart. Chat
  keeps the partial reply and explains why to check the result before sending
  more work. Use `canonicalTerminalOutcome` from the runtime events contract
  and `currentTurnObservationLoss` from shared runtime event projection to
  interpret the same receipts as Station.
- 10f1b0a: A chat's Session summary says which Station tools it has. With the
  `station-default-tools` Feature Preview on, the session resolver records the
  tools it handed each start, or the one reason it handed none, as
  `capabilityDelivery.stationTools`, and `OrchestrationSessionSummary.stationTools`
  carries that fact folded with the engine's tool-server outcome. The new
  `@kontourai/station-contracts/chat-station-tools` subpath holds the shapes, the
  fold (`chatStationTools`) and the reason wording the Agent's Station tools row
  shares (`stationToolsReasonMessage`).
- dd9ab0a: Add `ProviderApiFormat` and `ProviderFormatAnswer`, and an optional `formats` on `ConnectionPreSaveCheck`. A pre-save check of an OpenAI-compatible address whose `config.apiFormat` is `"detect"` now reports which of the Chat Completions, Responses and Messages formats the address answers, by sending each route (the one the engine uses) one empty request and a request to a path that cannot exist, and accepting only the protocol's own validation error. Naming `"anthropic"` checks Anthropic's model list and Messages route. An OpenAI-compatible save or check refuses an `apiFormat` other than `detect`, `openai` or `anthropic`.
- dd9ab0a: Check a proxy's request format before an engine is routed through it. `POST /api/connections/:id/formats` asks a saved OpenAI-compatible provider which of the Chat Completions, Responses and Messages formats its address answers, and the provider's check evidence (`ConnectionCheckEvidence`) carries the answer as `formats` and `formatsCheckedAt` for that exact configuration. The SDK gains `useCheckProviderFormatsMutation` and `ProviderFormatsUnsupportedError`, for a host that has no such route. Contracts gain `ENGINE_PROXY_FORMAT`, the format Claude Code and Codex each need. The route is the Station operator's alone, and the answer is kept with the provider (retired by an edit to its address, format or key). Any write that routes Claude Code or Codex to a proxy, and any edit that leaves a routed proxy not answering the engine's format, is refused, before anything is written, when the proxy does not answer that engine's format or cannot be asked (`code: "engine_proxy_format_unanswered"` or `"engine_proxy_format_unconfirmed"`, each with a fixed sentence). Every writer of a route meets the same prerequisites first (an existing, enabled, OpenAI-compatible provider with a valid address and a key; `code: "engine_proxy_unavailable"`), the whole question has one 20-second deadline, and a route loaded from the stored config with no passing answer is asked once before the engine's first launch through it. The stored answer carries a random credential revision that moves with the key, never anything computed from the key.
- 3e8867a: The engine sign-in panel offers confirmed sign-out for shared Kiro CLI and
  Grok logins on the Station computer. Kiro CLI can also offer Google and GitHub
  device sign-in.
- 635df8a: `RepositoryAcquisition.cause` is `'git-missing'` when a clone failed because the Station computer has no Git. New Project and "Add a repository" say so before a clone is tried, look again by themselves, and no longer blame the address. A failed clone's message is one readable block with one way to try again.
- 13f33ec: The engine capability matrix says that every engine you chat with takes a
  person's commands: Station fills the command in and sends its text (the new
  `message-text` delivery channel). An engine reached over ACP now gets the
  filled-in text too, and `/engine:<name>` calls the engine's own command where
  both have the same word.
- 3210d12: Compare blocked Tasks by recorded wait time and by the number of readable
  chats waiting on linked changes. Use the same Project observation with
  `station plugin review --check-host --compare=private` or `--compare=room`.

  Remove the Orbit starter picker and the contracts exports
  `STANDING_AGENT_STARTERS`, `StandingAgentStarter` and `standingAgentStarterDraft`.
  Use `standingAgentDraft(intent, agentSlug)` for an editable local draft.
  Existing Orbit chats, instructions and routines stay in place.
- dd9ab0a: Add `@kontourai/station-contracts/connection-usability`: `isConnectionUsable` and `connectionUnusableReason` say whether a saved model connection has the settings it needs to be used (an OpenAI-compatible connection needs a server URL), and `CONNECTION_NO_ADDRESS_MESSAGE` is the sentence that says what is missing. The save refusal, the runtime capability lookups, the Knowledge search model and the Providers pickers all ask this one place, so a record saved before addresses were required can no longer be chosen for work.
- f8b1bda: Identify new requests blocked by an unconfirmed start or an empty continuation so a chat can offer to continue from its last answer in a new chat.
- b07750c: An update to a version that crashes at every start goes back after the third
  time, in seconds instead of five minutes, and keeps what its last start came
  to.
- 823d358: Add `StationMachineFacts` and `parseStationMachineFacts` for the stable facts a
  Station reports about its computer, and the optional `machine` field on saved
  SSH and paired Station rows.
- bb485af: You can remove a selected private memory from Station. Existing chats,
  backups and a connected Neo4j graph can still hold copies.
  On the client returned by `createPrivateMemoryClient`, `deletion(proposalId)`
  returns a `MemoryDeletionPreview` showing what else goes and what stays. Call
  `remove(proposalId, revision)` on the same client to confirm.

  `GET /api/knowledge/memory/erasure-preview` is gone: use
  `GET /api/knowledge/memory/proposals/:id/deletion`.
  `KnowledgeIndexProvider.removeByRecord` now returns whether what it removed is
  out of the index file.
- 21823e1: A file that an agent delivers stays with its chat, also when the folder it was in
  is gone. `SessionOutputInspection` has two new optional fields: `folderFile` says
  whether the folder still has the delivered file (`same`, `changed`, `gone` or
  `unreadable`), and `keptRef` names the chat's copy for
  `GET /api/attachments/:ref`.
- 6a8a510: A person can discard the worktree Station kept for a chat (#5990). The chat's Details gains a Worktree row; its dialog says what a discard loses before it asks. `@kontourai/station-contracts/workspace-isolation` adds `SessionWorktreeFacts`, `WorktreeDiscardInspection` and an optional `expectedHead` on a `discarded` settlement request, which refuses a branch that gained a commit after the person was shown it. `@kontourai/station-sdk/worktree-settlement` adds `getSessionWorktreeSettlement` and `discardSessionWorktree`. The settlement route now accepts any Session of the conversation, where a later Session's id used to answer 500, and its read also returns the worktree the conversation holds.
- f372f03: Support discarding a chat's branch while leaving a folder or checkout in place. Support clearing the chat's worktree record when the folder, Git's record, and the branch are all gone. Report when Task cleanup kept the branch because another checkout needs it.

  Keep branches used by offline worktrees or an active rebase or bisect. Show when worktree cleanup is blocked by Git settings or unavailable status.

  Identify a live checkout on another branch or in detached HEAD when inspecting a discard. Report the previous Task worktree's parent in dispatch refusals and report separately when Task cleanup keeps a recreated branch.
- 537b66c: Say plainly what an engine's check found: one sentence for each reason, and
  `detail` on a check's own answer with what the engine said, which Station doesn't
  save. An engine that confirms the check in one short sentence now counts as
  answered. A refused engine sign-in reads the one that is already running.
- 13f33ec: `@kontourai/station-contracts/engine-features` says what an engine gets from
  Station: six features, each arriving, arriving another way or missing, with a
  plain sentence and, where one helps, an action.
- 0d9cd00: An engine installer that waits for an answer is stopped and says so
  (`needs-answer`), and one that ended badly after installing its program reads
  as `installed`.
- a82ab74: Say when an engine's login has expired although its status reads signed in:
  `signInExpired` on an engine account and on an Agent, `connectionMayTryAgain`
  for a connection that only another message can clear, and
  `SIGNED_IN_AGAIN_CONTINUE_PROMPT` for work the refusal cut off.
- 0267b0c: Installed Skill listings can show the author declared by an Agent Plugin.
  Station no longer adds every Flow Agents Skill to the catalog on startup.
  Review affected Agent and Task references before upgrading.
- 1d9889b: A repair that stops now blocks its Task and says why: `TaskRecord.repairStop`,
  put into words by `isolatedRepairStopWords`. If no model request was sent,
  nothing was spent and the next failure starts a new repair. A Feature Preview
  can say why it cannot work on this Station's computer (`unavailable`). Repairs
  in Docker don't work on Windows yet, and Station now says so before anybody
  sets one up.

  Going back to an older Station: once a Task holds `repairStop`, an older
  version refuses to open the Task store. Keep this version or restore a backup
  from before.
- 9284871: Where a list of GitHub repositories needs GitHub's own tool and the computer has
  none, one press lets Station fetch it for itself. A copy the person has always
  comes first. `@kontourai/station-sdk/engine-setup` gains `useGitHubTool`, and
  `@kontourai/station-contracts/github-tool` its types.
- 0d9cd00: A message sent while Station reads its agents again, as after a sign-in, now
  waits for them and goes out once, instead of being refused. After about 25
  seconds it is refused with the new code `agents_refreshing`
  (`AGENTS_REFRESHING_CODE`), and nothing was sent.
- 5aa2e74: Task lane derivations expose stored-status board placement and a shared Waiting on you flag. The activity field carries the same value as the published placement field. The new partitionTaskBoard helper groups cards by stored Task status. The existing partitionTaskLanes helper still groups by activity. Task status labels render triage as Backlog.
- dcc0da7: An engine that refuses its sign-in is one attention item for the person who runs
  the Station: `signInNeeded` and `engineName` on `SessionFailedAttentionItem`,
  counted by `isNeedsYouAttentionItem` but for no Project. A Project's chat defaults
  carry the Agent the person last used there (`lastAgent`). A failed engine add names
  the saved connection (`connectionId`), so a caller can offer its sign-in.
- aaf6158: Add a default-off Feature Preview for GitHub automation rules triggered by new issues and pull requests. Rules must say whose items they accept. Tasks that can be started by outside contributors require approval and open in a conversation marked as untrusted. Station polls with a durable baseline for each stream and keeps titles, bodies, labels and author logins out of automation data.
- 6aadfa1: Support preview-gated GitHub issue searches in Project work items and verify the source when importing an issue directly or accepting a Task proposal.
- 3e8867a: `pullRequestListWording` names a list of pull request links by the forges it
  holds: "Merge requests" for GitLab only, "Pull requests" for GitHub (or any
  other provider) only and for an empty list, and "Pull and merge requests" for
  both. `pullRequestWording` also gives `headingNoun` ("Merge request" or
  "Pull request"). `linkedPullRequestDescription` and the Task lane details
  number a GitLab merge request `!42` and count GitLab merge requests as MRs.
  A Task lane card for a GitLab merge request also says MR in its word ("MR
  open", "Draft MR", "MR merged", "MR status unavailable") and its action: the
  `open-pull-request` next action's label can now be `Open MR`.
- 125d4f7: `pullRequestWording` gives a pull request link's number and noun by forge: a
  GitLab merge request reads `!42` ("merge request", "MR"), a GitHub pull request
  `#42`. GitLab links now read as `!42` in the Diff pane's pull request list,
  its stack and current-branch lines, a chat's linked pull requests and the
  declare pull request tool phrase. Other surfaces are unchanged.
- c9f3c7a: Add `AppConfig.chatHostImages` and its `chatHostImages` settings registry
  entry (Station scope, default on). The setting replaces the
  `chat-host-images` Feature Preview, which graduated on December 18, 2026 by
  the owner's decision. While the key is absent, a home's saved preview choice
  still decides, so an operator who turned the preview off stays off.
  `CHAT_HOST_IMAGES_PREVIEW_ID` now names the `graduated` catalog entry that
  carries the setting's value for clients, including one reading a chat on
  another Station.
- 9413469: `station projects delete` now lists what is gone for good, what stays and what
  stops, and asks before it deletes. Scripts must add `--yes`: without a terminal
  and without `--yes`, the command refuses and changes nothing.

  Delete's shapes and texts moved from
  `@kontourai/station-contracts/project-lifecycle` to
  `@kontourai/station-contracts/project-deletion`. `ProjectDeletionPreview` counts everything stored with a Project and names what
  stays. A count that could not be read is now `null` instead of 0, so handle
  `null` in every count. `describeProjectDeletion` turns the preview into the
  lines the app and the command line show, and `projectDeletionRefusal` takes the
  preview and says why Delete is refused. `DELETE /api/projects/:slug` answers
  `{ cleaned }`: `false` while some of the data still has to be cleared.
- 5a0f306: The Inbox is one page: what needs you, what is running, and what finished with
  its result. Every "Needs you" number now also counts chats and automations that
  failed, until you open, continue or finish them on any device. A chat that a
  restart cut off stays until you continue it, write in it or mark it done. Failures from
  before the update do not count. Tasks that are blocked or up for review do not
  count: Home and the Project show them. A follow-up that is due appears there while the
  Work map preview is on.

  An agent's question with choices is shown as a question, not as an approval, and a
  connected engine goes by its own name.

  The floating "Needs approval" button is gone: it lay on top of the page, and the
  bell already says the same number. That number now pulses once when something new
  needs you. It is red only when something that failed is among it.

  Everything under **Needs you** is counted. Automations that Station can't run count
  while that is so. A failure that is over stands under **Finished** with its time.
  A chat counts once, however many things are open in it, and is one card that names
  each of them. Every request in it keeps its own text and buttons, and the chat's
  name opens it. A button that allows something takes no press while the list is
  still moving. While Station can't be reached, requests can't be answered; words
  in place of the buttons say so.

  When somebody joins a Project with an invitation, its owner and the person who sent
  the invitation see it under **For you**. It never interrupts.

  The list of recent pop-up messages is gone. With quiet alerts, Station still tells
  you when something you did failed.

  A chat that asks something says **Question** everywhere: in the lists, in the open
  chat, on Home, in the Inbox and in alerts. One that waits for you to allow or deny
  something says **Needs approval**.

  Adds `AUTOMATIONS_NOT_RUNNING`, `isAttentionRequest`, `readAttentionItem`, `NoticeAttentionItem`,
  `AttentionItemBase.earlier`, `FollowUpDueAttentionItem`,
  `automationsNeedingPerson`, `needsYouKey`,
  `AttentionProjection.automationsNeedingYou`, `automationNeedsPerson`,
  `isFollowUpDue` and `turnFilesChanged` to the contracts, and
  `@kontourai/station-sdk/session-digest`. `isNeedsYouAttentionItem` now decides
  what counts; use `isAttentionRequest` for entries that wait for an answer.

  An entry counts only for someone who can act on it; `viewerCanAct: false` marks
  one that waits for somebody else. The bell also lists the newest of "For you",
  with a dot while one is new. Every notification leads to its place with one
  press, and an engine that needs a sign-in is one entry with that step.
- e874f7f: On a computer without Git, **Changes** offers to install it and goes on by
  itself. A Station installs one thing at a time, and every
  device shows how that stands and can stop it. `@kontourai/station-sdk/engine-setup`
  gains `useGitReadiness`, `readGitReady`, `useInstallation` and `isInstalling`.
  `useEngineInstallTerminal` now only reads, and returns its query;
  `POST` and `DELETE /acp/registry/:id/install-terminal` are replaced by
  `/acp/installation`.
- 7824fa6: Automation runs that a Station restart cut off are recorded as interrupted.
  Run records, recent outcomes and scheduler events can say so.
- da83828: Work that a restart cut off stays under Needs you until its chat is continued,
  written in or marked done, also after an orderly restart. Opening the chat is not
  enough. The Inbox, Home, the chat, the alert on a phone and `station sessions wait` say
  in the same words whether Station restarted or the agent stopped, before you answered
  or while the work was running. Adds `isRecordedInterruption`,
  `canMarkAttentionItemDone`, `NeedsInputAttentionItem.interrupted`,
  `INTERRUPTION_SENTENCES`, `OrchestrationSessionSummary.interruptedWork` and
  `interruptedTurn.work` in the wait's answer.
- 543360a: An iPhone gets alerts also while Live Activities are off, or below iOS 18. Switching
  "Agent activity on this phone" on asks for permission and registers for both the
  lock-screen card and alerts. `NativePushIosRegistrationRequest.token` is optional when
  `alertToken` is given.
- 6aadfa1: Expose the original issue in Session relations so the operator can confirm it when a Task proposal changes or omits the link.
- dcc0da7: Station keeps its computer awake while agents work. `KeepAwakeStatus` and
  `useKeepAwakeQuery` say whether it does now and for what, and the
  `keepAwakeWhileAgentsWork` setting turns it off.
- b20b9c8: Read a Project's kept chat worktree sizes with `getProjectWorktreeSizes` when the Kept worktree sizes preview is enabled.
- 0c97966: Project settings lists kept chat worktrees and lets you discard them. The SDK adds `getProjectWorktrees` to read the list.
- a1337c1: Search multiple registered sources by text or combine current text with indexed matches. Copy one selected external item into a local folder with `station knowledge snapshot`. The private review queue can indicate when an approved routine is eligible for skill export.
- 93a4cd2: The lists of engines, providers, Agents and Agents to hand work to no longer wait
  for anybody to answer. A row has `readiness: 'checking' | 'no-answer'` until its
  engine or provider has answered. Read it before `status` or `available`.

  A prerequisite has `reason: 'timed_out'` when an engine's program said nothing in its
  30 seconds. It is then silent, not broken.
- 9413469: `KnowledgeDocumentMeta.textLost` says in a Project's document list that a
  document's text is in no file any more, so no search can find it.
- 9a46bcc: Add the milestone feed (#5868), behind the `milestone-feed` Feature Preview. `station milestones --project=<slug> [--follow] [--interval] [--after] [--limit] [--json]` lets the Station's operator learn which of their own chats ended a turn or need a person. It is a read you repeat: Station answers each read at once from its event record and holds nothing open, and `--follow` asks again after a pause. `@kontourai/station-sdk/client` adds `listMilestones` and `followMilestones` (an async iterator over it, with an interval from 1000 to 3,600,000 ms and a 30 s deadline on every read); `@kontourai/station-contracts/milestone-feed` adds the `Milestone` row (a kind, a Session and a time; no text, no conversation, no turn id), the page shape, limits and parsers. A turn is one row, even when a Stop is followed by the engine's own cancelled completion. Only the operator reads it, on a self-hosted Station; any other credential is refused. It covers the events still in Station's live record; a chat attached from outside Station is not in it yet, and pull request feedback is not in it. A read of the whole record is bounded: a turn that ends a second time more than 200 of its own events after the first would show as a second row. `followMilestones` asks again only after a network failure, `408`, `429` or `5xx` that is not an authority answer, and ends on everything else.
- 635df8a: Approving a new device leaves **Run commands** and **Skip approval prompts** off
  unless somebody ticks them, names them with `--scope`, or put them in the
  pairing code. An older app that approves without naming permissions leaves them
  out too. Your own device that may open a terminal can do both either way, and
  the approval says so.
- dcc0da7: A new Project with the name of a deleted one starts empty. While something of the
  old one is still there, the new one gets another short name, such as `pier-2`.

  `POST /api/projects` accepts `slugFromName`, and refuses a chosen `slug` that is
  still used with `{ takenSlug, suggestedSlug }`. A setup bundle brings a deleted
  Project back with what it left only when asked to: `takeBack`, or `--take-back`
  on the command line.

  A document uploaded to a Project that was deleted meanwhile is refused with
  `404` and nothing of it is kept. The page of a deleted Project says so and leads
  home.

  The question before Delete names a repository only when there is one, and says
  when copies kept after a failed update can still contain the Project.
- 635df8a: Station keeps the work in an agent's separate copy. When one agent hands
  work to another in a Project with separate copies, that copy went at the end
  with its uncommitted files and its commits. Now its folder goes only when every
  file in it was saved when Station last looked, also one Git ignores that somebody wrote, such as `.env`
  or a report in `out`.
  A Git repository somebody made inside it keeps the folder too.
  Its branch stays unless the base branch has all its commits. Both chats say where
  the commits are and show the changes, and the branch list keeps these branches together
  at its end. For a folder that stays, both chats and **Kept worktrees** say why,
  and Discard names what gets lost, and the build folders that go too. **Kept worktrees** also has the copies of
  helpers that started while the Project's folder was busy.

  `WorktreeOutputSettlement.evidence` has `branchesLeft`, and
  `getWorktreeBranchChanges` reads one of them. `ProjectWorktreesRead` has the
  reasons in `cleanupUnsaved`, and the worktree settlement read in `preserved`.
- f59afbc: Work that waits for a usage limit isn't resumed once the device or Station it is
  for has no access any more. That includes a guest account with its sign-in
  disabled, and a Tailscale sign-in that is somebody else's once none of their
  devices is left. Adds the outcome reason `access-ended`.
- d058c11: Add an optional read-only merge observation to pull request providers. Station uses Flow Agents for GitHub.com when checking whether every pull request kept on an opted-in Task has merged.
- d0d24b2: Add `needsYou` and `isTaskWaiting` to `@kontourai/station-contracts/attention`. `needsYou` answers from one attention read how many requests are open, how many chats have one, how many each Project has, and the same two numbers for given chats and Tasks. `isRequestOf` says whether a request is one chat's or Task's. `isTaskWaiting` says whether a Task is blocked or ready for review with nothing asked and no agent at work. An attention item carries `conversationId` when its Session's conversation has a different id.

  Add the attention kind `task-question`, a question an agent left open on a Task, and `taskQuestionTarget` to `@kontourai/station-contracts/task-memory`.
- e7f5ee2: Snoozing a chat or Task on Home, in the chat list or in the Inbox is now one
  snooze. It is kept on your Station, holds on all your devices and lowers every
  "Needs you" number; waking it anywhere brings it back everywhere. Snoozes you
  already have are kept, and the later time wins. A new question or failure ends a
  snooze at once; a finished answer does not. Until then the chat sends nothing to
  your phone or computer.

  A pinned chat or Task is pinned on all your devices too. Pins from a browser move
  to your Station with the time you made them.

  Adds `taskWorkKey` to the contracts, `keepsTasks` and `pins` to
  `ConversationWorkState`, and a pin change to `setConversationWorkState`.
- 806f714: Add local Agent selection, model turn receipts and explicit Project review requirements to the Open Factory run contract.
- 20b1f87: Add the `task-benchmark-replay` subpath for reviewing a pinned Open Factory case, starting and stopping comparison runs and recording a human verdict for each model.
- 49fcf6f: Add `@kontourai/station-contracts/open-factory-run` for the Open Factory
  rehearsal preview, including review grants, Task runs and human gate responses.
- 1da29f6: Add the `@kontourai/station-contracts/task-benchmark` subpath for reviewing a
  completed Task, exporting Open Factory 0.2.0 benchmark files and inspecting
  uploaded suites. The types distinguish a verified starting commit from an
  unpinned case.
- e2cf441: The existing standing-agents contract now supports an optional Orbit patch on creation and update. The inventory advertises patch support so newer clients can also use older hosts.

  Orbit adds a schedule agenda and per-run receipts. Cron routines accept a named time zone when the host advertises support. Existing cron routines default to UTC.

  Hosts can advertise `supportsCreateRequestId` so a client can retry a new local Orbit setup with the same request UUID after losing a response.
- 885be9b: Keep a Project room writable while a paired Station catches up. Review the destination before moving the room, and follow a confirmed move from a signed-in device. The transfer API also supports separately approved Task activation.

  Paired chat handoffs can include a reviewed patch as context. Checkpoint commands now recognize Session IDs containing colons.
- 3d17023: With **Chat workspace** on, a computer has the same two panels on every page, Chats and Usage included. Two buttons at the top right show and hide them. In every panel the "+" stands right behind the tabs, and the open tab's menu and full size are at the right end. In Chats, Terminal, Changes and Files belong to the open chat's Project. A terminal stays where it was opened when you pick another chat, and says so.

  A closed bottom panel keeps a bar with its tabs, so you can open it again there. If you don't want it, turn off **Show a bar for the closed bottom panel** in Settings › Chat, or in the bar's own menu.

  **⌘D** (Ctrl+D on Windows and Linux) puts the cursor in the chat's message box. Pressed there, it hides the chat again. A chat list you hide in Chats stays hidden the next time you open Station. The open chat stays in sight in that list, also when a panel takes its height.

  With the bar off, a button in the corner opens the panel. Chat buttons show one mark for attention, work in progress or unread replies. Hover for the counts.

  An address you typed in the Browser and haven't opened yet is still there after you move its panel or look at another tab.

  `DeviceSettings` has a new field, `closedPanelBar`.
- a2e23c8: Add the optional `delegationAttemptSettlement` handshake capability. A personal Station advertising it can return the original accepted turn's result to the paired Station that owns the delegation attempt. A sender using Remote delegation recovery checks for this capability and `delegationAttemptClaims` before forwarding.
- 782d644: Plugin authors can declare a companion port for a private app on the same Tailscale host as Station. On a paired iOS device, users can review the address, open the app in a pane and sign in to it separately.
- 90f7336: Add optional workspace file anchors to private memory decisions and file warnings to recall results.
- 410d1ca: Draft a private review from a chat message or Follow-ups in the Work map preview.
  Compare changes on sample data, save inactive and restore the previous choices.
- c3a244b: Use `createPersonalLayout` and `getPersonalLayout` from the client with an
  explicit request scope. Supply a Project subject to keep an arrangement
  private while checking that Project's layout policy.
- 435e890: Identify the default project Tasks view in layout reads and expose its stable display label.
- 635df8a: New project says that Station copies the chats you have in the folder with Claude Code, Codex and other tools, and lets you turn it off. The same switch is in the Project's settings. `ProjectConfig.copyEngineChats: false` keeps them out; Projects without the field copy them as before.
- 13301c7: Add `@kontourai/station-contracts/project-open-factory`: the view a Project's
  operator sees when inspecting its Open Factory `factory.yaml`, behind the
  Open Factory inspection preview.
- 257d72e: Learning lifecycle review lets the operator publish a reviewed Task lesson to
  Project members with access to the source Task. Use `fetchPublishedLessons`
  or `usePublishedLessonsQuery` to list lessons and open an exact revision.
  Unpublished guidance now stays in operator briefs.
- 4f72aaf: Worktree discard inspection reports when Git holds submodule data and explains why the discard is blocked. The discard route refuses with `worktree-has-submodules`. A missing folder can be discarded at its inspected branch head, and the settlement records that the folder was already missing. A completed discard is returned to the second caller if another person discarded it first. The SDK exposes the server's display sentence from verified discard refusals. Inspection also reports when the folder, its Git record, and its branch are all gone.
- 04e54f7: Read an optional, locally pinned review order with `getWorkReviewSelection`
  in the personal Work map preview. The standard distribution offers “What can
  I unblock?” and minimal omits it. Neither installs a plugin or grants access.
- 0f2b43b: You can rename a chat an engine runs, from the chat header or Chat history. The name shows everywhere the chat's title does and stays through later turns. Clear it to go back to the automatic title.
- 0d9cd00: Station recognises a repository that uses jj. It shows **jj** where it showed "HEAD", says to commit and push with jj in place of its own Commit and Push, says before you start a chat that separate copies are not available there, and tells each agent that starts there to use jj. When you start a chat, the choice is now called **The folder** or **Separate copy**, before **Current checkout** and **New worktree**. `GitStatusResult`, `DiscoveredRepo`, `ReposResult.workspaceStatus` and `TaskCodeReviewWorkspace` gain an optional `versionControl: 'jj'`, and `worktreeBase` can be `'jj'`.
- b024256: Add the tracker update preview contract and `reviewTrackerWrite` so clients can review an issue, account and proposed update before confirming it against the same Station and Task.
- 01370f2: Task attention can distinguish an unavailable question count from zero and
  identify the automation waits counted for the current reader when Task Inbox
  actions are enabled.
- 802914b: Setup Bundle previews show the exact Project name, goal and instructions included in the import and flag when they replace existing text.

  Instructions for agents now apply to every chat and Task on every engine. Check each project's instructions under Project settings › General.
- aca28ff: Preview and copy selected no-code review parts with their attribution. Restore a reviewed local copy through managed plugin installation with Portable setup bundles enabled.
- 30d68aa: Operators can supply a reviewed Task title and Project audience when sharing
  a Task. The host checks the review before publication. Existing callers can
  continue to publish with the original Project and Task identities.
- 01370f2: Use `formatLearningCitation` to match a reviewed lesson to its Task brief.
  Published lesson reads reject mismatched selections and clear withdrawn
  revisions across open readers in the same Project and account.
- 7c80cab: With Coordinator in #general enabled, a person can review an Agent answer and
  save a Task proposal. The coordinator view advertises `answerProposals` and the
  SDK adds `proposeProjectRoomAnswer` and `useProposeProjectRoomAnswer`. Starting
  the Task stays a separate action.
- 34c6ca8: A scheduled run that waits for a person's answer goes on counting as waiting instead of ending as "outcome unknown" after 30 minutes, and a run that stays in its chat's queue for 30 minutes is taken out: `SchedulerLogEntry.skipped` can be `chat-waiting` or `chat-busy`, and the scheduler sends `job.skipped`.
- 55173f8: Read a page of Project work and reopen its evidence under current access with
  `getProjectWorkFacts` and `openProjectWorkTask`. The Work map and Task collaboration
  previews expose separate audiences. Task supervision records why a wake waits
  and when it can become eligible, if known.
- 8034e13: Publish adapter support for authored tool approval rules at the `tool-rule-support` subpath. The new declarations distinguish named tools, wildcards, qualified MCP paths, and reserved servers. Existing `ToolPolicyDelivery` shapes remain compatible.
- 6ce4304: A chat says what became of a request also when it is opened later: a command that was
  allowed reads "Allowed", one nobody decided in time "Expired" instead of "Canceled".
  An answered question reads "Answered", because Station does not record who answered.
  `approvalDecidedBy` and `InputRequestRecord.decidedBy` are shown where they are set.
- 8dc09b5: A fork can carry a side chat marker. `forkConversation` takes an optional `relation: 'side-chat'`, and the fork answer and the fork provenance (`ConversationForkProvenance`, which now also carries its optional `branchPointTurnId`, `sourceSessionId` and `continuation`) return it as `relation`. A side chat is an ordinary fork with that marker, and everything else about it is any fork's. A Station accepts the marker only while its Side chats preview, `SIDE_CHATS_PREVIEW`, is on and only on a person's own request (an agent credential that sends it is refused, and its ordinary forks are not), and refuses it otherwise. It returns the marker beside fork provenance on the conversation list rows and in the conversation point read, and only while the preview is on (with it off those two reads do not look at side chats at all); `read_conversation` and every other read never carry it (its provenance still names a side chat's parent with the preview off). A side chat's fact carries `branchPointTurnId` and no `sourceSessionId`. A side chat is saved under an ordinary fork's title. A fork without `relation`, and every fork recorded before it, is an ordinary fork.

  A side chat is recorded on the side chat itself: no fork fact is appended to its source's stream, so the source's events, history time and archive state stay as they were. A side chat is one level deep: asking one of a side chat is refused with `CONVERSATION_FORK_REFUSAL_CODES.sideChatOfSideChat`, a 51st on one conversation with `.sideChatLimit`, and a side chat into another Project than its source's with `.sideChatOtherProject`. `ConversationLookup` (the conversation point read, `fetchConversationById`) now carries `forkProvenance`. A fork key already used for a fork of the other kind is refused with `CONVERSATION_FORK_REFUSAL_CODES.idempotencyConflict`.

  Not behind the preview: opening an unsent ordinary fork to the built-in Agent no longer answers 409 `conversation-context-unavailable`. The open and lookup routes compared the saved record's stored Agent key with the fork's public Agent identity, and the built-in Agent is stored under a different runtime key; they now compare runtime keys, as the fork and delete routes already do.
- f59afbc: An answered Tailscale sign-in says what still uses it (`LoginOwnerAnswer.usedBy`),
  and its name can be removed once nothing does.
- 3850193: Reading a skill returns its `revision`. Saving with `expectedRevision` is
  refused with `skill-changed` when a newer version was saved in the meantime.
- 69e19c3: A Station stream can end on purpose so that its caller is decided afresh. Its last frame is `station:reconnect` (`SSE_PLANNED_RECONNECT_EVENT`, with `plannedReconnectDelayMs` to read its `{ "afterMs": n }`). `fetchSSE` keeps that frame from `onMessage`, calls neither `onError` nor `onRetry` when the stream then ends, waits the requested delay (at most 10 seconds) and reconnects from the same `Last-Event-ID` with its backoff untouched.
- e5838bb: Report whether a worktree Project has a commit at HEAD in its chat defaults. The composer explains when a first commit is required before Start.
- 700433c: A start asks only the Agent's own engine and waits up to 25 seconds for it. It is
  refused with `engine_no_answer` when the engine stays silent and with
  `engine_not_ready`, naming what is missing, when it can't run. Nothing was sent then.
- 13f33ec: **Instructions for every agent** starts empty. Station adds your text before
  the instructions of each agent on its own engine, including the Assistant.
  The Assistant keeps its built-in instructions. On upgrade, Station clears
  the old factory text only if it matches exactly. Claude Code, Codex and other
  apps continue to use their own instructions.
- affcb35: With the `station-default-tools` Feature Preview on (it is off by default),
  each chat a person starts gets a small set of Station tools on any Agent
  (`STATION_DEFAULT_ORCHESTRATION_TOOLS`), decided when the conversation starts
  and recorded as `stationSessionTools` in reserved start metadata.
  `AgentTools.stationDefaults: false` opts an Agent out, and a foreground message
  can carry `stationTools: 'none'` to start a conversation without them.

  Muse Code and the GitHub Copilot SDK engine now receive that set too, as one
  HTTP MCP server whose credential serves only those tools. Their capability
  matrix `toolServers` cells are `session` with a `builtinStationControlDelivery`
  carrying `scope: 'default-tools'`; `deliversAuthoredToolServers(matrix)` says
  whether an engine delivers the tool servers an Agent names, which those two
  do not.

  That set is now one tool server on the Agent, **Station tools**
  (`STATION_ORCHESTRATION_SERVER_ID`, `station-orchestration`). An Agent holds
  it as `AgentTools.stationDefaults` (absent: added by Station; `false`:
  removed; `true`: added back) and selects its tools with
  `station-orchestration_<tool>` entries in `tools.available`.
  `POST`/`DELETE /agents/:slug/tools` and Agent saves accept the id without
  storing it in `tools.mcpServers`; a tool outside the set is a 409. New
  contract types `AgentStationToolsConfig`, `AgentStationToolsView` and
  `AgentStationToolsDraft`, `EnrichedAgentProjection.stationTools` on detail
  reads, `GET /agents/:slug/station-tools`, and the SDK's
  `useAgentStationTools` and `readAgentStationTools`
  (`@kontourai/station-sdk/tool-library`).
- e025164: Add scoped APIs for task connection review and removal, Project folder offers,
  runner capacity, Station comparison, Flow assignments and linked conversation
  history. Report available Station storage when the host provides it.
  Expose the sending Station’s optional Activity link for a peer task and the
  host’s credential requirement for scoped session reads.
- 0fe1ac1: `GateExceptionAttentionItem` says which step stopped, what is missing, since
  when, and whether the reader may accept the exception. `GateAttentionSource`
  has no `threadId` for a Flow run that no chat is bound to.
- a82ab74: A Task agent request that never reached its agent now says so. `TaskRoomWorkOutcome` gains the refusals `folder-busy` (with the busy Task when the requester may see it), `own-copy` and `not-started`, and `submitTaskRoomAgentRequest` returns them instead of throwing. `useSubmitTaskRoomAgentRequestMutation` takes an optional function that returns the `AbortSignal` of one sending, and fails at once while offline instead of sending later by itself.
- ea22f75: Task memory can retain a selected answer in new session briefs. Task code review exposes requirement freshness and readable active writer conversations for the recorded checkout. Supervision clients can derive the original delivery key for a wake.
- 5fa1433: Say who is at work on a Task. `describeTaskWorkNow`, `taskWorkNowWords`, `shownTaskWorkNow` and `taskStateLine` in `@kontourai/station-contracts/task-lane` read the Task's own run and the chats in the new `TaskLaneInput.chatWork`; `deriveTaskLane` returns the result as `now` and files the Task by that run. `sessionNeedsLabel` names what a person does next for a run that waits for them. While one agent waits for an answer, `alsoWorking` counts the others at work. A Task without activity is worded by its status instead of "Not started". Task-list rows can carry `allWorkChatsReadable`, only for the Station's own operator.
- c191fb9: Add the per-device `textSize`, `interfaceFont` and `codeFont` device settings, with `TEXT_SIZE_DEFAULT`, `TEXT_SIZE_MIN`, `TEXT_SIZE_MAX`, `TEXT_SIZE_STEPS` and `FONT_CHOICE_PATTERN`, so an interface can scale its type and choose its fonts without account or server state.
- c9f3c7a: Third-party history is now an ordinary setting with a consent for each
  provider, replacing its Feature Preview. Add `ExternalSessionHistorySettings`,
  `EXTERNAL_SESSION_HISTORY_PROVIDERS` and the refusal `reason` type, plus
  `useExternalSessionHistorySettingsQuery`,
  `useUpdateExternalSessionHistorySettings` and their client functions on the
  new `external-session-history-settings-query` subpath.
- de78c99: Tool server details include a revision. Pass it as `expectedRevision` when
  saving to detect a newer edit before replacing it.
- 4035357: "Track changes" gives a Project folder without a history its first snapshot with
  one press, of exactly what the person was shown. `@kontourai/station-sdk/track-changes`
  reads the offer, starts it, follows it, and moves Station's own first history
  aside again.
- 70a16c7: Add optional team responsibility to stepped automation rules, current names and limits on rule reads, and a snapshot on each Task mandate. Report revocation when team access changes or the policy becomes unavailable.
- b81f7eb: Handle the optional `turnObservationLost` receipt on Session summaries and
  state changes. When Station cannot store the accepted turn's terminal, the
  corresponding run can read `outcome_unknown`. Check the result before
  sending more work.
- 0b5ea5a: Handle the new nonterminal `request_unavailable` run status when a Station
  cannot answer an open blocking request. The orchestration response keeps
  its `answerability` observation and the generic run carries it in
  `metadata.answerability`.
- 08b23de: Inspect an Agent Plugin review and preview Project-specific Skill, ordering, view and routine choices with `station plugin review`. Inspection leaves the package and Station unchanged.
- 3e8867a: A unified search result may carry an optional `provider`, the forge of the
  linked pull request a chat result matched (`github` or `gitlab`), so a client
  can name it a pull or a merge request. `searchStation` accepts the field only
  as text.
- 125d4f7: Show untrusted text the same way on every approval and label surface. The new
  `@kontourai/station-contracts/display-text` subpath owns `displayText` and the
  line, join, bound and truncation helpers, and
  `@kontourai/station-shared/display-text` re-exports it unchanged.
  `sanitizeUntrustedDisplayText` now bounds `displayText`: it keeps the joiner
  inside an emoji sequence, turns control characters into spaces so words no
  longer merge, and still removes bidi and invisible characters. `displayText`
  also removes a joiner at the edge of a word, where it joins nothing, and now
  removes every format character except ZWJ and ZWNJ, including the shorthand
  and musical format controls and interlinear annotation marks it used to let
  through.
- b07750c: The record of an update keeps when it started, when the data was copied and
  when the new version was started, and after a way back whether the data from
  before is in place again. While a new version is on trial, the page server's
  readiness answer names the update and its step.
- 2b68495: Expose the verified Git revision of an accepted prepared delegation in
  receiver lookup and the coordinator's retained Task history when matching
  evidence is available.
- de78c99: Station makes a new Project's folder where people find it, in `~/Station`, or
  where they say. Automations with Codex, and agents that hand work on to Codex by
  themselves, can now run in a Project whose folder Station made. Creating a Project and cloning a repository take
  `parentDirectory`, a clone takes `projectName`, and `NewProjectFolder` says
  beforehand where the folder goes. In a container the folders stay on the data
  volume.

  `station home backup` holds Station's own data only. It now ends with the Projects
  whose files lie elsewhere, so that you can back up those folders as well.
- f8b1bda: Allow the sender to send a refused chat follow-up again with its files. Station retires the previous key when it accepts the replacement and keeps uncertain deliveries separate. When known, the inbox lists the kinds of attachments the agent refused.
- 68d66bc: Add the Wi-Fi listener behind the `lan-listener` Feature Preview, which is off
  by default. `AppConfig.lanListenerEnabled` lets a Station that accepts only
  local connections listen over plain HTTP on this computer's private address on
  the default route's network. It listens only while the computer is on the
  network it was turned on for, identified by interface, subnet and gateway MAC
  address. `LanListenerStatus` reports `disabled`, `listening`, `paused`,
  `unavailable` or `not-needed`. `paused` means the computer is on another
  network. `POST /config/lan-listener/network` ("Use this network") confirms the
  current network. Only the operator in person on that computer may call it,
  never an agent or a paired device. The SDK adds `confirmLanListenerNetwork`
  and `useConfirmLanListenerNetworkMutation`, which reject with the route's
  sentence and HTTP `status`.
- 635df8a: Pictures an agent names by a Windows path (`C:\work\chart.png`) show in the
  chat. Before, the page dropped every address that starts with a drive letter.
  An image address of another computer (`//server/share/x.png`) is no longer
  loaded.
- 13f33ec: Work on a connected Station that doesn't answer shows as "Last known: Working"
  instead of "Working". Adds `OrchestrationDelegationContext.statusUnavailable`.
- 435e890: Add Plugin preview's project manifest requirement and show the coding diff pane as Changes.
- 441b367: A kept Project worktree can report that Session cleanup preserved it for its submodule repositories. Discard inspection distinguishes a leftover folder, a worktree on another branch, and a worktree with no branch checked out. A broken branch reports unreadable. Discard inspection reports a Git lock on a present or missing worktree. It includes the lock reason when Git supplied one.

### Patch Changes

- f59afbc: A refused message has its own code while the owner hasn't said whose the chat is (`owner_answers_first`), with its sentence.
- c6cd34c: An agent on any engine (Claude Code, Codex, ACP) can hand over a finished file
  with the new Station Control tool `declare_file`. Station keeps it with the chat,
  as it does for its own engine's `declare_output`. `stationToolPhrase` words the
  call, such as "Delivered report.html".
- dcc0da7: If you pick a saved Claude or Codex account, Station now uses that account, also
  when an API key is set in the shell it was started from. Claude usage limits
  ignore spent extra-usage credits when working out the reset time, and a stopped
  Claude gets time to exit before it is killed.
- dcc0da7: Codex sessions stay in your history after Codex compresses their files, and
  sessions with many tools are listed too.
- 5d6500e: Expose interrupted repository acquisitions and pending checkout cleanup on existing receipts.

  Startup also clears unclaimed checkouts from older cancelled acquisitions. It preserves directories used by a Project, and cancelled receipts remain available.
- b07750c: A reply that is still being written shows once after a reconnect, also when the
  history could not be read again. It used to appear twice until it finished.
- 73bf1ab: Monitor state can report a read-only `needsResolution` while its Task has an unconfirmed outcome. Resolve that Task before restarting the monitor, even when its usage is known.
- 3e8867a: A session summary whose latest turn ended on a process-level error now carries
  that error's own `lastTurnTerminalSequence`, with no terminal turn id, so
  clients order it by the host's sequence instead of by time.
- 3e8867a: `ProjectMetadata` carries the Project's saved `defaultAgent` with its other
  new-chat defaults, so a list can name the Projects that start on an engine.
- 58056de: Reset Station settings no longer turns on copying Claude Code and Codex conversations from folders outside your Projects. `attachedSessionsOutsideProjects` now defaults to off when it is missing.
- 73bf1ab: Scheduled Project jobs can report a read-only `projectHold` when they cannot start. The stored `enabled` choice is unchanged.
- dcc0da7: Claude reads a message you send while a command or subagent is running. After
  three seconds the running work moves to the background and keeps going, and
  stopping the turn stops it too. Messages other agents send into a running chat
  work the same way.
- 12ee6f0: GitHub workflow-run rules can match `run.head_repository_id` and
  `run.cross_repository`. Fork runs omit the head branch. Base repository
  matches ignore ASCII letter case. Partial polls save their coverage cursor,
  and a fresh run can still be picked up when it appears behind that cursor.
  A source configured as `Owner/Repo` now admits runs when GitHub spells it
  `owner/repo`, so matching live rules can start Tasks. A fork run that matches
  a rule keyed on branch opens its own episode because it has no branch key.
- 4195f26: The first anonymous usage report no longer covers the day before you turned sharing on. Reports start with the day after your answer, and nothing is sent from days when sharing was off. The description of `telemetryTier` now says so.
- de78c99: Windows can create session groups and show pictures from a Project. Group
  commands now explain when a session result still needs to be saved.
- 7d03f16: Add `createWorkloadOwnedStdioTransport` to `@kontourai/station-shared/mcp`. It
  starts a stdio tool server with the same secure-argument handling as the
  managed launch, for a caller that owns the child's workload itself. A
  `${NAME}` argument resolves from the given secure fields only at spawn time,
  and the transport's parameters keep the placeholder. These refusals throw
  before any workload is prepared or child started:

  - `UnsavedToolServerSecureFieldError`: an argument names a field the
    definition lists in `requiredEnvNames` but never saved.
  - `ToolServerArgumentClassificationError`: the argument list cannot be
    verified.
  - `MissingToolServerArgumentValueError`: a secure field has no value.

  A failed spawn's error carries no argv. The returned `launch` is the prepared
  workload, which the caller retires with `ownWorkloadTransport`.

  The managed stdio launch now throws `UnsavedToolServerSecureFieldError` for
  the unsaved required field case, with the same message as before.
  `@kontourai/station-contracts/tool-server-arguments` exports that message as
  `UNSAVED_TOOL_SERVER_SECURE_FIELD`.

## 0.15.0

### Minor Changes

- c4272d5: Add `AMBIGUOUS_DEFAULT_MODEL_CONNECTION_MESSAGE` and `AMBIGUOUS_AGENT_MODEL_CONNECTION_MESSAGE` to `@kontourai/station-contracts/managed-model-binding`: the two sentences the server refuses a turn with when more than one model connection is enabled and nothing names which one to use (the provider service's, and an unbound agent's). The server throws them and clients that recognise the refusal match them, so the two cannot drift apart. The sentences themselves are unchanged.
- c4272d5: An automation can have a display name. `SchedulerJob`, `AddJobOpts` and `UpdateJobOpts` carry an optional `displayName`, checked by `isSchedulerJobDisplayName` (no controls, separators, bidi controls, invisible fillers or tag characters, so subdivision flags are refused) and bounded by `SCHEDULER_JOB_DISPLAY_NAME_MAX_CHARS`. `name` stays the internal slug that routes, runs and grants are keyed by, so renaming an automation (`displayName` on an update; `null` removes it) keeps its id and its runs.

  `AddJobOpts.name` is now optional: a create that gives only `displayName` gets the first unused slug of `schedulerJobSlugCandidates`, decided by the host against every job; a taken slug is refused with `SCHEDULER_JOB_NAME_TAKEN`. The create answer is `SchedulerCreateResponse`, whose `name` is the slug the job was stored under; `createJob` in the SDK client returns it. Hosts that do this advertise the new `schedulerJobDisplayName` capability flag, read with `useSchedulerJobDisplayNameCapability()`. A Station without it drops `displayName` and still answers success, so clients offer renaming only with the flag and name the slug themselves there.
- de1aed1: Automation policy changes are explained and scoped (#4511), the operator
  surface is complete (#4513), and the isolated-repair tick refuses intents whose
  rule was deleted or changed kind (#4575).

  Policy: a retained action's fingerprint covers only authority-bearing fields
  (the source's repository, enabled/revoked state and the grant for this rule's
  Project, Agent and action; the rule's mode, matcher and action). Renaming a
  rule or a source, or changing a rate limit, episode policy or poll interval,
  no longer stops work. A change to the action's instructions or budget is an
  amendment: the action adopts it and the running Session gets the new text as
  its next turn. Any other change is a revocation: automatic work stops, the
  Session is marked blocked and the Task moves to `blocked`, both with the
  reason. A person's own turn into that Session is admitted under their
  authority (no rule budget, and Ask instead of an inherited Auto) and the
  Session becomes theirs. This boundary survives action settlement and runtime
  restart; a failed hand-over or approval write refuses the turn before send.
  Intents retained before this change still match
  until their rule or source changes in any way.

  Task reads (`GET /api/tasks/:taskId` and `/graph`) carry `automation`
  (`AutomationTaskProjection`): the immutable `AutomationTaskMandate` the Task
  started under, its amendments, revocation and hand-over. Task Details shows it
  as "Started by automation".

  Operator surface: every `AUTOMATION_OPERATOR_SURFACE` verb has a route, an SDK
  function and a `station automation` action, plus the new `update-rule`
  (`PUT /automations/rules/:target`). Station Control MCP gains the four read
  tools only. Mutations need the operator in person and edit `dispatch-task`
  rules only. `retry-episode` gives an exhausted episode exactly one more
  attempt under the rule's current policy.

  Ledger: a held claim records `suppressed` with its reason (`rate-limited`,
  `rule-active-limit`, `concurrency-limit`, `episode-active`,
  `episode-exhausted`, `episode-indeterminate`). A refused intent keeps its
  refusal reason (`policy_changed` and the new `admission_refused`), never
  `policy_unavailable` by default.

  Breaking for type consumers: `notify` is no longer an action kind and
  `received` is no longer a delivery outcome; nothing ever executed or wrote
  either. A stored grant listing `notify` drops it on read; a stored `notify`
  rule makes the configuration unreadable (fails closed). Downgrade: once an
  episode has been retried, an older Station cannot open the ledger and reads
  Automation as `policy_unavailable` (fails closed).
- 6b587ac: `SchedulerJob.pausedItself` gains an optional `reasonsDiffered`: whether the runs behind the pause each recorded a reason and the reasons were not all the same (true), or they agreed or one recorded none (false). It is absent on a pause stored by an older Station, where it is unknown, and once the job is turned back on. A client that does not know the field ignores it, and a client that reads it from an older Station sees it absent, so nothing changes for either.
- 6b587ac: `SchedulerJob.pausedItself` gains an optional `reason`: the one failure the paused runs shared, as each recorded it. It is absent when the runs failed for different reasons, on a pause stored by an older Station, and once the job is turned back on. A client that does not know the field ignores it, and a client that reads it from an older Station sees it absent, so nothing changes for either. The run summaries Station lists also carry `metadata.skipped` (`"late"`) for a late occurrence recorded missed.
- e3340d8: An automation's turn that a person stopped now reads `stopped` instead
  of `failed`: `AutomationActionIntent.state` and `AUTOMATION_DELIVERY_OUTCOMES`
  (and the semantic-dedupe subset) add `stopped`. The wall budget, an
  engine failure, a restart, a revocation and a Stop sent by an Agent still
  read `failed`. `SessionStopSettledEvent` adds an optional `byPerson: true`,
  set when the Stop passes Station's person check (an operator credential
  or a person's paired device; never a delegation-kind device or a request an
  Agent may have made).
  Clients that list deliveries without validating the outcome, as the SDK
  does, show the new value unchanged.
- 302129e: An Automation rule's action and a source's grant may name their Project by
  slug as well as by id. Station stores the Project's id; when a value is one
  Project's id and another's slug, the id wins. Creating or editing a rule or
  grant that names no Project is refused, quoting the value. A delivery whose
  rule names a Project that no longer exists is refused with the new reason
  `project_unavailable` in `AUTOMATION_REFUSAL_REASONS`, and no Task starts.

  `AutomationEpisodeRecord` gains an optional `startFailed: true` for an open
  episode whose latest start failed before its Agent started; retry-episode
  now accepts such an episode, with `startFailure: 'agent-option-unsupported'`
  when the rule asks for an approval mode its Agent cannot take.
  `AutomationEpisodeList` (`GET /automations/episodes`) adds
  `actionsUnavailable` while no automation Task can start, and
  `listAutomationEpisodes` returns it.

  A dispatch-task rule's `approvalMode` adds `connection-default` (the
  Agent's own approval settings; no per-invocation setting is sent). Omitted
  still means `ask`, and an Agent that cannot be told `ask` is refused before
  any Task is created. Open episodes add `startFailure` values
  `agent-own-approval-required` and `task-not-canceled`, and
  `retryNeedsRuleChange`; `actionsUnavailable` adds `detail`.

  Delegation and Station Control starts change for an ACP connection whose
  approvals Station answers (`acpApprovalControl` of `station` or `requests`):
  an ACP Agent on such a connection now accepts a per-invocation
  `approvalMode` instead of refusing it; other Agents are refused as before.
  A start whose Task could not be canceled keeps `task-not-canceled` on its
  open episode only while that Task is live, so Retry returns once the Task is
  canceled or done.
- 2ad52ad: `SchedulerJob` carries two more read-only fields from the list read. `recentOutcomes` holds the job's last `SCHEDULER_RECENT_OUTCOMES_LIMIT` (12) finished runs, oldest first, each a `SchedulerRunOutcome` (`worked`, `failed`, `skipped` for a late occurrence recorded missed, or `unknown`), counted by occurrence so a run that retried is one, with `more` when older runs exist. `pausedItself` (`{ failures, at }`) is present while Station keeps the job turned off after repeated failures and nobody has turned it back on. Both are absent from an older Station and when the reader may not read every run of the job, so clients treat absence as unknown.
- c4272d5: A reply the engine stopped at its output limit no longer reads as finished. `OrchestrationSessionSummary.lastTurnCutOff` (`'max-tokens'`) is set while the Session's latest turn completed with `finishReason: 'max-tokens'` and no turn is open after it; `sessionLadderWord` then answers the new `SESSION_STATUS_WORDS.cutOff` ("Cut off") instead of "Done". The runtime-event projection marks that turn's last row with `metadata.turnCutOff`. Claude Code (a `max_tokens` result), ACP agents, the Station agent (an SDK `length` finish), Ollama and Bedrock report an output-limit stop. Codex, Muse Code, OpenCode and Copilot never do: their adapters report only `stop`, `cancelled` or `other`, so their cut-off replies still read "Done". Absent on older hosts.
- c14fef4: Add a check for a provider before it is saved. `POST /api/connections/check` answers what a check of a key and an address saw without storing the provider, and the SDK gains `useCheckModelConnectionMutation` (with an `AbortSignal`) and `ConnectionCheckUnsupportedError` for a host that does not have the route. The contracts gain `ConnectionPreSaveCheck` and an optional `sizeBytes` on `ModelOption`. The route is the Station operator's alone, refuses link-local and cloud metadata addresses, never follows a redirect and never uses a saved key; a saved key now also stays bound to the address it was saved for, compared with a case-insensitive scheme and host and a case-sensitive path and query. A catalogue entry that carries the key, of any length, is dropped from the check, the saved record, the inventory and the legacy `GET /api/providers/:id/models` read, and the key-bearing check and save mutations are evicted from the cache once they settle. A refused save now rejects with a `StationHttpError` that keeps the observed status (still an `Error` with the same message), so a caller can tell a refusal from a failure that leaves the outcome unknown, and `ModelConnectionCheckInput` is exported. A failed save now says whether it wrote anything: a refusal before the write carries `persisted: false` (kept on `StationHttpError.persisted`), and an error after the write began is a 500 with `code: "connection_save_outcome_unknown"` instead of a 400. A key shorter than 8 characters now drops only a catalogue entry that equals it or holds it as a whole token, and a catalogue the filter empties answers `catalog-unavailable` with `modelListHidden` on `ConnectionPreSaveCheck`. A delete follows the same rule: a refusal before anything was removed carries `persisted: false`, an error after the delete began is a 500 with `code: "connection_delete_outcome_unknown"` instead of a 400, and a failed `useDeleteModelConnectionMutation` rejects with a `StationHttpError` that keeps both.
- e308051: A child transcript can be read the way a chat reads it. `ChildWorkTranscriptPage` now carries `offset` and `endOffset` (where a page's messages start and end; a read from past the end names the end), and `getChildWorkTranscript` accepts `tail: true` for the latest messages. The new `useChildWorkTranscriptTailQuery` opens on the latest messages, loads older ones through `fetchPreviousPage`, and while the child runs reads only the messages past its last `endOffset`, instead of re-reading every loaded page. Against a Station from before page ranges it pages forward by `nextOffset` (`hasLaterPage`) and re-reads its pages while the child runs.

  Approval copy is plainer. `toolPolicyDeliveryExplanation` now reads, for example, "Station's approval rules apply to every tool call." and "This engine handles its own approvals; Station's rules aren't used.", and the approval-mode setting's `never` option is labelled "Full access".
- a80f89f: Send staged images to a running child turn when its reported steer control advertises image input. The child steering API accepts image-only messages and messages with a caption. Existing text messages keep their original wire format.
- 48f7b36: OpenCode and Copilot now report a reply stopped at the output limit, and Claude Code also reports a context-window stop, so these cut-off replies read "Cut off" instead of "Done". A finished delegated task whose latest reply was cut off carries `ChildWorkItem.cutOff` beside its `completed` status (`childWorkCutOff`), and its Agents row and background-task chip read "Cut off". The chat's sub-agent card reads "Cut off" for any completed child that carries the fact, though no producer sends it one yet. The push for such a turn reads "Your agent's reply was cut off" instead of "Your agent finished". Codex and Muse Code report no stop reason on a completed turn, so their cut-off replies still read "Done". Absent on older hosts.
- ec227ca: Derive a Task's board lane from live facts instead of its stored status. Contracts add `@kontourai/station-contracts/task-lane` (`deriveTaskLane`, `partitionTaskLanes`, and the Task pull request facts shapes) and optional `draft`, `reviewDecision` and `mergeReadiness` on `PullRequest`. The SDK adds `useTaskPullRequestFactsQuery` for `GET /api/tasks/pull-request-facts`.
- 9294965: Add optional `viewingSessionIds` to `FocusReport` and `FocusSurfaceSnapshot`
  in `@kontourai/station-contracts/presence`, with `FOCUS_VIEWING_SESSION_IDS_MAX`
  and `FOCUS_VIEWING_SESSION_ID_PATTERN`. A focused document that lists the chat it
  shows quiets a finished-turn (`done`/`info`) alert on the person's other surfaces
  only for that session. A report without the field keeps device-wide focus.
  Hosts built before this field answer 400 to it, and the Station client then
  reports without it.
- b7f8c61: Allow `resolveConversationOpen` to report an authorized empty-context
  reservation as `fresh-context-ready`. The earlier transcript remains readable,
  and the next successful continuation starts the reserved Session with fresh
  context. The result exposes reservation identities separately from execution.
- 3475cd8: Add `station acp setup` and the safe `ACPEngineSetupEntry` catalog contract for guided engine setup. Engine setup links lead to Station's existing connection and sign-in pane; installation and credential operations stay with the person. ACP command-catalog actions reject an engine id instead of implying they check that engine.

  The `@kontourai/station-sdk/engine-setup` entry provides scoped installer and Agent-tool hooks. The guided pane reviews and runs built-in installers in a visible terminal, verifies device-code sign-in, repairs launch arguments in place, and explicitly selects Station tools while preserving authored settings. Installer retries reconcile the saved attempt; Stop targets that exact attempt. The supervisor's protocol 1.4 negotiates a process-owned lifetime before starting a bounded command.
- 91be223: A Session whose turn start may have reached its engine no longer refuses every later message until Station restarts when that engine is observed gone. Contracts add to `@kontourai/station-contracts/orchestration` the refusal codes a send gets while an earlier start blocks it, so clients can say what clears it instead of suggesting a retry: `TURN_START_HELD_CODE` (`turn_start_held`: the next send settles it once the engine is seen to end), `TURN_START_HELD_UNTIL_RESTART_CODE` (`turn_start_held_until_restart`: the engine cannot report ending, so it stays held until the turn ends or Station is restarted) `TURN_START_BUSY_CODE` (`turn_start_busy`: another start has not finished) and `CONVERSATION_PREDECESSOR_ENGINE_LIVE_CODE` (`conversation_predecessor_engine_live`: a continuation refused while the failed predecessor's engine process still runs). Shared adds to `@kontourai/station-shared/runtime-event-projection` `TURN_ENGINE_ENDED_MESSAGE` (the interrupted-turn banner when Station settles such a start at runtime), `TURN_ENGINE_ENDED_CONTINUE_PROMPT` and `turnInterruptedContinuePrompt(reason)` (Continue after that banner does not claim a restart), and `TURN_COMPLETED_AFTER_INTERRUPTION_CODE` (the `runtime.warning` shown when a turn recorded as interrupted completes after all).
- 610296d: Add the Claude Code and Codex installers to the engine pages, and graduate Guided engine setup from its Feature Preview. Only the Station operator can start, watch or stop an installer; anyone else is refused with the code `operator_only`, which the SDK reads as nothing to show. The installers run in a read-only terminal with a clean environment and one npm install at a time. `EngineInstallFailureKind` gains `script-blocked`, `EngineInstallTerminalSetup` gains `docsUrl` and `output` (`complete`, `truncated` or `unavailable`), and `useEngineInstallTerminal` and `useEngineStationTools` no longer return `offered` or wait on the preview. A failure kind a client does not know reads as the installer stopping. `Prerequisite` gains an optional `found`, set when a completed lookup found a command-line program whatever its health check said. The installer read accepts `failureKinds`, and the feature-preview list carries a `transitional` entry for Guided engine setup so clients released before it graduated keep their controls; the SDK drops entries marked `transitional`.
- 64522c2: A Station records a default for new chats. `AppConfig.newChatDefault` (`{ agent, reason }`) names the Agent new chats start with when nothing closer names one: `first-signed-in` when Station picked the first engine whose sign-in it has verified, in the fixed order Claude Code, Codex, other engines by id; `chosen` when a person picked it. `describeNewChatDefaultViolation` is the one rule: a `first-signed-in` record is written only while none exists. `ROUTE_WRITTEN_APP_CONFIG_KEYS` and `routeWrittenKeyRefusal` name the settings only their own routes write (`firstRun`, `newChatDefault`). `StationCapabilityFlags.newChatDefault` reports a host that serves `POST /config/new-chat-default`. The SDK adds `useNewChatDefaultCapability()` and `useRecordNewChatDefaultMutation()`; the mutation resolves `recorded: false` with the standing default when the host keeps one it already has. A sign-in the engine sign-in hooks see finish now re-reads engine readiness (Agents, picker catalog, connections).

  Behaviour change: on an upgraded Station with no remembered Agent, new chats move from Station's assistant to the first engine whose sign-in Station has verified.

  `station config set --offline` refuses `firstRun` and `newChatDefault`, naming the route that writes each.
- 613b900: Add `NOTIFICATION_STATION_QUERY_PARAM`, `isNotificationStationId` and `notificationSessionHref` to `@kontourai/station-contracts/notification`. Every OS notification link now names the Station that sent it, and every channel opens a session through one href, so a client connected to another saved Station switches to the sending one before it opens the conversation.
- 2d61598: A plugin install, update or removal that Station saved but did not finish applying is no longer reported as a failure. When the runtime pass does not complete, these routes answer `202` with `success: false` and `configurationActivation.status: 'pending'`. `usePluginInstallMutation`, `usePluginUpdateMutation`, `usePluginRemoveMutation`, `requestPluginRegistryInstallAction` (install and uninstall) and `requestRegistryCatalogAction('plugins', …)` used to throw "Install failed", "Update failed" or "Remove failed" for that response. They now resolve with the result. For an install or update the plugin is then not active, and Station does not retry its activation: it stays in Needs recovery until a person recovers it. A removal finishes unloading on Station's next reconciliation. A plugin list read made while the install request is still open reads `installationReadiness` as `pending` and also carries `activationInFlight: true`: clients offer no recovery for that row until the flag is gone. A client that predates the flag reads the row as `pending`, as before. `station plugin install`, `station plugin update`, `station plugin remove` and `station registry install` print the same outcomes.

  `@kontourai/station-contracts/plugin` adds `readPluginLifecycleResponse(status, body)` (`applied`, `saved` or `refused`) and `pluginLifecycleUnapplied(body)` (`activation` or `projection`), so every caller reads the response the same way, and `describeActivationDeadline(ms)` for saying the deadline in whole seconds. `PluginInstallResult` gains an optional `configurationActivation` field whose `recovery` (`required` or `none`) and `deadlineMs` say whether the plugin needs recovery and why; readers branch on `recovery` and treat its absence (an older server) as unknown, and `recoverPlugin` reads its response through the same function. A `202` without that marker is still a refusal.
- 7c54e90: Add the Project brief, Project memory and Project usage, behind the `project-coordination` Feature Preview. Contracts add `@kontourai/station-contracts/project-session-context` (the brief and memory note shapes, their limits and parsers, and `composeProjectSessionContext`, the one composer of what a new Session in a Project starts from), `ProjectConfig` `goal`, `instructions`, `coordinatorEffort`, `taskModel`, `taskProviderId` and `taskEffort`, the `PROJECT_SESSION_CONTEXT_METADATA_KEY` and `PROJECT_SESSION_CONTEXT_COMPOSED_METADATA_KEY` reserved metadata keys, `projectBrief` and `projectMemory` context-injection blocks, a `project` usage grouping with `projectSlug` attribution, `projectUsageTotals`, and the `PROJECT_MEMORY_FULL_CODE` (`project_memory_full`) refusal, mapped in `PROVIDER_FAILURE_KINDS` to the non-retryable `conflict` kind. Shared's turn provenance fold reads the Project context a turn carried on every engine. The SDK adds Project memory clients (`listProjectMemory`, `getProjectMemoryNote`, `createProjectMemoryNote`, `updateProjectMemoryNote`, `deleteProjectMemoryNote`) and a `projectSlug` usage rollup filter.
- 097e7e0: Add the Project Library. Contracts add `@kontourai/station-contracts/project-library` (`ProjectLibraryPage`, `ProjectLibraryItem`, `projectLibraryUploadPath`, `filterProjectLibraryItems`, `projectLibraryTasks`, `sortProjectLibraryItems`) and the optional `projectLibrary` capability flag. The SDK adds `@kontourai/station-sdk/project-library` (`useProjectLibraryQuery`, `useUploadProjectLibraryFileMutation`, `useDeleteProjectLibraryFileMutation`, `downloadProjectLibraryContent`, `readProjectLibraryCapability`) for `GET/PUT/DELETE /api/projects/:slug/library…`, available while the `project-library` Feature Preview is on.
- 890bb71: Add the coordinator in a Project Room's `#general`, behind the `project-room-coordinator` Feature Preview. Contracts add `@kontourai/station-contracts/project-room-coordinator` (the Project's coordinator limits and their parser and defaults, `askedForPullRequest`, `parseCoordinatorReply` for the reply's `station_routing` block, the row states, the suggested-Tasks card view and the status sweep result), `ProjectConfig.roomCoordinator` and the `projectRoomCoordinator` capability flag. The SDK adds `@kontourai/station-sdk/project-room-coordinator`: the card, Start, status sweep and settings clients and their React hooks.
- 6b381fa: Add a Commenter Project role for reading and discussing shared work. The Task room message client can bind a reply to the signed-in member and the selected Task publication.
- 0fa15f6: Add pull request agent feedback, behind the `pull-request-agent-feedback` Feature Preview. Contracts add `@kontourai/station-contracts/pull-request-feedback` (settings, status, delivery and observation shapes), an optional `getFeedbackObservation` on the pull request provider, and a `pullRequestFeedback` capability flag. The SDK adds a client for `/api/pull-request-feedback` to read a conversation's feedback state, turn its switches on or off, send a paused pull request's feedback again, and read whether the host serves it.
- d4233c3: Pull request agent feedback that needs a person shows in Needs you. Contracts add the `pull-request-feedback` attention item (`PullRequestFeedbackAttentionItem`), `cap` and `at` on a paused feedback status, and a `pull-request-feedback` client-origin sender so the delivered message is labelled as Station's. The SDK adds `turnOffPullRequestFeedback` and exports the new item type. Shared ranks the `pull-request-feedback` notification category as needing input.
- 4001c1b: Pull request agent feedback can be turned on once for a Project. Contracts add `ProjectPullRequestFeedbackDefaults`, `PullRequestByHead` and `PullRequestsByHeadResult`, and the optional `IPullRequestProvider.findOpenPullRequestsByHead`. The SDK adds `getProjectPullRequestFeedbackDefaults`, `writeProjectPullRequestFeedbackDefaults` and `removeDerivedPullRequest`.
- f93562f: Show pull request agent feedback wherever a pull request is looked at. Contracts add `PullRequestFeedbackByPullRequest`, an optional `headSha` on a current Task pull request fact, its optional `feedback` (`TaskPullRequestFeedbackFact`), and `TaskLaneDerivation.feedbackNote`, which never changes a lane. `PullRequestFeedbackOwner.conversationId` is now optional: it is absent for a chat the reader may not read. The SDK adds `getPullRequestFeedbackByPullRequest`, and `pullRequestFeedbackOwnerOf` answers `{}` for such a chat instead of `undefined`.
- 7e3fdf4: Review each new pull request head. Contracts add `pullRequestFeedbackActive(settings, headReview)` (a sending switch, or `reviewEachHead` while review of each head is offered), `PULL_REQUEST_HEAD_REVIEW_PREVIEW_ID`, `PullRequestHeadReview` (with `current`), `PullRequestHeadReviewFinding` and `PullRequestHeadReviewWaiting`, and optional `headReview` and `headReviewWaiting` on `PullRequestFeedbackByPullRequest` and `PullRequestFeedbackView`. The SDK adds `reviewPullRequestHeadAgain`, `sendPullRequestHeadReviewFindings` and `pullRequestHeadReviewRefusal`, and `writePullRequestFeedback` accepts an optional `reviewEachHead`; leaving it out keeps the chat's stored value.
- 64522c2: Plugin catalog entries say what each app is. `RegistryItem.app` carries the
  facts read from a local package's manifest and layouts when the catalog is
  listed: its screens and panes, where it opens, what it works with, the agents,
  prompt actions and knowledge it brings, the tool servers it needs, and whether
  one of its views is a sandboxed tool view, and whether its screen code runs
  inside Station's window. A plugin with no screen reads
  `{ kind: 'none' }`. `deriveRegistryAppFacts` and `parseRegistryAppFacts` are
  the contract's derivation and reader.

  The Registry URL setting now says Apps › Discover and the agent and skill
  catalogues load from it, instead of naming the retired Registry page.
- b5d5625: Read sessions that live on a connected SSH environment's Station. `fetchRemoteSessionHistory(environmentId, threadId, { cursor?, turnLimit? }, { apiBase?, requestScope?, signal? })` reads one read-only, bounded history page relayed by the named Station and rejects with `StationHttpError` carrying the route's `code`, and `readRemoteSessionHistoryCapability(apiBase)` reports the new `remoteSessionHistory` handshake flag (`StationCapabilityFlags.remoteSessionHistory`), which hosted Stations withdraw. `listOrchestrationSessions` takes an optional `{ limit }` asking for only the newest sessions. A response past `maxResponseBytes` now rejects with `StationResponseTooLargeError`, and the orchestration and conversation-search readers keep it as the `cause` of their unreadable-body error. `getOrchestrationSessionDetailWindow` rejects with `SessionDetailWindowUnsupportedError` (also exported from the agent entry) when a host answers without a `window-v1` page.
- 781a688: Add a named terminal launch profile for GitHub and GitLab repository sign-in. The profile supplies the provider, and the Station host resolves the fixed command and checks the operator's terminal authority.
- 5aaabc0: Remove `streaming` and `ui.quickPrompts` from the Agent authoring type and schema. Remove those keys from new definitions. Existing files still open with their bytes intact, and the next save writes the current shape. Agent guidance import and export omit both fields. Layouts can continue passing `AgentQuickPrompt` to `onLaunchPrompt`.
- 47a181c: Add optional week and display-zone arguments to the scheduled jobs read. Jobs can include a bounded weekly forecast. Built-in scheduler status can include operator-only diagnostics for damaged job rows. Existing calls and healthy job actions keep their existing response shapes.
- f8791cd: Add `SESSION_CONFIGURATION_REPLACED_CODE` (`session_configuration_replaced`) to
  `@kontourai/station-contracts/orchestration` and map it to the `busy` provider
  failure kind. A turn carries it when the session's agent configuration changed
  while its engine was still running work started under the old configuration;
  sending again once that work ends restarts the session under the current
  configuration.
- 9b2ecff: `SESSION_STATUS_WORDS` no longer lists `'delivery-unconfirmed'` ("Delivery unconfirmed"). No status derivation returns it: a chat whose last message may not have arrived keeps its own status and carries that as a flag on its row. A consumer that read the entry by name should drop that branch; `sessionLadderWord` never returned it.
- 610296d: Remove `prerequisite: 'first-run-completed'` from `StarterWorkCatalogEntry` (`@kontourai/station-contracts/starter-work`). A Starter launch no longer waits for the home's first-run decision, because Home no longer has a first run to complete; only the Agent's readiness gates it. Compatibility: a client that read `prerequisite` from `GET /api/starter-work` sees the field absent. The field had a single value, and no Station client reads it.
- ea9ce36: Let a Task watch the pull requests it keeps until they land, behind the `pull-request-agent-feedback` Feature Preview. Contracts add `@kontourai/station-contracts/pull-request-watch` (the Project setting, a Task's choice, the ready test, refused-action kinds and the Task's watch view), optional `ProjectConfig.pullRequestWatch`, `TaskRecord.pullRequestWatch` and `TaskRecord.pullRequestWatchHold`, the `fix-budget` pause reason and the `fixAttemptsUsed` Task lane rung. Station builds that predate them refuse a Task store carrying either Task field. The SDK adds `@kontourai/station-sdk/pull-request-watch` to read a Task's watch and set a Task's or Project's choice.
- a67e849: Add the third-party history preview contracts and authority-scoped queries for browsing provider transcripts and explicitly importing a conversation.
- 1b5f643: Add `UsageLimitContinueOnProfile` and `UsageLimitContinueOnOptions` for
  "Continue on <label>" on a usage-limit stop: the enrolled credential profiles
  a waiting stop may be continued on. Additive; no existing shape changes.
- c4272d5: A conversation that changes engine keeps each engine's usage (#5389). Folding the whole lineage as one stream let an engine that reports a running total (Codex) replace what a per-turn engine (Claude Code) had counted.

  `foldLineageUsageEvents` (new subpath `@kontourai/station-shared/usage-lineage-fold`) folds Sessions into runs (for Codex, Sessions on the same recorded native thread; for other engines, consecutive Sessions of the engine) and combines the runs per engine into `LineageUsageAggregate.engines` (`EngineUsageAggregate`). The per-Session fold in `usage-fold` is unchanged. The conversation stats response gains `engines` (`ConversationEngineUsage`, validated by `parseConversationStatsResponse`, which refuses an engine listed twice or more than `CONVERSATION_STATS_ENGINES_MAX` rows; `reportsEngineTokens` is the shared "reported tokens" predicate). When more than one engine reported tokens, the response's own token figures are absent rather than a sum across engines; turns, tool calls and costs (per unit) stay conversation-wide. A single-engine conversation gains its one `engines` row; its figures change only where a Codex successor ran on a new native thread, whose total now adds to the earlier thread's instead of replacing it.

### Patch Changes

- d8def70: Align Agent step limits with the accepted top-level `maxSteps` field and document its VoltAgent scope. Validate date and time template options at configuration admission and during prompt expansion. Settings now explain when Station applies default instructions and template substitutions.
- 64522c2: The chat's tool-call phrases for listing catalogue skills and tool servers no
  longer name the Registry: they read "Skills you can add" and "Tool servers you
  can add".
- 9b2ecff: Device settings use Chats for the dock’s conversation list, including its scope, visibility, and section preferences. The Sheet gestures preview names the Mark done swipe action. Setting keys and values stay the same.
- 1d0dbf5: Add `station conversation settle <conversationId>` and
  `station conversation reopen <conversationId>`, which move a conversation
  between Open and Settled in your own inbox under the Open and Settled inbox
  Feature Preview (`PUT /api/conversations/:id/work-state`). The contracts
  package adds the activity phrase for Station Control's `settle_conversation`
  tool.
- b3f8383: Declare the optional Session and Turn identifiers already supplied on Session progress observations. Older observations can still omit them.
- 3ae3285: Expose whether the current reader may change a chat's pull request feedback. Project settings now group pull request controls in one repository-aware section with shared typography and spacing.
- 3ae3285: Keep Task pull request watches and fix budgets when enabling head review. Report ready only after the watched head's review completes without required findings, with visible recovery steps when review needs a person.
- b9cc026: Read a paired browser's current Web Push registration with
  `fetchWebPushRegistration`. The VAPID read preserves HTTP refusals, and
  registration requests accept a captured Station request scope.

## 0.14.0

### Minor Changes

- a12f054: Add `ACP_SESSION_STARTED_FRESH_CODE` (`acp.session-started-fresh`), the `runtime.warning` code an ACP session publishes when the engine could not reload the conversation it was asked to resume and Station started a new engine session in its place, and the optional `ProviderSession.engineContextStartedFresh` that a start returns in that case so orchestration delivers the conversation's first-turn context again.
- 4350458: Station Automations, observe-only intake: `github-poll` sources are polled on
  the scheduler's existing tick, and each completed workflow run is normalized to
  the allow-listed fields, deduped, matched against the source's enabled rules
  and recorded, with episodes opened and closed. Nothing is started yet. The
  contracts add `AutomationDeliveryRecord`; the SDK client adds
  `listAutomationDeliveries`; the CLI adds `station automation deliveries`,
  served by the read-only `GET /automations/deliveries`.

  The Feature Preview is off by default and operator reads require management
  access. Delivery and episode updates commit atomically. Poll coverage and
  failures are retained in `AutomationDeliveryPage.polls`; a bounded partial page
  never advances its cursor or claims complete source coverage.
- e59354d: Automation rules have a per-rule mode (#4509): `off`, `observe` or `live`.
  New rules start in `observe`. An `observe` rule is evaluated at intake against
  current `live` load (match, episode, global concurrency, its active limit and
  `maxStartsPerHour`; its own would-starts never count as active work). It never
  retains an intent, opens an episode or consumes an attempt, so neither the Task
  runtime nor isolated repairs can start work for it. Observing still polls the
  rule's enabled source and takes each observed run's dedupe key, so switching it
  to `live` acts only on later events.

  Breaking for type consumers: `AutomationRule.enabled` is replaced by
  `mode: AutomationRuleMode`. A stored configuration written before this change
  still loads; `enabled: true` reads as `live` and `false` as `off`. Downgrade:
  once this version writes the file, an older Station reads the whole Automation
  configuration as `policy_unavailable` (fails closed; nothing polls or
  dispatches) until the rules are restored to `enabled`.

  `AutomationDeliveryRecord` gains optional `decisions` (`AutomationRuleDecision`:
  mode, `would-start` / `suppressed` with a reason / `intent-retained`, and a
  bounded rule, action, Project, Agent and episode snapshot). The SDK's
  `listAutomationDeliveries` and `station automation deliveries` return them.
  `AUTOMATION_SUPPRESSION_REASONS` adds `rule-active-limit` and
  `concurrency-limit`.
- 5490494: Add reviewed Project context, bounded learning/usage query surfaces and isolated
  repair contracts. Clear protected learning evidence and copied proposals when
  owner reads refuse access, while preserving initial unsupported-host guidance.
- f623932: Add registered viewer input sources to the live-surface lease and input
  contracts. Closing a source seals late input and cancels only that viewer's
  held keys and buttons; legacy input batches remain accepted.
- 3096837: Add the `chat-host-images` contract subpath and the `content.host-images` canonical runtime event: a settled turn's map from each host image path its reply named to the attachment Station stored, or to the reason it did not keep it. `projectRuntimeEventsToMessages` now carries that map on the turn's assistant rows as `metadata.hostImages`. Engines cannot emit the event (`ProviderRuntimeEvent` excludes it).
- 812a228: Add optional child-result text provenance. Structured completed tool returns can
  replace earlier provider summaries while preserving existing result handles.
  Legacy text without provenance remains explicitly unqualified by the new UI.
- 027f81a: Add explicit local operator setup and revocation for selected external Station
  Control clients, with independent bounded leases, server-recorded Session and
  Project scope, header-only delegated custody, and private CLI configuration.
  This does not add remote OAuth, browser-bound authority or engine takeover.

  Keep text context across engine changes and fork starts, and refuse ordinary
  continuation when its first context delivery fails or cannot be confirmed.
  Allow saved forks to reopen before first send and to be deleted safely before
  starting an engine.

  Confirm a first native identity from its correlated engine completion when it
  arrives after turn preparation, while refusing conflicting identities and
  preventing later carrier rebinds from borrowing that completion.
- e057f3b: `OrchestrationSessionSummary` and `ConversationListItem` carry `lifecycleChangedAt`, when the current lifecycle state was entered (a finished session's real finish time), and `ConversationListItem` carries `executionProviders`, the distinct engines the conversation ran on in lineage order.
- e057f3b: Add the `conversation-title` contract subpath with `isLowContentPrompt`, the shared rule that keeps a prompt such as "Continue" from naming a conversation, and the optional `titleModel` app setting that names a conversation after its first reply. Runtime `ConversationListItem`s now carry `titleSource` (`prompt`, `provider` or `generated`).

  Behavior change: Station generates chat titles only when `titleModel` is set. Until now, a chat kept by a file-store Agent was titled by `structureModel` when `titleModel` was empty; that fallback is gone, because the title prompt quotes the conversation and `structureModel` is configured for another purpose. Such chats now keep a title derived from their first message. To get generated titles back, set `titleModel` (Settings → Chat → Chat title model, or `titleModel` in the Station config) to the model `structureModel` names. A hosted Station never generates titles.
- a5752ec: Preserve engine-issued tool call identities in child transcripts and retire the
  unused Activity and Activity review pane exports. Stored Activity links continue
  to open the matching Chat reader.
- cd46072: Add the layout contract fields `primary`, `presentation` and `drillIns`, with `parseLayoutPresentationDeclaration` refusing unknown values and unresolvable drill-ins, the `layoutPresentationDeclaration`, `layoutClaimsPrimaryChat`, `layoutPresentsAsStack` and `findPrimaryChatLayout` readers, and the `layout.primaryChat` plugin permission. Built-in Coding declares `primary: 'chat'`, `presentation: 'stack'` and its drill-ins, and any plugin layout declaring the same fields gets the same stack host, Chat centre and ⌘D routing.
- 450bcf4: Remote MCP integrations can use an OAuth client the operator registered: `ToolDef.oauthClient` adds a pre-registered `clientId` with its declared authorization server `issuer` (required with any client ID, and optional otherwise to pin registration), a Client ID Metadata Document `clientMetadataUrl`, default `scopes`, and `clientSecretRef`, a secret binding id written only by the secret-binding routes. A new `mcp-integration-oauth-client` grant (`SecretBinding.oauthClientGrants`) authorizes a binding as one integration's client secret at the `issuer`, `resource` and integration `instanceId` it was bound for, and a server with no client registration reports the `client-id-required` authorization state. The SDK adds `bindOAuthClientSecret`/`unbindOAuthClientSecret`, their query hooks, and an optional per-sign-in `scopes` choice on `useStartIntegrationOAuthMutation` (an empty list requests the server's advertised scopes). The tool contract adds `toolServerOAuthResourceIdentity`, `assertToolOAuthClientWritable` and `withoutToolBindingReferences`; the shared credential store adds `compareAndUpsertMany`; the CLI import refuses, and export strips, OAuth client-secret references. `ToolAccountStatus.rememberedScopes` returns the caller's scope choice from their last completed sign-in. The tool contract adds `isToolClientMetadataDocumentUrl`, and `STATION_OAUTH_CLIENT_METADATA_URL` sets an optional deployment-wide metadata-document client ID. The shared MCP module adds an optional `authorizationFetch` transport option and exports `REQUIRES_AUTHORIZATION_FETCH`: a provider carrying that symbol is refused by `createMCPTransport` without `authorizationFetch`.
- 3d83c62: Expose runtime-reported model service tiers and their default alongside the legacy Fast flag.
- 804bf4e: Add the OpenCode native engine Feature Preview (`opencode-native-engine`, off by default). With it on, new OpenCode 2.x chats run on OpenCode's own server (`opencode serve`) instead of ACP. That adds rewind, queued steering, acknowledged approvals, Station tool servers and image attachments, plus recovery after a dropped event stream. When the server's schema is not one Station has verified, or the server cannot start, a chat falls back to ACP with a warning. OpenCode 1.x always uses ACP. Station's approval modes, tool policy and managed `acp` policy govern native chats the same way they govern ACP chats. With the preview off, nothing changes. `station approvals --agent` now also lists an OpenCode Agent's native chats.
- 17b366c: Add optional layout subjects, principal-isolated personal Project layouts and
  read-only template binding. Enforce Project pane/plugin policy on writes and
  reads, add clone without moving the source, and require Project layout-management
  authority for shared layout mutations and promotion. Existing stored Boards
  retain their shape and content.
- 5f88fb5: Add author-private knowledge root metadata and include it in root identity.
  Project knowledge discovery excludes author-private roots.
  Index providers may declare root-revision support; Station requires it for rebuilds and migrations coordinated with a revision-capable store.
- d069a51: Review, recall and brief private memory. Adds the `knowledge-memory` wire shapes, the `privateMemoryReview` capability flag, a `memoryBrief` block in the context-injection receipt, and `createPrivateMemoryClient` with `privateMemoryHostSupport`.
- 5f88fb5: Allow knowledge adapters to validate each registration before use.
- 8ba48bf: Projects can choose how a new chat starts: on the project's set model and approval mode, or on what your last chat in that project started with. `@kontourai/station-contracts/project-chat-defaults` adds the selection, posture and `GET /api/projects/:slug/chat-defaults` view shapes and their one resolver; `ProjectConfig` gains `defaultModelSelection`, `defaultApprovalMode` and `defaultApprovalModeSelection`. The SDK adds `getProjectChatDefaults` and `useProjectChatDefaultsQuery`.
- 2a1af2e: Operators can turn on Project sharing with built-in local accounts from Settings → System. `@kontourai/station-contracts/local-accounts` adds the `AccountSharingSettingView` and `AccountSharingChoice` shapes, and `@kontourai/station-sdk/local-accounts` adds `getAccountSharingSetting` and `applyAccountSharingSetting`. Deployment environment variables still take precedence over the setting.
- b207cfe: Plugin preview and `listPlugins` rows carry the host-persisted registry receipt as `registryTrust` (verified receipt and pin, `none`, or `unavailable`). `RegistryAcquisitionReceipt`, `PluginRegistryTrust` and their exact-shape checks are exported from `@kontourai/station-contracts/registry-trust`.
- 2a7b8d8: Station now opens the closed built-in terminal target. A plugin calls `useRelatedPanes().open({ kind: 'terminal', binding, terminalId?, new? })` and Station shows that session as its own `terminal-pane:` dock pane, with the Tools by default.

  The rules for an open:

  - The binding (`project`, or `thread:<id>`), and any named session, must fall inside the caller's captured Project; otherwise the answer is `context-mismatch`.
  - The viewer's own grant decides the rest: a new shell needs `terminal:operate`, and an existing session needs `terminal:observe`. Without `terminal:operate` the pane is read-only.
  - `new` takes the `shell` profile only, which the server resolves. Any other profile is `unsupported`.

  `@kontourai/station-contracts/workspace-terminal-pane` adds the pane's descriptor (`pane:builtin:workspace-terminal`) and occurrence helpers. The SDK root and `workspace-pane` entries re-export `RelatedPaneOpenTarget` and `RelatedTerminalOpenRequest`.
- 0b06c72: Project Sources links repository identities and puts checkout paths and Station access in details. `IntegrationConnectionStatus` optionally carries bounded GitHub CLI authentication observations. `fetchIntegrationStatus` and `useIntegrationStatusQuery` can opt into that metadata; default responses retain the earlier closed shape. The operator-only Repository sign-in details Feature Preview is off by default, and its observations grant no repository permissions.
- c102e03: Resolve required Home and Inbox/Chat surfaces through non-removable defaults,
  fall back from unavailable Home overrides using live installation standing,
  and report default failures for kernel recovery. Reject explicit empty slot
  assignments and attempts to disable or uninstall a default filler.
- 8bd27bb: Keep unread state on the server (#3075). The new `@kontourai/station-contracts/read-markers` module defines one read marker per person and conversation (agent conversations, Project rooms and Task rooms): monotonic, owned by the request's person, and never ahead of the conversation's current version. Conversation inventory items carry the derived `readState` (`version`, `seenVersion`, `unread`), or `{ version, unavailable: true }` when it cannot be read, and the `readMarkers` capability flag announces the new routes. The SDK adds `markRead`, `fetchReadMarkerSummary`, `useMarkReadMutation`, `useReadMarkerSummaryQuery` and `readMarkerQueries`; `useAcknowledgeConversationMutation` now updates the cached row's `readState` at once and restores it if the server refuses.
- d2ec5ee: Add Session reads a person can make from the CLI (#3427). `station sessions wait|digest|transcript|search` and `station activity` read your own Sessions with your saved credential, never as an agent. `sessions wait` reports a turn that a Station restart interrupted as `restart-interrupted` (exit 3), never as settled. The SDK adds `waitForSession`, `getSessionDigest` and `listSessionActivity`, gated on the new `sessionPersonReads` capability flag. They throw `SessionReadsUnsupportedError` on a Station that predates them. The wait, digest and activity reads are behind the `session-cli-reads` Feature Preview.
- 6b4917e: Add provider-neutral Session Goal contracts and authenticated SDK controls behind a default-off preview. The initial Codex implementation supports inspection, paused-objective saves, pause and clear; automatic activation remains unavailable.
- 7c2bfae: Add the `project-checkout-freshness` contract subpath: how far a Project's checkout is behind its upstream branch, read from local git refs, with the thresholds that make it stale and the update command. It also adds the `checkoutStaleAfterCommits` and `checkoutStaleAfterDays` Station settings. The SDK adds `getProjectCheckoutFreshness` and `useProjectCheckoutFreshnessQuery`, which answer `null` when the host does not offer the read.
- a729cf4: Add `ResolvedAgentDefinition.stationInstructions` and the `StationInstructionsReceipt` capability-delivery receipt for Station-owned, capability-gated orchestration instructions.
- 2930dfa: Carry unresolved request kinds in session summaries so clients distinguish questions from tool approvals after reload. Keep background work visible and use shared elapsed duration words.
- 1f9c869: Add scoped Companion installation, start/stop, retained-operation recovery and received-product-trends clients. Queries partition by captured Station authority, validate bounded responses and keep current runtime/storage observations separate from historical operation receipts. Mutations do not retry automatically.

  Add additive preparation metadata, managed lifecycle DTOs and a bounded product-trends contract with a pure decoder. Product aggregates preserve retention, producer-clock time and unknown delivery coverage; they do not represent personal usage or billing. Engine and outcome dimensions must match the existing disclosure inventory.

  These APIs require a compatible server. Installation and start admission still require an authenticated architecture-qualified artifact and explicit operator intent. This change does not issue that qualification, enable sending, acknowledge disclosure or grant personal source access.

  Add the metadata-only `AnalyticsSourceEnrollmentIntent` DTO for preparing or cancelling a personal source enrollment proposal. Its destination-verification and export-authority flags remain false; it neither issues a credential nor enables synchronization.

  Add public receiving-key candidate contracts for person/tenant-scoped analytics key slots. Candidates bind a source proposal and return signed public keys only; signature integrity is not remote-person authentication, source approval or an export grant. Source credential delivery and synchronization remain separate work.

  Add `AnalyticsSourceApproval` for recorded source-user consent. Personal reviews use the existing distinct-origin consent channel with a requester-bound decision policy and exact source/key/policy revalidation. Recorded approval remains separate from source credential issuance and export activation.

  Add encrypted source credential delivery and receiving-custody DTOs. Approved source policies produce idempotent recipient-bound ciphertext with hash-only source storage; receiving APIs return metadata and retain plaintext privately. These stages do not activate source export or verify source identity.

  Add a receiving delivery-possession proof and a single scoped source export endpoint. Each read checks the current approved policy, Device/account standing, tenant, owner set and credential hash, with grant-bound continuations and queued-response revocation. The static proof grants no general API identity; receiving source verification and automatic synchronization remain separate work.

  Add explicit same-policy source credential rotation with expected-revision checks, bounded operation replay custody and idempotent encrypted delivery recovery. Rotation invalidates previous export credentials, proofs, continuations and queued responses; receiving materialization refuses rollback. It does not extend or broaden source permission.

  Add explicit receiving-source address confirmation through personal consent and a bounded HTTPS canonical-page reader. Core retains the narrow credential privately, checks source identity before sending it, validates pages through a shared pure contract decoder and rechecks source/receiving authority before queued release. Source rotation clears confirmation. This adds no durable index, background sync or installed/native qualification.

  Journal private source deletion and owner/tenant scope changes transactionally with their EventStore mutations. Bound retained invalidations to 10,000 entries, refuse changed/missing evidence, and fence canonical continuations plus queued source/receiving pages against destructive changes. The source revision header is distinct from credential rotation; old opaque cursors require a fresh first page. Companion invalidation replay and restored-home generation fencing remain separate work.

  Add grant-scoped retained invalidation replay with bounded fixed-head pages, exact owner/tenant selection, generation-bound cursors and explicit 410 responses for pruned checkpoints. Epoch changes, rotation, revocation and lost journal evidence refuse instead of advancing a replica blindly. Companion materialization remains separate work.

  Add strict private usage commit/checkpoint/receipt contracts and isolated companion storage. An operator service provisions only an empty key hash; private capabilities alone bind/read data. Page, checkpoint and receipt commit atomically with stale-writer/incarnation checks and idempotent lost-reply recovery. Retained storage is not current source authority; Core sync, invalidation application, current Insights and deployment qualification remain separate work.

  Add page-bounded Core private usage capture and operation-ID recovery. It derives a target/grant-specific private capability from owned analytics custody, rechecks source/person access before writes, and keeps keys and staged summaries out of API results. Temporary outbox bodies expire while content-free recovery intent remains. Historical capture status does not establish a live index; invalidation application and current Insights remain separate work.

  Add private companion invalidation commit/checkpoint/receipt contracts and a schema-v2 migration. Withdraw older captured facts, preserve newer thread incarnations, advance replay and recovery evidence atomically, and reject late older writes across windows. Existing data upgrades without assuming deletion history was applied. Core replay orchestration and live indexed query qualification remain separate work.

  Connect Core sync to bounded source invalidation replay before advancing fact pages. Persist private replay intent, recover lost replies by the original operation, and recheck person/source access at the final write. Return replay progress without exposing facts or credentials; retained gaps refuse reconciliation, and completed mutations restart the selected snapshot. Current Insights, restore fencing and deployment qualification remain separate work.

  Add bounded selected-window private receipt indexing and a receiving-person query API. Reuse canonical sparse/cumulative receipt reconciliation, pin source/checkpoint/index continuations, refuse stale or revoked reads, and invalidate derived copies with retention/withdrawal. Preserve numeric event order and report retained-only coverage; grouped/saved Insights and installed/native qualification remain separate work.

  Add resumable server-side grouped totals over normalized private receipts, preserving complete indexed material beyond the interactive 500-receipt cap. Keep comparison-window caches independent, bind filter/group continuations, withhold partial totals, and bound each aggregation step and retained cache. Reuse one shared row accumulator; correct mixed-currency/snapshot shortcuts and cost-only-first pricing status. Saved definitions, SDK/Insights UI and deployment qualification remain separate work.

  Add principal-owned saved query definitions with restart persistence, revision checks, scoped export and content-erasing tombstones. Wire the scoped SDK and existing Profile/Insights surface to private source/date/group/measure/comparison controls, foreground sync, receipt/provenance details and guarded historical display. Known source refusal cannot be undone by an older response or later outage. Source onboarding controls, restore authority and installed/native/release qualification remain separate work.
- 2a7b8d8: `terminal-transport` adds `TerminalRestartRequest`, the terminal socket's `restart` command (same terminal id, a new journal segment, an optional `subdirectory` confined to the binding), and `TERMINAL_SUBDIRECTORY_MAX_LENGTH`.
- 975abe2: Terminals for every operator device (#3994). The SDK adds
  `TerminalSessionStore`, which operates every terminal on one Station over the
  same-origin `/api/terminal/socket`: open (by server-resolved launch profile) or
  attach, coalesced input, latest-wins resize, a bounded output buffer, and
  per-session resume with backoff. Its `TerminalSession` interface is what a
  renderer consumes. Sockets are admitted before the upgrade by a single-use
  ticket from `POST /api/terminal/tickets`, minted through the ordinary
  authenticated transport, including a native shell's host transport.

  `TerminalOutputSession` now uses the same ticket: it no longer sends a
  credential frame and accepts a native host transport. It needs a host with the
  ticket route; an older host reports `unsupported-host`. Its `createSocket`
  callback receives the offered subprotocols as a second argument.

  The CLI's UI server now forwards the terminal socket's WebSocket upgrade (that
  path only, attestation headers stripped) to the API listener, so a browser that
  reached Station through the UI port or a tailnet name opens the socket too.

  The contracts add the ticket path, lifetime and subprotocol constants,
  `TerminalTicket`, `TerminalLaunchProfile` and `TERMINAL_CLOSE` to
  `terminal-transport`, and optional `projectId`/`bindingKey` on an engine sign-in
  attempt's `terminal`, naming the socket scope to attach under. The SDK's engine sign-in attempt parser accepts those two fields.
- de27744: Add a React-free TerminalOutputSession for authenticated observation of an existing terminal through the Station API listener. Replay credit follows applied output; retention resets await the renderer, and bounded reconnect resumes the same terminal from its applied cursor. Older hosts return an explicit unsupported result. Broker and credential-less native transports are refused.

  This client sends no shell input or terminal lifecycle commands. It does not replace the Coding view or qualify remote pairing, native transport, Ghostty or installed-device reconnection.

  Export the enforced terminal outstanding-frame limit from the public terminal transport contract. Updated hosts advertise the additive bound; the SDK requires it before consuming output.
- 2a7b8d8: Terminal history retention settings (#3994): `terminalHistoryEnabled`,
  `terminalHistoryDirectory`, `terminalHistoryMaxAgeDays`,
  `terminalHistoryMaxTerminalMiB` and `terminalHistoryMaxTotalMiB` in `AppConfig`
  and the settings registry, refused outside their ranges. The SDK adds
  `fetchTerminalHistory`, `clearTerminalHistory`, their query hooks and
  `openOrAdoptProjectShell`; `TerminalSessionRecord` gains `ordinal` and
  `restoredAt`. `station doctor` reports each running instance's terminal shell
  host and the PTY host bundle.
- 853bd6e: Add an explicit terminal:observe scope without changing presets or existing grants, and publish the terminal binary frame codec. Add a personal-operator multiplexed terminal socket on the main API listener with sequence resume, bounded credit and command queues, replay/input safety and latest queued resize handling. Keep legacy terminals while paired-device/remote admission, the SDK store and Coding migration follow separately under #3994.
- 3d41457: Add the explicit terminal:observe vocabulary without widening defaults or presets. Require terminal scopes on the scoped session HTTP leaves, and batch journal appends with PTY read backpressure so ordinary large output bursts preserve shell life and readable bounded history.
- 2a7b8d8: Add `@kontourai/station-sdk/terminal-view`: `TerminalView`, Station's terminal surface over Ghostty's libghostty-vt (v1.4.0) compiled to WebAssembly, with a WebGL2 renderer, canvas 2D fallback, IME and touch input, find, links, a context menu and a screen-reader text mirror. It renders any `TerminalViewSession`.

  The pane host contract adds the closed built-in terminal target, `RelatedTerminalOpenRequest` (`{ kind: 'terminal'; binding; terminalId?; new?: { profile? } }`), and its bounded decoder; `terminal-transport` re-exports it as `TerminalPaneTarget`. `PaneRelatedPanesHost.open` accepts either target.
- 3826fd7: `TerminalView` resets its emulator to a fresh terminal before a newly handed session replays, so a reattached terminal's history draws once instead of twice; a session `reset` does the same. A focused view now leaves Command chords (Mac) and Ctrl+Shift letter chords (elsewhere) it does not handle to the page, so host shortcuts work from it, and `terminalViewShortcuts()` lists the keys the view keeps as `TerminalViewShortcut` records.

  Device settings add `terminalScreenReader`, a preference that is off by default.

  `TerminalView` shows copy and paste outcomes on screen, keeps its context menu inside the viewport, defaults to 12px glyphs (14px on a phone), names its arrow keys as arrows, and no longer re-themes on geometry-only style writes to `<html>`; `rootThemeSignature` and `ROOT_THEME_ATTRIBUTES` are exported for hosts that watch the same inputs.

  Settings labels the terminal history limits "Maximum history per terminal" and "Maximum total history".
- e057f3b: Add `WorkspaceVisualFileRefusal`, `WORKSPACE_VISUAL_FILE_REFUSAL_STATUS` and `workspaceVisualFileUnavailableReason` to the `workspace-file-preview` contract subpath. `readProjectWorkspaceVisualFile` now throws `WorkspaceVisualFileError` with `status` and `reason` (the server's refusal, `unauthorized`, `server-error` or `unavailable`) instead of one message for every failure.

### Patch Changes

- 68e6f96: Share session-list reads across authority-bound shell and Board consumers, use stream invalidation with a 60-second safety poll even with a healthy stream, and share public capability discovery between session history and stream resume.

  Notify connected session lists after committed Draft and alias deletion without retaining private thread identity, and refuse ambient host authority when a Board has no request scope.
- 8643534: Add the shared Delivery unconfirmed status word for messages whose delivery cannot be established.
- fa98d8a: Forward connected OAuth MCP accounts to Claude Code and Codex through a loopback proxy with session-and-server-scoped credentials. Keep remote tokens in Station, coordinate refresh across clients, and surface sign-in refusals before launch and during tool use.
- c3d34d4: Expose manifest repository display identity and separate detected artwork from saved project icons; default unchosen inbox scope to the current project route.
- bb3c7f5: Expose the next armed conversation check-back and read the bounded turn directory independently of the CLI digest preview.
- c4108a6: Allow devices to save a bounded inbox shelf order alongside collapsed sections.
  Classify the release-notes preference so restoring device defaults includes it.
- c493a11: `knowledgeStores` is now a user-facing Station setting, "Past conversations in Knowledge". Its key, default and startup behaviour are unchanged.
- 06d2a34: Record operator-passkey provenance when a per-action passkey confirmation revokes a paired Device.
- a5752ec: Route session links to Chat and retire Activity renderers. Allow visible child transcript queries to refresh while running.
- 2930dfa: Use Needs input for blocking forms across session status displays and share input-request classification, preserving plan decisions as approvals.
- 74dc7e0: Add Project-authorized local HTML and raster previews for inline conversation visuals.
- 850cb7f: Add public GitHub release-note queries and a device preference for post-update changelogs. Show versioned release notes and history in Updates, open the installed app's changelog once after an upgrade, and display sidebar download progress.
- c01c023: Check Tailscale pairing Origin admission before minting offers, describe advertised endpoint reachability accurately, and report actionable Windows scheduled-task startup results. Add sanitized engine startup diagnostics for unavailable sandbox prerequisites and provider models.

## 0.13.0

### Minor Changes

- 7a06761: Add authority-scoped exact-answer Keep actions and protocol 3 Session inventory
  lineage. Older clients retain contribution-only inventory and explicit owner
  gaps. Exact-turn Output cursors reject reuse for another turn or Whole Session.
- 69ada7f: Replace Coding-only panel preference shapes with generic layout/session panel
  state and side/lower slots. The v3 device envelope resets obsolete pre-release
  panel openness and sizing, as requested. Layouts and conversations retain their
  own choices without sharing another layout's state.
- 69f1aea: Add native nearby Station discovery candidates and status contracts, an optional host pairing endpoint suggestion slot, and durable one-time pairing exchange recovery. Add default-off LAN discovery configuration and observed publication status without granting device access or changing listener bindings.
- 69ada7f: Add explicit repository workspace binding to layout contracts, with a parser
  and the legacy Coding compatibility rule. Project layout routes and plugin
  catalogs now derive repository-bound workspaces from the Project without
  persisting an independently chosen path. The declaration grants no file access.
- cdf8b56: Tracker-backed Tasks (station#4003).

  `@kontourai/station-contracts/task-memory` is new: the Task summary revision
  and keyed record shapes (decisions, open questions, dead ends), their limits,
  default importance, the stateless write checks (`checkTaskRecordWrite`,
  `taskSummaryRefusal`) and refusal wording, `taskAwaitsAnswer`, and the
  Learning shapes a done Task's promotion candidates use. Every bound is a
  refusal.

  `@kontourai/station-contracts/work-item-provider` adds the tracker observation
  shapes (`WorkItemObservation`, `WorkItemObservationResult`,
  `WORK_ITEM_OBSERVATION_LIMITS`), Start Task's result, and the GitHub work-item
  ref helpers (`parseGitHubWorkItemRef`, `formatGitHubWorkItemRef`,
  `gitHubIssueUrlFromWorkItemRef`, `workItemRefFromGitHubIssueUrl`).
  `TaskRecord` gains an optional `workItemObservedAt`, and
  `@kontourai/station-contracts/provider` names the Task brief start metadata
  keys (`TASK_BRIEF_METADATA_KEY`, `TASK_BRIEF_COMPOSED_METADATA_KEY`).

  `@kontourai/station-sdk` adds Start Task from a work item
  (`startTaskFromWorkItem`, `useStartTaskFromWorkItemMutation`), the Task's
  linked-item read (`useTaskWorkItemQuery`), Task memory reads and writes
  (`useTaskMemoryQuery`, `useTaskSummaryHistoryQuery`,
  `useUpdateTaskSummaryMutation`, `useWriteTaskRecordMutation` and their fetch
  functions; a stale summary edit rejects with `TaskSummaryConflictError`
  carrying the current revision), and a done Task's Learning review
  (`useTaskLearningQuery`, `usePromoteTaskLearningMutation`,
  `useDismissTaskLearningMutation`).
- cdf8b56: `@kontourai/station-contracts/work-claims` is new: `WorkClaimView`, the work
  claim Station's routes answer with, its `parseWorkClaimView` boundary parser,
  `workClaimSubjectLabel` (the short label a row shows) and
  `workClaimSubjectDetail` (everything a claim names).

  Station Control gains `claim_work`, `renew_claim` and `release_claim`
  (station#3413). A Session says what it is on (a work item reference, paths, or
  both, with a one-line note) so other Sessions in its Project see it in
  `list_project_activity`, which now lists each Session's active claims, and in
  the Station UI's Session rows. A claim is information, not a lock: other
  Sessions may claim the same item. It expires after `ttlSeconds` (default 1800,
  60 to 14400) unless renewed, its claimant may release it with a note, and it
  stops showing once the claimant Session ends. The claimant is always the
  calling Session; another Session's claim id reads as `claim_not_found`. A
  Session holds at most 10 active claims, a claim names at most 20 paths, and a
  value past a bound is refused, never cut. Claims belong to the claimant's
  Project (or the global space) and carry the Task id when the Session was
  dispatched for a Task.

## 0.12.1

No changes in this release.

## 0.12.0

### Minor Changes

- d6f77de: A message one agent sends to another Session (`send_to_session`) now carries
  who sent it, and never reads as the person's (#3419).

  `ClientOrigin` gains an optional `sender` (`ClientOriginSender`, kind
  `agent-session`: the sending Session's id, title, Agent and engine, and the
  call's `requestKey`), stamped by the server beside the unchanged `actor`, with
  `clientOriginSender` to read it. `ConversationMessage.metadata.sender` carries
  it onto the transcript row, and `read_conversation` returns it on the message.
  The receiving engine is given the text under a fixed header naming the sender
  and not the person, with every line of the text quoted
  (`@kontourai/station-shared/agent-message-frame`); the transcript shows the
  sender's own words. The chat and Activity transcripts show such a message as a
  third speaker, with a header, icon and accent derived from the sender, linking
  to the sending Session, and the sender's transcript shows the call as "Sent to
  <Session>" with its outcome.

  Engine-opened replies retain their recorded provider cause after settlement
  and reload. Phone widths show a compact cause row with full details behind a
  tap. Delivery links focus the exact request-key record, with bounded lookup
  and explicit unavailable or ambiguous outcomes. Digests include sender
  provenance; Inbox and Activity mark the latest agent-delivered input.
  The Home projection adds this marker to its consent field list, so previous
  Home role grants must be renewed. Automatic settled-child delivery remains a
  separate prerequisite (#3158).
- Add an explicit Station browser server scope to session approval responses and typed decision options. Keep per-tool trust separate and recheck browser authenticity on later server-granted calls.
- 32f4bb5: Add optional staged client-bundle presence to PluginPreview. It reports the
  previewed bytes independently of the manifest and does not imply runtime readiness.
- 90be0c7: Session inventory: a current-answer projection now parses whatever the Surface answer state is (unavailable, stale, corrupt, restricted, unsupported-version, not-captured or observed-empty). It still has to be bound to the scope's exact Session and turn. When the answer is available, its reference must still equal the bound answer exactly. When it is not available, the projection may not carry rows bound to an answer (`surface-answer-contribution`). A partial Basis outage therefore keeps the inputs, execution and other groups resolved for the turn instead of discarding the whole inventory.

  Current-answer rows may now be turn lineage without `contributed-to`. A row whose relations are only `observed-during` or `produced-by` (both still limited by the per-kind relation table) is admitted when it carries the scope's exact turn: `turnId` for tool results, decisions, delegations and work items, and `output.turnId` for outputs. `contributed-to` remains the only edge meaning support. Kinds with no turn binding, including the Session resource summary, stay out of current-answer lineage.

  `station-request-decision` and `station-delegation` rows gain an optional `turnId`. It is required for a lineage-only current-answer row and optional elsewhere. Readers built against an earlier contracts version reject rows that carry it, so writers should emit it only to readers on this version or later.

  A current-answer row that carries a turn binding must name the scope turn whatever its relations. Before this change, a contributing output (`output.turnId`) from another turn was accepted. Kinds with no turn field are unchanged.
- 7ed702d: Add opt-in allowance preferences to account recovery and qualified quota deadlines, while retaining enrollment order when expiry evidence is unavailable.
- 0742389: Add the optional, occurrence-bound related-pane capability for plugin panes.
  `PaneRelatedPanesHost` (contracts) lets a pane open its own plugin's registered
  descriptors as related panes, and reveal or close what it opened, with every
  outcome a value; `useRelatedPanes` (SDK root only) is the direct-pane hook and
  `createRelatedPanesPaneHost` (`@kontourai/station-sdk/workspace-pane`) the
  sandboxed-frame client. A host without the capability answers `unsupported`.
  `WorkspacePaneDescriptor` gains an optional, reader-compatible `relationRole`
  (`destination` or `tool`), and `LayoutCatalogContribution` an optional,
  server-issued `lifecycleGeneration` that a reinstall or an enablement change
  replaces (identity only; older readers drop it).

  Register the dock-only Activity Review descriptor and renderer through the
  shared pane catalog. Reviews remain captured, nonce-keyed occurrences; the
  catalog does not create blank reviews or permit Project placement.
- 9285574: Send only completed previous-day Lite aggregates, show first-start notices for CLI and unattended services, and classify telemetry write guards as POST routes so startup coverage succeeds. Unknown channel, distribution and layout-customization facts remain explicit unknowns; version fields use the running build.

  Scope monthly Full IDs to their publisher. Tier-lowering requests can include one fixed-enum reason before applying the lower choice, including Off; standalone feedback requires a recorded lowering within ten minutes. Inline and standalone reasons share a limit of one per publisher per UTC day. DNT suppresses both paths. Coalesce dropped outbox observations and retain independent age and byte bounds.

  Upgrading immediately replaces the permanent `sha256(uuid)` Full `distinct_id` with a per-publisher monthly ID, breaking existing receiver installation continuity without a migration link. Round Full occurrence and admission timestamps down to the minute. Full omits unknown channels and maps beta to preview; Lite retains unknown. Senders validate daily versions as SemVer; receivers retain their configured release lists.
- 463e2e1: Add telemetry producer tokens for external monitoring producers. The CLI gains `station telemetry producers create|list|revoke` and a `--producer=<name>` filter on `station insights get` and `station insights events`. The SDK's `InsightsFilters` and `MonitoringEventFilters` take `producer`, and its Insights response carries `producerActivity` and `applied.producer`, which the `UsageInsights` contract now declares.
- 1b2d885: Export `TURN_COMPLETION_NOTIFICATION_SOURCE`, the `source` (and envelope `source.subsystem`) of the notification records Station writes when an agent's turn finishes, stops or fails, so clients can tell those records from other writers'.

  Export `OPENED_NOTIFICATION_QUERY_PARAM`, the query parameter a Web Push or desktop alert's open link carries to name the record it opens, so the client that loads the link can mark that record read.

  `isRelativeStationPath` also refuses a path whose dot segments (plain or percent-encoded, any case) normalize to `//host` or off the Station origin, such as `/..//host` or `/%2e%2e//host`. It also refuses a fragment and a link that carries `openedNotification` (only the server's OS-alert links name a record to mark read).

### Patch Changes

- 9088572: Add independent default-off device settings for experimental Flow, readiness and Trust UI. Allow Coding evidence composition to admit the selected subset of canonical panes.

## 0.11.0

### Minor Changes

- 9b1c96b: Say who decides which of an ACP engine's actions ask before they run (#3290).
  `engine-capability-matrix` adds `AcpApprovalControl` (`station` or `engine`),
  `acpStationApprovalEngine`, which names the ACP engine whose approval rules
  Station sets at launch (OpenCode, matched on the command's executable name),
  and `acpApprovalControl`. Station launches such an engine asking before every
  action that is not a read and answers its requests by the chat's approval
  mode; any other ACP engine decides for itself, and its approval control says
  so instead of offering a mode. `PROVIDER_MODEL_OPTION_SUPPORT` is unchanged:
  `approvalMode` stays unsupported for the `acp` provider as a whole, and the
  server admits it only for an ACP connection whose control is `station`.

  `provider` adds `ACP_APPROVAL_TAKEOVER_FAILED_CODE`, the `runtime.warning`
  code an ACP adapter publishes when it could not move the engine onto the
  launch rules a picked approval mode needs and the session kept what it ran
  before.

  `provider` also adds `ACP_APPROVAL_GOVERNANCE_REFUSED_CODE`, the code on a
  start or send refused because Station cannot apply its approval mode to the
  ACP engine (its resolved rules override Station's, or the chat runs an agent
  Station does not govern). It is not retryable until that changes.
- b97b819: Support repeatable `station delegate --attach=<path>` for new current-host tasks. Stage files with owner and digest checks, preserve exact bytes in the resolved workspace, and refuse unsupported hosts or over-limit batches instead of dropping files.

  Use coded refusals, release staged bindings and remove workspace files after confirmed pre-effect failure, and retain files for uncertain invocations. Refuse unsupported attachment fields instead of stripping them; pre-check duplicate basenames and cancel CLI stages on failed dispatch.
- 8d1d328: Expose the provider-failure contract subpath and optional runtime-error classification for legacy readers. Built-in server writers require engine-neutral kind, computed retryability and effect phase. Preserve existing diagnostic codes and add kind, retryable and failurePhase to SDK HTTP errors.

  Distinguish confirmed pre-effect refusal from uncertain invocation and preserve structured insufficient-quota classification across the model-provider SSE relay.
- f94583e: Remove exports that had no consumer. Import the replacements where one exists.

  - Shared: remove the `./guidance-assets`, `./agent-validation` and
    `./mcp-elicitation-form` subpaths and the root re-exports of
    `skillToGuidanceAsset`, `requiresAgentPrompt` and
    `requiresAgentPromptForRuntime`. Use
    `@kontourai/station-contracts/guidance-assets` (its copy also keeps the
    skill's `provenance`, which the shared copy dropped) and
    `@kontourai/station-contracts/agent-validation`. Read MCP elicitations with
    `inputRequestFromRequestEvent` from `@kontourai/station-shared/input-request`.
  - Contracts: remove `McpElicitationForm`, which only the removed shared reader
    returned. The field types stay.
  - SDK: remove the unused `KeyboardCommand`, `WindowOptions` and
    `IKnowledgeProvider` types; the `./answer-narrative-binding` subpath
    (`getAnswerNarrativeTarget`, `publishAnswerNarrative`,
    `removeAnswerNarrative`, `AnswerNarrativeBindingRequestError`);
    `useSecretBindingQuery`; `useSessionOutputsQuery` and
    `sessionOutputsQueries`; `useKeepDeclaredOutputMutation` and
    `keepDeclaredOutput` (use `useKeepSessionOutputMutation` from
    `./session-output-actions`); and `useInvalidateSessionInventory`.
- 2bd9640: Remove the inert `AppConfig.managedChatOrchestration` field. `GET /config/app`
  no longer injects it, and `STATION_FEATURES=managed-chat-orchestration` no
  longer has any effect; managed chat has run through orchestration
  unconditionally since ADR 0014. Add `RETIRED_APP_CONFIG_KEYS`, which the server
  uses to drop the key from config files written by earlier releases.
  `PUT /config/app` now reports the key as `unknown` instead of
  `runtime-derived`.

### Patch Changes

- 9e9d0ff: Correct the Default approval mode setting's description: Full access turns off approval prompts where the engine allows it, but a start without a full-access grant, such as a webhook, still runs inside Station's workspace confinement. It no longer says such sessions run with no sandbox.
- 2bd9640: Mark `AgentSpec.streaming` (`useNewPipeline`, `enableThinking`,
  `debugStreaming`) deprecated in the contract and in `schemas/agent.schema.json`.
  Station reads none of these fields; agent files that carry them still load.
  The server no longer reads `DEBUG_STREAMING`. Document that
  `partialMessageIncluded` is only true on summaries earlier builds persisted.

## 0.10.0

### Minor Changes

- 64d458b: Update the published dependency contracts together. Preserve Surface's reviewed-source `not-chosen` state and gap in Session inventory without inferring answer support, and use the MCP Apps 2 protocol packages in bundled consumers.

  Also update dependency consumers in the private `@kontourai/station-basis-pane` and `@kontourai/station-board-pane` packages. These changes do not request private-package version bumps or tags.
- 7fda30b: A follow-up sent to a busy conversation can be held by Station instead of
  refused (#3568). `POST /api/orchestration/chat` with `whenBusy: 'queue'`
  answers `202` with a `ConversationInboxQueuedReceipt` when the conversation's
  turn is running, and Station sends the message itself when that turn ends,
  across a closed app, another device or a restart. `TurnDeliveryInspection`
  gains the `queued` outcome, and the new `ConversationInboxEntry` describes a
  held message. The SDK adds `queueExecutionMessage`, `listConversationInbox` and
  `cancelConversationInboxEntry`. Contracts export
  `CONTINUATION_WORKSPACE_REFUSAL_CODES`, the codes a continuation refused for
  its persisted workspace answers with (and a held message's `reasonCode`).
  A refused send whose key another attempt still holds (`client_turn_in_flight`)
  now answers `409` rather than `400` on `/chat` and `/chat/:id/continue`; the
  code is unchanged and still means retry with the same key. A Station that predates the inbox ignores
  `whenBusy` and refuses a busy send as before, so keep the message on that
  refusal.
- e1c6c47: Add explicit engine durability profiles with current native, Station fallback and
  unavailable delivery limits. Built-in engine matrices require every capability,
  including compaction ownership independently of crash recovery. Legacy adapter
  metadata may omit the profile without inheriting a guarantee.
- 9f4aab6: Add current-process product and OTel delivery status contracts, validated SDK queries and content-free connection checks. Queries and mutations retain the selected Station's request authority. Product acknowledgements require matching commit receipts; OTel callback and probe acceptance do not establish downstream storage or canonical personal usage.

  Add revision-bound SDK management of explicit instance SecretBinding grants for one product or OTel destination. These grants confer no MCP, ACP, person, Project or execution authority. Older strict binding readers reject the new stored grant property; rollback requires a compatible backup and must not delete grants to make old code accept the document.

  Saved product changes fence queued observations and attempts immediately after persistence, independently of Agent activation. Late startup uses a validated current configuration snapshot before restoring disclosure. Saved collector changes fence the old exporter and require a Station restart to activate the replacement.

  Add the canonical usage-export request/page contract and request-authorized committed-order source reader. Pages retain token/provider-cost receipts and source coverage uncertainty; they do not issue companion grants, create durable indexes or establish deletion/restore/clone acceptance.
- 5c42047: Add optional `baseCommit` to owned worktree Session metadata. New worktree
  provisioning resolves the configured base ref to a full commit before checkout,
  uses that pinned commit, and retains it alongside the original ref. Older
  Session records remain valid without a recorded starting commit.

### Patch Changes

- c5a8aa3: Expose typed input-conflict and unsupported-input refusals for existing keyed orchestration sends. The server compares versioned submission digests before replay or reclaim; legacy records without original proof remain unknown. This bounded slice does not require keys on every route or record durable turn intent.

  Preserve the existing queue receipt in a typed ForegroundMessageQueuedError when ordinary execution callers retry an already queued message.

## 0.9.0

### Minor Changes

- 59ff630: Three new retryable provider refusal codes: `provider_session_starting` (the
  session was still starting when the wait ran out; nothing was sent),
  `provider_session_start_failed` (the session could not start; nothing was
  sent) and `client_turn_in_flight` (an earlier attempt with the same client
  turn id still holds its key; retry with the same id). `ProviderSendTurnInput`
  documents that its `signal` may only come from a server-owned stop, cancel,
  deadline or shutdown, never from an HTTP request. The shared transcript
  projection stamps a content run that no turn opened with its first event's
  time, so a resumed session's replay sorts into place instead of after every
  newer message.
- 31cac46: `tool.started` and `tool.completed` carry an optional `toolKind`
  (`EngineToolKind`, the Agent Client Protocol `ToolKind` vocabulary) when the
  engine reported one, and the shared transcript projection copies it onto the
  tool part as `MessagePart.toolKind`. A tool part bound to a pending approval
  also carries `approvalToolName`, the tool name the request itself reported.
  `toolRequestGrantLabel` now reads "Allow for this session" when the request
  reported no tool name: what such a grant covers is decided per adapter or
  engine, so the label claims only the session scope.
- c2c67c2: Add optional Agent MCP composition and loading preferences, with exact per-server tool selections for external-engine delivery. Existing declarations retain their prior defaults.

  Expose the existing connection-quota contract through its public package subpath for CLI and shared consumer resolution.
- 7899c97: Add the `@kontourai/station-contracts/automation` subpath for Station
  Automations: GitHub poll and webhook sources with an API-safe projection that
  omits the webhook secret, source grants, exact-equality matchers, rules,
  episode policies, the closed `AutomationDeliveryOutcome` union,
  `AUTOMATION_EXECUTION_LIMITS`, `GITHUB_AUTOMATION_EVENT_ALLOWLIST` (initially
  `workflow_run` `completed`) and the `AUTOMATION_OPERATOR_SURFACE` parity table.
  Mutating operator verbs have no station-control MCP name, so an agent cannot
  create or widen its own triggers. The types are published ahead of any route,
  intake or dispatch that consumes them.
- 31cac46: Add `ATTACHMENT_INPUT_UNSUPPORTED_CODE` for a send refused because the engine
  cannot take its attachments, `ComposerImageSupport.caveat` for an attach-time
  note when image support is unconfirmed (with the `modelSupportVaries` input),
  and `TurnStartedEvent.steerInterruptedRun` for a steer delivered by stopping the
  running step. The runtime event projection now splits a turn at a steer.
- 300a272: A child-work settle now replaces usage that is still the child's last
  running-time figure. When the first terminal settle carries no usage (Claude
  Code's `task_updated`), the child keeps its last progress figure, marked with
  the new optional `ChildWorkItem.usageProvisional: true`, and the later settle
  that reports usage (its `task_notification`) replaces it. The flag stays until
  every field of the running figure has been replaced, so a duration-only settle
  does not make a running token count final. Usage a settle reported stays sticky
  against stale duplicates, and identity and result remain fill-only. A settle
  delta can carry `usageProvisional: true` to restate a running figure, and the
  new `childWorkSettleFromItem` turns a stored settled item back into such a
  settle, so history seeding and reconnect snapshots keep the flag.
- c95a288: A child-work usage field that a settle reported now stays sticky even while
  other fields are still running-time figures (#3337). The reducer records the
  still-running fields on a provisional item as the new optional
  `ChildWorkItem.usageRunningFields` (absent while provisional means every field
  is running), and `childWorkSettleFromItem` carries it on the settle delta, so a
  replay keeps the split. A stale duration-only settle no longer overwrites the
  duration an earlier settle reported.
- f98bffd: Clients now state their client API protocol in `X-Station-Client-Protocol`
  (`CLIENT_PROTOCOL_HEADER`, parsed by `readClientProtocolHeader`). A host
  refuses a protocol below its advertised `minClientProtocol` with HTTP 426
  `client_protocol_unsupported` and a malformed header with 400
  `client_protocol_invalid`; an absent header reads as protocol 1. The SDK
  request seam sends the header where no CORS preflight can refuse it
  (`@kontourai/station-shared/client-protocol`).
- 306ebf4: Add optional `clientInputId` to turn steering and an explicit indeterminate
  result so acknowledgement retries preserve one engine invocation. Add a
  per-device Return preference. Preserve nonterminal retry errors in the runtime
  transcript projection instead of treating them as failed turns.
- b406f8d: Add an optional project default Agent for new chats. A create or update request
  can explicitly clear it; stored project records retain only a selected Agent ID.
- b586e3c: Add exact native resume and same-binding return capabilities, conversation history
  attribution and continuity provenance, and the SDK readConversation client.
- fa8ac09: `TaskRecord` gains an optional `closeOnMerge` flag: a person's opt-in to move the Task to `done` once every pull request kept on it is merged at its provider. A pull request closed without merging does not complete the Task. The flag is set with `PUT /api/tasks/:taskId/close-on-merge` by a person, never by an agent tool. A Task closes only from a status that may reach `done` (never from todo, ready, triage or blocked), the check runs when an operate-tier viewer refreshes the Conversation's pull request links (nothing polls), and un-keeping an unmerged pull request lets the merged rest close it. Older Station builds refuse a Task store that carries the flag, so clear it before a rollback.

  The Station Control `declare_pull_request` tool lets an agent on any engine (Claude Code, Codex, ACP) declare a pull request it opened, in the exact identity shape the conversation link routes accept. It writes the same declared-output record Station's own engine writes with `declare_output`, in the caller's own session and running turn: it is held for as long as the turn runs and lands when the turn completes. It is dropped if the turn aborts, is interrupted or ends in an error, or if Station restarts before the turn completes. A person still keeps a declared pull request onto a Task.
- ee12b92: Add the `delegatedInputAnswers` Station capability flag. A Station that
  advertises it accepts an optional `expectedInputRequest` on
  `POST /api/orchestration/delegations/:taskId/continue` and delivers the
  follow-up only as the answer to that exact open input request, refusing with
  `input_request_changed` when it is gone or replaced. Senders must gate the
  field on the flag; an older Station would drop it and deliver an unbound turn.
  The delegated-task snapshot's `pendingRequest` gains optional `eventId`,
  `body` (the presented question text) and `callerCanRespond` (the serving
  Station's own check for the reading caller). The orchestration contract's
  `OrchestrationPeerPendingRequest` and the attention contract's
  `AttentionPeerRequestReference` carry the matching optional fields.
- 22171b1: Expose host memory and Station-process resource snapshots alongside CPU
  diagnostics, and allow developer log queries to opt into periodic refresh.
- fc181b4: Expose bounded allowance observation history and optional credential-profile activity filters. Older usage without an account observation remains unattributed.
- fc181b4: Expose optional provider account/credit metadata, actual quota window durations,
  model availability and a bounded response-shape audit. Preserve metadata when
  quota percentages are unavailable.
- a91c50d: Add strict engine-account, quota and login contracts and authority-scoped hooks.
  Engine activity queries can select a provider and local Station receipts while
  preserving coverage and separating reported costs from estimates.
- 3b001e5: Add minimal engine sign-in profile contracts and an authority-scoped profile query.
  Clients with an explicit engine sign-in grant can list existing profiles without
  reading credential-management metadata or manual enrolment commands.
- e7fb9b3: The File Preview's Changes view: one previewed file's diff against HEAD.
  `workspace-file-preview` gains `WorkspaceFileChanges` (`changed`, `unchanged`,
  `untracked`, `no-commits`, `not-a-repository`, `oversized` or `refused` with
  a reason), `WorkspaceFileChangesRequest` and
  `WORKSPACE_FILE_CHANGES_MAX_BYTES`. The SDK's `workspace-file-preview`
  subpath adds `readProjectWorkspaceFileChanges` (`POST
  /api/projects/:slug/file-preview/changes`, the preview's path and session
  rules), `useProjectWorkspaceFileChangesQuery`, which asks again after a `503
  repository-busy` answer when the server's `Retry-After` says to, and
  `isRepositoryBusyError`, which names that answer. The read runs on the
  Project's own repository through the same confined read as the coding diff;
  a repository that is being written answers busy, not a refusal.
- ee12b92: The workspace Home projection names one more field,
  `delegationEnvironmentKind`: whether a work item is this Station's record of a
  delegated task running on a paired Station. Home uses it to open such an item
  in Activity rather than as a local chat. Because the projection widened, an
  existing Home role grant no longer covers it, and Home shows its fallback
  until the grant is approved again.
- 9def13d: Add immutable-version human output reviews to ordered Task room history, with current-authority duplicate receipts and connection-bound SDK hooks. Room readers accept v2 and v3 records; the first review adopts v3 for that room and persistently fences older writers. Reviewer acceptance does not change Task or workflow status.
- 971eba6: Monitoring and Insights no longer report figures nothing measured (#463).
  `UsageInsights.agentUsage` entries carry only `chats`: the per-agent `tokens`
  field was always an unmeasured `0`. The SDK still accepts the legacy field from
  older Stations and ignores it. `MonitoringAgentStat.cost` and
  `MonitoringStatsData.summary.totalCost` are removed for the same reason.
  `MonitoringMetric.totalCost` is now optional and absent when no completion was
  priced, and the new optional `MonitoringMetric.unpricedCount` counts the
  completions it leaves out.
- c965c37: Add Station Knowledge to the built-in Station role alongside Control and Docs.
  Knowledge exposes scoped read/capture tools; platform index controls remain in Control.
- eee7f74: Expose source-qualified marketplace selections, persisted source management, provider catalog boundaries and SDK query/mutation hooks. Installed skills retain source and package digest provenance.
- 8b5b785: A send's delivery can be looked up by its idempotency key. Contracts add
  `TurnDeliveryInspection` (`not-received`, `received`, `started`,
  `indeterminate`, `expired`, `unknown`), an optional client key on send-turn
  input and an optional `clientTurnId` on `turn.started`. The SDK adds
  `getTurnDelivery(apiBase, conversationId, clientTurnId, { projectSlug? })`, a
  read-only lookup; a Station without it answers `404`, surfaced as a refusal.
- 8396b7b: `ModelOptionCapabilities` gains an optional `imageInput`: whether the engine
  reports that a model accepts image input. Absent means the runtime did not
  say. Station fills it for OpenCode models from OpenCode's own model listing, so
  the chat composer can refuse an image for a model that cannot read one, and
  stop warning for a model that can.
- 91ec8af: Add `@kontourai/station-contracts/plugin-command-effect`: the wire shapes for admitting a plugin command effect, settling it from a browser document, and the withdrawal summary lifecycle responses carry, plus the registered `station.plugin-command.execution/v1` operational event type.
- 91ec8af: Validate plugin command declarations in both manifest formats and publish them in the installed-plugin inventory. A ready installation's record now carries `commands` and an opaque `installationGeneration` that a command request echoes back; install previews list each command as a `command` component. Declarations that fail validation are dropped and reported as `commandsRejected`; the plugin still loads.
- d3e3396: Expose optional pull-request context `pushTargetOwner` and branch mergeability `sourceOwner` so conflict indicators can distinguish forks with the same branch name.
- 84fb656: The pull-request review snapshot (`pull-request-provider`) gains two optional
  observations from the forge. `checks` is a `PullRequestChecksObservation`:
  `available` with `PullRequestCheck[]` (`name`, `state` of
  `PullRequestCheckState`, optional `group` and `url`) and `partial`, or
  `unavailable` with a reason; GitHub's check runs and commit statuses and
  GitLab's head pipeline are its sources, and a gh that cannot report the
  field answers `unavailable`. `reviewComments` is a
  `PullRequestReviewCommentsObservation`: `available` with
  `PullRequestReviewComment[]` (`id`, `author`, `body`, `createdAt`, `path`,
  `side` of `additions` or `deletions`, `subject` of `line` or `file`, `line`
  null once the forge no longer maps the comment or when the subject is the
  file, optional `inReplyTo` and `url`) and `partial`, or
  `unavailable` with a reason. Either field absent means the server did not
  observe it; neither is an empty list standing in for none. The existing
  `mergeability` on the pull request is what the review pane now states beside
  them.
- 3accc1b: Support explicit receiver-owned engine overrides while preserving the authored Agent profile. Retain execution binding and definition expectations in handoff and reopen projections, expose bounded capability compatibility, and include engine/model/options intent in durable task-room request identity.
- 1d17ddf: `@kontourai/station-contracts/session-attention` now also owns the session
  state fold the UI words its rows from: `orchestrationLifecycleLabel`,
  `sessionAttentionKind` and `SessionStateLabel` moved here from the UI (which
  re-exports them), plus `SESSION_STATUS_WORDS`, the status ladder's words, and
  `sessionLadderWord(session)`, the ladder's word for a session summary alone.

  Station Control gains two read-only tools for an agent working in a Project
  (station#3413). `list_project_activity` lists the Sessions in the caller's own
  Project (or the global space), newest activity first, with each Session's
  status word (the one the UI shows), whether a turn is running, last activity,
  engine and agent, and the worktree and branch Station recorded; a page is at
  most 50 Sessions and a larger limit is refused. `get_session_digest` summarizes
  one Session from recorded events only, with no model summarizing: its title,
  Project, engine, status and turn count, and per turn (newest first) the
  request's first line, how it ended, tool calls by name, files an engine
  reported editing, pull requests declared, and Sessions Station launched from it that started within its window. A turn that called tools none of which carried an engine tool kind (Claude Code and Codex report none) says `filesReported: false`, so a missing `files` there means unknown, not none. A
  page holds at most 25 turns and 8 KiB, and a cursor pages to older turns; more is
  refused. Both read as the calling Session's owner, and a caller that is not a
  bound operator sees only its own Project (or the global space): another
  Project's, another person's, another Station's and an unconfined Session read as
  not found. The list never widens for a bound operator: it is the caller's own
  Project for every caller. Only a digest does, for a bound operator, as
  `read_conversation` does. The list narrows to the caller's Project before it
  folds, so its cost follows that Project and not the Station.

  `read_conversation` gains `aroundMessageId`: pass a `search_sessions` hit's
  `messageId` to read the page that contains that message, with `prevCursor` and
  `nextCursor` to walk either way, under the same 50-message, 64 KB and 16 KB
  limits. A message id that is not in the conversation is refused with
  `conversation_read_anchor_not_found`. User messages now carry the stable id a
  search hit names (`<turn start event>:user`) instead of a positional `proj-<n>`.
- 35e8916: Add Project MCP tool defaults and an opt-out for automatic Knowledge tools when a registered Project store exists. Agent tool restrictions and approval policies remain authoritative.
- 301fc96: Add explicitly granted remote-access management, typed relay invitation controls, and bounded native account proof support for IAM-authorized access changes.

  Publish the native relay link codec through Shared, preserving the Connect compatibility export.
- 8e17752: `ConversationListItem.titleSource` gains `'agent'`: the provenance of a title a
  station-control agent set with the new `rename_session` tool (#176). An agent
  title is not a person's, so a UI replaces it without asking, as it does a
  `generated` one; a title with `titleSource: 'user'` is still never replaced by
  an agent.

  Station Control gains two tools. `search_sessions` searches the calling
  session owner's own transcripts through the unified search behind
  `POST /api/search` (session and message hits only, query of 2 to 256
  characters, refused outside that range) and, for every caller including a
  bound operator, sees only the transcripts of the person the calling session
  acts for. Its hits are message hits, mostly from
  native Claude and Codex session transcripts. `rename_session` renames a
  Station-stored conversation through its own route,
  `POST /api/conversations/:id/agent-title`, and refuses with `person_title` over
  a person's title (decided atomically with the write) and with
  `runtime_title_unsupported` for a native Claude or Codex conversation, whose
  title the runtime owns, so a search hit is usually not renameable. A title is
  refused, not truncated, when over 80 characters, empty, or containing control,
  line-separator or bidirectional-control characters (leading and trailing
  spaces are trimmed). `rename_session` reaches only a conversation the calling
  session's owner owns, except that a bound operator caller is not limited to one
  owner's conversations; a caller that is not bound also stays in its own
  session's Project scope.
- cf099c6: Add versioned Task room agent request records and clients, with explicit agent selection, incarnation checks, authority-bound reads, readiness checks, and stable retries after lost acknowledgements.
- 4bbc4ce: Station's own answers are identified by a response header instead of by body
  shape alone. `@kontourai/station-contracts/http` exports
  `STATION_ENVELOPE_HEADER` (`x-station-envelope`) and
  `STATION_ENVELOPE_HEADER_VALUE`; a current Station sends the header on every
  JSON response it writes itself and never on one relayed from another Station.
  `ChatHttpError.stationEnvelope` now requires the header from an origin that
  has sent it before, so gateway JSON in Station's shape is no longer read as
  Station's refusal. A Station that does not send the header is still read by
  shape.
- 21f4fbc: A `ChildWorkItem` can carry the subagent's own `model` (`{ id, source }`),
  reported by its engine: a Claude subagent's own reply, a Codex `spawnAgent`
  result, or a Codex child thread. When the engine reports none, the field is
  absent and the Agents pane shows "model not reported", never the parent's
  model. Codex's spawn model moved from `kindLabel` to `model`. A Claude
  subagent also carries a `transcript` reference, and the new
  `GET /api/orchestration/sessions/:threadId/child-work/:childId/transcript`
  route and `useChildWorkTranscriptQuery` hook serve its transcript read-only,
  paged by message (`ChildWorkTranscriptPage`).
- 8f66f37: Add optional versioned Task brief references and saved snapshots to room agent requests. The SDK negotiates support, sends only the selected reference and verifies its acknowledgement; retries preserve the original brief. Context-free callers retain the public v1 protocol.
- 971eba6: `TurnCompletedEvent` gains an optional `stopReason` (#354): the engine's own
  stop reason, carried only when the shared `finishReason` vocabulary cannot
  express it and `finishReason` therefore reads `'other'`. The ACP adapter sets
  it for `refusal` and `max_turn_requests`, so those completions are no longer
  indistinguishable from any other `'other'` stop. The turn's outcome is
  unchanged.
- a097632: Claude Code and Codex usage-limit stops now carry the provider's reset time
  into connection recovery (`UsageLimitFailureDetails`), so a stop with a known
  reset becomes a `wait-until-reset` intent instead of a manual one. A new
  `usageLimitAutoResume` setting, off by default, decides whether Station sends
  the stopped turn again after the reset. The recovery projection gains
  `outcomeReason`, which says why a waiting resume was left to the user or
  retired: automatic resume off, a newer turn, an open request, or an ended
  Session.
- fac321f: Add host-observed installed visual Skill experience identity and inventory contracts,
  and export the shared inert definition reader used by author builds and runtime inventory.
  Inventory availability follows exact package admission and current Skill precedence;
  this does not authorize execution or render a guided workflow.
- fac321f: Add optional foreground Skill experience selection, immutable invocation and Session
  history contracts, authored entry and stage transitions, and a scoped Workspace
  Pane host for reading and answering canonical questions or staging continuation.
  Execution remains behind exact installed source and current Session admission.
- 6601a65: Add inert visual Skill experience declarations and a versioned authoring contract.
  Portable author builds validate referenced definitions and bundled Skill digests;
  installed experience execution and rendering use their separate plugin admission
  and canonical Session owners.

### Patch Changes

- bda5e88: Device settings gain `codingPanels`, the Coding layout's per-session panels
  (the tool beside Chat and its width, the Terminal's open state and height,
  the inbox as the reader left it beside a tool), with `CodingSessionPanels`,
  `CodingSessionPanelsRecord`, `CODING_PANELS_SESSION_BOUND` and
  `DEFAULT_CODING_PANELS_RECORD`. Additive: the registry gains one
  direct-manipulation key and no existing field changes.
- d4fbcaf: `CONVERSATION_HANDOFF_DISCLOSURE_LABELS.authorizedTranscript` now reads
  "Recent conversation messages, up to a size limit" (was "Conversation
  transcript"). An Agent/engine handoff, and a continuation that cannot resume a
  native cursor, now seed the new engine with the most recent whole messages under
  an estimated-token budget instead of the last 6,000 characters. The seed tells
  the engine how many earlier user and assistant text messages were left out, how
  many messages had no text to carry, and that the full conversation remains
  stored in Station.
- 1aecbf3: Reject malformed date/time template format options before configuration reaches
  prompt substitution. Settings, online/offline config writes, and persisted
  configuration reads use the same validation semantics.
- c6c7d4d: A request left open by an aborted turn is settled instead of staying pending.
  `@kontourai/station-shared/request-settlement` exports
  `requestIdsSettledByTurnAbort`, the fold the server and the CLI both apply.
  `station approvals list` and `station operate` no longer offer such a request,
  `approvals list` rows carry `requestEventId`, and `approvals respond` and
  `operate` bind a decision to the request event they showed. The contracts
  change is documentation of `request.opened.turnId` and of what a
  `request.resolved` with status `cancelled` or `expired` means.
- 2d235b6: Publish retained-source statistics and measurement coverage types, conservative observation allocation, and authority-scoped station operator usage queries. Keep unknown attribution and measurements explicit.

  Expose separate station-usage-query and usage-rollup-query entries so lazy usage views can avoid startup analytics coupling while preserving existing root exports.
- f75829f: A conversation that stopped on a provider usage limit now shows a banner above
  the composer: "Usage limit reached · Resets <local time>", or plain manual
  wording when the provider gave no reset. It offers Resume now, which starts
  sending the stopped turn again at once, and Cancel auto-resume while an
  automatic resume waits. With the setting off it says so, and Resume now is
  still offered, with a note that the limit may not have reset yet. A stop that
  settles (a newer message, an open request, an ended Session, Cancel, or a
  resume that failed) says why, briefly, and never offers a stale action. A
  resume the provider refuses again keeps the wait for the reset, when that reset
  is at least a minute away, up to three times in a row. The recovery projection gains the `user-canceled`
  reason, and Sessions gain
  `GET /api/orchestration/sessions/:threadId/usage-limit` plus person-owned
  `POST .../usage-limit/resume` and `.../usage-limit/cancel`.
- 112beed: Add optional durable source sequence to usage receipts. Reconcile sparse cumulative observations in source order and transfer deduplicated logical receipts within the aggregate bound.

## 0.8.0

### Minor Changes

- 4f19d35: Add a Device-bound, proof-of-possession account-session continuation for virtual
  transports. Keep provider sessions server-owned, enforce current revocation and
  response delivery, and preserve independent Device credentials on account refusal.
- 3ab0959: Let a client check for and apply an update to a Station installed from a
  prebuilt release archive. The update status reports the `archive` and
  `archive-service` install kinds with the running and newest verified release,
  and a launcher-run service's update progress (`ServiceUpdateProgress`), read
  with `requestServiceUpdateProgress` or `useServiceUpdateProgressQuery`. The
  shared package adds `prebuilt-archive` and `service-launcher-protocol`
  subpaths for the archive and service-launcher facts the CLI and server share.
- 74af29e: Export `AUTH_RATE_LIMITED_ERROR_CODE` from `@kontourai/station-contracts/http`, the code a Station answers with while it throttles repeated authentication failures, so servers and clients share one spelling.
- 058376c: Expose exact input-request reply context and a guarded foreground reply constraint. Reuse scoped attachment staging for file and image answers.
- e172b3d: Add private source-room write sealing and bind Task execution to its exact room before provider startup. Keep dispatch admission durable through external claims, startup and final association, and prevent uncertain session creation from being retried without reconciliation. Introduce the dedicated home-transfer grant; public cloud handoff and target activation remain unavailable.
- 519f361: Extend chat contracts and SDK clients with bounded file and conversation references, streamed delivery metadata, tool-purpose projections, and owner-bound workspace checkpoint preview/restore. Add the corresponding CLI checkpoint commands and shared runtime projection fields while preserving existing event and authorization boundaries.
- 4aca094: Add read-only cloud setup preview and AWS EC2 template preparation. Report credential enrollment, workspace review, and unavailable execution handoff explicitly; do not provision resources or transfer authority.
- 7ef36cc: Add enrolled cloud target verification with stable boot observation, redirect refusal, bounded responses and no execution authority transfer.
- 8d785cf: Add a versioned transport-only Station connection binding and maintained-JOSE
  signing/one-shot verification helpers. These proofs bind an independently
  approved signing key to one client challenge, enrollment generation, certificate
  pair and exact connection descriptions; they do not grant application access.
- 32f4251: Remove `formatMcpToolRef` from `@kontourai/station-contracts/layout` and `canInstallRegistryItem` and `canRemoveRegistryItem` from `@kontourai/station-contracts/registry-lifecycle`. No Station surface called them. `parseMcpToolRef`, `isValidMcpToolRef` and the registry lifecycle types are unchanged; a caller that formatted a ref should build `${serverId}/${toolName}` and check it with `isValidMcpToolRef`.
- 797b975: Add `parseQualifiedPluginAgentId` and the `QualifiedPluginAgentId` and
  `PluginAgentReference` types to `agent-identity` (#2400). The parser splits a
  `'<plugin>:<agent>'` reference at its last colon into the plugin name and a
  clean `AgentId`, and returns `undefined` when either half is not one.
- a8bbc67: Add exact Conversation pull-request links and provider-observed revision fields.
- 31278d5: Add the `delegationAttemptClaims` station capability flag for the opt-in portable delegation attempt-claim receiver slice: a build advertising it durably claims an accepted portable create under its verified delegation grant plus `attemptId` before any execution preparation, and answers the authorized exact-attempt lookup with a bounded closed projection. Callers must gate sending `attemptId` on this flag.
- c3bf345: Publish the operator-installed deployment authentication factory, configuration,
  descriptor and session-verification contract. Keep verified person identity separate
  from device grants, Project membership and execution authority.
- 96290b2: Add the Device-local connection trust record and public-key validation helpers
  for independent approval, generation-checked rotation and retained revocation.
  These describe endpoint trust only and grant no account or Project access.
- e1af43c: A recorded approval decision is now reported apart from whether the engine
  acknowledged it (#2880). Contracts: `request.resolved` gains an optional
  `acknowledgement` (`engine`, `in-process` or `none`), and a new
  `request.delivery` event (`acknowledged` or `unacknowledged`, with
  `reason: 'no-acknowledgement' | 'invalid-reply'`) joins
  `CanonicalRuntimeEvent`. SDK: `DelegatedTaskSnapshot` gains `lastDecision`
  and `earlierUnacknowledgedDecisions` (`DelegatedTaskDecision`), whose
  `delivery` is `awaiting-acknowledgement`, `acknowledged`, `unacknowledged`,
  `in-process`, `closed-by-engine` or `not-reported`. Both unions are new
  values for existing consumers: an exhaustive `switch` over
  `CanonicalRuntimeEvent['method']` or over `delivery` needs a case (or a
  default) for them. CLI: `station delegate status` prints one line per
  decision, including earlier unacknowledged ones and requests the engine
  closed before Station answered.
- debc0ee: Add the `engine:login` pairing scope, which lets a device start an engine's own device-code sign-in on the Station host. It is granted only by operator promotion, never by a preset or the default grant, so older peers can still parse every scope string they are issued.
- 5f54657: Add bounded personal-controller control-session handshake and operator review observation contracts. These prototype responses grant no room access, Agent execution, home activation or admission API.
- 716480e: Add an operator-promoted `home:control` pairing scope and show it in paired-device access controls. The permission only identifies private control-session participation; live control APIs, room access and Agent execution remain unavailable without their separate authorities.
- 1344781: Record recovery-from-copy provenance atomically with an offline home restore. Show the snapshot time and explicit absence of transferred execution authority in CLI and JSON output, and expose a bounded read-only recovery-record reader.

  Expose a host-scoped system-status disclosure and show a persistent browser recovery notice with snapshot time and explicit authority limits.
- c3474f5: Expose optional operator-configured browser identity choices alongside Station
  local accounts, with verified OIDC callbacks and independent account sessions.
- eb1fd17: Add host-neutral mobile device inventory and single-frame capture contracts, with an authenticated SDK subpath that validates the selected target. Honor optional response byte ceilings for JSON POST responses as well as GET requests.
- ad2f0d3: Add the Muse background-work codes: `MUSE_LINGERING_CHILD_REAPED_CODE` and `MUSE_HELD_TURN_UNFINISHED_CODE` (`runtime.warning` codes for a held Muse turn's unreported background work), and `MUSE_TURN_SLOT_RELEASING_CODE` (a retryable send refusal while the previous Muse process is still exiting). Document that an adapter may suspend a turn's declared `idleLimitMs`.

  The runtime-event projection now reconciles `turn.completed.outputText` against ALL text the turn emitted, as the live chat path already does: an equal text adds nothing, and a strict extension appends only the missing suffix. This changes how reloaded transcripts render for more than Muse, in each case to match what the live view showed:

  - Muse, Codex and station-agent turns whose `outputText` is the whole turn's text no longer repeat the text written before a tool (or across several tool segments) in the final paragraph.
  - Turns with reasoning between text segments (thinking-interleaved Claude) no longer repeat the text before the reasoning.
  - When `outputText` extends the streamed text only by a trailing suffix (a coincidental prefix, text reported only at the terminal, or a trailing newline), that suffix is now appended rather than dropped.

  Turns whose `outputText` is only the final answer (Claude without interleaved reasoning) render as before.
- fa6338a: Delegated turn supervision can now be idle-only. `DelegatedTaskTurnSupervision.deadlineAt`, `remainingMs` and `totalLimitMs` (SDK) and `TurnSupervisionFacts.deadlineAt`/`totalLimitMs` (contracts) are optional and present together only when a total turn budget was declared; Muse declares none by default. Consumers that read them as always-present numbers must handle their absence. Contracts also add `MUSE_TURN_IDLE_TIMEOUT_CODE`/`MUSE_TURN_TOTAL_TIMEOUT_CODE` and widen the `tool.completed` status documentation (`unresolved` at a one-turn engine's turn end, engine-reported `cancelled`).
- 5570767: Muse turns no longer have a default idle bound (#2269). `TurnSupervisionFacts.idleLimitMs` (contracts) and `DelegatedTaskTurnSupervision.idleLimitMs` (SDK) are now optional and present only when an idle bound was declared for the turn; a Muse turn with no declared bound publishes a declaration with neither `idleLimitMs` nor a total budget. Consumers that read `idleLimitMs` as an always-present number must handle its absence. `station delegate status` prints "Idle limit: none declared for this turn" for such a turn.
- 84031dd: Add a bounded pre-grant Station-key candidate courier contract for native relay enrollment. Candidate delivery remains separate from Station-key approval, account sessions, Device grants, and Project access.
- 2f941ba: Add provider-neutral source identity and completed-turn continuation context. Declare native Codex continuation alongside Claude and expose source readiness reasons through the shared engine capability matrix.
- 4e39225: Add explicit operator-approved device binding to verified Tailscale person identity. Host pairing consent and the local access-approval CLI opt in without changing ordinary device grants, Project membership or wire scopes. Require server acknowledgment so older servers cannot silently approve device access as person binding.
- 984f9bc: Expose the server-issued portable execution consent marker with its original receiver-local Project identity. Portable continuation requires fresh admission for that identity; older markers cannot silently adopt a replacement Project.
- a777b37: Add typed portable Project identity snapshots and explicit receiver-local associations, with SDK methods to read, prepare and attach an identity. Reject incompatible responses and preserve the requested association through asynchronous work.

  Attachment publishes a new local Project and its imported identity together without changing existing Project history, copying paths into shared identity, or granting membership or execution authority.
- 272c29b: Carry an optional repository-relative execution root in portable Project identities.
- 17c17a1: Add explicit portable Project/resource execution intent and receiver capability
  negotiation. Receivers bind offered resources locally and recheck captured
  consent at provider effects; unsupported peers refuse without a local fallback.
- ce6ec59: Add encrypted, bounded Git workspace packages with shared capture, inspection, and fresh-directory import APIs and cloud CLI commands. Preserve supported staged and uncommitted work without transferring credentials or execution authority. Document self-hosted use, resource limits, and recovery.
- 4d38391: Add scoped Project membership and invitation administration, built-in local
  username account entry and operator account/session recovery controls. Keep
  account authentication, Project membership and device/compute grants independent.
- e5dfb04: Add an authenticated SDK and CLI workflow for setting or clearing portable Project execution roots.
- eb6363d: Add `useProjectIdentityQuery(slug, config)` — the scoped React read for a
  Project's portable identity (#480). It follows the `useProjectQuery` scope
  contract (cache key carries API base, authority key and slug; a missing
  scope fails closed), consuming the `project-identity` subpath through the
  caller's captured request scope. Callers that know the selected local
  Project record can pass `expectedProjectId`: it joins the cache key and
  validates the response's `association.localProjectId`, so a same-slug
  delete/recreate or stale server answer never delivers the previous
  incarnation's portable identity as success (typed
  `ProjectIdentityIncarnationMismatchError`, recoverable by refetch).
  Only a 404 carrying the
  `project_identity_not_prepared` wire code is a verified not-prepared
  Project — see `projectIdentityReadFailure` / `isProjectIdentityNotPrepared`;
  a 404 without that code (older server, proxy, removed Project), denial,
  transport and malformed responses stay errors and never read as absence.
  `StationHttpError` now preserves the envelope's machine `code` for
  status+code branching (never message-text sniffing).

  `useDelegateOrchestrationTaskMutation` keeps its published call shape — a
  plain `DelegateTaskInput` resolved against the hook's `apiBase` default and
  ambient authority, unchanged for existing consumers — and additionally
  accepts a per-invocation `{ input, apiBase?, requestScope? }` envelope: the
  captured Home address and authority scalars travel through the transport's
  authority guards and the public request body stays exactly
  `DelegateTaskInput` — a Home or credential rotation across the awaits
  refuses instead of dispatching the old intent under new credentials, and
  late hook-option changes cannot redirect an in-flight dispatch.
  `delegateOrchestrationTask` accepts an optional `ClientRequestOptions`
  second parameter.

  Scope note (#480): the supported Project-placement path is the portable
  DELEGATION intent (`project-portable`) dispatched by the delegation
  launcher, where the receiving Station verifies the offer on submit. The
  FOREGROUND thread-execution path has no portable identity or receiver
  admission in this slice: a non-portable Project workspace resolved onto a
  paired Station is refused (`receiver_execution_not_offered`, zero remote
  effect) rather than silently run as an unrelated same-slug Project, and
  the thread-default environment picker no longer offers new paired
  Station selections while preserving an already-saved paired default.
  Full portable foreground identity/admission remains the next #480/#484
  slice.
- 6e9c63e: Add review-bound operator controls for publishing and revoking shared Tasks with
  exact Project, Task, share, and request-authority identity.
- f287e75: Add a narrow branch-mergeability read for conflict indicators (#2937). `@kontourai/station-contracts/pull-request-provider` exports `PullRequestBranchMergeability` and an optional `IPullRequestProvider.listOpenPullRequestMergeability`. The SDK exports `usePullRequestMergeabilityQuery` and `pullRequestMergeabilityQueryKey`, keyed by project and repository rather than session, and re-exports the `PullRequestBranchMergeability` type. `QueryConfig` gains an optional `refetchOnWindowFocus` so a slowly polled read can refresh a stale answer when the window returns.
- 44c019b: Add bounded pull-request review snapshots, exact-head review outcomes, and a scoped review client. Merge inputs may carry the reviewed head SHA as a provider precondition.
- b6331e9: Publish the versioned self-hosted broker routing scope and connection-offer
  metadata. Routing generation and credentials remain separate from Station
  signing-key trust, account authentication, Device approval and Project access.
- 687d586: Add explicit account-bound Device approval and guest-only Project view contracts.
  Expose validated Project view APIs while keeping personal full-configuration APIs
  separate. Require deliberate operator approval mode selection in the pairing UI
  and CLI, and retain current account and Project membership as independent access
  requirements. This is a view-only pilot; shared execution and complete guest
  onboarding retain their separate delivery requirements.
- a2c21d7: Add explicit shared Task publication and bounded Project-member reads for Task
  summaries, human-message history, and text snapshots. Recheck current Device,
  account, Project, publication, and Task authority before releasing content.
- 0d75052: Add the `project` skill origin, so a workspace-scoped skill is distinguishable from a machine-wide one. Both are writable roots and previously reported `user`, which left no reader able to name the difference. Command-claim precedence places `project` in the same tier as `user`, matching the order discovery already resolves a name collision by.
- 9ccd6e4: Add `Skill.writable` and `Skill.writeRefusal`, so a reader can tell whether Station will write a skill's own package instead of inferring it. The server already decided this and no read model carried the decision, which left the Skills editor offering a Save that the route answers 409 for. `source` and `origin` were the fields a client had to guess from and answer a different question: a registry install in a writable root is writable, and an install record stating `source: 'local'` says nothing about which root the package sits in.

  `writeRefusal.reason` is a code — `served-in-place`, `canonical-package`, `outside-writable-root`, `unresolvable-name`, `directory-name-mismatch`, `containment-unreadable` — because the remedies genuinely differ and a reader cannot tell them apart from prose: a plugin-served prompt has no registry entry to install; a name that cannot become a directory name needs a rename; a package whose directory is simply named something else is plainly the user's own, sitting in a root Station writes, so telling that reader Station does not own it would be a false explanation of a real refusal; and a package whose path cannot be read at all may be sitting in exactly the right root with a broken link, where "install it into your workspace" repairs nothing.

  `writeRefusal.detail` is Station's own sentence about WHAT is wrong, and it contains no author-controlled text at all: not the skill's name, not its path, not an exception message. Where the package sits travels separately in `writeRefusal.packageDirectory`, which is required: every refusal has one, because the rule answers writable outright when no package was discovered. That split is the point rather than a detail of phrasing — every segment of the path is author-controlled, a plugin names its own directories, and text spliced into Station's sentence is read as Station speaking. Surfaces must render `packageDirectory` as its own element, labelled as a path, and never inside `detail`.

  The rule holds for this refusal, not yet for every message about a refused write: the write path's own failure message still interpolates the name and two paths and is surfaced verbatim, which is pre-existing and tracked in #1681. An absent `writable` is not a grant — a reader with no decision must treat the package as read-only.
- a30cab6: Expose the durable current execution Session on orchestration session summaries so reconnecting clients can rebind a conversation after an idle lineage transition.
- a30cab6: Expose authoritative unresolved request ids on orchestration session summaries so reconnecting clients can replace stale approval state.
- a30cab6: Expose current runtime error and turn-abort reasons on orchestration session summaries for exact reconnect status recovery.
- a30cab6: Carry bounded settled child work in reported session views so a reconnect snapshot can restore outcomes observed while a client was away.
- be60151: Expose a bounded, currently authorized answer quotation source with exact Session, turn, message and text-revision identity.
- a30cab6: Name the idless trailing orchestration activity frame that refreshes conversation liveness after coalesced live bursts.
- 09bd7e6: Add applied registry-policy and untrusted package-claim contracts, explicit Node signing/digest leaves, and root/dependency trust-review transport. Keep signer fingerprints distinct from publisher identity and preserve offline retained recovery.

  Release the fixed contracts/shared/SDK group together. Shared and CLI dependency floors must include the contracts release containing the new public leaves; unreleased same-version candidate tarballs require an explicit override throughout the consumer graph and do not prove npm availability.
- 0c3d60e: Verify restored Git workspace contents through the bounded package codecs and emit a package-bound verification receipt. Check fresh local imports before target Project creation, preserving failed imports for explicit recovery and reporting platform limitations.

### Patch Changes

- e4d61c8: Wake API initialization readers directly, bound diagnostic telemetry, and separate MCP transport construction from custody while preserving the published API.

  Align plugin preview component and conflict kinds with the emitted layout contract and share those types with server and UI producers.

  Canonicalize newly allocated temporary homes before admission so read-only source observation shares the writer home identity.
- d0ca944: Correct CLI help for supported option syntax, distribution boundaries, request
  deadlines, and checkpoint limitations. Update package documentation and examples
  to match current exports, hook signatures, build paths, and authorization limits.
  These documentation changes do not implement the separately tracked runtime fixes.

## 0.7.0

### Minor Changes

- 1fc735a: Publish the Surface 3 answer-assessment v2 binding, protected assessment update
  notifications, and Basis pane integration as the Station public contract.
- 5cb0aaa: Add the public exact-answer retained-narrative producer binding contract and client.
- 3f6b3c2: Publish Whole Task Basis collection v4 and portable MCP page v3. The new
  mandatory retained Process stream carries kept Flow gate-evaluation projections
  independently of answers and never supplies Task aggregate standing.

## 0.6.0

### Minor Changes

- a04a5f1: Add exact, authority-scoped tool-result inspection and identity-only Keep actions
  to Basis. Whole Task collections use v3 and portable MCP pages use v2 with an
  independently bounded kept-result stream. Connect exposes non-secret activation
  epochs; SDK invocations and response bodies reject replaced read authorities.
  Execution results remain separate from semantic answer support.

### Patch Changes

- 6456e42: Add the bounded tool-output truncation receipt to canonical runtime events.
- 4dfc08a: Expose optional conversation cache-read and cache-write token measurements. Omitted fields remain unreported rather than becoming zero.
- 214eb24: Add the durable conversation context-boundary contract with bounded provenance projection.
- 8680665: Add the public external-monitor configuration, observation, decision, and bounded accounting contracts.
- f37bdbb: Add the versioned conversation intent-summary contract for derived re-entry aids.
- 3be50bb: Add server-selected Repo Map review selection and durable NOT_VERIFIED review availability status.
- 0704b6b: Add byte-free attachment staging capability, reference, receipt, and reconnect status contracts.
- 3af06aa: Add bounded, versioned whole-task Basis MCP page contracts.
- 6905e5f: Publish read-only usage receipt, pricing snapshot, coverage, and rollup contracts.

## 0.5.0

### Minor Changes

- fd9a422: Use behavior-specific names for pre-release contracts.

  - Runtime model catalogs now expose `source: 'built-in'` and `builtInModels`.
  - A model launch with no capability declaration records
    `evidence: 'capability-absent'`.
  - The built-in policy guard records `engine: 'typescript'`.
  - Device-setting definitions use `priorStorageKey` and `priorRead` for values
    imported from pre-unification browser storage.
  - Composed voice roles use `secondary`, and the provider-composition adapter is
    exported as `ProviderVoiceSessionAdapter` /
    `createProviderVoiceSessionAdapter`.
  - Knowledge import helpers are named `migratePreIndexKnowledge` and
    `useMigratePreIndexKnowledgeMutation`.
  - The synthesized local-only project resource helper is named
    `localProjectResourceId`.

  Update pre-release callers and fixtures directly; removed identifiers and
  serialized values are not read as aliases. Development homes with stored
  session events using the removed model-plan or policy-engine values should be
  recreated before reuse. The project resource observation record is now version
  2 with a `baseline` dimension; remove `project-resource-shadow.json` from a
  development home to begin a new observation record when upgrading from version
  1.
- 051d372: Document the Station-local Datum secret-binding contract: binding metadata is
  not portable, and clients must treat environment hints as credential-free.
- 62c5c0d: `ResourceResolutionResult` becomes a discriminated union that carries the
  observations each state was derived from (station#1594). **Source-breaking for
  TypeScript consumers**, deliberately: the restructure is the migration story.

  Before, the type was one flat interface with optional `path` and `reason`, so
  the resolver reported a derived label and discarded the two facts it derived it
  from — whether anything *declares* a realization of the resource, and what was
  *observed* at the declared place. Two defects followed from that, and this
  change closes both:

  - **`unbound` meant two opposite things.** "Nothing on this Station records a
    realization" and "the recorded directory is gone" were the same state, with
    the difference living only in the prose of `reason`. The session-cwd seam owes
    those opposite behaviour (terminate at `$HOME` vs fail closed naming the
    project and the path), so no mapping from the state alone could serve both.
    `unbound` now means exactly the first; the second is `missing`, which widens
    to cover a declared-but-gone `workingDirectory` — the compat-era binding —
    alongside a binding row, and carries `record: 'binding' | 'working-directory'`
    plus `declaredPath`.
  - **`stale` and `drifted` refused to state a path they had already observed.**
    Both are only ever emitted *after* an existence check has passed, so the
    resolver held a real directory and the contract forbade it from saying so.
    They now carry a required `unverifiedPath`.

  `path` stays the answer slot — present on `bound` and nowhere else, unchanged.
  `unverifiedPath` is a separately named observation slot whose name is the
  warning; a consumer asking "where is the verified checkout of resource X" reads
  `path`, and one asking the weaker "where is this project's realized directory"
  reads `path ?? unverifiedPath`.

  Also exported: `ResourceRealizationRecord`. `isWellFormedResolution` now takes
  `unknown` and narrows — with the union in place, an in-repo TypeScript producer
  of a malformed shape is already a compile error, so what remains for the
  predicate is exactly what it is for: values that arrive without a compiler.

  **Migration:** every producer must supply the per-state required fields, and any
  consumer reading `.path` without narrowing to `bound` is now a compile error.
  Both are intended. The contract is marked `@experimental` until the remaining
  consumer seams migrate onto it — the vocabulary has changed twice in three
  slices.
- 278bf3b: Both Review Queue read projections are now total over the project inventory,
  and both changed their published return type to say so.

  - `listAllReviewReceipts` / `fetchIndependentReviewReceipts` /
    `useReviewEvidenceQuery` resolve to `ReviewEvidenceAggregate`
    (`{ receipts, unavailableProjects }`) instead of
    `IndependentReviewReceipt[]`. `ReviewEvidenceAggregate`,
    `ReviewEvidenceUnavailableProject`, `REVIEW_EVIDENCE_UNAVAILABLE_REASONS`
    and `parseReviewEvidenceAggregate` are new contracts exports.
  - `fetchSurveyFlowReviews` / `useSurveyFlowReviewsQuery` resolve to
    `SurveyFlowReviewsVM` (`{ items, unavailableProjects }`) instead of
    `SurveyFlowReviewItemVM[]`, with `SurveyFlowReviewUnavailableReason` naming
    the derived reason a project could not be read.

  A project Station cannot read contributes zero rows plus one
  `unavailableProjects` entry carrying its reason, rather than failing the whole
  read — one corrupt file used to 500 an entire Review Queue source.

  Callers destructure the collection instead of consuming the array directly;
  this is a breaking export change, expressed as a minor while these packages are
  pre-1.0. The survey fetcher's compat adapter covers the old-server /
  new-client direction only — it accepts a bare item array from a Station that
  predates the aggregate. It does nothing for an old client reading a new
  server, which needs this release.
