# @kontourai/station-sdk

## 0.16.0

### Minor Changes

- 1cff242: Project admins can accept an exact published answer in a shared Task.
  Contributors can reopen the decision with current access. Requires the
  Shared Task agents and Task review previews.
- e0193a7: Name a maintainer for a Project Agent, suspend and resume it, and hand it over
  to someone who accepts. Save teams of Project Agents. Requires the Task
  collaboration preview. `agentStewardship` in the public handshake says whether
  a Station serves these routes.
- 8499358: `useAgentsQuery` and the engine, provider and model picker lists look again while
  something in them has not answered yet (`readiness: 'checking'`), and stop once it has.

  After a sign-out, or a saved or removed engine key, that engine's Agents read
  `checking` in the cached list at once, instead of what was true for the old account.
- c02a540: `useAuth()` has two more states, `checking` and `no-answer`, while the app that
  shows a sign-in has not answered Station, and `checkAgain()` to ask it again. The
  badge says so and has no lock any more: this sign-in is for showing only.
- 2cd7055: An open request inspection carries the session choices the engine and viewer
  allow, labelled "Allow once" for the single answer, plus a bounded one-line
  `toolName` and `preview` of the call. OpenCode approvals offer their session
  grants again.
- d2ad009: Type the installed plugin activation context and its optional, separately approved device notifications and microphone activity preview.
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
- 8c37dec: `GitBranch.openIn` names another folder that has a branch open. Opening that
  branch in a second folder is now refused with `409 branch-open-elsewhere`, as
  Git does, because commits made in the two folders would undo each other.
- 1eb0f1d: `ActionControl` and `Button` keep keyboard focus when they become unavailable while a person is on them, and tell a screen reader when a pressed action is busy and when it ends. A new optional `outcome` says whether it worked.
- 6677d25: Changed files, the branch line, the file list and the commit list now follow what an agent does, without a reload. Before, a chat that was open while an agent edited could keep saying "Working tree is clean".

  A chat that works in a separate copy shows that copy everywhere: its branch and changes, and beside it Changes with Commit, Push and pull requests, Files and new terminals. Before, the panes beside it acted on the Project folder. A line above them says which folder it is, and a copy that was removed is said to be gone.

  `@kontourai/station-sdk/folder-reads` adds `refreshFolderReads` and `refreshAllFolderReads`. `useGitStatusQuery` tells a missing folder apart, and the terminal functions take a `bindingKey`.
- ef68cdf: Find chats across Sessions and inspect their activity, lineage and execution history through the paired Station MCP server. Control clients can manage chats, delegate work, fork a discussion and send selected results back to its parent. Existing conversation and Session tools remain available.
- dd9ab0a: Check a proxy's request format before an engine is routed through it. `POST /api/connections/:id/formats` asks a saved OpenAI-compatible provider which of the Chat Completions, Responses and Messages formats its address answers, and the provider's check evidence (`ConnectionCheckEvidence`) carries the answer as `formats` and `formatsCheckedAt` for that exact configuration. The SDK gains `useCheckProviderFormatsMutation` and `ProviderFormatsUnsupportedError`, for a host that has no such route. Contracts gain `ENGINE_PROXY_FORMAT`, the format Claude Code and Codex each need. The route is the Station operator's alone, and the answer is kept with the provider (retired by an edit to its address, format or key). Any write that routes Claude Code or Codex to a proxy, and any edit that leaves a routed proxy not answering the engine's format, is refused, before anything is written, when the proxy does not answer that engine's format or cannot be asked (`code: "engine_proxy_format_unanswered"` or `"engine_proxy_format_unconfirmed"`, each with a fixed sentence). Every writer of a route meets the same prerequisites first (an existing, enabled, OpenAI-compatible provider with a valid address and a key; `code: "engine_proxy_unavailable"`), the whole question has one 20-second deadline, and a route loaded from the stored config with no passing answer is asked once before the engine's first launch through it. The stored answer carries a random credential revision that moves with the key, never anything computed from the key.
- 3e8867a: The engine sign-in panel offers confirmed sign-out for shared Kiro CLI and
  Grok logins on the Station computer. Kiro CLI can also offer Google and GitHub
  device sign-in.
- 96e062d: `useCodingFilesQuery` and `fetchCodingFiles` keep the HTTP status and Station
  code when a file list is refused, including `403 outside-project`. A reply
  without a valid list is now an error; it used to read as an empty folder. File
  list, file content and diff reads are cached separately for each Project and
  explicit API base, and `useCodingFilesQuery` accepts `retry`.
- 18e12cd: `useGitCommitMutation` commits chosen files: pass `message`, `paths` and the
  `revision` from the new `useCodingChangesQuery`. If the folder no longer
  matches that list, nothing is committed and the error's code is
  `changes-moved`. `useCodingDiffQuery` now compares with the last commit, so it
  includes staged changes.
- 823d358: Add `StationMachineFacts` and `parseStationMachineFacts` for the stable facts a
  Station reports about its computer, and the optional `machine` field on saved
  SSH and paired Station rows.
- 85e951e: Show the count and deletion progress for copied chats in Project settings. Add `readCopiedProjectChats` and `deleteCopiedProjectChats` to the client.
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
- 0d9cd00: An engine installer that waits for an answer is stopped and says so
  (`needs-answer`), and one that ended badly after installing its program reads
  as `installed`.
- a82ab74: Say when an engine's login has expired although its status reads signed in:
  `signInExpired` on an engine account and on an Agent, `connectionMayTryAgain`
  for a connection that only another message can clear, and
  `SIGNED_IN_AGAIN_CONTINUE_PROMPT` for work the refusal cut off.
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
- 73eaa0e: `listPlugins` rows carry `changeInterrupted: true` when Station ended partway
  through removing or updating a plugin. The plugin stays off until it is removed
  or installed again from its retained code. Where Station cannot prove that, the row
  carries `changeUnconfirmed`, and the operator confirms it with the new
  `confirmInterruptedPluginChange`. A removal that fails now leaves the plugin
  working instead of stuck, and a plugin whose files were deleted can still be
  removed or installed again.
  Rows also carry `removalRevision`; passed to `usePluginRemoveMutation` as
  `revision`, it keeps an old window from removing a plugin that was installed again.
  For the operator, a row carries `filesPutAside`, the folder and size of the earlier files
  Station put aside when it changed a plugin with a legacy manifest;
  `deletePluginFilesPutAside` deletes them.
- dcc0da7: An engine that refuses its sign-in is one attention item for the person who runs
  the Station: `signInNeeded` and `engineName` on `SessionFailedAttentionItem`,
  counted by `isNeedsYouAttentionItem` but for no Project. A Project's chat defaults
  carry the Agent the person last used there (`lastAgent`). A failed engine add names
  the saved connection (`connectionId`), so a caller can offer its sign-in.
- 0fe1ac1: `FlowDefinitionSummaryVM` carries a Flow definition's own `title` and the
  labels of its `steps`, where it has any.
- 6aadfa1: Support preview-gated GitHub issue searches in Project work items and verify the source when importing an issue directly or accepting a Task proposal.
- 0b28f63: Expose `FeaturePreview.graduated` for enabled capabilities that older clients
  still look up. Exclude these read-only entries when listing editable switches.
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
- da83828: Work that a restart cut off stays under Needs you until its chat is continued,
  written in or marked done, also after an orderly restart. Opening the chat is not
  enough. The Inbox, Home, the chat, the alert on a phone and `station sessions wait` say
  in the same words whether Station restarted or the agent stopped, before you answered
  or while the work was running. Adds `isRecordedInterruption`,
  `canMarkAttentionItemDone`, `NeedsInputAttentionItem.interrupted`,
  `INTERRUPTION_SENTENCES`, `OrchestrationSessionSummary.interruptedWork` and
  `interruptedTurn.work` in the wait's answer.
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
- 9a46bcc: Add the milestone feed (#5868), behind the `milestone-feed` Feature Preview. `station milestones --project=<slug> [--follow] [--interval] [--after] [--limit] [--json]` lets the Station's operator learn which of their own chats ended a turn or need a person. It is a read you repeat: Station answers each read at once from its event record and holds nothing open, and `--follow` asks again after a pause. `@kontourai/station-sdk/client` adds `listMilestones` and `followMilestones` (an async iterator over it, with an interval from 1000 to 3,600,000 ms and a 30 s deadline on every read); `@kontourai/station-contracts/milestone-feed` adds the `Milestone` row (a kind, a Session and a time; no text, no conversation, no turn id), the page shape, limits and parsers. A turn is one row, even when a Stop is followed by the engine's own cancelled completion. Only the operator reads it, on a self-hosted Station; any other credential is refused. It covers the events still in Station's live record; a chat attached from outside Station is not in it yet, and pull request feedback is not in it. A read of the whole record is bounded: a turn that ends a second time more than 200 of its own events after the first would show as a second row. `followMilestones` asks again only after a network failure, `408`, `429` or `5xx` that is not an authority answer, and ends on everything else.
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
- 0fe1ac1: Proposed changes are approved one at a time, after they have been opened.
  `bulkApproveProposedChanges` and `useBulkApproveProposedChangesMutation` are
  gone, with the address they called. Rejecting several at once stays.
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
- 885be9b: Keep a Project room writable while a paired Station catches up. Review the destination before moving the room, and follow a confirmed move from a signed-in device. The transfer API also supports separately approved Task activation.

  Paired chat handoffs can include a reviewed patch as context. Checkpoint commands now recognize Session IDs containing colons.
- c3a244b: Use `createPersonalLayout` and `getPersonalLayout` from the client with an
  explicit request scope. Supply a Project subject to keep an arrangement
  private while checking that Project's layout policy.
- 635df8a: New project says that Station copies the chats you have in the folder with Claude Code, Codex and other tools, and lets you turn it off. The same switch is in the Project's settings. `ProjectConfig.copyEngineChats: false` keeps them out; Projects without the field copy them as before.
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
- 4c2889e: A refused checkpoint restore can carry the reason `workspace_of_active_turn_unknown`: another turn is active, and git did not say which repository it works in. Messages no longer depend on git.
- a4857a0: Remove the generic Agent presets and the SDK's `useAgentTemplatesQuery` and
  `AgentTemplate` exports. Use `useTemplatesQuery('agent')` for saved Agent
  templates on the updated host. Read `name` and `config` in place of `label`
  and `form`. Filtering by type now returns only matching saved templates.
- b024256: Add the tracker update preview contract and `reviewTrackerWrite` so clients can review an issue, account and proposed update before confirming it against the same Station and Task.
- 30d68aa: Operators can supply a reviewed Task title and Project audience when sharing
  a Task. The host checks the review before publication. Existing callers can
  continue to publish with the original Project and Task identities.
- 7c80cab: With Coordinator in #general enabled, a person can review an Agent answer and
  save a Task proposal. The coordinator view advertises `answerProposals` and the
  SDK adds `proposeProjectRoomAnswer` and `useProposeProjectRoomAnswer`. Starting
  the Task stays a separate action.
- 55173f8: Read a page of Project work and reopen its evidence under current access with
  `getProjectWorkFacts` and `openProjectWorkTask`. The Work map and Task collaboration
  previews expose separate audiences. Task supervision records why a wake waits
  and when it can become eligible, if known.
- da32af5: Breaking: `sendMessage` and `streamMessage` now call Station's own routes in
  place of the framework's `/agents/:id/text` and `/agents/:id/stream`.

  `sendMessage` posts `{ input, model? }` to `POST /agents/:slug/invoke` and
  resolves with `SendMessageResult` (`{ text, runId? }`) rather than the
  framework's raw JSON. `SendMessageOptions` keeps only `model`: that route runs
  one turn with no conversation, so `conversationId`, `userId` and `attachments`
  are gone. Its failures match `invokeAgent`'s, including
  `NativeInvocationIndeterminateError` when work may have started.

  `streamMessage` posts one turn to `POST /api/agents/:slug/chat` and resolves
  with `StreamMessageResult` (`{ text, conversationId?, clientTurnId?,
  finishReason? }`) once Station sends `[DONE]`. `onChunk` now receives each
  reply text delta rather than raw transport chunks, and `onComplete` receives
  the result. `attachments` now take `ChatAttachmentInput` (`{ data, type }`). A
  refused request rejects with `ChatHttpError`. An `error` frame, a malformed
  frame, or a body that ends before `[DONE]` rejects with the new
  `StreamMessageError`. `SendMessageOptions`, `SendMessageResult`,
  `StreamMessageOptions` and `StreamMessageResult` are now exported from the
  root.
- 0dac19d: `getConversationWorkState` can now return `autoSettled`: per chat, when the host settled it because its pull requests merged (the `settle-when-done` Feature Preview, self-hosted hosts only). That settlement stands while the value equals the chat's `settled` time. The field is absent with the preview off.
- 8dc09b5: A fork can carry a side chat marker. `forkConversation` takes an optional `relation: 'side-chat'`, and the fork answer and the fork provenance (`ConversationForkProvenance`, which now also carries its optional `branchPointTurnId`, `sourceSessionId` and `continuation`) return it as `relation`. A side chat is an ordinary fork with that marker, and everything else about it is any fork's. A Station accepts the marker only while its Side chats preview, `SIDE_CHATS_PREVIEW`, is on and only on a person's own request (an agent credential that sends it is refused, and its ordinary forks are not), and refuses it otherwise. It returns the marker beside fork provenance on the conversation list rows and in the conversation point read, and only while the preview is on (with it off those two reads do not look at side chats at all); `read_conversation` and every other read never carry it (its provenance still names a side chat's parent with the preview off). A side chat's fact carries `branchPointTurnId` and no `sourceSessionId`. A side chat is saved under an ordinary fork's title. A fork without `relation`, and every fork recorded before it, is an ordinary fork.

  A side chat is recorded on the side chat itself: no fork fact is appended to its source's stream, so the source's events, history time and archive state stay as they were. A side chat is one level deep: asking one of a side chat is refused with `CONVERSATION_FORK_REFUSAL_CODES.sideChatOfSideChat`, a 51st on one conversation with `.sideChatLimit`, and a side chat into another Project than its source's with `.sideChatOtherProject`. `ConversationLookup` (the conversation point read, `fetchConversationById`) now carries `forkProvenance`. A fork key already used for a fork of the other kind is refused with `CONVERSATION_FORK_REFUSAL_CODES.idempotencyConflict`.

  Not behind the preview: opening an unsent ordinary fork to the built-in Agent no longer answers 409 `conversation-context-unavailable`. The open and lookup routes compared the saved record's stored Agent key with the fork's public Agent identity, and the built-in Agent is stored under a different runtime key; they now compare runtime keys, as the fork and delete routes already do.
- 3850193: Reading a skill returns its `revision`. Saving with `expectedRevision` is
  refused with `skill-changed` when a newer version was saved in the meantime.
- 69e19c3: A Station stream can end on purpose so that its caller is decided afresh. Its last frame is `station:reconnect` (`SSE_PLANNED_RECONNECT_EVENT`, with `plannedReconnectDelayMs` to read its `{ "afterMs": n }`). `fetchSSE` keeps that frame from `onMessage`, calls neither `onError` nor `onRetry` when the stream then ends, waits the requested delay (at most 10 seconds) and reconnects from the same `Last-Event-ID` with its backoff untouched.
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
- a82ab74: A Task agent request that never reached its agent now says so. `TaskRoomWorkOutcome` gains the refusals `folder-busy` (with the busy Task when the requester may see it), `own-copy` and `not-started`, and `submitTaskRoomAgentRequest` returns them instead of throwing. `useSubmitTaskRoomAgentRequestMutation` takes an optional function that returns the `AbortSignal` of one sending, and fails at once while offline instead of sending later by itself.
- 96e062d: `useProjectTaskRoomHistoryQuery` accepts `enabled`, so a caller can wait for
  room discovery to grant history before reading it. It defaults to `true`.
  `useProjectTaskRoomDiscoveryQuery` drops earlier grants when Station refuses
  the room.
- 5fa1433: Say who is at work on a Task. `describeTaskWorkNow`, `taskWorkNowWords`, `shownTaskWorkNow` and `taskStateLine` in `@kontourai/station-contracts/task-lane` read the Task's own run and the chats in the new `TaskLaneInput.chatWork`; `deriveTaskLane` returns the result as `now` and files the Task by that run. `sessionNeedsLabel` names what a person does next for a run that waits for them. While one agent waits for an answer, `alsoWorking` counts the others at work. A Task without activity is worded by its status instead of "Not started". Task-list rows can carry `allWorkChatsReadable`, only for the Station's own operator.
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
- de78c99: Deleting or moving a Board also takes `requestScope` and `keepalive`, so the
  write goes to the Station it was decided on and can outlive the page. Requests
  accept `keepalive`.
- 3e8867a: A unified search result may carry an optional `provider`, the forge of the
  linked pull request a chat result matched (`github` or `gitlab`), so a client
  can name it a pull or a merge request. `searchStation` accepts the field only
  as text.
- 18e12cd: `useGitStatusQuery` answers `unpushed`: the commits still to be pushed, also on a branch that follows none yet. With nothing left to commit, Changes says how many there are and offers **Push**.
- feb54bd: Unsent Project room and Task text from before this update isn't offered again.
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
- 8c37dec: Read one folder with `useCodingFolderQuery` and search a whole workspace with
  `useCodingFileSearchQuery`. A folder in a file listing now says in `contents`
  when it was not read, instead of looking empty. `total` counts a
  folder's entries, and `limit` reads more of a very large one.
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

### Patch Changes

- 103da97: **Changes** works in repositories of any size. It refused every folder with more
  than 4,096 files or 128 subfolders in one place, or 16,384 files together. What
  doesn't fit is named in `undrawn`, changed files included, with a reason in
  `undrawnReasons`. While an agent writes there, Station reads again instead of
  showing an error, and says `changing` when that never ends. `unnamed` counts
  files whose name is no text.
- b07750c: An update to a version that crashes at every start goes back after the third
  time, in seconds instead of five minutes, and keeps what its last start came
  to.
- c680374: Expose the optional initial provider turn ID on `DelegatedTaskHandle` so
  callers can match a delegation to its own reply across follow-up turns.
- 3e8867a: `useSessionOutputInspection` keeps its query when Station answers 503, so a
  caller can show why a delivered file could not be read and offer Retry. The
  error's `code` is `session-output-changed` when the file was changed, moved or
  deleted since the agent delivered it.
- 537b66c: Say plainly what an engine's check found: one sentence for each reason, and
  `detail` on a check's own answer with what the engine said, which Station doesn't
  save. An engine that confirms the check in one short sentence now counts as
  answered. A refused engine sign-in reads the one that is already running.
- dcc0da7: The notice that an agent finished names its chat and takes the place of the
  "Started" notice for the same chat. When Station's answer about what needs you
  can't be read, the bell shows no number and the rest of the app stays.
- 5d6500e: Report missing or unreadable Project filters as `project-not-found` in unified search.
- 50cc1c6: Large event stream snapshots load faster when the network delivers them in small chunks.
- 461b1e5: Honor explicit per-call Station credentials for Task room discovery, history,
  Plan reads and edits from headless clients.
- 9ebe3fa: When Station refuses to open a chat output, the inspector clears any previous
  content and reports the refusal instead of leaving the reader waiting.
- a8d3592: Allow a rendered icon in the app identity on LayoutHeader. Explain when a tool call cannot reach an active agent.
- 635df8a: A file that an agent named in its answer or handed over keeps the agent's
  separate copy, also when it is build output that Git ignores, such as
  `out/report.html`. When the folder of a delivered file is gone, **Inspect output**
  says so instead of asking to try again. `SessionOutputsRequestError.code` is then
  `session-output-folder-gone`.
- 635df8a: Station opens without waiting for AWS. It looks for working AWS credentials only
  where Amazon Bedrock is added as a provider, and remembers for five minutes when
  there are none. It still offers Bedrock when this computer has a trace of AWS
  credentials, but no longer adds it by itself.
- d058c11: Add an optional read-only merge observation to pull request providers. Station uses Flow Agents for GitHub.com when checking whether every pull request kept on an opted-in Task has merged.
- 13301c7: Add `@kontourai/station-contracts/project-open-factory`: the view a Project's
  operator sees when inspecting its Open Factory `factory.yaml`, behind the
  Open Factory inspection preview.
- 01370f2: Use `formatLearningCitation` to match a reviewed lesson to its Task brief.
  Published lesson reads reject mismatched selections and clear withdrawn
  revisions across open readers in the same Project and account.
- 73bf1ab: Pass the original job ID to `deleteJob` or `useDeleteJob` to prevent deleting a replacement automation with the same name.
- 73bf1ab: Pass the original job ID to `restartJobMonitor` or `useRestartJobMonitor` to prevent clearing the accounting of a replacement automation with the same name.
- dd27e3f: Keep the highlighted picker result visible and follow its ID across refreshes. AutoSelectModal now accepts an optional error element so callers can offer Retry alongside any retained results.
- 04d552f: `station sessions wait` carries the wait route's `waitingOnPerson` when a
  running Session is blocked on an unanswered approval or question, names
  those requests on stderr, and keeps its exit codes. The SDK's
  `SessionWaitAnswer` types the field.
- a4140b8: Share the SDK picker and authentication dialog frame with Connect. Dialogs keep keyboard focus inside the active frame, return focus on dismissal and fit the visible viewport when the keyboard opens.
- 1004fb4: Read personal chat snoozes through `getConversationWorkState` and conditionally snooze or wake a chat with `setConversationWorkState` under the Open and Settled inbox preview.
- 0d9cd00: Words you type while a Task message is still being sent survive a reload.
- 305df48: `TerminalView` says "Some earlier output is no longer kept." when the host
  resets a session because output it had yet to show was dropped. Before, the
  screen was only cleared.
- f338522: `TerminalView` scrolls back at least 5,000 rows at any width. It used the
  engine's default before, which kept about 2,000 rows on a phone and 450 at 200
  columns.
- 635df8a: Project settings and app installs ask you to update Station only when Station answered that it can't do something. `readProjectSettingsCapabilities`, `usePluginPaneAppsCapability` and `usePluginLayoutAppsCapability` now report an unanswered question as an error, not as "no", and the two hooks ask again by themselves.
- b07750c: The record of an update keeps when it started, when the data was copied and
  when the new version was started, and after a way back whether the data from
  before is in place again. While a new version is on trial, the page server's
  readiness answer names the update and its step.
- de78c99: Windows can create session groups and show pictures from a Project. Group
  commands now explain when a session result still needs to be saved.
- Updated dependencies [1cff242]
- Updated dependencies [13f33ec]
- Updated dependencies [e0193a7]
- Updated dependencies [f59afbc]
- Updated dependencies [c6cd34c]
- Updated dependencies [c02a540]
- Updated dependencies [2cd7055]
- Updated dependencies [6233ae5]
- Updated dependencies [d7275ca]
- Updated dependencies [aaf6158]
- Updated dependencies [53f5679]
- Updated dependencies [e9ca102]
- Updated dependencies [f6195b6]
- Updated dependencies [0d9cd00]
- Updated dependencies [c9f3c7a]
- Updated dependencies [ef68cdf]
- Updated dependencies [d7f2dfe]
- Updated dependencies [10f1b0a]
- Updated dependencies [dd9ab0a]
- Updated dependencies [dd9ab0a]
- Updated dependencies [dcc0da7]
- Updated dependencies [3e8867a]
- Updated dependencies [635df8a]
- Updated dependencies [dcc0da7]
- Updated dependencies [13f33ec]
- Updated dependencies [3210d12]
- Updated dependencies [dd9ab0a]
- Updated dependencies [f8b1bda]
- Updated dependencies [635df8a]
- Updated dependencies [b07750c]
- Updated dependencies [823d358]
- Updated dependencies [bb485af]
- Updated dependencies [21823e1]
- Updated dependencies [125d4f7]
- Updated dependencies [6a8a510]
- Updated dependencies [f372f03]
- Updated dependencies [537b66c]
- Updated dependencies [13f33ec]
- Updated dependencies [0d9cd00]
- Updated dependencies [01973a7]
- Updated dependencies [a82ab74]
- Updated dependencies [0267b0c]
- Updated dependencies [1d9889b]
- Updated dependencies [5f1aea4]
- Updated dependencies [9284871]
- Updated dependencies [0d9cd00]
- Updated dependencies [5d6500e]
- Updated dependencies [5aa2e74]
- Updated dependencies [dcc0da7]
- Updated dependencies [aaf6158]
- Updated dependencies [6aadfa1]
- Updated dependencies [3e8867a]
- Updated dependencies [125d4f7]
- Updated dependencies [c9f3c7a]
- Updated dependencies [125d4f7]
- Updated dependencies [0d9cd00]
- Updated dependencies [9413469]
- Updated dependencies [5a0f306]
- Updated dependencies [e874f7f]
- Updated dependencies [dcc0da7]
- Updated dependencies [7824fa6]
- Updated dependencies [da83828]
- Updated dependencies [543360a]
- Updated dependencies [6aadfa1]
- Updated dependencies [dcc0da7]
- Updated dependencies [b20b9c8]
- Updated dependencies [0c97966]
- Updated dependencies [a1337c1]
- Updated dependencies [a36c603]
- Updated dependencies [93a4cd2]
- Updated dependencies [b07750c]
- Updated dependencies [9413469]
- Updated dependencies [9a46bcc]
- Updated dependencies [73bf1ab]
- Updated dependencies [635df8a]
- Updated dependencies [dcc0da7]
- Updated dependencies [635df8a]
- Updated dependencies [f59afbc]
- Updated dependencies [d058c11]
- Updated dependencies [d0d24b2]
- Updated dependencies [e7f5ee2]
- Updated dependencies [806f714]
- Updated dependencies [20b1f87]
- Updated dependencies [49fcf6f]
- Updated dependencies [1da29f6]
- Updated dependencies [e2cf441]
- Updated dependencies [1cd2ba3]
- Updated dependencies [885be9b]
- Updated dependencies [3d17023]
- Updated dependencies [a2e23c8]
- Updated dependencies [de78c99]
- Updated dependencies [782d644]
- Updated dependencies [90f7336]
- Updated dependencies [410d1ca]
- Updated dependencies [c3a244b]
- Updated dependencies [3e8867a]
- Updated dependencies [435e890]
- Updated dependencies [635df8a]
- Updated dependencies [3e8867a]
- Updated dependencies [13301c7]
- Updated dependencies [257d72e]
- Updated dependencies [4f72aaf]
- Updated dependencies [04e54f7]
- Updated dependencies [0f2b43b]
- Updated dependencies [0d9cd00]
- Updated dependencies [58056de]
- Updated dependencies [b024256]
- Updated dependencies [01370f2]
- Updated dependencies [802914b]
- Updated dependencies [aca28ff]
- Updated dependencies [30d68aa]
- Updated dependencies [01370f2]
- Updated dependencies [7c80cab]
- Updated dependencies [34c6ca8]
- Updated dependencies [73bf1ab]
- Updated dependencies [55173f8]
- Updated dependencies [8034e13]
- Updated dependencies [6ce4304]
- Updated dependencies [a4140b8]
- Updated dependencies [8dc09b5]
- Updated dependencies [f59afbc]
- Updated dependencies [3850193]
- Updated dependencies [69e19c3]
- Updated dependencies [e5838bb]
- Updated dependencies [700433c]
- Updated dependencies [13f33ec]
- Updated dependencies [affcb35]
- Updated dependencies [e025164]
- Updated dependencies [6677d25]
- Updated dependencies [dcc0da7]
- Updated dependencies [0fe1ac1]
- Updated dependencies [2c47f7d]
- Updated dependencies [a82ab74]
- Updated dependencies [a82ab74]
- Updated dependencies [ea22f75]
- Updated dependencies [5fa1433]
- Updated dependencies [12ee6f0]
- Updated dependencies [c191fb9]
- Updated dependencies [c9f3c7a]
- Updated dependencies [de78c99]
- Updated dependencies [5646fd1]
- Updated dependencies [4035357]
- Updated dependencies [70a16c7]
- Updated dependencies [b81f7eb]
- Updated dependencies [0b5ea5a]
- Updated dependencies [08b23de]
- Updated dependencies [3e8867a]
- Updated dependencies [125d4f7]
- Updated dependencies [b07750c]
- Updated dependencies [4195f26]
- Updated dependencies [2b68495]
- Updated dependencies [de78c99]
- Updated dependencies [f8b1bda]
- Updated dependencies [68d66bc]
- Updated dependencies [635df8a]
- Updated dependencies [635df8a]
- Updated dependencies [de78c99]
- Updated dependencies [3e8867a]
- Updated dependencies [8728ba3]
- Updated dependencies [4fdb40b]
- Updated dependencies [13f33ec]
- Updated dependencies [7d03f16]
- Updated dependencies [435e890]
- Updated dependencies [441b367]
  - @kontourai/station-contracts@0.16.0
  - @kontourai/station-shared@0.16.0

## 0.15.0

### Minor Changes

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
- c14fef4: Add a check for a provider before it is saved. `POST /api/connections/check` answers what a check of a key and an address saw without storing the provider, and the SDK gains `useCheckModelConnectionMutation` (with an `AbortSignal`) and `ConnectionCheckUnsupportedError` for a host that does not have the route. The contracts gain `ConnectionPreSaveCheck` and an optional `sizeBytes` on `ModelOption`. The route is the Station operator's alone, refuses link-local and cloud metadata addresses, never follows a redirect and never uses a saved key; a saved key now also stays bound to the address it was saved for, compared with a case-insensitive scheme and host and a case-sensitive path and query. A catalogue entry that carries the key, of any length, is dropped from the check, the saved record, the inventory and the legacy `GET /api/providers/:id/models` read, and the key-bearing check and save mutations are evicted from the cache once they settle. A refused save now rejects with a `StationHttpError` that keeps the observed status (still an `Error` with the same message), so a caller can tell a refusal from a failure that leaves the outcome unknown, and `ModelConnectionCheckInput` is exported. A failed save now says whether it wrote anything: a refusal before the write carries `persisted: false` (kept on `StationHttpError.persisted`), and an error after the write began is a 500 with `code: "connection_save_outcome_unknown"` instead of a 400. A key shorter than 8 characters now drops only a catalogue entry that equals it or holds it as a whole token, and a catalogue the filter empties answers `catalog-unavailable` with `modelListHidden` on `ConnectionPreSaveCheck`. A delete follows the same rule: a refusal before anything was removed carries `persisted: false`, an error after the delete began is a 500 with `code: "connection_delete_outcome_unknown"` instead of a 400, and a failed `useDeleteModelConnectionMutation` rejects with a `StationHttpError` that keeps both.
- e308051: A child transcript can be read the way a chat reads it. `ChildWorkTranscriptPage` now carries `offset` and `endOffset` (where a page's messages start and end; a read from past the end names the end), and `getChildWorkTranscript` accepts `tail: true` for the latest messages. The new `useChildWorkTranscriptTailQuery` opens on the latest messages, loads older ones through `fetchPreviousPage`, and while the child runs reads only the messages past its last `endOffset`, instead of re-reading every loaded page. Against a Station from before page ranges it pages forward by `nextOffset` (`hasLaterPage`) and re-reads its pages while the child runs.

  Approval copy is plainer. `toolPolicyDeliveryExplanation` now reads, for example, "Station's approval rules apply to every tool call." and "This engine handles its own approvals; Station's rules aren't used.", and the approval-mode setting's `never` option is labelled "Full access".
- a80f89f: Send staged images to a running child turn when its reported steer control advertises image input. The child steering API accepts image-only messages and messages with a caption. Existing text messages keep their original wire format.
- ec227ca: Derive a Task's board lane from live facts instead of its stored status. Contracts add `@kontourai/station-contracts/task-lane` (`deriveTaskLane`, `partitionTaskLanes`, and the Task pull request facts shapes) and optional `draft`, `reviewDecision` and `mergeReadiness` on `PullRequest`. The SDK adds `useTaskPullRequestFactsQuery` for `GET /api/tasks/pull-request-facts`.
- b7f8c61: Allow `resolveConversationOpen` to report an authorized empty-context
  reservation as `fresh-context-ready`. The earlier transcript remains readable,
  and the next successful continuation starts the reserved Session with fresh
  context. The result exposes reservation identities separately from execution.
- 3475cd8: Add `station acp setup` and the safe `ACPEngineSetupEntry` catalog contract for guided engine setup. Engine setup links lead to Station's existing connection and sign-in pane; installation and credential operations stay with the person. ACP command-catalog actions reject an engine id instead of implying they check that engine.

  The `@kontourai/station-sdk/engine-setup` entry provides scoped installer and Agent-tool hooks. The guided pane reviews and runs built-in installers in a visible terminal, verifies device-code sign-in, repairs launch arguments in place, and explicitly selects Station tools while preserving authored settings. Installer retries reconcile the saved attempt; Stop targets that exact attempt. The supervisor's protocol 1.4 negotiates a process-owned lifetime before starting a bounded command.
- 6e51382: `getConversationWorkState` now returns `hidden` (third-party Session thread id to when it was hidden) from a host that keeps hidden Sessions per person, typed as `ConversationWorkState`. The new `setConversationInboxHidden(apiBase, sessionId, hidden, opts)` hides or unhides a third-party Session in the caller's own inbox under the `conversation-resolution` Feature Preview.
- 610296d: Add the Claude Code and Codex installers to the engine pages, and graduate Guided engine setup from its Feature Preview. Only the Station operator can start, watch or stop an installer; anyone else is refused with the code `operator_only`, which the SDK reads as nothing to show. The installers run in a read-only terminal with a clean environment and one npm install at a time. `EngineInstallFailureKind` gains `script-blocked`, `EngineInstallTerminalSetup` gains `docsUrl` and `output` (`complete`, `truncated` or `unavailable`), and `useEngineInstallTerminal` and `useEngineStationTools` no longer return `offered` or wait on the preview. A failure kind a client does not know reads as the installer stopping. `Prerequisite` gains an optional `found`, set when a completed lookup found a command-line program whatever its health check said. The installer read accepts `failureKinds`, and the feature-preview list carries a `transitional` entry for Guided engine setup so clients released before it graduated keep their controls; the SDK drops entries marked `transitional`.
- 64522c2: A Station records a default for new chats. `AppConfig.newChatDefault` (`{ agent, reason }`) names the Agent new chats start with when nothing closer names one: `first-signed-in` when Station picked the first engine whose sign-in it has verified, in the fixed order Claude Code, Codex, other engines by id; `chosen` when a person picked it. `describeNewChatDefaultViolation` is the one rule: a `first-signed-in` record is written only while none exists. `ROUTE_WRITTEN_APP_CONFIG_KEYS` and `routeWrittenKeyRefusal` name the settings only their own routes write (`firstRun`, `newChatDefault`). `StationCapabilityFlags.newChatDefault` reports a host that serves `POST /config/new-chat-default`. The SDK adds `useNewChatDefaultCapability()` and `useRecordNewChatDefaultMutation()`; the mutation resolves `recorded: false` with the standing default when the host keeps one it already has. A sign-in the engine sign-in hooks see finish now re-reads engine readiness (Agents, picker catalog, connections).

  Behaviour change: on an upgraded Station with no remembered Agent, new chats move from Station's assistant to the first engine whose sign-in Station has verified.

  `station config set --offline` refuses `firstRun` and `newChatDefault`, naming the route that writes each.
- 7c54e90: Add the Project brief, Project memory and Project usage, behind the `project-coordination` Feature Preview. Contracts add `@kontourai/station-contracts/project-session-context` (the brief and memory note shapes, their limits and parsers, and `composeProjectSessionContext`, the one composer of what a new Session in a Project starts from), `ProjectConfig` `goal`, `instructions`, `coordinatorEffort`, `taskModel`, `taskProviderId` and `taskEffort`, the `PROJECT_SESSION_CONTEXT_METADATA_KEY` and `PROJECT_SESSION_CONTEXT_COMPOSED_METADATA_KEY` reserved metadata keys, `projectBrief` and `projectMemory` context-injection blocks, a `project` usage grouping with `projectSlug` attribution, `projectUsageTotals`, and the `PROJECT_MEMORY_FULL_CODE` (`project_memory_full`) refusal, mapped in `PROVIDER_FAILURE_KINDS` to the non-retryable `conflict` kind. Shared's turn provenance fold reads the Project context a turn carried on every engine. The SDK adds Project memory clients (`listProjectMemory`, `getProjectMemoryNote`, `createProjectMemoryNote`, `updateProjectMemoryNote`, `deleteProjectMemoryNote`) and a `projectSlug` usage rollup filter.
- 525ef09: Accept an optional `requestScope` when creating a Task, citing a turn in a Task, or updating a Project. Callers can bind each write to the Station and account selected when the person started the operation.
- 097e7e0: Add the Project Library. Contracts add `@kontourai/station-contracts/project-library` (`ProjectLibraryPage`, `ProjectLibraryItem`, `projectLibraryUploadPath`, `filterProjectLibraryItems`, `projectLibraryTasks`, `sortProjectLibraryItems`) and the optional `projectLibrary` capability flag. The SDK adds `@kontourai/station-sdk/project-library` (`useProjectLibraryQuery`, `useUploadProjectLibraryFileMutation`, `useDeleteProjectLibraryFileMutation`, `downloadProjectLibraryContent`, `readProjectLibraryCapability`) for `GET/PUT/DELETE /api/projects/:slug/library…`, available while the `project-library` Feature Preview is on.
- 890bb71: Add the coordinator in a Project Room's `#general`, behind the `project-room-coordinator` Feature Preview. Contracts add `@kontourai/station-contracts/project-room-coordinator` (the Project's coordinator limits and their parser and defaults, `askedForPullRequest`, `parseCoordinatorReply` for the reply's `station_routing` block, the row states, the suggested-Tasks card view and the status sweep result), `ProjectConfig.roomCoordinator` and the `projectRoomCoordinator` capability flag. The SDK adds `@kontourai/station-sdk/project-room-coordinator`: the card, Start, status sweep and settings clients and their React hooks.
- 6b381fa: Add a Commenter Project role for reading and discussing shared work. The Task room message client can bind a reply to the signed-in member and the selected Task publication.
- 0fa15f6: Add pull request agent feedback, behind the `pull-request-agent-feedback` Feature Preview. Contracts add `@kontourai/station-contracts/pull-request-feedback` (settings, status, delivery and observation shapes), an optional `getFeedbackObservation` on the pull request provider, and a `pullRequestFeedback` capability flag. The SDK adds a client for `/api/pull-request-feedback` to read a conversation's feedback state, turn its switches on or off, send a paused pull request's feedback again, and read whether the host serves it.
- d4233c3: Pull request agent feedback that needs a person shows in Needs you. Contracts add the `pull-request-feedback` attention item (`PullRequestFeedbackAttentionItem`), `cap` and `at` on a paused feedback status, and a `pull-request-feedback` client-origin sender so the delivered message is labelled as Station's. The SDK adds `turnOffPullRequestFeedback` and exports the new item type. Shared ranks the `pull-request-feedback` notification category as needing input.
- 4001c1b: Pull request agent feedback can be turned on once for a Project. Contracts add `ProjectPullRequestFeedbackDefaults`, `PullRequestByHead` and `PullRequestsByHeadResult`, and the optional `IPullRequestProvider.findOpenPullRequestsByHead`. The SDK adds `getProjectPullRequestFeedbackDefaults`, `writeProjectPullRequestFeedbackDefaults` and `removeDerivedPullRequest`.
- f93562f: Show pull request agent feedback wherever a pull request is looked at. Contracts add `PullRequestFeedbackByPullRequest`, an optional `headSha` on a current Task pull request fact, its optional `feedback` (`TaskPullRequestFeedbackFact`), and `TaskLaneDerivation.feedbackNote`, which never changes a lane. `PullRequestFeedbackOwner.conversationId` is now optional: it is absent for a chat the reader may not read. The SDK adds `getPullRequestFeedbackByPullRequest`, and `pullRequestFeedbackOwnerOf` answers `{}` for such a chat instead of `undefined`.
- 7e3fdf4: Review each new pull request head. Contracts add `pullRequestFeedbackActive(settings, headReview)` (a sending switch, or `reviewEachHead` while review of each head is offered), `PULL_REQUEST_HEAD_REVIEW_PREVIEW_ID`, `PullRequestHeadReview` (with `current`), `PullRequestHeadReviewFinding` and `PullRequestHeadReviewWaiting`, and optional `headReview` and `headReviewWaiting` on `PullRequestFeedbackByPullRequest` and `PullRequestFeedbackView`. The SDK adds `reviewPullRequestHeadAgain`, `sendPullRequestHeadReviewFindings` and `pullRequestHeadReviewRefusal`, and `writePullRequestFeedback` accepts an optional `reviewEachHead`; leaving it out keeps the chat's stored value.
- f0bd55a: `readConversation` accepts `from: 'end'` to read the newest page of a conversation first, and `station sessions transcript --from=end` does the same, so a caller can see where a conversation stands without paging from its first message. `prevCursor` walks older. `from: 'end'` beside `cursor` or `aroundMessageId` is refused.
- b5d5625: Read sessions that live on a connected SSH environment's Station. `fetchRemoteSessionHistory(environmentId, threadId, { cursor?, turnLimit? }, { apiBase?, requestScope?, signal? })` reads one read-only, bounded history page relayed by the named Station and rejects with `StationHttpError` carrying the route's `code`, and `readRemoteSessionHistoryCapability(apiBase)` reports the new `remoteSessionHistory` handshake flag (`StationCapabilityFlags.remoteSessionHistory`), which hosted Stations withdraw. `listOrchestrationSessions` takes an optional `{ limit }` asking for only the newest sessions. A response past `maxResponseBytes` now rejects with `StationResponseTooLargeError`, and the orchestration and conversation-search readers keep it as the `cause` of their unreadable-body error. `getOrchestrationSessionDetailWindow` rejects with `SessionDetailWindowUnsupportedError` (also exported from the agent entry) when a host answers without a `window-v1` page.
- 5aaabc0: Remove `streaming` and `ui.quickPrompts` from the Agent authoring type and schema. Remove those keys from new definitions. Existing files still open with their bytes intact, and the next save writes the current shape. Agent guidance import and export omit both fields. Layouts can continue passing `AgentQuickPrompt` to `onLaunchPrompt`.
- 47a181c: Add optional week and display-zone arguments to the scheduled jobs read. Jobs can include a bounded weekly forecast. Built-in scheduler status can include operator-only diagnostics for damaged job rows. Existing calls and healthy job actions keep their existing response shapes.
- ea9ce36: Let a Task watch the pull requests it keeps until they land, behind the `pull-request-agent-feedback` Feature Preview. Contracts add `@kontourai/station-contracts/pull-request-watch` (the Project setting, a Task's choice, the ready test, refused-action kinds and the Task's watch view), optional `ProjectConfig.pullRequestWatch`, `TaskRecord.pullRequestWatch` and `TaskRecord.pullRequestWatchHold`, the `fix-budget` pause reason and the `fixAttemptsUsed` Task lane rung. Station builds that predate them refuse a Task store carrying either Task field. The SDK adds `@kontourai/station-sdk/pull-request-watch` to read a Task's watch and set a Task's or Project's choice.
- a67e849: Add the third-party history preview contracts and authority-scoped queries for browsing provider transcripts and explicitly importing a conversation.
- b9cc026: Read a paired browser's current Web Push registration with
  `fetchWebPushRegistration`. The VAPID read preserves HTTP refusals, and
  registration requests accept a captured Station request scope.

### Patch Changes

- c4272d5: `useKnowledgeScanMutation` now also refreshes the project's knowledge namespaces after a scan, because a first directory scan registers the project's `code` namespace.
- 2d61598: A plugin install, update or removal that Station saved but did not finish applying is no longer reported as a failure. When the runtime pass does not complete, these routes answer `202` with `success: false` and `configurationActivation.status: 'pending'`. `usePluginInstallMutation`, `usePluginUpdateMutation`, `usePluginRemoveMutation`, `requestPluginRegistryInstallAction` (install and uninstall) and `requestRegistryCatalogAction('plugins', …)` used to throw "Install failed", "Update failed" or "Remove failed" for that response. They now resolve with the result. For an install or update the plugin is then not active, and Station does not retry its activation: it stays in Needs recovery until a person recovers it. A removal finishes unloading on Station's next reconciliation. A plugin list read made while the install request is still open reads `installationReadiness` as `pending` and also carries `activationInFlight: true`: clients offer no recovery for that row until the flag is gone. A client that predates the flag reads the row as `pending`, as before. `station plugin install`, `station plugin update`, `station plugin remove` and `station registry install` print the same outcomes.

  `@kontourai/station-contracts/plugin` adds `readPluginLifecycleResponse(status, body)` (`applied`, `saved` or `refused`) and `pluginLifecycleUnapplied(body)` (`activation` or `projection`), so every caller reads the response the same way, and `describeActivationDeadline(ms)` for saying the deadline in whole seconds. `PluginInstallResult` gains an optional `configurationActivation` field whose `recovery` (`required` or `none`) and `deadlineMs` say whether the plugin needs recovery and why; readers branch on `recovery` and treat its absence (an older server) as unknown, and `recoverPlugin` reads its response through the same function. A `202` without that marker is still a refusal.
- f3ff956: Require a direct Station-marked JSON success before reporting credential recovery. Keep successful fallback and redirect responses available to the requesting caller.
- 552acf1: Release browser event listeners from the targets where the SDK registered them when an SSE connection ends. Ordinary page exits still abort the stream, and back-forward cache navigation keeps it available.
- 8338ed4: Keep the HTTP status, refusal code, and structured package details when uninstalling a Skill through the registry client.
- Updated dependencies [d8def70]
- Updated dependencies [c4272d5]
- Updated dependencies [9b2ecff]
- Updated dependencies [c4272d5]
- Updated dependencies [de1aed1]
- Updated dependencies [6b587ac]
- Updated dependencies [6b587ac]
- Updated dependencies [e3340d8]
- Updated dependencies [302129e]
- Updated dependencies [2ad52ad]
- Updated dependencies [c4272d5]
- Updated dependencies [c14fef4]
- Updated dependencies [e308051]
- Updated dependencies [a80f89f]
- Updated dependencies [64522c2]
- Updated dependencies [64522c2]
- Updated dependencies [48f7b36]
- Updated dependencies [ec227ca]
- Updated dependencies [9b2ecff]
- Updated dependencies [9294965]
- Updated dependencies [b7f8c61]
- Updated dependencies [3475cd8]
- Updated dependencies [91be223]
- Updated dependencies [610296d]
- Updated dependencies [64522c2]
- Updated dependencies [c4272d5]
- Updated dependencies [613b900]
- Updated dependencies [2d61598]
- Updated dependencies [7c54e90]
- Updated dependencies [097e7e0]
- Updated dependencies [890bb71]
- Updated dependencies [6b381fa]
- Updated dependencies [0fa15f6]
- Updated dependencies [d4233c3]
- Updated dependencies [4001c1b]
- Updated dependencies [f93562f]
- Updated dependencies [7e3fdf4]
- Updated dependencies [64522c2]
- Updated dependencies [b5d5625]
- Updated dependencies [781a688]
- Updated dependencies [ee46eed]
- Updated dependencies [5aaabc0]
- Updated dependencies [47a181c]
- Updated dependencies [f8791cd]
- Updated dependencies [9b2ecff]
- Updated dependencies [1d0dbf5]
- Updated dependencies [64522c2]
- Updated dependencies [610296d]
- Updated dependencies [ea9ce36]
- Updated dependencies [a67e849]
- Updated dependencies [9b2ecff]
- Updated dependencies [b3f8383]
- Updated dependencies [3ae3285]
- Updated dependencies [1b5f643]
- Updated dependencies [c4272d5]
- Updated dependencies [3ae3285]
- Updated dependencies [b9cc026]
- Updated dependencies [d70bfec]
  - @kontourai/station-contracts@0.15.0
  - @kontourai/station-shared@0.15.0

## 0.14.0

### Minor Changes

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
- d2e89a1: Expose Chat inventory directly and allow selected rows to render authorized input and tool-result details. Add a scoped exact-input reader without widening inventory descriptors.
- b2b838b: Add `listWorkClaims` to the SDK client, the person's read of the work claims of the Sessions they may read. The CLI gains `station claims list`, `station delegate list` (the `list_delegated_tasks` inventory) and `station conversation fork <agent> <conversation-id>` (the web app's fork, with `--target-agent`, `--project`, `--turn` and `--idempotency-key`). Without `--agent` or `--session`, `list` is now a `station delegate` sub-verb (`station delegate list` was a usage error before); a `--session` follow-up that starts with "list" is still sent as a message.
- 2a6fd2d: Share action-control chrome between Station and the SDK through a focused export. SDK Button retains its props and defaults while loading keeps the action label visible with the shared busy affordance. Controls now use shared token-based CSS rather than duplicated inline styles.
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
- 450bcf4: Remote MCP integrations can use an OAuth client the operator registered: `ToolDef.oauthClient` adds a pre-registered `clientId` with its declared authorization server `issuer` (required with any client ID, and optional otherwise to pin registration), a Client ID Metadata Document `clientMetadataUrl`, default `scopes`, and `clientSecretRef`, a secret binding id written only by the secret-binding routes. A new `mcp-integration-oauth-client` grant (`SecretBinding.oauthClientGrants`) authorizes a binding as one integration's client secret at the `issuer`, `resource` and integration `instanceId` it was bound for, and a server with no client registration reports the `client-id-required` authorization state. The SDK adds `bindOAuthClientSecret`/`unbindOAuthClientSecret`, their query hooks, and an optional per-sign-in `scopes` choice on `useStartIntegrationOAuthMutation` (an empty list requests the server's advertised scopes). The tool contract adds `toolServerOAuthResourceIdentity`, `assertToolOAuthClientWritable` and `withoutToolBindingReferences`; the shared credential store adds `compareAndUpsertMany`; the CLI import refuses, and export strips, OAuth client-secret references. `ToolAccountStatus.rememberedScopes` returns the caller's scope choice from their last completed sign-in. The tool contract adds `isToolClientMetadataDocumentUrl`, and `STATION_OAUTH_CLIENT_METADATA_URL` sets an optional deployment-wide metadata-document client ID. The shared MCP module adds an optional `authorizationFetch` transport option and exports `REQUIRES_AUTHORIZATION_FETCH`: a provider carrying that symbol is refused by `createMCPTransport` without `authorizationFetch`.
- d069a51: Review, recall and brief private memory. Adds the `knowledge-memory` wire shapes, the `privateMemoryReview` capability flag, a `memoryBrief` block in the context-injection receipt, and `createPrivateMemoryClient` with `privateMemoryHostSupport`.
- 8ba48bf: Projects can choose how a new chat starts: on the project's set model and approval mode, or on what your last chat in that project started with. `@kontourai/station-contracts/project-chat-defaults` adds the selection, posture and `GET /api/projects/:slug/chat-defaults` view shapes and their one resolver; `ProjectConfig` gains `defaultModelSelection`, `defaultApprovalMode` and `defaultApprovalModeSelection`. The SDK adds `getProjectChatDefaults` and `useProjectChatDefaultsQuery`.
- 2a1af2e: Operators can turn on Project sharing with built-in local accounts from Settings → System. `@kontourai/station-contracts/local-accounts` adds the `AccountSharingSettingView` and `AccountSharingChoice` shapes, and `@kontourai/station-sdk/local-accounts` adds `getAccountSharingSetting` and `applyAccountSharingSetting`. Deployment environment variables still take precedence over the setting.
- b207cfe: Plugin preview and `listPlugins` rows carry the host-persisted registry receipt as `registryTrust` (verified receipt and pin, `none`, or `unavailable`). `RegistryAcquisitionReceipt`, `PluginRegistryTrust` and their exact-shape checks are exported from `@kontourai/station-contracts/registry-trust`.
- 2a7b8d8: Station now opens the closed built-in terminal target. A plugin calls `useRelatedPanes().open({ kind: 'terminal', binding, terminalId?, new? })` and Station shows that session as its own `terminal-pane:` dock pane, with the Tools by default.

  The rules for an open:

  - The binding (`project`, or `thread:<id>`), and any named session, must fall inside the caller's captured Project; otherwise the answer is `context-mismatch`.
  - The viewer's own grant decides the rest: a new shell needs `terminal:operate`, and an existing session needs `terminal:observe`. Without `terminal:operate` the pane is read-only.
  - `new` takes the `shell` profile only, which the server resolves. Any other profile is `unsupported`.

  `@kontourai/station-contracts/workspace-terminal-pane` adds the pane's descriptor (`pane:builtin:workspace-terminal`) and occurrence helpers. The SDK root and `workspace-pane` entries re-export `RelatedPaneOpenTarget` and `RelatedTerminalOpenRequest`.
- 2d13ace: The legacy terminal listener on the server port + 1 is gone (#3994). The SDK
  no longer exports `fetchTerminalPort`, and `GET /api/system/terminal-port` is
  no longer served; terminals use `TerminalSessionStore` over the same-origin
  `/api/terminal/socket`. The CLI no longer reserves or waits on the server
  port + 1 when it starts an instance.
- 0b06c72: Project Sources links repository identities and puts checkout paths and Station access in details. `IntegrationConnectionStatus` optionally carries bounded GitHub CLI authentication observations. `fetchIntegrationStatus` and `useIntegrationStatusQuery` can opt into that metadata; default responses retain the earlier closed shape. The operator-only Repository sign-in details Feature Preview is off by default, and its observations grant no repository permissions.
- f669917: Give direct chat streams a default turn key, preserve that key on results and through the sentTurnKey error accessor, and use it for stable message IDs. Treat response parse errors as uncertain delivery rather than proof that a request was never sent.

  To rely on retained claims after an invoked attempt fails, is cancelled or loses its client, use a Station server build containing [#4191](https://github.com/kontourai/station/commit/82b0727539d0b585cfd4f986073649b495501e00); retaining the SDK key alone does not establish that server protection.

  Supplied keys must be nonblank strings of at most 200 characters; invalid values now fail locally with TypeError. Text-only requests now use the message-array form with a key-derived ID, and successful or actively aborted results require clientTurnId. sentTurnKey returns undefined for primitive throws or an error object shared by different turn keys. isProvablyNotSent no longer treats any SyntaxError as proof that a request was never sent, including errors whose message contains a connection-refusal word.

  Any error object recorded by a keyed direct-chat call is conservatively classified as uncertain, including read-only refusals before network dispatch and abort reasons later reused by another SDK call. Callers retain their original key when deciding what to inspect or retry.

  Fetch-time SyntaxErrors in launchScheduledCheckStarter now produce ScheduledCheckStarterResponseError with the original operationId and cause. In adoptOrchestrationSession they produce AdoptSessionError with failureClass uncertain-no-response rather than certain-not-sent. New integrations should use the orchestration sendExecutionMessage API; the legacy streamConversationTurn export still targets Station's private compatibility route.
- bd693ad: Choose and preserve a turn key for foreground sends, continuations and the orchestration query wrapper. Successful calls return a `KeyedForegroundMessageReceipt` with the chosen `clientTurnId`; supplied keys are validated before any request. The SDK does not retry automatically.

  `sentTurnKey(error)` now covers these calls, preserving the original thrown object and the shared ambiguity rule. Their recorded failures, including read-only and visual-skill preflight refusals, are conservatively excluded from `isProvablyNotSent`. Server digest enforcement and retention remain separate from SDK key custody.

  For new-conversation retry, retain a caller-selected `conversationId` too. Current servers allocate a fresh conversation per attempt when it is omitted, so turn-key custody alone does not make that start retry-safe.
- 8bd27bb: Keep unread state on the server (#3075). The new `@kontourai/station-contracts/read-markers` module defines one read marker per person and conversation (agent conversations, Project rooms and Task rooms): monotonic, owned by the request's person, and never ahead of the conversation's current version. Conversation inventory items carry the derived `readState` (`version`, `seenVersion`, `unread`), or `{ version, unavailable: true }` when it cannot be read, and the `readMarkers` capability flag announces the new routes. The SDK adds `markRead`, `fetchReadMarkerSummary`, `useMarkReadMutation`, `useReadMarkerSummaryQuery` and `readMarkerQueries`; `useAcknowledgeConversationMutation` now updates the cached row's `readState` at once and restores it if the server refuses.
- d2ec5ee: Add Session reads a person can make from the CLI (#3427). `station sessions wait|digest|transcript|search` and `station activity` read your own Sessions with your saved credential, never as an agent. `sessions wait` reports a turn that a Station restart interrupted as `restart-interrupted` (exit 3), never as settled. The SDK adds `waitForSession`, `getSessionDigest` and `listSessionActivity`, gated on the new `sessionPersonReads` capability flag. They throw `SessionReadsUnsupportedError` on a Station that predates them. The wait, digest and activity reads are behind the `session-cli-reads` Feature Preview.
- 6b4917e: Add provider-neutral Session Goal contracts and authenticated SDK controls behind a default-off preview. The initial Codex implementation supports inspection, paused-objective saves, pause and clear; automatic activation remains unavailable.
- 7c2bfae: Add the `project-checkout-freshness` contract subpath: how far a Project's checkout is behind its upstream branch, read from local git refs, with the thresholds that make it stale and the update command. It also adds the `checkoutStaleAfterCommits` and `checkoutStaleAfterDays` Station settings. The SDK adds `getProjectCheckoutFreshness` and `useProjectCheckoutFreshnessQuery`, which answer `null` when the host does not offer the read.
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
- 2a7b8d8: Add `@kontourai/station-sdk/terminal-view`: `TerminalView`, Station's terminal surface over Ghostty's libghostty-vt (v1.4.0) compiled to WebAssembly, with a WebGL2 renderer, canvas 2D fallback, IME and touch input, find, links, a context menu and a screen-reader text mirror. It renders any `TerminalViewSession`.

  The pane host contract adds the closed built-in terminal target, `RelatedTerminalOpenRequest` (`{ kind: 'terminal'; binding; terminalId?; new?: { profile? } }`), and its bounded decoder; `terminal-transport` re-exports it as `TerminalPaneTarget`. `PaneRelatedPanesHost.open` accepts either target.
- 3826fd7: `TerminalView` resets its emulator to a fresh terminal before a newly handed session replays, so a reattached terminal's history draws once instead of twice; a session `reset` does the same. A focused view now leaves Command chords (Mac) and Ctrl+Shift letter chords (elsewhere) it does not handle to the page, so host shortcuts work from it, and `terminalViewShortcuts()` lists the keys the view keeps as `TerminalViewShortcut` records.

  Device settings add `terminalScreenReader`, a preference that is off by default.

  `TerminalView` shows copy and paste outcomes on screen, keeps its context menu inside the viewport, defaults to 12px glyphs (14px on a phone), names its arrow keys as arrows, and no longer re-themes on geometry-only style writes to `<html>`; `rootThemeSignature` and `ROOT_THEME_ATTRIBUTES` are exported for hosts that watch the same inputs.

  Settings labels the terminal history limits "Maximum history per terminal" and "Maximum total history".
- e057f3b: Add `WorkspaceVisualFileRefusal`, `WORKSPACE_VISUAL_FILE_REFUSAL_STATUS` and `workspaceVisualFileUnavailableReason` to the `workspace-file-preview` contract subpath. `readProjectWorkspaceVisualFile` now throws `WorkspaceVisualFileError` with `status` and `reason` (the server's refusal, `unauthorized`, `server-error` or `unavailable`) instead of one message for every failure.

### Patch Changes

- e66dc90: Keep independent-review polling alive until it settles and release its abort listener after each poll. Operating-state, task-graph, attention, work-item and task-memory requests now reject with `StationHttpError` (status and code) instead of a parse error when a reply is refused or is not JSON. `useNotifications().dismiss` rejects when the server refuses, `AutoSelectModal` resets its selection when the query changes, and the terminal view ends a scrollbar drag on cancel and no longer re-renders for unchanged frames. Station Shared adds a `base64url` encoder that the SDK and Connect now share.
- ccbab90: Recover live event streams when connection headers stall, settle cancellation even when a transport ignores abort, and restart the active reader while preserving its accepted replay cursor. The opening deadline ends at headers and does not limit a healthy stream's lifetime.
- 68e6f96: Share session-list reads across authority-bound shell and Board consumers, use stream invalidation with a 60-second safety poll even with a healthy stream, and share public capability discovery between session history and stream resume.

  Notify connected session lists after committed Draft and alias deletion without retaining private thread identity, and refuse ambient host authority when a Board has no request scope.
- bb3c7f5: Expose the next armed conversation check-back and read the bounded turn directory independently of the CLI digest preview.
- a5752ec: Route session links to Chat and retire Activity renderers. Allow visible child transcript queries to refresh while running.
- 8296f77: Keep HTML fallback responses from falsely recovering rejected Station credentials and repeatedly restarting native startup.
- f7d1c24: The retry button in `KnowledgeRecall` reads "Retry" instead of "Try again", matching the rest of Station.
- 68e6f96: Add getOrchestrationSessionDetailWindow for the opt-in bounded session detail view. It preserves the existing newest-turn cursor and event-window response contract; older servers require the existing event-window reader.
- a4b0d97: Add `@kontourai/station-shared/visual-viewport`, one visual viewport subscription per window that reads the geometry once per frame for every subscriber. The SDK's `AutoSelectModal` and Connect's connection manager modal now read it too, so inside the Android shell they size to the visible height above the keyboard like the app's own dialogs.

  Add `@kontourai/station-shared/strict-indexeddb`, the strict-durability single-store IndexedDB transaction that Connect's broker routing grant storage and the app's relay credential custody now share instead of each carrying a copy.
- 74dc7e0: Add Project-authorized local HTML and raster previews for inline conversation visuals.
- 14beef9: Partition tool-library query results by both Station request authority and the pinned person. Changing accounts with the same Station connection no longer exposes the previous account's cached catalog while the new read is pending or lets a late old response populate the current reader.
- 850cb7f: Add public GitHub release-note queries and a device preference for post-update changelogs. Show versioned release notes and history in Updates, open the installed app's changelog once after an upgrade, and display sidebar download progress.
- cd8273b: Update unavailable-host guidance for Project working configuration, which no
  longer requires a Feature Preview on current personal Stations.
- Updated dependencies [a12f054]
- Updated dependencies [e66dc90]
- Updated dependencies [4350458]
- Updated dependencies [e59354d]
- Updated dependencies [5490494]
- Updated dependencies [f623932]
- Updated dependencies [3096837]
- Updated dependencies [812a228]
- Updated dependencies [68e6f96]
- Updated dependencies [56b934a]
- Updated dependencies [027f81a]
- Updated dependencies [8643534]
- Updated dependencies [e057f3b]
- Updated dependencies [e057f3b]
- Updated dependencies [59d043f]
- Updated dependencies [fa98d8a]
- Updated dependencies [c3d34d4]
- Updated dependencies [a4b0d97]
- Updated dependencies [bb3c7f5]
- Updated dependencies [c4108a6]
- Updated dependencies [a5752ec]
- Updated dependencies [c493a11]
- Updated dependencies [cd46072]
- Updated dependencies [450bcf4]
- Updated dependencies [3d83c62]
- Updated dependencies [804bf4e]
- Updated dependencies [06d2a34]
- Updated dependencies [17b366c]
- Updated dependencies [5f88fb5]
- Updated dependencies [d069a51]
- Updated dependencies [5f88fb5]
- Updated dependencies [8ba48bf]
- Updated dependencies [2a1af2e]
- Updated dependencies [a5752ec]
- Updated dependencies [2930dfa]
- Updated dependencies [b207cfe]
- Updated dependencies [2a7b8d8]
- Updated dependencies [0b06c72]
- Updated dependencies [c102e03]
- Updated dependencies [8bd27bb]
- Updated dependencies [d2ec5ee]
- Updated dependencies [6b4917e]
- Updated dependencies [a4b0d97]
- Updated dependencies [7c2bfae]
- Updated dependencies [a729cf4]
- Updated dependencies [2930dfa]
- Updated dependencies [b0fe18d]
- Updated dependencies [1f9c869]
- Updated dependencies [2a7b8d8]
- Updated dependencies [975abe2]
- Updated dependencies [de27744]
- Updated dependencies [2a7b8d8]
- Updated dependencies [853bd6e]
- Updated dependencies [3d41457]
- Updated dependencies [2a7b8d8]
- Updated dependencies [3826fd7]
- Updated dependencies [74dc7e0]
- Updated dependencies [a4b0d97]
- Updated dependencies [850cb7f]
- Updated dependencies [c01c023]
- Updated dependencies [e057f3b]
  - @kontourai/station-contracts@0.14.0
  - @kontourai/station-shared@0.14.0

## 0.13.0

### Minor Changes

- 7a06761: Add authority-scoped exact-answer Keep actions and protocol 3 Session inventory
  lineage. Older clients retain contribution-only inventory and explicit owner
  gaps. Exact-turn Output cursors reject reuse for another turn or Whole Session.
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

### Patch Changes

- Updated dependencies [7a06761]
- Updated dependencies [69ada7f]
- Updated dependencies [69f1aea]
- Updated dependencies [69ada7f]
- Updated dependencies [28a4592]
- Updated dependencies [cdf8b56]
- Updated dependencies [cdf8b56]
  - @kontourai/station-contracts@0.13.0
  - @kontourai/station-shared@0.13.0

## 0.12.1

### Patch Changes

- c871100: Type the configuration, model and tool-approval host contracts. Station's
  in-process plugin adapter now binds core configuration, model catalog,
  Dock-entry state, command dispatch and approvals, and forwards conversation
  list Agent selection. Host support depends on the Station application version.
- @kontourai/station-contracts@0.12.1
  - @kontourai/station-shared@0.12.1

## 0.12.0

### Minor Changes

- Add an explicit Station browser server scope to session approval responses and typed decision options. Keep per-tool trust separate and recheck browser authenticity on later server-granted calls.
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
- db17288: Publish the git and repository domain for plug-ins: `useReposQuery`, `useGitBranchesQuery`, `useGitCheckoutMutation`, `useGitCommitMutation` and `useGitPushMutation`, with the `DiscoveredRepo`, `ReposLocation`, `ReposResult`, `GitBranch`, `GitCheckoutResult`, `GitCommitResult` and `GitPushResult` types. Every hook takes a location object, `{ projectSlug, workingDir }`, like `useGitStatusQuery`; repository discovery's `projectSlug` is optional. Station's Coding toolbar and New Project form now use them. Commit and push stay operator-only on the server, and a refused write rejects with the server's own message.
- 5abbeaa: Add public host services for in-process plugins. `useShortcut` registers a shortcut in Station's shortcut registry, where it is listed in the shortcut list and Settings and suppressed under modals. `useShortcutScope` turns on a plugin-owned scope for `when`. `useHost()` provides `clipboard.writeText`, `openExternal` (http and https only), and Station's `prompt` and `confirm` dialogs. `useHostFacts()` returns the pane host's device facts.

  Station refuses plugin shortcuts on the reserved command palette, Settings and shortcut-list chords and on the text-editing chords, registers them only for a verified installed plugin, ranks them below Station's own shortcuts, and namespaces their ids so they cannot replace Station's. Prompt and confirm dialogs name the requesting plugin; `openExternal` refuses URLs with credentials and opens the normalised URL. `useKeyboardShortcut` and `useKeyboardShortcuts` are deprecated in favour of `useShortcut`. `station dev` supplies all four new hooks with the same refusals.
- 463e2e1: Add telemetry producer tokens for external monitoring producers. The CLI gains `station telemetry producers create|list|revoke` and a `--producer=<name>` filter on `station insights get` and `station insights events`. The SDK's `InsightsFilters` and `MonitoringEventFilters` take `producer`, and its Insights response carries `producerActivity` and `applied.producer`, which the `UsageInsights` contract now declares.

### Patch Changes

- Updated dependencies [d6f77de]
- Updated dependencies
- Updated dependencies [32f4bb5]
- Updated dependencies [90be0c7]
- Updated dependencies [7ed702d]
- Updated dependencies [3262dd0]
- Updated dependencies [3262dd0]
- Updated dependencies [0742389]
- Updated dependencies [9088572]
- Updated dependencies [b7d8c21]
- Updated dependencies [9285574]
- Updated dependencies [463e2e1]
- Updated dependencies [1b2d885]
  - @kontourai/station-contracts@0.12.0
  - @kontourai/station-shared@0.12.0

## 0.11.0

### Minor Changes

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

### Patch Changes

- e880e9c: Stop `useSessionInventoryQuery` and `useSessionInventoryGroupPage` from refetching forever after a failed read. Only lost authority (401, 403, or the route's non-disclosing 404) revokes cached inventory. A 503, a network failure (status 0) or a projection the contract refuses (reported with the response's own status, usually 200) is now an ordinary query error. Once a read made during the current mount has succeeded, a background refetch keeps the loaded projection in `data` instead of reporting it as loading; a mount whose own read failed still shows nothing cached before it. Every mount, and every key a mounted hook switches to, now makes its own read: `refetchOnMount` is forced to `'always'` for these hooks, overriding a caller's `false`.

  `clearSessionInventoryCache` now tombstones matching projection and page entries: it leaves `null` in the cache instead of removing them, so a mounted observer no longer re-creates and refetches a revoked query. Callers that tested for `undefined` after clearing should test for `null`.
- Updated dependencies [9b1c96b]
- Updated dependencies [9e9d0ff]
- Updated dependencies [b97b819]
- Updated dependencies [2bd9640]
- Updated dependencies [822331d]
- Updated dependencies [8d1d328]
- Updated dependencies [99c843d]
- Updated dependencies [f94583e]
- Updated dependencies [2bd9640]
  - @kontourai/station-contracts@0.11.0
  - @kontourai/station-shared@0.11.0

## 0.10.0

### Minor Changes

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
- 9f4aab6: Add current-process product and OTel delivery status contracts, validated SDK queries and content-free connection checks. Queries and mutations retain the selected Station's request authority. Product acknowledgements require matching commit receipts; OTel callback and probe acceptance do not establish downstream storage or canonical personal usage.

  Add revision-bound SDK management of explicit instance SecretBinding grants for one product or OTel destination. These grants confer no MCP, ACP, person, Project or execution authority. Older strict binding readers reject the new stored grant property; rollback requires a compatible backup and must not delete grants to make old code accept the document.

  Saved product changes fence queued observations and attempts immediately after persistence, independently of Agent activation. Late startup uses a validated current configuration snapshot before restoring disclosure. Saved collector changes fence the old exporter and require a Station restart to activate the replacement.

  Add the canonical usage-export request/page contract and request-authorized committed-order source reader. Pages retain token/provider-cost receipts and source coverage uncertainty; they do not issue companion grants, create durable indexes or establish deletion/restore/clone acceptance.

### Patch Changes

- 64d458b: Update the published dependency contracts together. Preserve Surface's reviewed-source `not-chosen` state and gap in Session inventory without inferring answer support, and use the MCP Apps 2 protocol packages in bundled consumers.

  Also update dependency consumers in the private `@kontourai/station-basis-pane` and `@kontourai/station-board-pane` packages. These changes do not request private-package version bumps or tags.
- c5a8aa3: Expose typed input-conflict and unsupported-input refusals for existing keyed orchestration sends. The server compares versioned submission digests before replay or reclaim; legacy records without original proof remain unknown. This bounded slice does not require keys on every route or record durable turn intent.

  Preserve the existing queue receipt in a typed ForegroundMessageQueuedError when ordinary execution callers retry an already queued message.
- Updated dependencies [64d458b]
- Updated dependencies [7fda30b]
- Updated dependencies [e1c6c47]
- Updated dependencies [c5a8aa3]
- Updated dependencies [9f4aab6]
- Updated dependencies [b7d8c21]
- Updated dependencies [5c42047]
  - @kontourai/station-contracts@0.10.0
  - @kontourai/station-shared@0.10.0

## 0.9.0

### Minor Changes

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
- b586e3c: Add exact native resume and same-binding return capabilities, conversation history
  attribution and continuity provenance, and the SDK readConversation client.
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
- 05ac05a: `interruptDelegatedTask` results carry an optional `interruptOutcome`, the
  outcome the Station that ran the stop derived (`InterruptTurnResult['outcome']`).
  `no-active-turn` means nothing was interrupted, for example because the
  requested `turnId` was not the running turn.
- 971eba6: `DelegatedTaskEvent` usage entries now carry the remaining canonical
  `token-usage.updated` fields (#225): `cacheWriteTokens5m`,
  `cacheWriteTokens1h`, `serviceTier` (opaque provider text, at most 64
  characters), `contextTokens` and `contextWindowTokens`. Each is present only
  when the engine reported it.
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
- 9def13d: Add immutable-version human output reviews to ordered Task room history, with current-authority duplicate receipts and connection-bound SDK hooks. Room readers accept v2 and v3 records; the first review adopts v3 for that room and persistently fences older writers. Reviewer acceptance does not change Task or workflow status.
- 971eba6: Monitoring and Insights no longer report figures nothing measured (#463).
  `UsageInsights.agentUsage` entries carry only `chats`: the per-agent `tokens`
  field was always an unmeasured `0`. The SDK still accepts the legacy field from
  older Stations and ignores it. `MonitoringAgentStat.cost` and
  `MonitoringStatsData.summary.totalCost` are removed for the same reason.
  `MonitoringMetric.totalCost` is now optional and absent when no completion was
  priced, and the new optional `MonitoringMetric.unpricedCount` counts the
  completions it leaves out.
- eee7f74: Expose source-qualified marketplace selections, persisted source management, provider catalog boundaries and SDK query/mutation hooks. Installed skills retain source and package digest provenance.
- 8b5b785: A send's delivery can be looked up by its idempotency key. Contracts add
  `TurnDeliveryInspection` (`not-received`, `received`, `started`,
  `indeterminate`, `expired`, `unknown`), an optional client key on send-turn
  input and an optional `clientTurnId` on `turn.started`. The SDK adds
  `getTurnDelivery(apiBase, conversationId, clientTurnId, { projectSlug? })`, a
  read-only lookup; a Station without it answers `404`, surfaced as a refusal.
- 91ec8af: Validate plugin command declarations in both manifest formats and publish them in the installed-plugin inventory. A ready installation's record now carries `commands` and an opaque `installationGeneration` that a command request echoes back; install previews list each command as a `command` component. Declarations that fail validation are dropped and reported as `commandsRejected`; the plugin still loads.
- d3e3396: Expose optional pull-request context `pushTargetOwner` and branch mergeability `sourceOwner` so conflict indicators can distinguish forks with the same branch name.
- 3accc1b: Support explicit receiver-owned engine overrides while preserving the authored Agent profile. Retain execution binding and definition expectations in handoff and reopen projections, expose bounded capability compatibility, and include engine/model/options intent in durable task-room request identity.
- 301fc96: Add explicitly granted remote-access management, typed relay invitation controls, and bounded native account proof support for IAM-authorized access changes.

  Publish the native relay link codec through Shared, preserving the Connect compatibility export.
- 4bbc4ce: The remaining `@kontourai/station-sdk/client` fetchers throw typed refusals
  (#2708). The account, application-session, authority-observation,
  checkpoint-restore, conversation pull-request link, fleet-routing receipt,
  learning-source, personal Board and Project layout delete, pull-request
  review, quote-source, runs and setup-import fetchers throw a
  `StationHttpError` with the observed `status`, `code`, `details` and
  `retryAfterMs`; several threw a plain `Error` before. `BoardResponseError`,
  `DelegationApiError`, `AnswerSupportRequestError`,
  `ActionOperationProtocolError`, `LiveActivityProtocolError`,
  `AnswerBasisRequestError`, `AnswerNarrativeBindingRequestError` and
  `FlowGateEvaluationRequestError` keep their constructors and gain those
  fields. A validation refusal's message now names each field
  (`Validation failed: name Required`); read `details` for the bare reasons. A
  refusal whose body is not JSON keeps its status instead of surfacing a parse
  error.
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
- fac321f: Add validated visual skill inventory/session clients and React Query hooks, plus source-bound foreground start preflight and shared inert input parsers. Validate with the canonical wire reader only after a successful feature response. `sendExecutionMessageWithInventory` runs the start preflight with a caller-supplied inventory reader. Provide the opt-in workspace-pane producer for host-bound reads, canonical question answers and unsent stage preparation with pinned invocation preconditions.

### Patch Changes

- 2451a89: Preserve HTTP status on orchestration command failures, including responses without a machine code, and accept a per-request approval deadline.
- dd6c0df: `streamConversationTurn` reports a direct `/chat` turn that may already have
  reached the agent (#3581). When Station refuses a retried `clientTurnId`
  because an earlier attempt passed its invocation point before Station
  stopped, or because its result is no longer kept, the rejected `ChatHttpError`
  carries `code: 'foreground_message_indeterminate'` and
  `outcome: 'indeterminate'`. Do not resend such a turn automatically. Other
  refusals leave `outcome` unset.
- ca905de: `KnowledgeRecordDetail` offers line breaks in a record title at identifier
  word boundaries (a lower-to-upper case change, or after `.`, `_`, `/` or `-`),
  so a narrow heading wraps `KnowledgeStoreProvider` as `KnowledgeStore` /
  `Provider` instead of at whichever letter overflows. The title text is
  unchanged.
- ebf24b4: Depends on `@kontourai/ui` `^1.18.0` (was `^1.16.0`), so the workspace resolves
  one version of the design kit. The SDK's own use of it (`Empty`) is unchanged.

  Behaviour change for white-label branding providers, in the Station app that
  ships with this release: `@kontourai/ui` 1.18 rates `--k-brand` as text at
  4.5:1 on the raised panel as well as on the page and the panel. A dark-mode
  brand that cleared the page and the panel but is under 4.5:1 on the dark
  raised panel `#16202d` (relative luminance from about 0.2155 up to 0.2377, for
  example `#9364ff` or `#007efa`) was accepted before and is now rejected.
  Acceptance is all or nothing, so such a theme falls back to the default
  colours in both modes until the dark brand is lightened. Each rejection is
  logged in the browser console with a `[branding-theme]` prefix, naming the
  value, the surface and the ratio it needs. Light-mode brands are unaffected.
- 1aecbf3: Refresh invalidated Trust readers on remount and cancel retired reads before
  they can reach another Station.
- 2d235b6: Publish retained-source statistics and measurement coverage types, conservative observation allocation, and authority-scoped station operator usage queries. Keep unknown attribution and measurements explicit.

  Expose separate station-usage-query and usage-rollup-query entries so lazy usage views can avoid startup analytics coupling while preserving existing root exports.
- Updated dependencies [59ff630]
- Updated dependencies [31cac46]
- Updated dependencies [c2c67c2]
- Updated dependencies [2451a89]
- Updated dependencies [53f9482]
- Updated dependencies [7899c97]
- Updated dependencies [31cac46]
- Updated dependencies [300a272]
- Updated dependencies [c95a288]
- Updated dependencies [d48225d]
- Updated dependencies [c7a394e]
- Updated dependencies [f98bffd]
- Updated dependencies [bda5e88]
- Updated dependencies [306ebf4]
- Updated dependencies [b406f8d]
- Updated dependencies [b586e3c]
- Updated dependencies [fa8ac09]
- Updated dependencies [ee12b92]
- Updated dependencies [22171b1]
- Updated dependencies [fc181b4]
- Updated dependencies [fc181b4]
- Updated dependencies [a91c50d]
- Updated dependencies [3b001e5]
- Updated dependencies [e7fb9b3]
- Updated dependencies [d4fbcaf]
- Updated dependencies [ee12b92]
- Updated dependencies [9def13d]
- Updated dependencies [971eba6]
- Updated dependencies [c965c37]
- Updated dependencies [eee7f74]
- Updated dependencies [8b5b785]
- Updated dependencies [db816d2]
- Updated dependencies [8396b7b]
- Updated dependencies [91ec8af]
- Updated dependencies [91ec8af]
- Updated dependencies [24205de]
- Updated dependencies [d3e3396]
- Updated dependencies [84fb656]
- Updated dependencies [3accc1b]
- Updated dependencies [1d17ddf]
- Updated dependencies [35e8916]
- Updated dependencies [301fc96]
- Updated dependencies [8e17752]
- Updated dependencies [1aecbf3]
- Updated dependencies [c6c7d4d]
- Updated dependencies [cf099c6]
- Updated dependencies [4bbc4ce]
- Updated dependencies [2d235b6]
- Updated dependencies [21f4fbc]
- Updated dependencies [8f66f37]
- Updated dependencies [884f77c]
- Updated dependencies [971eba6]
- Updated dependencies [f75829f]
- Updated dependencies [a097632]
- Updated dependencies [112beed]
- Updated dependencies [67f8927]
- Updated dependencies [fac321f]
- Updated dependencies [fac321f]
- Updated dependencies [6601a65]
- Updated dependencies [19aff2a]
- Updated dependencies [fac321f]
  - @kontourai/station-contracts@0.9.0
  - @kontourai/station-shared@0.9.0

## 0.8.0

### Minor Changes

- d326e74: Add the React-free `@kontourai/station-sdk/agent` authoring and execution entry point, reusing canonical Station client operations. Keep plug-in UI on existing exports and document how a plug-in distributes an Agent that headless callers can execute.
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
- b6dcb8c: Add optional durable authority identities to Project query and reorder cache keys,
  and captured-origin startup reads with guarded cache seeding. Live request
  authority remains separate from persistent data identity.
- 058376c: Expose exact input-request reply context and a guarded foreground reply constraint. Reuse scoped attachment staging for file and image answers.
- e4d61c8: Expose monitoring event windows with explicit truncation, retain the existing array API, and reject malformed history responses. Avoid opening the live stream when querying all history.
- f654ac1: Breaking: `BrandingData.theme` is now typed `unknown` instead of `Record<string, string>`.
  The value is the branding provider's white-label overrides exactly as served
  (by convention flat `--k-*` keys for both modes plus per-mode `dark` / `light`
  objects), and nothing between the provider and the caller validates it, so a
  consumer must parse it before use. `fetchBranding` (and `useBrandingQuery`) now
  reject a non-2xx or `success: false` answer instead of resolving it as "no
  branding".
- 519f361: Extend chat contracts and SDK clients with bounded file and conversation references, streamed delivery metadata, tool-purpose projections, and owner-bound workspace checkpoint preview/restore. Add the corresponding CLI checkpoint commands and shared runtime projection fields while preserving existing event and authorization boundaries.
- b8417e5: Add bounded newest-first conversation history hydration and recover complete terminal text from a retained suffix. Expose full saved Station addresses and host-owned native profile editing without forwarding credentials to a changed origin.
- 7ef36cc: Add enrolled cloud target verification with stable boot observation, redirect refusal, bounded responses and no execution authority transfer.
- a8bbc67: Add exact Conversation pull-request links and provider-observed revision fields.
- 31278d5: Add the opt-in portable delegation attempt correlation: `DelegateTaskInput.attemptId` plus the authorized exact-attempt lookup (`lookupDelegationAttempt` / `DelegationAttemptView`). The view carries the claim state, the reserved receiver task reference for every known claim, and the exact initial turn id when accepted, so a lost acknowledgement resolves to that task and turn without re-POSTing. Never a prompt, path, digest, transcript, or provider output.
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
- 1344781: Record recovery-from-copy provenance atomically with an offline home restore. Show the snapshot time and explicit absence of transferred execution authority in CLI and JSON output, and expose a bounded read-only recovery-record reader.

  Expose a host-scoped system-status disclosure and show a persistent browser recovery notice with snapshot time and explicit authority limits.
- c5a4cf2: Add captured-actor preconditions for Project access mutations and an explicit,
  operator-approved collaborator-management Device scope choice. Invited admins
  can manage people and invitation links without receiving terminal access.
- c3474f5: Expose optional operator-configured browser identity choices alongside Station
  local accounts, with verified OIDC callbacks and independent account sessions.
- eb1fd17: Add host-neutral mobile device inventory and single-frame capture contracts, with an authenticated SDK subpath that validates the selected target. Honor optional response byte ceilings for JSON POST responses as well as GET requests.
- fa6338a: Delegated turn supervision can now be idle-only. `DelegatedTaskTurnSupervision.deadlineAt`, `remainingMs` and `totalLimitMs` (SDK) and `TurnSupervisionFacts.deadlineAt`/`totalLimitMs` (contracts) are optional and present together only when a total turn budget was declared; Muse declares none by default. Consumers that read them as always-present numbers must handle their absence. Contracts also add `MUSE_TURN_IDLE_TIMEOUT_CODE`/`MUSE_TURN_TOTAL_TIMEOUT_CODE` and widen the `tool.completed` status documentation (`unresolved` at a one-turn engine's turn end, engine-reported `cancelled`).
- 5570767: Muse turns no longer have a default idle bound (#2269). `TurnSupervisionFacts.idleLimitMs` (contracts) and `DelegatedTaskTurnSupervision.idleLimitMs` (SDK) are now optional and present only when an idle bound was declared for the turn; a Muse turn with no declared bound publishes a declaration with neither `idleLimitMs` nor a total budget. Consumers that read `idleLimitMs` as an always-present number must handle its absence. `station delegate status` prints "Idle limit: none declared for this turn" for such a turn.
- 0a73a73: `observePluginTreeAsync` can also report, from the same walk, the digest of a
  tree with some named entries left out. `PluginInstallConsent` gains an optional
  `gitMetadata: 'excluded'`, echoing a preview that staged the source without its
  git metadata so the install stages it the same way.
- a777b37: Add typed portable Project identity snapshots and explicit receiver-local associations, with SDK methods to read, prepare and attach an identity. Reject incompatible responses and preserve the requested association through asynchronous work.

  Attachment publishes a new local Project and its imported identity together without changing existing Project history, copying paths into shared identity, or granting membership or execution authority.
- 272c29b: Carry an optional repository-relative execution root in portable Project identities.
- 4d38391: Add scoped Project membership and invitation administration, built-in local
  username account entry and operator account/session recovery controls. Keep
  account authentication, Project membership and device/compute grants independent.
- e5dfb04: Add an authenticated SDK and CLI workflow for setting or clearing portable Project execution roots.
- 3a64f5f: Expose portable Project identity export/preparation and explicit destination
  attachment through the CLI, reusing the public identity SDK and receiver validation.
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
- a30cab6: Allow `fetchSSE` callers to seed the first request's `Last-Event-ID` when replacing an event-stream transport.
- c00ee0c: Allow Project list and detail queries to bind their cache and HTTP reads to an
  explicit Station request authority while preserving deliberate legacy callers.
- 3f13fff: The conversation and orchestration fetchers now throw `StationHttpError` for
  every refused request, keeping the observed status, the envelope's `code`
  (for example a station-control authority refusal), `details` and
  `Retry-After`, with a field-qualified message for a validation refusal. A
  `200` answer carrying `{ success: false }` used to throw a plain `Error`; it
  now throws a `StationHttpError` whose status is `200`, the same rule as
  `readEnvelopeOrThrow`. A body that is not JSON still keeps its status on a
  non-2xx and is still a plain `Error` on a 2xx. `respondToRequest`'s error
  still carries the failure `receipt`.
- ad9b31f: `StationHttpError` gains `details`, the refused envelope's `details` as sent.
  `readEnvelopeOrThrow` now throws `StationHttpError` for a refused envelope,
  carrying the observed status (a `200` with `success: false` too), the
  envelope's `code` (top-level, else the object `error`'s own), `details` and
  `Retry-After`, instead of a plain `Error`. `apiErrorMessage`,
  `envelopeErrorMessage` and `readEnvelopeOrThrow` share one message rule:
  validation details, a string `error`, the object `error`'s `message` then
  `code`, the top-level `message`, then the fallback. An object `error` now
  reads as its message or code rather than as serialized JSON.

  A thrown `StationHttpError`'s message names each field of a validation
  refusal — `Validation failed: command Required, name Required` — matching the
  CLI. New `envelopeReasons(details)` and `envelopeDetailsMessage(details)` on
  `@kontourai/station-sdk/client` return, respectively, the reason sentences
  for display (no field keys, each once) and the field-qualified part the CLI
  prints. `apiErrorMessage` returns the reason sentences alone, now deduplicated, and
  `envelopeErrorMessage`, which ignored `details` before, now does the same.
  `envelopeErrorCode`, and so every Project fetcher's `StationHttpError.code`,
  now falls back to the object `error`'s own `code`: a runtime 401 or 403 now
  carries `authentication_required` or `insufficient_scope` where it used to
  carry no code. `envelopeFailureMessage` is deprecated in favour of
  `envelopeError` and `apiErrorMessage`.
- 99b495b: The Agent, execution, Task output and Task room fetchers now keep what Station
  answered when it refuses a request: the observed status, the envelope's
  `code`, `details` and `Retry-After`, with a message that names each field of
  a validation refusal (`Validation failed: name Required`). A failure whose
  body is not JSON (a proxy's HTML 502) keeps its status instead of throwing a
  bare `SyntaxError`; an unreadable 2xx is still a plain `Error`.

  - The Agent fetchers (`getAgent`, `fetchAgentCatalog`, `createAgentDetailed`,
    `createAgentRaw`, `materializeEngineAgent`, `updateAgentRaw`,
    `deleteAgentRaw`) throw `StationHttpError`. A `200` carrying
    `{ success: false }` now has status `200`.
  - `ChatHttpError` now extends `StationHttpError`, so it carries `details` and
    `retryAfterMs` too, and a `catch` that tests `instanceof StationHttpError`
    first now also matches it. It gains a constructor that takes the
    `StationHttpError` the client built and whether the body was Station's
    own answer; `(status, serverMessage, code)` still works, with an optional
    fourth `stationEnvelope` argument (default `true`). The new
    `stationEnvelope` field is `false` when the body was not Station's answer —
    a proxy's HTML page, or JSON that is not an envelope — so a caller can
    keep such a failure retryable instead of treating it as a definitive
    refusal. `ForegroundMessageIndeterminateError` likewise gains a
    `(failure, detail)` form beside `(status, message, detail)`.
  - `ProjectTaskRoomProtocolError` gains optional `status`, `code`, `details`
    and `retryAfterMs`, set only when Station refused the request.
  - The protected reads stay opaque. `TaskToolResultRequestError`,
    `TaskUserInputReferenceRequestError`, `TaskBasisRequestError`,
    `SessionOutputsRequestError` and `SessionInventoryRequestError` keep their
    generic message and add the refusal's `code` and `retryAfterMs`; their
    constructors also accept the `StationHttpError` the client built.
    `getInputReplyContext`'s error keeps its generic message and adds `code`
    and `retryAfterMs`. None of them carries the route's words or `details`.
- 603aa4c: The Project fetchers (everything built on `unwrapProjectResponse`) and the
  plugin fetchers (`listPlugins`, `previewPluginRecovery`, `recoverPlugin`) now
  throw the envelope helper's `StationHttpError` for a refused request, keeping
  the observed status, `code`, `details` and `Retry-After`, with a message that
  names each field of a validation refusal
  (`Validation failed: name String must contain at least 1 character(s)`). A
  `200` carrying `{ success: false }` now throws a `StationHttpError` whose
  status is `200` instead of a plain `Error`; a body that is not JSON keeps its
  status on a non-2xx and is still a plain `Error` on a 2xx.

  **Breaking (constructor only).** `PluginCollectionHttpError`'s constructor now
  takes the `StationHttpError` the client built from the response, and an
  optional `{ grantsUnavailable }`, in place of `(status, envelope, options)`:
  `new PluginCollectionHttpError(new StationHttpError(status, message, { code }))`.
  Its `envelope` is derived from that error. A refused collection read now
  carries `retryAfterMs` whenever the response sent a delta-seconds
  `Retry-After` (Station's runtime sends one with every `429`). Code that only
  catches the error is unaffected.
- 8645b7f: The scheduler, skills, knowledge and secret-binding fetchers now throw
  `StationHttpError` for a refused request, keeping the observed status, the
  envelope's `code` (for example a station-control authority refusal such as
  `station_control_caller_required`), `details` and `Retry-After`. Their thrown
  message names each field of a validation refusal, as `readEnvelopeOrThrow`'s
  does (`Validation failed: command Required`).

  **Breaking (constructors only).** `SchedulerResponseError`,
  `SchedulerRunIndeterminateError`, `SchedulerRunFailedError` and
  `SchedulerRunRefusedError` now extend `StationHttpError`, and their
  constructors take the `StationHttpError` the client built from the response
  in place of a status and message:

  - `new SchedulerResponseError(status, message, detail)` becomes
    `new SchedulerResponseError(new StationHttpError(status, message), detail)`.
  - `new SchedulerRunFailedError(message, receipt)` (and the refused and
    indeterminate forms) becomes
    `new SchedulerRunFailedError(new StationHttpError(status, message), receipt)`.

  Code that only catches these errors is unaffected, and a run error's `code`
  is still its own fixed value. The SDK throws these errors itself; nothing in
  Station constructs them outside the SDK.

  `PluginCollectionHttpError` now extends `StationHttpError`. Its constructor
  keeps `(status, envelope)` and gains an optional third argument,
  `{ details }`. It carries the envelope's `code` on the error and on
  `envelope.code`, and keeps a refusal's `details`.

  The skills and secret-binding fetchers keep the status of a failure whose body
  is not JSON (a proxy's HTML 502) instead of throwing a bare `SyntaxError`.

  New `createLocalSkill` and `updateLocalSkill` fetchers back
  `useCreateLocalSkillMutation` and `useUpdateLocalSkillMutation`, which still
  resolve to the whole envelope.
- 797b975: Type the host context hooks and knowledge results (#2399, #2400).

  - `useAgents`, `useNavigation`, `useToast` and `useAuth` now return the
    published `AgentSummary[]`, `SDKNavigation`, `SDKToast` and `SDKAuthState`
    contracts instead of `any`. Code that read members outside a contract stops
    compiling. `SDKNavigation` does not expose these host navigation members:
    `updateParams`, `setAgent`, `setDockMode`, `collapseMaximizedDock`,
    `dockMode`, `selectedLayout`, `activeWorkspacePane` and `fontSize`.
  - `SDKContextValue`'s `agents`, `navigation`, `toast` and `auth` slots are
    typed by `SDKAgentsContext`, `SDKNavigationContext`, `SDKToastContext` and
    `SDKAuthContext`, so a host must satisfy them.
  - `showToast` accepts `(message, type?, duration?)` or a `ToastRequest` object,
    which now also takes `actions`.
  - The knowledge tree, document list, filtered list and namespace queries return
    `KnowledgeTreeNode`, `KnowledgeDocumentMeta[]` and
    `KnowledgeNamespaceConfig[]`; `KnowledgeTreeNode` and `KnowledgeSearchFilter`
    are exported. `AgentSummary` gains an optional `plugin`.
  - `useSendToChat` widens to accept a plugin-qualified `'<plugin>:<agent>'`
    reference as well as an `AgentId`; it sends only when the named plugin
    contributed that Agent. `AgentId` and `QualifiedPluginAgentId` are exported.
  - Fix: `useDockState` read a `dockState` field the host never provided, so
    `isOpen` was always false; it now reads `isDockOpen`.
  - `NavigationState` is deprecated in favour of `SDKNavigation`.
- 687d586: Add explicit account-bound Device approval and guest-only Project view contracts.
  Expose validated Project view APIs while keeping personal full-configuration APIs
  separate. Require deliberate operator approval mode selection in the pairing UI
  and CLI, and retain current account and Project membership as independent access
  requirements. This is a view-only pilot; shared execution and complete guest
  onboarding retain their separate delivery requirements.
- a2c21d7: Add explicit shared Task publication and bounded Project-member reads for Task
  summaries, human-message history, and text snapshots. Recheck current Device,
  account, Project, publication, and Task authority before releasing content.
- be60151: Expose a bounded, currently authorized answer quotation source with exact Session, turn, message and text-revision identity.
- 09bd7e6: Add applied registry-policy and untrusted package-claim contracts, explicit Node signing/digest leaves, and root/dependency trust-review transport. Keep signer fingerprints distinct from publisher identity and preserve offline retained recovery.

  Release the fixed contracts/shared/SDK group together. Shared and CLI dependency floors must include the contracts release containing the new public leaves; unreleased same-version candidate tarballs require an explicit override throughout the consumer graph and do not prove npm availability.

### Patch Changes

- 2dad041: Allow account-session reads to accept an abort signal so authority-sensitive
  guest views can cancel stale requests when the Station or signed-in account
  changes.
- e4d61c8: Wake API initialization readers directly, bound diagnostic telemetry, and separate MCP transport construction from custody while preserving the published API.

  Align plugin preview component and conflict kinds with the emitted layout contract and share those types with server and UI producers.

  Canonicalize newly allocated temporary homes before admission so read-only source observation shares the writer home identity.
- d0ca944: Correct CLI help for supported option syntax, distribution boundaries, request
  deadlines, and checkpoint limitations. Update package documentation and examples
  to match current exports, hook signatures, build paths, and authorization limits.
  These documentation changes do not implement the separately tracked runtime fixes.
- ecfa545: Invalidate feedback guidelines and status after ratings are saved or removed, so clients refresh derived preferences and pending-analysis state.

  Preserve configured cache invalidations when a successful mutation's observer throws, while keeping that observer failure visible to its caller.
- 2ae242b: LayoutHeader: `canLaunchPrompts`. An optional prop a host sets to `false` when it has no prompt launcher; the header then renders no prompt action, global skill, tab prompt or quick-actions menu instead of rendering them wired to a no-op. `external` and `internal` actions still render. Absent keeps the previous behaviour.
- 15a2761: Surface classified provider-plan quota failures in delegate status and
  events (#2265). `DelegatedTaskReason`/`DelegatedTaskEvent` carry the
  serving Station's re-validated bounded facts (plan window,
  provider-reported timezone-less reset text, qualified retry-after only
  when genuinely supplied); `station delegate status` (and `wait`'s summary)
  renders them beneath the fixed guidance line. No retry, model/provider
  switch, or paid fallback is added — the task stays failed and resumable.
- 390ea80: Declare the Zod runtime dependency used by account authentication, local accounts, and project access clients so they resolve outside the Station workspace.
- 74c2f4f: A per-call request deadline that fires while a response body is being read, through `json()`, `text()`, `arrayBuffer()`, `blob()`, `formData()` or `bytes()`, now raises `StationRequestTimeoutError` with the same `method` and `mutation` facts as a deadline missed before the headers. `response.body` streams are not covered.

  Every SDK helper that unwraps a body passes that error on instead of reporting an unreadable or non-JSON body ("Orchestration API error: 200", "Request failed", "Expected JSON response"). This covers `readEnvelopeOrThrow`, `readJsonBody` and each client module's own unwrap, on both the 2xx and non-2xx branches, and every fallback written as `.catch(...)` on a chain that reads a body, including a body read inside a `.then(...)` callback on that chain. Before, a command whose headers had arrived, and whose change may have been applied, read as a plain failure.

  Where a call classifies failures into its own typed uncertainty, a mid-body deadline now gets the same classification as a deadline before the headers:

  - `adoptOrchestrationSession` throws `AdoptSessionError` with `failureClass: 'uncertain-no-response'` when the deadline fires after 2xx headers, so a continuation that may have been created is not read as a definite answer. After a refusal's headers it is `'certain-response'` with that status: Station did answer.
  - `launchContinueSessionStarter` throws `AdoptSessionError` with `failureClass: 'uncertain-no-response'` for a deadline before the headers or after 2xx headers. Before, both reached the caller as a raw `StationRequestTimeoutError`. After a refusal's headers it throws a plain error carrying the HTTP status.
  - `launchScheduledCheckStarter` throws `ScheduledCheckStarterResponseError`.
  - `resolveConversationOpen` fails with kind `'network'`.

  Helpers that wrap the whole request in a typed error of their own keep doing so for a mid-body deadline too. The answer basis, narrative binding, flow-gate evaluations, task basis and unified search helpers report it as their typed error with status 0, exactly as they report a deadline before the headers. For task basis this is a change: its inner body read used to report a mid-body deadline as a non-JSON answer with the response's status, and now reports it as status 0.

  The capability probes are unchanged: the attachment-staging probe reports `unknown`, the event-stream resume probe reports "not supported", and the session event-window probe reports "unknown", for a deadline as for any other failure.

  The deadline-bound response is still a `Response`: `response.constructor === Response` holds, and a body reader the runtime lacks is reported as absent.
- a4dfd04: Depends on `@kontourai/ui` `^1.16.0` (was `^1.12.0`), so the workspace resolves
  one version of the design kit. The SDK's own use of it (`Empty`) is unchanged.
- Updated dependencies [d326e74]
- Updated dependencies [4f19d35]
- Updated dependencies [3ab0959]
- Updated dependencies [74af29e]
- Updated dependencies [058376c]
- Updated dependencies [e172b3d]
- Updated dependencies [519f361]
- Updated dependencies [b8417e5]
- Updated dependencies [ae258f0]
- Updated dependencies [4aca094]
- Updated dependencies [7ef36cc]
- Updated dependencies [e4d61c8]
- Updated dependencies [8d785cf]
- Updated dependencies [32f4251]
- Updated dependencies [797b975]
- Updated dependencies [a8bbc67]
- Updated dependencies [31278d5]
- Updated dependencies [c3bf345]
- Updated dependencies [96290b2]
- Updated dependencies [d0ca944]
- Updated dependencies [e1af43c]
- Updated dependencies [debc0ee]
- Updated dependencies [f6f9497]
- Updated dependencies [5f54657]
- Updated dependencies [716480e]
- Updated dependencies [1344781]
- Updated dependencies [c3474f5]
- Updated dependencies [eb1fd17]
- Updated dependencies [ad2f0d3]
- Updated dependencies [fa6338a]
- Updated dependencies [5570767]
- Updated dependencies [84031dd]
- Updated dependencies [2f941ba]
- Updated dependencies [4e39225]
- Updated dependencies [0a73a73]
- Updated dependencies [d209461]
- Updated dependencies [984f9bc]
- Updated dependencies [a777b37]
- Updated dependencies [272c29b]
- Updated dependencies [17c17a1]
- Updated dependencies [ce6ec59]
- Updated dependencies [4d38391]
- Updated dependencies [e5dfb04]
- Updated dependencies [eb6363d]
- Updated dependencies [6e9c63e]
- Updated dependencies [f287e75]
- Updated dependencies [44c019b]
- Updated dependencies [9c5c353]
- Updated dependencies [b6331e9]
- Updated dependencies [687d586]
- Updated dependencies [a2c21d7]
- Updated dependencies [0d75052]
- Updated dependencies [9ccd6e4]
- Updated dependencies [a30cab6]
- Updated dependencies [a30cab6]
- Updated dependencies [a30cab6]
- Updated dependencies [a30cab6]
- Updated dependencies [be60151]
- Updated dependencies [a30cab6]
- Updated dependencies [09bd7e6]
- Updated dependencies [08370b2]
- Updated dependencies [ae8f5d4]
- Updated dependencies [ae8f5d4]
- Updated dependencies [0c3d60e]
  - @kontourai/station-shared@0.8.0
  - @kontourai/station-contracts@0.8.0

## 0.7.0

### Minor Changes

- 1fc735a: Publish the Surface 3 answer-assessment v2 binding, protected assessment update
  notifications, and Basis pane integration as the Station public contract.
- 5cb0aaa: Add the public exact-answer retained-narrative producer binding contract and client.
- 3f6b3c2: Publish Whole Task Basis collection v4 and portable MCP page v3. The new
  mandatory retained Process stream carries kept Flow gate-evaluation projections
  independently of answers and never supplies Task aggregate standing.

### Patch Changes

- Updated dependencies [1fc735a]
- Updated dependencies [5cb0aaa]
- Updated dependencies [3f6b3c2]
  - @kontourai/station-contracts@0.7.0

## 0.6.0

### Minor Changes

- a04a5f1: Add exact, authority-scoped tool-result inspection and identity-only Keep actions
  to Basis. Whole Task collections use v3 and portable MCP pages use v2 with an
  independently bounded kept-result stream. Connect exposes non-secret activation
  epochs; SDK invocations and response bodies reject replaced read authorities.
  Execution results remain separate from semantic answer support.
- d926a67: Expose exact authorized terminal tool-result reads and identity-only Task Keep
  operations through typed clients and CLI commands. Protected reads validate
  Thread projections, withhold stale content, and preserve generic failure states.

### Patch Changes

- 214eb24: Add typed execution-client methods for reserving, reading, and cancelling conversation context boundaries.
- 8680665: Expose scheduler monitor configuration through the typed scheduler client.
- f37bdbb: Expose versioned conversation intent summaries through the chat runtime SDK.
- 0704b6b: Add portable attachment staging client operations for capability, preparation, upload, reconciliation, and cancellation.
- 6905e5f: Add explicit-apiBase and React query access to the read-only usage rollup.
- Updated dependencies [6456e42]
- Updated dependencies [a04a5f1]
- Updated dependencies [4dfc08a]
- Updated dependencies [214eb24]
- Updated dependencies [8680665]
- Updated dependencies [f37bdbb]
- Updated dependencies [3be50bb]
- Updated dependencies [0704b6b]
- Updated dependencies [3af06aa]
- Updated dependencies [6905e5f]
  - @kontourai/station-contracts@0.6.0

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

### Patch Changes

- 9d85cd8: Add a portable, typed plugin collection fetcher shared by SDK hooks, the Station CLI, and station-control MCP.
- 426d121: Delegation creation now projects only authored prompt, target, and optional
  parent-task input. Conversation and session handles remain server-produced
  response identities.
- Updated dependencies [fd9a422]
- Updated dependencies [051d372]
- Updated dependencies [62c5c0d]
- Updated dependencies [278bf3b]
  - @kontourai/station-contracts@0.5.0
