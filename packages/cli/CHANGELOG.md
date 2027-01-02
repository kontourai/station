# @kontourai/station-cli

## 0.14.0

### Minor Changes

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
- ef68cdf: Find chats across Sessions and inspect their activity, lineage and execution history through the paired Station MCP server. Control clients can manage chats, delegate work, fork a discussion and send selected results back to its parent. Existing conversation and Session tools remain available.
- 3210d12: Compare blocked Tasks by recorded wait time and by the number of readable
  chats waiting on linked changes. Use the same Project observation with
  `station plugin review --check-host --compare=private` or `--compare=room`.

  Remove the Orbit starter picker and the contracts exports
  `STANDING_AGENT_STARTERS`, `StandingAgentStarter` and `standingAgentStarterDraft`.
  Use `standingAgentDraft(intent, agentSlug)` for an editable local draft.
  Existing Orbit chats, instructions and routines stay in place.
- 5ec16e1: Serve Station conversations over local stdio MCP with a paired device, read-only access by default and optional turn controls. Requires the Station in other apps preview.
- 5f1aea4: Station now protects your data after an update that did not finish. If your earlier data could not be put back, Station stays closed and asks which data to use, in the desktop app or with `station service recover`. The copy you do not choose is kept until you delete it. The first update to this release still uses the installed version's restore. This protection has not been proven on Windows with a complete failed update yet.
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
- affcb35: Add `station tasks set-status <taskId> <status>`, which changes a Task's
  status the way the Tasks board's status button does
  (`PATCH /api/tasks/:taskId/status`); `station tasks set-status <taskId> done`
  marks a started Task done. `station conversation settle` now settles any
  conversation you can read, including one that no longer opens, and is refused
  with `conversation_needs_you` while the conversation waits on your answer or
  approval.
- a1337c1: Search multiple registered sources by text or combine current text with indexed matches. Copy one selected external item into a local folder with `station knowledge snapshot`. The private review queue can indicate when an approved routine is eligible for skill export.
- 137b2d6: Run `station service` in a terminal on the host to connect a device, review access requests and manage updates for an installed Station. Use `station open --manage` to open the Station page directly in a browser.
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
- 0d9cd00: One data folder, one running Station. A second start says that Station is
  already running with this data, how to open it and how to start another one with
  its own folder; that one takes free ports by itself. A second container waits
  and goes on when the first one ends. A lock file that was left behind no longer
  stops Station. `--allow-shared-home` and the supervisor's `--break-lock` are
  gone.
- 125d4f7: `station registry install <id>` now previews the registry entry, prints what
  it requires and contributes, and installs only after an approval (`--yes`, or
  an interactive yes), carrying the operator's decision bound to the previewed
  content digest and permission revisions. Entries that contribute code no longer
  fail for lack of a decision.
- aca28ff: Preview and copy selected no-code review parts with their attribution. Restore a reviewed local copy through managed plugin installation with Portable setup bundles enabled.
- 08b23de: Inspect an Agent Plugin review and preview Project-specific Skill, ordering, view and routine choices with `station plugin review`. Inspection leaves the package and Station unchanged.
- de78c99: Station makes a new Project's folder where people find it, in `~/Station`, or
  where they say. Automations with Codex, and agents that hand work on to Codex by
  themselves, can now run in a Project whose folder Station made. Creating a Project and cloning a repository take
  `parentDirectory`, a clone takes `projectName`, and `NewProjectFolder` says
  beforehand where the folder goes. In a container the folders stay on the data
  volume.

  `station home backup` holds Station's own data only. It now ends with the Projects
  whose files lie elsewhere, so that you can back up those folders as well.

### Patch Changes

- 0b28f63: Use the selected Station credential when listing retained plugin backups with
  `station plugin recovery-backups`.
- e9e942d: Listing or removing peers, resetting an environment, or rotating a credential
  before the first start no longer leaves an incomplete Station folder. A peer
  added before the first start remains available when Station starts.
- ef18cbc: Compare a local review with an upstream revision using `station plugin share --base=original --upstream=incoming`. The CLI now reads the original review directory without treating it as a Station home.

  The restore preview explains when to wait for running turns. Updated Stations refuse review changes that would interrupt those turns.
- 635df8a: Going back after a failed update no longer resets separate copies of a cloned
  Project. Work in them stays as you left it.
- b07750c: An update to a version that crashes at every start goes back after the third
  time, in seconds instead of five minutes, and keeps what its last start came
  to.
- 0d9cd00: On Linux, a chat that runs in the sandbox also starts when your home folder
  holds more than 1,000 entries. Folders and links always stay readable, then
  single files, those starting with a dot first. The rest can't be read in that
  chat.
- f59afbc: Station keeps its data folder to your account. It makes a new one private and
  checks an older one at each start. If it can't, it tells you what to do. On a
  drive that can't keep files private, it asks you to choose another folder.
- 4e260cb: `station delegate targets` marks an Agent whose engine has not answered yet with "…"
  and "still being checked" or "no answer yet", instead of ✗: it may be chosen.
- 5dcf060: Read authorized, externally attached chats over MCP when no Station agent is assigned. Report partial lineage when fork metadata is unavailable.
- 13f33ec: After an update from an earlier version that was closed at the wrong moment, the desktop app goes on by itself after about a minute instead of five. The app and the `station` command now also look right before they save the list of Stations whether it is still theirs to write. If not, they begin again, so nobody's saved Station is lost.
- b07750c: `station service recover --use=earlier` ends an update that still runs and goes
  back to the data from before it. An update that keeps moving on goes back after
  four hours in all. The command refuses
  when the service you name isn't the one whose update it would end.
- 0d9cd00: The form for a new automation holds still while Station answers: nothing jumps under your finger, and the buttons at its foot stay where they are.
- b07750c: A Station that no longer reacts is stopped in about half a minute instead of a
  whole one, and the terminal says what is happening. One that is only busy is
  asked a second time and still gets the time it needs to finish its work.
  While an update waits for it, the update's record says so too.
- 13f33ec: Station repairs itself when its very first start was cut off by an earlier version and it has refused every start since then. It does so only when no saved Station can have been lost.
- da83828: Work that a restart cut off stays under Needs you until its chat is continued,
  written in or marked done, also after an orderly restart. Opening the chat is not
  enough. The Inbox, Home, the chat, the alert on a phone and `station sessions wait` say
  in the same words whether Station restarted or the agent stopped, before you answered
  or while the work was running. Adds `isRecordedInterruption`,
  `canMarkAttentionItemDone`, `NeedsInputAttentionItem.interrupted`,
  `INTERRUPTION_SENTENCES`, `OrchestrationSessionSummary.interruptedWork` and
  `interruptedTurn.work` in the wait's answer.
- 555eef3: `station service install` works again on Ubuntu 24.04 and newer, and
  `station service uninstall` no longer reports a failure there after it has
  removed the service.
- b1872a9: Keep browser management links on the local Station when another server is selected. Cancel a scheduled service restart even if the release feed is unavailable.
- 75a81e9: Return invited members to their Station account after OpenID Connect sign-in through the built-in web server.
- f59afbc: `station doctor` says how many older chats were started on devices Station no
  longer knows. Those chats are kept and stay hidden.
- c518c1d: Station opens without waiting for the engines on the computer. A chosen engine
  stays chosen, and on a first start Station finds one right after it has opened.
- 885be9b: Keep a Project room writable while a paired Station catches up. Review the destination before moving the room, and follow a confirmed move from a signed-in device. The transfer API also supports separately approved Task activation.

  Paired chat handoffs can include a reviewed patch as context. Checkpoint commands now recognize Session IDs containing colons.
- 154008c: Updating or removing a plugin made its agents forget earlier messages in their chats.
  The chats themselves stayed. To give an agent such a chat back, choose
  **Fork from here…** in the menu of its last answer.
- 13f33ec: The open desktop app no longer takes the lock of the saved Stations every five seconds just to read the list. On Windows that started a new PowerShell process each time. On the Mac and on Linux it wrote and removed a file each time.
- 1cd2ba3: After an update, a page you have already reloaded no longer asks you to reload it again.
- 0f2b43b: You can rename a chat an engine runs, from the chat header or Chat history. The name shows everywhere the chat's title does and stays through later turns. Clear it to go back to the automatic title.
- f59afbc: Station keeps its daily server log to your account. When it can't, it keeps no
  log and says so in Developer, Logs.
- 125d4f7: `station service status` builds the reinstall command for a service that runs
  a source checkout or an archive copy from that copy's own launcher instead of
  the `station` on PATH, and gives no command, with a reason, for a unit it does
  not recognize. When a stale manifest's unit home has no readable manifest, the
  start, stop and uninstall refusal names the installed unit's ports, host and
  allowed origins a reinstall from this home would not keep.
- 04d552f: `station sessions wait` carries the wait route's `waitingOnPerson` when a
  running Session is blocked on an unanswered approval or question, names
  those requests on stderr, and keeps its exit codes. The SDK's
  `SessionWaitAnswer` types the field.
- b4870d6: `station config set --offline` and `station registry <url>` before the first
  start no longer stop Station from starting.
- 3850193: An agent always works with the current skills. Before, one that was saved while
  Station was reading the skills again could lose a skill, and a changed skill
  reached an agent only after a restart or after saving the agent.
- b07750c: Station starts on a slow computer too: a start that ran out of time gets twice
  as long at the next try, up to 15 minutes. `station start` says after ten
  seconds that Station is still starting, and Ctrl+C stops what it started.
- 13f33ec: Station starts again after it was ended while saving its list of Stations. It now puts the list, its marker and its lock in place whole, so an update, a shutdown or a crash at the wrong moment no longer leaves an empty file that the next start refuses. This holds for the desktop app and the `station` command, and each also clears what the other left. If another start is still finishing, the app now says so and tries again by itself.
- 1cd2ba3: When the connection fails while Station opens, one sentence says so and Station opens by itself once it is back; it no longer needs a reload. A lost file never takes a message box or its text away. After an update, an open page says that Station was updated.
- 1cd2ba3: Station opens much faster the first time, above all on a phone with a weak connection: what every page needs now comes in a few files instead of about two hundred.
- 0d9cd00: A Station that is starting says so and opens by itself, instead of showing
  "Reconnecting". A start with much to restore is no longer ended while it moves
  on. One that stands still is ended, and the page, `station doctor` and
  `station service status` name the step. Commands that need a Station's identity
  wait for one that is starting.
- 6677d25: Station runs more smoothly on a computer without git. On a Mac without Apple's
  developer tools it no longer makes macOS ask to install them; `station doctor`
  says what works without git and no longer fails an installed Station over it;
  and a terminal opens in the first shell the computer has, or says that there is
  none.
- 2c47f7d: A reply that was stopped partway ends with *Canceled*, or a short reason when something else stopped it, instead of the engine's raw word. `station` chat reports it in the same words. `@kontourai/station-shared/runtime-event-projection` exports `stoppedTurnReason` and `TURN_CANCELED_LABEL`.
- 13f33ec: With Nearby discovery and Dynamic HTTPS routes on, Station no longer starts the `tailscale` program twice every five seconds. Once its address stays the same it asks once a minute, and at once after Station itself changed the Tailscale Serve mapping.
- b07750c: An update of a Station service now brings its own update launcher, which runs
  from the service's next start. When it does not work, the one before takes over
  by itself. Before, only `station service install` replaced it.
- b07750c: The record of an update keeps when it started, when the data was copied and
  when the new version was started, and after a way back whether the data from
  before is in place again. While a new version is on trial, the page server's
  readiness answer names the update and its step.
- b07750c: Work that takes longer than 30 seconds, such as cloning a repository, is no longer
  reported as unavailable while Station is still doing it. The page's web server asks
  Station whether it is there and waits on, for ten minutes at most.
- 13f33ec: On Windows the desktop app ends a cancelled request at once, also when the other Station is frozen or the network is gone. Before, such a request could keep its place until its time limit, and a live stream without one until the app was closed.
- de78c99: Windows can create session groups and show pictures from a Project. Group
  commands now explain when a session result still needs to be saved.
- b07750c: When Station can't use its log file on Windows because the file belongs to
  another account or to the Administrators, it names the file and says what helps.
- 635df8a: The Station app can use its private connection on Windows. With the preview "Private connection for the Station app" on, the app found its own Station unreachable there, because the file that names the port was not marked as this user's alone. If starting that connection fails on Windows, Station now waits five minutes before it tries again, instead of standing still at every check.
- 13f33ec: On Windows the browser preview says "refused" when nothing listens on a port. Before it said "unreachable", because Windows takes about two seconds to refuse. The window no longer stands still during the check.
- 0d9cd00: `station service install` works in an ordinary Windows terminal. Station now
  starts when you sign in, not when anybody does, so Windows no longer asks for
  an administrator. The service also works in the home of somebody with an
  accent in their name; Station did not recognize it as its own there.
- 0d9cd00: Stopping a terminal on Windows in the moment its command ends by itself no
  longer fails with "The command or a process it started could not be confirmed
  ended".

## 0.13.0

### Minor Changes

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
- 2d61598: `station plugin install`, `station plugin update` and `station registry install` now exit with status 2, not 0, when Station saved the plugin but it is not active (its activation did not finish and needs recovery). Scripts and agents that treated exit 0 as "installed and usable" now see the difference. A change Station finishes on its own, an answer from an older Station that did not say whether the plugin is active (the text then points to the plugin's row), and a saved `station plugin remove`, still exit 0.

  New `station plugin recover <name> [--yes]` recovers a plugin that reads Needs recovery without the Plugins page. It prints the recovery review (contents digest, registry claim, required and awaiting permissions, retained dependencies), requires the same explicit decision as `station plugin install`, and sends exactly the reviewed revisions.
- 3475cd8: Add `station acp setup` and the safe `ACPEngineSetupEntry` catalog contract for guided engine setup. Engine setup links lead to Station's existing connection and sign-in pane; installation and credential operations stay with the person. ACP command-catalog actions reject an engine id instead of implying they check that engine.

  The `@kontourai/station-sdk/engine-setup` entry provides scoped installer and Agent-tool hooks. The guided pane reviews and runs built-in installers in a visible terminal, verifies device-code sign-in, repairs launch arguments in place, and explicitly selects Station tools while preserving authored settings. Installer retries reconcile the saved attempt; Stop targets that exact attempt. The supervisor's protocol 1.4 negotiates a process-owned lifetime before starting a bounded command.
- f0bd55a: `readConversation` accepts `from: 'end'` to read the newest page of a conversation first, and `station sessions transcript --from=end` does the same, so a caller can see where a conversation stands without paging from its first message. `prevCursor` walks older. `from: 'end'` beside `cursor` or `aroundMessageId` is refused.
- 1d0dbf5: Add `station conversation settle <conversationId>` and
  `station conversation reopen <conversationId>`, which move a conversation
  between Open and Settled in your own inbox under the Open and Settled inbox
  Feature Preview (`PUT /api/conversations/:id/work-state`). The contracts
  package adds the activity phrase for Station Control's `settle_conversation`
  tool.

### Patch Changes

- 302129e: `--approval-mode` help now says who accepts it: Claude and Codex accept it,
  an ACP Agent accepts it when Station answers its approvals, and other Agents
  refuse it.
- 64522c2: `station plugin install` names Apps › Library, where installed plugins are now
  managed in Station, instead of the retired Plugins page.
- 64522c2: The CLI's device pairing offer, when it uses a loopback address, points at the
  Computers page instead of the retired Connections page.
- 64522c2: `station doctor`'s chat recommendation names Customize instead of the retired
  Connections page: "Change the default path in Customize." when chat is
  reachable, and "Customize → Providers" where it asks for an Ollama, Bedrock or
  other model connection.
- 64522c2: `station plugin install` and `station plugin update` say to choose Recover
  plugin, and to approve trusted permissions, in Apps › Library instead of the
  retired Plugins page.
- c4272d5: `station schedule create` accepts a body with a `displayName` and no `name`;
  the host then picks an unused slug and prints it as `name`. A body with
  neither, or with no `prompt`, is still refused before any request.
- 64522c2: A Station records a default for new chats. `AppConfig.newChatDefault` (`{ agent, reason }`) names the Agent new chats start with when nothing closer names one: `first-signed-in` when Station picked the first engine whose sign-in it has verified, in the fixed order Claude Code, Codex, other engines by id; `chosen` when a person picked it. `describeNewChatDefaultViolation` is the one rule: a `first-signed-in` record is written only while none exists. `ROUTE_WRITTEN_APP_CONFIG_KEYS` and `routeWrittenKeyRefusal` name the settings only their own routes write (`firstRun`, `newChatDefault`). `StationCapabilityFlags.newChatDefault` reports a host that serves `POST /config/new-chat-default`. The SDK adds `useNewChatDefaultCapability()` and `useRecordNewChatDefaultMutation()`; the mutation resolves `recorded: false` with the standing default when the host keeps one it already has. A sign-in the engine sign-in hooks see finish now re-reads engine readiness (Agents, picker catalog, connections).

  Behaviour change: on an upgraded Station with no remembered Agent, new chats move from Station's assistant to the first engine whose sign-in Station has verified.

  `station config set --offline` refuses `firstRun` and `newChatDefault`, naming the route that writes each.
- 2d61598: A plugin install, update or removal that Station saved but did not finish applying is no longer reported as a failure. When the runtime pass does not complete, these routes answer `202` with `success: false` and `configurationActivation.status: 'pending'`. `usePluginInstallMutation`, `usePluginUpdateMutation`, `usePluginRemoveMutation`, `requestPluginRegistryInstallAction` (install and uninstall) and `requestRegistryCatalogAction('plugins', …)` used to throw "Install failed", "Update failed" or "Remove failed" for that response. They now resolve with the result. For an install or update the plugin is then not active, and Station does not retry its activation: it stays in Needs recovery until a person recovers it. A removal finishes unloading on Station's next reconciliation. A plugin list read made while the install request is still open reads `installationReadiness` as `pending` and also carries `activationInFlight: true`: clients offer no recovery for that row until the flag is gone. A client that predates the flag reads the row as `pending`, as before. `station plugin install`, `station plugin update`, `station plugin remove` and `station registry install` print the same outcomes.

  `@kontourai/station-contracts/plugin` adds `readPluginLifecycleResponse(status, body)` (`applied`, `saved` or `refused`) and `pluginLifecycleUnapplied(body)` (`activation` or `projection`), so every caller reads the response the same way, and `describeActivationDeadline(ms)` for saying the deadline in whole seconds. `PluginInstallResult` gains an optional `configurationActivation` field whose `recovery` (`required` or `none`) and `deadlineMs` say whether the plugin needs recovery and why; readers branch on `recovery` and treat its absence (an older server) as unknown, and `recoverPlugin` reads its response through the same function. A `202` without that marker is still a refusal.

## 0.12.0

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
- b2b838b: Add `listWorkClaims` to the SDK client, the person's read of the work claims of the Sessions they may read. The CLI gains `station claims list`, `station delegate list` (the `list_delegated_tasks` inventory) and `station conversation fork <agent> <conversation-id>` (the web app's fork, with `--target-agent`, `--project`, `--turn` and `--idempotency-key`). Without `--agent` or `--session`, `list` is now a `station delegate` sub-verb (`station delegate list` was a usage error before); a `--session` follow-up that starts with "list" is still sent as a message.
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
- c493a11: The server no longer reads `STATION_FEATURES`, and the CLI's `--features` option is removed. The persisted `runtime` setting is the only runtime selector: `station config set runtime strands`, then restart. `--features=strands-runtime` and `STATION_FEATURES=strands-runtime` are refused with that instruction instead of silently starting VoltAgent. A service installed with `--features=strands-runtime` must be reinstalled without it.
- d2ec5ee: Add Session reads a person can make from the CLI (#3427). `station sessions wait|digest|transcript|search` and `station activity` read your own Sessions with your saved credential, never as an agent. `sessions wait` reports a turn that a Station restart interrupted as `restart-interrupted` (exit 3), never as settled. The SDK adds `waitForSession`, `getSessionDigest` and `listSessionActivity`, gated on the new `sessionPersonReads` capability flag. They throw `SessionReadsUnsupportedError` on a Station that predates them. The wait, digest and activity reads are behind the `session-cli-reads` Feature Preview.
- 53651b4: `station start` and `station service run` run the core server under the Station process supervisor, and the instance record names the supervisor as the owner. `station restart` hands a running instance to a new core generation in place, `station stop` drains it through the supervisor's control channel, and `station supervisor status` shows what the supervisor reports. `STATION_DIRECT_LAUNCH=1` keeps the direct start.
- 2a7b8d8: Terminal history retention settings (#3994): `terminalHistoryEnabled`,
  `terminalHistoryDirectory`, `terminalHistoryMaxAgeDays`,
  `terminalHistoryMaxTerminalMiB` and `terminalHistoryMaxTotalMiB` in `AppConfig`
  and the settings registry, refused outside their ranges. The SDK adds
  `fetchTerminalHistory`, `clearTerminalHistory`, their query hooks and
  `openOrAdoptProjectShell`; `TerminalSessionRecord` gains `ordinal` and
  `restoredAt`. `station doctor` reports each running instance's terminal shell
  host and the PTY host bundle.

### Patch Changes

- e66dc90: Fix command-line defects: `plugin dev` awaits dependency installs, `supervisor <unknown>` no longer runs `status`, `registry` refuses a flag as its URL and never replaces an unparsable `app.json`, `--home=` selects an instance like `--base=`, and `target` treats `http://[::1]` as local. Flags that silently ignored the spaced form (`--flag value`) and numeric values such as `7abc` now fail with a clear error. `checkpoints restore` uses the standard Station target and credential resolution. Copy-paste command hints are quoted for the current platform and leave plain ids unquoted.
- 90cda98: `station approvals list` no longer requires `--agent=<slug>`. Without it, the command lists pending approval requests from every session on the Station; with it, the list is narrowed to that Agent's engine as before. `station approvals --help` now shows the real flags (`--agent`, `--thread`, `--watch`) and the thread id that `respond` takes. `station checkpoints --help` now lists its actions.
- c6fcfc3: Stop the CLI hanging on macOS Keychain dialogs. On macOS the CLI now reaches the Keychain through Apple's `/usr/bin/security` tool instead of an addon inside `node`. Keychain approval was tied to the exact `node` binary, which changes with every runtime upgrade, so each upgrade showed a new dialog and a non-interactive shell hung indefinitely. With the stable tool, one **Always Allow** keeps working across upgrades. Credentials saved by earlier versions ask once more, this time for `security`.

  `station stations list`, `stations show`, and other status displays now check only whether a credential exists, and never show a Keychain dialog. Reading, storing, or deleting a credential gives up after 5 seconds without a terminal, or 2 minutes with one. It exits non-zero with an error that names the cause and the remedy: run the command once from a terminal and choose **Always Allow**, or unlock the keychain. Linux and Windows still use the native keyring addon.
- 450bcf4: Remote MCP integrations can use an OAuth client the operator registered: `ToolDef.oauthClient` adds a pre-registered `clientId` with its declared authorization server `issuer` (required with any client ID, and optional otherwise to pin registration), a Client ID Metadata Document `clientMetadataUrl`, default `scopes`, and `clientSecretRef`, a secret binding id written only by the secret-binding routes. A new `mcp-integration-oauth-client` grant (`SecretBinding.oauthClientGrants`) authorizes a binding as one integration's client secret at the `issuer`, `resource` and integration `instanceId` it was bound for, and a server with no client registration reports the `client-id-required` authorization state. The SDK adds `bindOAuthClientSecret`/`unbindOAuthClientSecret`, their query hooks, and an optional per-sign-in `scopes` choice on `useStartIntegrationOAuthMutation` (an empty list requests the server's advertised scopes). The tool contract adds `toolServerOAuthResourceIdentity`, `assertToolOAuthClientWritable` and `withoutToolBindingReferences`; the shared credential store adds `compareAndUpsertMany`; the CLI import refuses, and export strips, OAuth client-secret references. `ToolAccountStatus.rememberedScopes` returns the caller's scope choice from their last completed sign-in. The tool contract adds `isToolClientMetadataDocumentUrl`, and `STATION_OAUTH_CLIENT_METADATA_URL` sets an optional deployment-wide metadata-document client ID. The shared MCP module adds an optional `authorizationFetch` transport option and exports `REQUIRES_AUTHORIZATION_FETCH`: a provider carrying that symbol is refused by `createMCPTransport` without `authorizationFetch`.
- 804bf4e: Add the OpenCode native engine Feature Preview (`opencode-native-engine`, off by default). With it on, new OpenCode 2.x chats run on OpenCode's own server (`opencode serve`) instead of ACP. That adds rewind, queued steering, acknowledged approvals, Station tool servers and image attachments, plus recovery after a dropped event stream. When the server's schema is not one Station has verified, or the server cannot start, a chat falls back to ACP with a warning. OpenCode 1.x always uses ACP. Station's approval modes, tool policy and managed `acp` policy govern native chats the same way they govern ACP chats. With the preview off, nothing changes. `station approvals --agent` now also lists an OpenCode Agent's native chats.
- 2d13ace: The legacy terminal listener on the server port + 1 is gone (#3994). The SDK
  no longer exports `fetchTerminalPort`, and `GET /api/system/terminal-port` is
  no longer served; terminals use `TerminalSessionStore` over the same-origin
  `/api/terminal/socket`. The CLI no longer reserves or waits on the server
  port + 1 when it starts an instance.
- 6c886da: `station restart` now lists the agent turns it is about to interrupt before handing the instance to a new core generation, when this device holds a saved credential for that instance. It asks nothing and never delays the restart.
- 2fc7b0d: A supervised Station on a slow or busy host no longer counts its first boot as a crash. A core started while nothing serves (first boot, crash restart, rollback) now has 120 seconds to park instead of the 30 a handoff trial gets, and `--boot-park-timeout-ms` tunes it. A generation that misses its park or readiness deadline is logged by name (`generation 1 did not park within 120000ms (park deadline); ending it`) instead of only as a SIGTERM exit. Missed deadlines still count as failures, and the supervisor now also gives up after `maxFailures` failures in a row with no generation serving between them, so a core that never comes up stops even when long deadlines spread its failures past the failure window. `station build` gives `biome format` 120 seconds per Basis MCP app, scaled by `STATION_LIVENESS_SCALE`, and names the bound when it is exceeded.
- b0fe18d: Terminals survive core server restarts and upgrades under the process supervisor: a shell keeps its process and every line of output across a handoff. Lifecycle journal events from a supervised core name the supervisor that owns the instance, so `station start --lifecycle-journal` (used by dogfood and the end-to-end suite) now runs under the supervisor too.
- 5fd1346: Stop the Station service from restarting a working server or UI process just because the host is busy. When a process keeps missing health checks while it's alive and its port is listening, the supervisor normally runs a confirmation probe after 180 seconds and restarts the process if that fails. If the host is CPU-starved at that point, the supervisor now waits instead, logging the pressure reading it saw. It waits for at most 15 minutes of continuous failure, then confirms and restarts a process that still doesn't answer.

  How pressure is measured depends on the platform:

  - **Linux:** CPU pressure stall information (PSI) of 25% or more over the last minute. In a container with its own cgroup namespace (Docker's default under cgroup v2), its `cpu.pressure` is used instead of the host-wide file.
  - **macOS, or Linux without PSI:** a one-minute load average of 1.5 or more per CPU.
  - **Windows:** neither signal exists, so the 180-second timing is unchanged.

  A process that has answered with another Station's identity during the failure window is never given extra time.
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
- c01c023: Check Tailscale pairing Origin admission before minting offers, describe advertised endpoint reachability accurately, and report actionable Windows scheduled-task startup results. Add sanitized engine startup diagnostics for unavailable sandbox prerequisites and provider models.

## 0.11.0

### Minor Changes

- 5abbeaa: Add public host services for in-process plugins. `useShortcut` registers a shortcut in Station's shortcut registry, where it is listed in the shortcut list and Settings and suppressed under modals. `useShortcutScope` turns on a plugin-owned scope for `when`. `useHost()` provides `clipboard.writeText`, `openExternal` (http and https only), and Station's `prompt` and `confirm` dialogs. `useHostFacts()` returns the pane host's device facts.

  Station refuses plugin shortcuts on the reserved command palette, Settings and shortcut-list chords and on the text-editing chords, registers them only for a verified installed plugin, ranks them below Station's own shortcuts, and namespaces their ids so they cannot replace Station's. Prompt and confirm dialogs name the requesting plugin; `openExternal` refuses URLs with credentials and opens the normalised URL. `useKeyboardShortcut` and `useKeyboardShortcuts` are deprecated in favour of `useShortcut`. `station dev` supplies all four new hooks with the same refusals.
- 463e2e1: Add telemetry producer tokens for external monitoring producers. The CLI gains `station telemetry producers create|list|revoke` and a `--producer=<name>` filter on `station insights get` and `station insights events`. The SDK's `InsightsFilters` and `MonitoringEventFilters` take `producer`, and its Insights response carries `producerActivity` and `applied.producer`, which the `UsageInsights` contract now declares.

### Patch Changes

- b7d8c21: Environment-only product telemetry opt-in (`STATION_PRODUCT_TELEMETRY_ENABLED=true`, legacy `STATION_TELEMETRY_ENABLED=true`, or `STATION_TELEMETRY_TIER=full`) now supplies at most a Lite default, even with a disclosure receipt. Full delivery stops until the operator explicitly chooses Full in config and acknowledges the current disclosure in Settings. Lite sending is not implemented in this foundation. `station telemetry status` and Settings report the environment reason and migration guidance. Existing explicit stored choices still take precedence; DO_NOT_TRACK still forces Off.
- b7d8c21: Reset Full telemetry acknowledgements because the earlier disclosure wording overstated anonymity. Full telemetry is pseudonymous, with a monthly installation hash. Disclosure wording revision 2 participates in the Full acknowledgement hash independently of the data inventory revision used by batches and probes, so existing receipts are stale and saved operator Full choices require acknowledgement of the accurate disclosure before sending resumes.

  Under DO_NOT_TRACK, the disclosure offers Off, Lite, and Full operator choices without acknowledging. Nothing is sent while DNT is active; saving Full leaves it pending and requires confirmation after DNT is removed. Correct the legacy telemetryEnabled schema description and restrict operator Full migration guidance to the operator CLI status line.
- 9285574: Send only completed previous-day Lite aggregates, show first-start notices for CLI and unattended services, and classify telemetry write guards as POST routes so startup coverage succeeds. Unknown channel, distribution and layout-customization facts remain explicit unknowns; version fields use the running build.

  Scope monthly Full IDs to their publisher. Tier-lowering requests can include one fixed-enum reason before applying the lower choice, including Off; standalone feedback requires a recorded lowering within ten minutes. Inline and standalone reasons share a limit of one per publisher per UTC day. DNT suppresses both paths. Coalesce dropped outbox observations and retain independent age and byte bounds.

  Upgrading immediately replaces the permanent `sha256(uuid)` Full `distinct_id` with a per-publisher monthly ID, breaking existing receiver installation continuity without a migration link. Round Full occurrence and admission timestamps down to the minute. Full omits unknown channels and maps beta to preview; Lite retains unknown. Senders validate daily versions as SemVer; receivers retain their configured release lists.

## 0.10.0

### Minor Changes

- b97b819: Support repeatable `station delegate --attach=<path>` for new current-host tasks. Stage files with owner and digest checks, preserve exact bytes in the resolved workspace, and refuse unsupported hosts or over-limit batches instead of dropping files.

  Use coded refusals, release staged bindings and remove workspace files after confirmed pre-effect failure, and retain files for uncertain invocations. Refuse unsupported attachment fields instead of stripping them; pre-check duplicate basenames and cancel CLI stages on failed dispatch.

## 0.9.0

### Minor Changes

- 9e16733: Add explicit source-version requirements to portable delegation with
  `--portable-project`, `--resource`, `--source-commit` and `--attempt-id`.
  Add receiver-local `delegate attempt` lookup for existing grant-bound claims.
  These operations do not transfer files, install dependencies, protect a checkout
  against later writers or retry uncertain execution.

### Patch Changes

- 64d458b: Update the published dependency contracts together. Preserve Surface's reviewed-source `not-chosen` state and gap in Session inventory without inferring answer support, and use the MCP Apps 2 protocol packages in bundled consumers.

  Also update dependency consumers in the private `@kontourai/station-basis-pane` and `@kontourai/station-board-pane` packages. These changes do not request private-package version bumps or tags.
- b7d8c21: Environment-only product telemetry opt-in (`STATION_PRODUCT_TELEMETRY_ENABLED=true`, legacy `STATION_TELEMETRY_ENABLED=true`, or `STATION_TELEMETRY_TIER=full`) now supplies at most a Lite default, even with a disclosure receipt. Full delivery stops until the operator explicitly chooses Full in config and acknowledges the current disclosure in Settings. Lite sending is not implemented in this foundation. `station telemetry status` and Settings report the environment reason and migration guidance. Existing explicit stored choices still take precedence; DO_NOT_TRACK still forces Off.
- b7d8c21: Reset Full telemetry acknowledgements because the earlier disclosure wording overstated anonymity. Full telemetry is pseudonymous, with a monthly installation hash. Disclosure wording revision 2 participates in the Full acknowledgement hash independently of the data inventory revision used by batches and probes, so existing receipts are stale and saved operator Full choices require acknowledgement of the accurate disclosure before sending resumes.

  Under DO_NOT_TRACK, the disclosure offers Off, Lite, and Full operator choices without acknowledging. Nothing is sent while DNT is active; saving Full leaves it pending and requires confirmation after DNT is removed. Correct the legacy telemetryEnabled schema description and restrict operator Full migration guidance to the operator CLI status line.

## 0.8.0

### Minor Changes

- 19aff2a: Add local Skill library inspection and revision-bound experience author review commands. Include a Station-curated attributed Matt Pocock engineering Agent Plugin example with portable dependency materialization and explicit workflow stops.

### Patch Changes

- db816d2: Desktop sidecars and installed services now share one atomic host-owner claim. `claimHostOwner` replaces
  `claimDesktopSidecar` and refuses any other live Desktop sidecar or durable
  service on the home under one registry lock, reaping provably stale sidecar
  records and returning the winning owner. `station service install` reserves the home and records policy before backend
  startup, restoring the prior entry on backend failure. The service supervisor
  refuses missing policy or a live conflicting owner with a readable remedy,
  and stops Station if readiness publication fails. It takes the installer's
  reservation before starting Station. Desktop publishes its spawned child's
  PID/birth before Listening, retaining the fence while a live orphan shuts down.
  Direct server entrypoints remain unfenced; bare container `service run` now
  refuses missing policy and needs an explicit policy-registration lifecycle.
  `removeOwnedInstance` gains `removeWhenOwnerGone`.
- 971eba6: `station plugins list`, `preview`, `install`, `update`, `remove` and
  `registry install` report a request that hit its deadline as a timeout
  instead of claiming Station is not reachable. A timed-out install or update
  now says the write may still have been applied, rather than inviting a
  blind retry. A refused connection is still reported as unreachable.
- c6c7d4d: A request left open by an aborted turn is settled instead of staying pending.
  `@kontourai/station-shared/request-settlement` exports
  `requestIdsSettledByTurnAbort`, the fold the server and the CLI both apply.
  `station approvals list` and `station operate` no longer offer such a request,
  `approvals list` rows carry `requestEventId`, and `approvals respond` and
  `operate` bind a decision to the request event they showed. The contracts
  change is documentation of `request.opened.turnId` and of what a
  `request.resolved` with status `cancelled` or `expired` means.
- 884f77c: `station start --temp-home` and `station fresh --temp-home` no longer fail
  when run by an agent Station spawned. That agent's `TMPDIR` is
  `<home>/tmp/engine-spawn`, so the temporary home either was refused as a
  non-leaf instance path or, under a self-rooted parent home, was admitted into
  a tree the parent reaps by age. A candidate under the `tmp/` tree of
  `STATION_HOME` or the resolved Station root, or one the runtime-home guard
  refuses, is now removed and the home is created under `/tmp/station` instead
  (not on Windows). When that retry is refused too, the error reports both
  refusals. `createStationTempDirSync` accepts an optional `root`.

## 0.7.0

### Minor Changes

- 3ab0959: Run an installed release archive's service through a fixed launcher that
  trials an update and rolls it back when the new version does not start;
  back up and restore the Station home around it (`station service
  update-home`); pass the launcher's context only to the server it supervises;
  and show a launcher-run service's update, including one that needs an
  operator and how to recover it, in `station service status`.
- 519f361: Extend chat contracts and SDK clients with bounded file and conversation references, streamed delivery metadata, tool-purpose projections, and owner-bound workspace checkpoint preview/restore. Add the corresponding CLI checkpoint commands and shared runtime projection fields while preserving existing event and authorization boundaries.
- 4aca094: Add read-only cloud setup preview and AWS EC2 template preparation. Report credential enrollment, workspace review, and unavailable execution handoff explicitly; do not provision resources or transfer authority.
- 4206b09: Compose encrypted workspace import with existing authenticated Project creation and identity read-back. Retain imported bytes and a durable request when registration is uncertain, and document explicit target mapping and reconciliation.
- 7ef36cc: Add enrolled cloud target verification with stable boot observation, redirect refusal, bounded responses and no execution authority transfer.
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
- 4e39225: Add explicit operator-approved device binding to verified Tailscale person identity. Host pairing consent and the local access-approval CLI opt in without changing ordinary device grants, Project membership or wire scopes. Require server acknowledgment so older servers cannot silently approve device access as person binding.
- ce6ec59: Add encrypted, bounded Git workspace packages with shared capture, inspection, and fresh-directory import APIs and cloud CLI commands. Preserve supported staged and uncommitted work without transferring credentials or execution authority. Document self-hosted use, resource limits, and recovery.
- e5dfb04: Add an authenticated SDK and CLI workflow for setting or clearing portable Project execution roots.
- 3a64f5f: Expose portable Project identity export/preparation and explicit destination
  attachment through the CLI, reusing the public identity SDK and receiver validation.
- 687d586: Add explicit account-bound Device approval and guest-only Project view contracts.
  Expose validated Project view APIs while keeping personal full-configuration APIs
  separate. Require deliberate operator approval mode selection in the pairing UI
  and CLI, and retain current account and Project membership as independent access
  requirements. This is a view-only pilot; shared execution and complete guest
  onboarding retain their separate delivery requirements.
- 0c3d60e: Verify restored Git workspace contents through the bounded package codecs and emit a package-bound verification receipt. Check fresh local imports before target Project creation, preserving failed imports for explicit recovery and reporting platform limitations.

### Patch Changes

- 390ea80: Show the supported `--bind-person` option in environment access approval help without advertising it for denial.
- 635043d: `station install <path>` sends back the preview's `gitMetadata`, so a folder
  Station stages without its git metadata (one a proposal names, or one already
  installed that way) installs instead of being refused.
- 9c5c353: `station registry` no longer fails with "Registry install aliases are unavailable" once a registry plugin has been installed, and no longer guesses installed state from local files. The running Station owns installed state; `station registry plugins list` reports it.
- e4d61c8: Wake API initialization readers directly, bound diagnostic telemetry, and separate MCP transport construction from custody while preserving the published API.

  Align plugin preview component and conflict kinds with the emitted layout contract and share those types with server and UI producers.

  Canonicalize newly allocated temporary homes before admission so read-only source observation shares the writer home identity.
- d23831f: Add `station delegate wait <task-id>` — bounded, observation-only completion
  waiting for delegated tasks (#2264). It polls the canonical delegation status
  API until an honest outcome and never dispatches, restarts, approves, or
  interrupts the delegated provider. `--timeout=<seconds>` (default 3600, max
  86400) and `--interval=<seconds>` (default 5, max 3600) are validated before
  any request; each status read is bounded by the remaining wait budget.
  Outcomes are distinguishable via `data.outcome` and delegate-scoped exit
  codes: completed (0), failed/canceled (3), needs-action (4), wait deadline
  with the task still running (5), unknown status (6), observation lost (2),
  Ctrl-C (130). Under `--json` exactly one envelope is printed.
- d0ca944: Correct CLI help for supported option syntax, distribution boundaries, request
  deadlines, and checkpoint limitations. Update package documentation and examples
  to match current exports, hook signatures, build paths, and authorization limits.
  These documentation changes do not implement the separately tracked runtime fixes.
- f6f9497: Add a GCP development target to the shared read-only cloud preview, retaining explicit gaps for provisioning, credentials, and execution transfer. Document the isolated operator-run Compute Engine bootstrap.
- fa6338a: `station delegate status` renders an idle-only turn supervision (no declared
  total budget — Muse's default) as "Turn budget: none declared for this turn"
  plus its idle limit, instead of printing nothing.
- 5570767: Muse turns no longer have a default idle bound (#2269). `TurnSupervisionFacts.idleLimitMs` (contracts) and `DelegatedTaskTurnSupervision.idleLimitMs` (SDK) are now optional and present only when an idle bound was declared for the turn; a Muse turn with no declared bound publishes a declaration with neither `idleLimitMs` nor a total budget. Consumers that read `idleLimitMs` as an always-present number must handle its absence. `station delegate status` prints "Idle limit: none declared for this turn" for such a turn.
- d209461: Keep plugin builds from reinstalling a containing Station workspace. Root-managed
  plugins use the managed dependency bootstrap; standalone nested plugins install
  only into their own directory, preserving the host's lock and dependencies.
- 15a2761: Surface classified provider-plan quota failures in delegate status and
  events (#2265). `DelegatedTaskReason`/`DelegatedTaskEvent` carry the
  serving Station's re-validated bounded facts (plan window,
  provider-reported timezone-less reset text, qualified retry-after only
  when genuinely supplied); `station delegate status` (and `wait`'s summary)
  renders them beneath the fixed guidance line. No retry, model/provider
  switch, or paid fallback is added — the task stays failed and resumable.
- 09bd7e6: Add applied registry-policy and untrusted package-claim contracts, explicit Node signing/digest leaves, and root/dependency trust-review transport. Keep signer fingerprints distinct from publisher identity and preserve offline retained recovery.

  Release the fixed contracts/shared/SDK group together. Shared and CLI dependency floors must include the contracts release containing the new public leaves; unreleased same-version candidate tarballs require an explicit override throughout the consumer graph and do not prove npm availability.
- ae8f5d4: Run every Windows current-user ACL command through one shared runner with one
  120-second budget, sized for a cold or saturated host. The server's local-grant
  secret used 30 seconds and timed out on a loaded Windows runner; the CLI's profile
  store and triage storage had no bound at all. `station start` now fails as soon
  as the server process exits during startup instead of waiting out its readiness
  deadline.

## 0.6.0

### Minor Changes

- d926a67: Expose exact authorized terminal tool-result reads and identity-only Task Keep
  operations through typed clients and CLI commands. Protected reads validate
  Thread projections, withhold stale content, and preserve generic failure states.

## 0.5.0

### Minor Changes

- b118d6e: Command Station Slice B (#1984, #1986, #1991): the CLI now dispatches through a
  Commander program, `station [dir]` (in a TTY) lazily opens a running Station in
  the browser (finding it through the instance registry and the
  `GET /api/system/instance` probe) and offers inline / service / temp-home when
  none is running, `station service` (in a TTY) presents an interactive menu, and
  a one-time short-TTL local-bootstrap token lets that opener hand the local
  browser a paired credential through the URL fragment without any peer-address
  trust.

  Commander is bundled (a devDependency esbuild inlines into `dist/station.mjs`),
  not added to `dependencies`: the published tarball still carries only the
  audited `@napi-rs/keyring` runtime dependency (`bundle.test.ts`). The
  interactive menus use Node's built-in `readline/promises` rather than a new
  prompt dependency, so nothing new reaches the runtime install graph.

## 0.4.0

### Patch Changes

- Updated dependencies [2b01d6a]
  - @kontourai/station-shared@0.4.0
