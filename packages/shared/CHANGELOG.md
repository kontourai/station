# @kontourai/station-shared

## 0.16.0

### Minor Changes

- d7f2dfe: Keep a Session with a missing turn outcome Blocked across restart. Chat
  keeps the partial reply and explains why to check the result before sending
  more work. Use `canonicalTerminalOutcome` from the runtime events contract
  and `currentTurnObservationLoss` from shared runtime event projection to
  interpret the same receipts as Station.
- 01973a7: Explain when a response ended early in live and reloaded chats. Use
  `abortReasonForDisplay` from the conversation-message entry for display.
  The original event keeps its diagnostic reason.
- a82ab74: Say when an engine's login has expired although its status reads signed in:
  `signInExpired` on an engine account and on an Agent, `connectionMayTryAgain`
  for a connection that only another message can clear, and
  `SIGNED_IN_AGAIN_CONTINUE_PROMPT` for work the refusal cut off.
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
- da83828: Work that a restart cut off stays under Needs you until its chat is continued,
  written in or marked done, also after an orderly restart. Opening the chat is not
  enough. The Inbox, Home, the chat, the alert on a phone and `station sessions wait` say
  in the same words whether Station restarted or the agent stopped, before you answered
  or while the work was running. Adds `isRecordedInterruption`,
  `canMarkAttentionItemDone`, `NeedsInputAttentionItem.interrupted`,
  `INTERRUPTION_SENTENCES`, `OrchestrationSessionSummary.interruptedWork` and
  `interruptedTurn.work` in the wait's answer.
- 1cd2ba3: Add `@kontourai/station-shared/page-reload`. `pageReloads(window)` decides about every reload for a missing file that nobody pressed: only when the page itself can be fetched and the caller doesn't hold it back, three times in a run, and then once more when ten minutes are over or the network or the person is back.
- 885be9b: Keep a Project room writable while a paired Station catches up. Review the destination before moving the room, and follow a confirmed move from a signed-in device. The transfer API also supports separately approved Task activation.

  Paired chat handoffs can include a reviewed patch as context. Checkpoint commands now recognize Session IDs containing colons.
- de78c99: `buildPlugin` no longer blocks the process while npm gets a plugin's packages,
  waits up to five minutes, and says why npm failed. It accepts an `NpmRunner`. In
  `dev` mode npm runs again only when `package.json` changed.
- 04e54f7: Read an optional, locally pinned review order with `getWorkReviewSelection`
  in the personal Work map preview. The standard distribution offers “What can
  I unblock?” and minimal omits it. Neither installs a plugin or grants access.
- aca28ff: Preview and copy selected no-code review parts with their attribution. Restore a reviewed local copy through managed plugin installation with Portable setup bundles enabled.
- 6ce4304: A chat says what became of a request also when it is opened later: a command that was
  allowed reads "Allowed", one nobody decided in time "Expired" instead of "Canceled".
  An answered question reads "Answered", because Station does not record who answered.
  `approvalDecidedBy` and `InputRequestRecord.decidedBy` are shown where they are set.
- 6677d25: Station runs more smoothly on a computer without git. On a Mac without Apple's
  developer tools it no longer makes macOS ask to install them; `station doctor`
  says what works without git and no longer fails an installed Station over it;
  and a terminal opens in the first shell the computer has, or says that there is
  none.
- 2c47f7d: A reply that was stopped partway ends with *Canceled*, or a short reason when something else stopped it, instead of the engine's raw word. `station` chat reports it in the same words. `@kontourai/station-shared/runtime-event-projection` exports `stoppedTurnReason` and `TURN_CANCELED_LABEL`.
- 08b23de: Inspect an Agent Plugin review and preview Project-specific Skill, ordering, view and routine choices with `station plugin review`. Inspection leaves the package and Station unchanged.
- 8728ba3: Add native Windows support for private Station room copies, planned moves and transfer controller storage. The Station Fleet preview uses the same room controls on Windows, macOS and Linux.

### Patch Changes

- e9ca102: A scheduled run that needed a tool nobody was there to allow is failed with the
  code `tool_not_allowed` and a sentence a person can read. Its job carries
  `stoppedAtTool` until somebody moves, changes or pauses it or a run works, and
  the attention feed shows it once as `automation-stopped`. `useEditJob` takes
  `changes`, so the place an automation runs in can be changed. Focus that returns
  to an area no longer scrolls the page.
- 635df8a: Going back after a failed update no longer resets separate copies of a cloned
  Project. Work in them stays as you left it.
- 125d4f7: A tool call whose approval was denied, cancelled or retired by its turn's end
  now records when that happened as its `completedAt`, so a settled tool group
  that includes it shows its duration again.
- 125d4f7: Add `ensureStationHomeSchemaAsync`, which waits for the Station home schema lock without blocking the event loop and stops waiting when its abort signal fires.
- 0d9cd00: Station checks its data folder's version without taking a lock when the version is already right, so opening a page forces far fewer writes to disk.
- dcc0da7: The install command says how to get the Nightly while there is no Stable
  release yet, and says that Stable could not be reached when it exists.
- a36c603: An answer that is still streaming stays whole when an earlier turn's
  completion, stop or error arrives late.
- a4140b8: Share the SDK picker and authentication dialog frame with Connect. Dialogs keep keyboard focus inside the active frame, return focus on dismissal and fit the visible viewport when the keyboard opens.
- a82ab74: The home registry names the files of agent requests in Tasks, which are kept per Task now.
- 5646fd1: A tool that is running keeps its connection to the tool server when you save a
  setting that no longer uses that server, or when Station connects it again. A
  server that has been busy for more than ten minutes is asked whether it still
  answers; if it doesn't, new calls get a new connection.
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
- 635df8a: On Windows, `withWindowsPlainAncestors` reports a folder that doesn't exist as `ENOENT`.
- de78c99: Windows can create session groups and show pictures from a Project. Group
  commands now explain when a session result still needs to be saved.
- 3e8867a: On Windows, Station checks the full file ID when adding a picture to a chat.
  Choose a Project folder inside ProgramData instead of ProgramData itself.
- 4fdb40b: Troubleshoot starts on Windows again, and so does `station triage`. They
  refused the folder they had just made for the run.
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
- Updated dependencies [b07750c]
- Updated dependencies [823d358]
- Updated dependencies [bb485af]
- Updated dependencies [21823e1]
- Updated dependencies [6a8a510]
- Updated dependencies [f372f03]
- Updated dependencies [537b66c]
- Updated dependencies [13f33ec]
- Updated dependencies [0d9cd00]
- Updated dependencies [a82ab74]
- Updated dependencies [0267b0c]
- Updated dependencies [1d9889b]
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
- Updated dependencies [9413469]
- Updated dependencies [5a0f306]
- Updated dependencies [e874f7f]
- Updated dependencies [7824fa6]
- Updated dependencies [da83828]
- Updated dependencies [543360a]
- Updated dependencies [6aadfa1]
- Updated dependencies [dcc0da7]
- Updated dependencies [b20b9c8]
- Updated dependencies [0c97966]
- Updated dependencies [a1337c1]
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
- Updated dependencies [885be9b]
- Updated dependencies [3d17023]
- Updated dependencies [a2e23c8]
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
- Updated dependencies [8dc09b5]
- Updated dependencies [f59afbc]
- Updated dependencies [3850193]
- Updated dependencies [69e19c3]
- Updated dependencies [e5838bb]
- Updated dependencies [700433c]
- Updated dependencies [13f33ec]
- Updated dependencies [affcb35]
- Updated dependencies [e025164]
- Updated dependencies [dcc0da7]
- Updated dependencies [0fe1ac1]
- Updated dependencies [a82ab74]
- Updated dependencies [ea22f75]
- Updated dependencies [5fa1433]
- Updated dependencies [12ee6f0]
- Updated dependencies [c191fb9]
- Updated dependencies [c9f3c7a]
- Updated dependencies [de78c99]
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
- Updated dependencies [de78c99]
- Updated dependencies [13f33ec]
- Updated dependencies [7d03f16]
- Updated dependencies [435e890]
- Updated dependencies [441b367]
  - @kontourai/station-contracts@0.16.0

## 0.15.0

### Minor Changes

- c4272d5: A reply the engine stopped at its output limit no longer reads as finished. `OrchestrationSessionSummary.lastTurnCutOff` (`'max-tokens'`) is set while the Session's latest turn completed with `finishReason: 'max-tokens'` and no turn is open after it; `sessionLadderWord` then answers the new `SESSION_STATUS_WORDS.cutOff` ("Cut off") instead of "Done". The runtime-event projection marks that turn's last row with `metadata.turnCutOff`. Claude Code (a `max_tokens` result), ACP agents, the Station agent (an SDK `length` finish), Ollama and Bedrock report an output-limit stop. Codex, Muse Code, OpenCode and Copilot never do: their adapters report only `stop`, `cancelled` or `other`, so their cut-off replies still read "Done". Absent on older hosts.
- 64522c2: Add `isSafeSkillName` and `PROTOTYPE_AFFECTING_KEYS` to `@kontourai/station-shared/setup-import-bounds`, so the server and the Codex import dialog check a skill name by the same rule.
- 91be223: A Session whose turn start may have reached its engine no longer refuses every later message until Station restarts when that engine is observed gone. Contracts add to `@kontourai/station-contracts/orchestration` the refusal codes a send gets while an earlier start blocks it, so clients can say what clears it instead of suggesting a retry: `TURN_START_HELD_CODE` (`turn_start_held`: the next send settles it once the engine is seen to end), `TURN_START_HELD_UNTIL_RESTART_CODE` (`turn_start_held_until_restart`: the engine cannot report ending, so it stays held until the turn ends or Station is restarted) `TURN_START_BUSY_CODE` (`turn_start_busy`: another start has not finished) and `CONVERSATION_PREDECESSOR_ENGINE_LIVE_CODE` (`conversation_predecessor_engine_live`: a continuation refused while the failed predecessor's engine process still runs). Shared adds to `@kontourai/station-shared/runtime-event-projection` `TURN_ENGINE_ENDED_MESSAGE` (the interrupted-turn banner when Station settles such a start at runtime), `TURN_ENGINE_ENDED_CONTINUE_PROMPT` and `turnInterruptedContinuePrompt(reason)` (Continue after that banner does not claim a restart), and `TURN_COMPLETED_AFTER_INTERRUPTION_CODE` (the `runtime.warning` shown when a turn recorded as interrupted completes after all).
- c4272d5: A usage figure nobody reported reads "Not reported" instead of a dash (#5390): `UNREPORTED_MEASUREMENT_TEXT` is now `'Not reported'`, so `formatMeasuredTokens` and `formatMeasuredCostUsd` return it for `undefined`; a reported zero still formats as zero. `enginesReportingTokensSeparately` (in `usage-measurement`) returns the engines a conversation's token figures are listed by when more than one engine reported tokens, and `undefined` when the conversation has a single token total.

  `unreportedMeasurementClasses` and `describeUnreportedMeasurements` now name missing token counts for a `station-memory` view too ("The model did not report token counts for this chat."); its cost and context stay undisclosed, since Station prices and estimates those itself.

  `foldLineageUsageEvents` no longer carries the previous engine's context figure or model past an engine change: both come from the newest run that has one since the last engine change, so they are absent until the new engine reports them. The latest figures now come from the run that holds the newest Session, which matters only when a Session continues a run that is not the last one. The per-Session fold in `usage-fold` is unchanged.
- 7c54e90: Add the Project brief, Project memory and Project usage, behind the `project-coordination` Feature Preview. Contracts add `@kontourai/station-contracts/project-session-context` (the brief and memory note shapes, their limits and parsers, and `composeProjectSessionContext`, the one composer of what a new Session in a Project starts from), `ProjectConfig` `goal`, `instructions`, `coordinatorEffort`, `taskModel`, `taskProviderId` and `taskEffort`, the `PROJECT_SESSION_CONTEXT_METADATA_KEY` and `PROJECT_SESSION_CONTEXT_COMPOSED_METADATA_KEY` reserved metadata keys, `projectBrief` and `projectMemory` context-injection blocks, a `project` usage grouping with `projectSlug` attribution, `projectUsageTotals`, and the `PROJECT_MEMORY_FULL_CODE` (`project_memory_full`) refusal, mapped in `PROVIDER_FAILURE_KINDS` to the non-retryable `conflict` kind. Shared's turn provenance fold reads the Project context a turn carried on every engine. The SDK adds Project memory clients (`listProjectMemory`, `getProjectMemoryNote`, `createProjectMemoryNote`, `updateProjectMemoryNote`, `deleteProjectMemoryNote`) and a `projectSlug` usage rollup filter.
- d4233c3: Pull request agent feedback that needs a person shows in Needs you. Contracts add the `pull-request-feedback` attention item (`PullRequestFeedbackAttentionItem`), `cap` and `at` on a paused feedback status, and a `pull-request-feedback` client-origin sender so the delivered message is labelled as Station's. The SDK adds `turnOffPullRequestFeedback` and exports the new item type. Shared ranks the `pull-request-feedback` notification category as needing input.
- 5aaabc0: Remove `streaming` and `ui.quickPrompts` from the Agent authoring type and schema. Remove those keys from new definitions. Existing files still open with their bytes intact, and the next save writes the current shape. Agent guidance import and export omit both fields. Layouts can continue passing `AgentQuickPrompt` to `onLaunchPrompt`.
- 9b2ecff: A `model.rerouted` transcript marker part now carries `modelReroute` (`sessionId`, `turnId` when the engine named the turn, and `scope`), so a reader can tell which turn ran on another model than it asked for without parsing the marker text. A subagent's reroute carries none. The marker text is unchanged.
- c4272d5: A conversation that changes engine keeps each engine's usage (#5389). Folding the whole lineage as one stream let an engine that reports a running total (Codex) replace what a per-turn engine (Claude Code) had counted.

  `foldLineageUsageEvents` (new subpath `@kontourai/station-shared/usage-lineage-fold`) folds Sessions into runs (for Codex, Sessions on the same recorded native thread; for other engines, consecutive Sessions of the engine) and combines the runs per engine into `LineageUsageAggregate.engines` (`EngineUsageAggregate`). The per-Session fold in `usage-fold` is unchanged. The conversation stats response gains `engines` (`ConversationEngineUsage`, validated by `parseConversationStatsResponse`, which refuses an engine listed twice or more than `CONVERSATION_STATS_ENGINES_MAX` rows; `reportsEngineTokens` is the shared "reported tokens" predicate). When more than one engine reported tokens, the response's own token figures are absent rather than a sum across engines; turns, tool calls and costs (per unit) stay conversation-wide. A single-engine conversation gains its one `engines` row; its figures change only where a Codex successor ran on a new native thread, whose total now adds to the earlier thread's instead of replacing it.

### Patch Changes

- 9b2ecff: Approval choices share one layout. `approvalDecisionLayout` splits an approval's decision body into Allow once, Deny and the session grants the request offered, and `APPROVAL_SESSION_GRANTS_MENU_LABEL` ("Allow for this session") names the menu that holds those grants. The one-call option's label is now "Allow once".
- ee46eed: `projectRuntimeEventsToMessages` stamps the interrupted-turn notice with its
  event's time when the notice closes a turn that was still open (a turn that
  ended in `runtime.error`). The notice had no `metadata.timestamp` in that case,
  so readers that order rows by time placed it after every later turn.
- 64522c2: A scaffolded plugin's README says to install it from Apps › Library → Install
  plugin, where Station now manages installed plugins.
- d70bfec: Use the packaged native process identity helper on Windows desktop to avoid cold PowerShell startup failures after updates. Desktop startup retries its own parent identity with a bounded budget while preserving short, fail-closed checks of foreign lock owners.
- Updated dependencies [d8def70]
- Updated dependencies [c4272d5]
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
- Updated dependencies [48f7b36]
- Updated dependencies [ec227ca]
- Updated dependencies [9b2ecff]
- Updated dependencies [9294965]
- Updated dependencies [b7f8c61]
- Updated dependencies [3475cd8]
- Updated dependencies [91be223]
- Updated dependencies [610296d]
- Updated dependencies [64522c2]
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
- Updated dependencies [5aaabc0]
- Updated dependencies [47a181c]
- Updated dependencies [f8791cd]
- Updated dependencies [9b2ecff]
- Updated dependencies [1d0dbf5]
- Updated dependencies [610296d]
- Updated dependencies [ea9ce36]
- Updated dependencies [a67e849]
- Updated dependencies [b3f8383]
- Updated dependencies [3ae3285]
- Updated dependencies [1b5f643]
- Updated dependencies [c4272d5]
- Updated dependencies [3ae3285]
- Updated dependencies [b9cc026]
  - @kontourai/station-contracts@0.15.0

## 0.14.0

### Minor Changes

- 3096837: Add the `chat-host-images` contract subpath and the `content.host-images` canonical runtime event: a settled turn's map from each host image path its reply named to the attachment Station stored, or to the reason it did not keep it. `projectRuntimeEventsToMessages` now carries that map on the turn's assistant rows as `metadata.hostImages`. Engines cannot emit the event (`ProviderRuntimeEvent` excludes it).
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
- 5f88fb5: Add author-private knowledge root metadata and include it in root identity.
  Project knowledge discovery excludes author-private roots.
  Index providers may declare root-revision support; Station requires it for rebuilds and migrations coordinated with a revision-capable store.
- b0fe18d: Terminals survive core server restarts and upgrades under the process supervisor: a shell keeps its process and every line of output across a handoff. Lifecycle journal events from a supervised core name the supervisor that owns the instance, so `station start --lifecycle-journal` (used by dogfood and the end-to-end suite) now runs under the supervisor too.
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

### Patch Changes

- e66dc90: Keep independent-review polling alive until it settles and release its abort listener after each poll. Operating-state, task-graph, attention, work-item and task-memory requests now reject with `StationHttpError` (status and code) instead of a parse error when a reply is refused or is not JSON. `useNotifications().dismiss` rejects when the server refuses, `AutoSelectModal` resets its selection when the query changes, and the terminal view ends a scrollbar drag on cancel and no longer re-renders for unchanged frames. Station Shared adds a `base64url` encoder that the SDK and Connect now share.
- 56b934a: Expose launch-bound workload exit observations so engines can report confirmed memory exhaustion after scope cleanup.
- 59d043f: Recognize UTC date-based Nightly versions when comparing native clients with
  portable servers and displaying the server's build date. Preserve legacy
  day-counter version support.
- fa98d8a: Forward connected OAuth MCP accounts to Claude Code and Codex through a loopback proxy with session-and-server-scoped credentials. Keep remote tokens in Station, coordinate refresh across clients, and surface sign-in refusals before launch and during tool use.
- a4b0d97: Add `configureHttpKeepAlive` to `@kontourai/station-shared/http-upload`. The API listener and the CLI's serialized UI listener now hold an idle connection for 65 seconds instead of Node's default 5, so a client that polls reuses its connection instead of opening a new one, and a reverse proxy with a 60-second idle limit closes its upstream connection before Node does.
- 2930dfa: Use Needs input for blocking forms across session status displays and share input-request classification, preserving plan decisions as approvals.
- a4b0d97: Add `@kontourai/station-shared/visual-viewport`, one visual viewport subscription per window that reads the geometry once per frame for every subscriber. The SDK's `AutoSelectModal` and Connect's connection manager modal now read it too, so inside the Android shell they size to the visible height above the keyboard like the app's own dialogs.

  Add `@kontourai/station-shared/strict-indexeddb`, the strict-durability single-store IndexedDB transaction that Connect's broker routing grant storage and the app's relay credential custody now share instead of each carrying a copy.
- a4b0d97: Add `@kontourai/station-shared/ui-document-policy`: the content-hashed build asset pattern and the document Content-Security-Policy that the UI listener and the web service worker both apply, so offline caching and the offline shell policy follow the listener's rules.
- Updated dependencies [a12f054]
- Updated dependencies [4350458]
- Updated dependencies [e59354d]
- Updated dependencies [5490494]
- Updated dependencies [f623932]
- Updated dependencies [3096837]
- Updated dependencies [812a228]
- Updated dependencies [68e6f96]
- Updated dependencies [027f81a]
- Updated dependencies [8643534]
- Updated dependencies [e057f3b]
- Updated dependencies [e057f3b]
- Updated dependencies [fa98d8a]
- Updated dependencies [c3d34d4]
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
- Updated dependencies [7c2bfae]
- Updated dependencies [a729cf4]
- Updated dependencies [2930dfa]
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
- Updated dependencies [850cb7f]
- Updated dependencies [c01c023]
- Updated dependencies [e057f3b]
  - @kontourai/station-contracts@0.14.0

## 0.13.0

### Patch Changes

- 28a4592: Let the Station server apply owned workload resource limits to child processes and local MCP transports while preserving standalone SDK launch behavior.
- Updated dependencies [7a06761]
- Updated dependencies [69ada7f]
- Updated dependencies [69f1aea]
- Updated dependencies [69ada7f]
- Updated dependencies [cdf8b56]
- Updated dependencies [cdf8b56]
  - @kontourai/station-contracts@0.13.0

## 0.12.1

### Patch Changes

- @kontourai/station-contracts@0.12.1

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
- 3262dd0: `ensureStationHomeSchemaSync` accepts a test-only `targetVersion` hook beside the existing `migrations` hook, so tests can drive a real home migration through the gate. Production behavior is unchanged.
- 3262dd0: The lifecycle journal accepts the `stdout_epipe`, `supervisor_drain`, and `supervisor_disconnect` shutdown reasons, exported with the others as `LIFECYCLE_SHUTDOWN_REASONS`, instead of rejecting the event, and `classifyLifecycleExit` reports the two supervisor reasons as `supervisor_drain` and `supervisor_disconnect` rather than a crash; a non-zero exit after a supervisor drain is still a crash.
- 9285574: Send only completed previous-day Lite aggregates, show first-start notices for CLI and unattended services, and classify telemetry write guards as POST routes so startup coverage succeeds. Unknown channel, distribution and layout-customization facts remain explicit unknowns; version fields use the running build.

  Scope monthly Full IDs to their publisher. Tier-lowering requests can include one fixed-enum reason before applying the lower choice, including Off; standalone feedback requires a recorded lowering within ten minutes. Inline and standalone reasons share a limit of one per publisher per UTC day. DNT suppresses both paths. Coalesce dropped outbox observations and retain independent age and byte bounds.

  Upgrading immediately replaces the permanent `sha256(uuid)` Full `distinct_id` with a per-publisher monthly ID, breaking existing receiver installation continuity without a migration link. Round Full occurrence and admission timestamps down to the minute. Full omits unknown channels and maps beta to preview; Lite retains unknown. Senders validate daily versions as SemVer; receivers retain their configured release lists.

### Patch Changes

- b7d8c21: Reset Full telemetry acknowledgements because the earlier disclosure wording overstated anonymity. Full telemetry is pseudonymous, with a monthly installation hash. Disclosure wording revision 2 participates in the Full acknowledgement hash independently of the data inventory revision used by batches and probes, so existing receipts are stale and saved operator Full choices require acknowledgement of the accurate disclosure before sending resumes.

  Under DO_NOT_TRACK, the disclosure offers Off, Lite, and Full operator choices without acknowledging. Nothing is sent while DNT is active; saving Full leaves it pending and requires confirmation after DNT is removed. Correct the legacy telemetryEnabled schema description and restrict operator Full migration guidance to the operator CLI status line.
- 1b2d885: Export `TURN_COMPLETION_NOTIFICATION_SOURCE`, the `source` (and envelope `source.subsystem`) of the notification records Station writes when an agent's turn finishes, stops or fails, so clients can tell those records from other writers'.

  Export `OPENED_NOTIFICATION_QUERY_PARAM`, the query parameter a Web Push or desktop alert's open link carries to name the record it opens, so the client that loads the link can mark that record read.

  `isRelativeStationPath` also refuses a path whose dot segments (plain or percent-encoded, any case) normalize to `//host` or off the Station origin, such as `/..//host` or `/%2e%2e//host`. It also refuses a fragment and a link that carries `openedNotification` (only the server's OS-alert links name a record to mark read).
- Updated dependencies [d6f77de]
- Updated dependencies
- Updated dependencies [32f4bb5]
- Updated dependencies [90be0c7]
- Updated dependencies [7ed702d]
- Updated dependencies [0742389]
- Updated dependencies [9088572]
- Updated dependencies [9285574]
- Updated dependencies [463e2e1]
- Updated dependencies [1b2d885]
  - @kontourai/station-contracts@0.12.0

## 0.11.0

### Minor Changes

- b97b819: Support repeatable `station delegate --attach=<path>` for new current-host tasks. Stage files with owner and digest checks, preserve exact bytes in the resolved workspace, and refuse unsupported hosts or over-limit batches instead of dropping files.

  Use coded refusals, release staged bindings and remove workspace files after confirmed pre-effect failure, and retain files for uncertain invocations. Refuse unsupported attachment fields instead of stripping them; pre-check duplicate basenames and cancel CLI stages on failed dispatch.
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

- 822331d: Remove an internal planning label ("Phase 4a") from two AGENTS.md
  portability messages. The omitted-field warning and the missing export block
  error otherwise read the same.
- 99c843d: Classify shared pull request guides as Station home state so backups and update rollback retain their versioned stored guides.
- Updated dependencies [9b1c96b]
- Updated dependencies [9e9d0ff]
- Updated dependencies [b97b819]
- Updated dependencies [2bd9640]
- Updated dependencies [8d1d328]
- Updated dependencies [f94583e]
- Updated dependencies [2bd9640]
  - @kontourai/station-contracts@0.11.0

## 0.10.0

### Patch Changes

- 64d458b: Update the published dependency contracts together. Preserve Surface's reviewed-source `not-chosen` state and gap in Session inventory without inferring answer support, and use the MCP Apps 2 protocol packages in bundled consumers.

  Also update dependency consumers in the private `@kontourai/station-basis-pane` and `@kontourai/station-board-pane` packages. These changes do not request private-package version bumps or tags.
- b7d8c21: Reset Full telemetry acknowledgements because the earlier disclosure wording overstated anonymity. Full telemetry is pseudonymous, with a monthly installation hash. Disclosure wording revision 2 participates in the Full acknowledgement hash independently of the data inventory revision used by batches and probes, so existing receipts are stale and saved operator Full choices require acknowledgement of the accurate disclosure before sending resumes.

  Under DO_NOT_TRACK, the disclosure offers Off, Lite, and Full operator choices without acknowledging. Nothing is sent while DNT is active; saving Full leaves it pending and requires confirmation after DNT is removed. Correct the legacy telemetryEnabled schema description and restrict operator Full migration guidance to the operator CLI status line.
- Updated dependencies [64d458b]
- Updated dependencies [7fda30b]
- Updated dependencies [e1c6c47]
- Updated dependencies [c5a8aa3]
- Updated dependencies [9f4aab6]
- Updated dependencies [5c42047]
  - @kontourai/station-contracts@0.10.0

## 0.9.0

### Minor Changes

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
- 2451a89: New `./display-text` subpath: the display form approval surfaces show
  untrusted text in. It provides:

  - `displayText` (invisible format characters removed, controls turned into
    spaces, one line), `displayLines`, `displayJoinedLines` and
    `displayMultilineText`;
  - `boundedJoinedLines` and `boundedDisplayText` (lines kept apart with " ⏎ ",
    "…" on a cut, and "(+N lines)" for lines a cut hides);
  - `compactDisplaySource`, `truncateDisplay` and `displayLength` (code points).

  Also a new `./display-reveal` subpath, kept apart so an entry bundle that
  only needs the display form does not carry it:

  - `revealHiddenCharacters`, `revealHiddenCharactersText`,
    `hasHiddenCharacters` and `hiddenCharacterToken`, for raw views that show a
    hidden character as a «U+XXXX» token instead of applying it.

  `toolRequestPreview` and `toolRequestDisplayName` now return that display
  form:

  - Bidi controls, zero-width and other invisible characters are removed, and
    C1 controls become spaces.
  - A multi-line value keeps its lines apart with " ⏎ " instead of a space.
  - Padding (runs of spaces, blank lines, invisible characters) no longer
    pushes later text past the cut.
  - A cut always ends in "…", followed by "(+N lines)" when whole lines are
    hidden.
  - Truncation is by code point.
- 53f9482: Say which requests a tool-level allowance may answer (#2933).
  `tool-request-preview` adds `toolRequestIsPlainCall`, true only for the `tool`
  and `edit-mode` session grants, and `toolRequestIsPlanExit`, which also treats
  an ACP `switch_mode` tool kind as a plan exit, and `toolRequestNeedsPerson`,
  true for a plan exit or a harness question (`AskUserQuestion`). `ToolRequestGrantInput` gains an
  optional `toolKind`, read from a payload's `toolKind`, and such a request offers
  no session grant. Station uses them so an agent's `tools.autoApprove` pattern
  never answers an escalation or a plan exit. On Claude Code and ACP a broad
  pattern therefore no longer covers escalations: a headless run that reaches one
  waits on an approval request, and a delegated child that cannot grant approvals
  is denied the call at once. An ACP plan exit answered "for this session" is
  sent as the agent's allow-once option, so its `allow_always` option (such as
  "yes, and auto-accept edits") is not reachable from a session answer.
- 31cac46: Add `ATTACHMENT_INPUT_UNSUPPORTED_CODE` for a send refused because the engine
  cannot take its attachments, `ComposerImageSupport.caveat` for an attach-time
  note when image support is unconfirmed (with the `modelSupportVaries` input),
  and `TurnStartedEvent.steerInterruptedRun` for a steer delivered by stopping the
  running step. The runtime event projection now splits a turn at a steer.
- d48225d: Treat Claude Code's known escalation signals as asks that always prompt
  (#2932). `ToolRequestGrantInput` gains optional `toolInput`, `decisionReason`,
  `suppressAlwaysAllowRule`, `defaultToNo` and `requiresUserInteraction`, and
  `toolRequestSessionGrantFromPayload` reads them from a `request.opened`
  payload. A request escalates, so neither a tool grant nor
  `toolRequestIsPlainCall` covers it, when its input sets
  `dangerouslyDisableSandbox: true`, its `decisionReason` is exactly
  `dangerouslyDisableSandbox`, `requiresUserInteraction` or the MCP organization
  ceiling, or any of the three flags is true. A `SandboxNetworkAccess` request,
  and one flagged `suppressAlwaysAllowRule`, offers no session grant. Bash safety
  checks and plain ask rules still carry no signal and are not covered.
  Agent SDK 0.3.278 forwards `suppressAlwaysAllowRule` and `defaultToNo`, so
  those two apply now; `requiresUserInteraction` applies once an SDK forwards it.
- c7a394e: Read Claude Code's structured ask reason when deciding what a tool-level
  allowance may answer (#2932). `tool-request-preview` adds `claudeAskEscalates`
  and the `ClaudeAskReason` type, `ToolRequestGrantInput` gains an optional
  `claudeAsk`, and `toolRequestSessionGrantFromPayload` reads it from a
  `request.opened` payload. A Claude ask escalates, so neither a tool grant nor
  `toolRequestIsPlainCall` covers it, when `classifierApprovable` or a
  `decisionReasonCode` is set; when its reason type is anything but `other` or
  `subcommandResults`; when type `other` carries any reason but `This command
  requires approval`; when a `subcommandResults` ask is not on Bash (every
  PowerShell ask) or carries a `matchedAskRule` or any `decisionReason` text;
  when a Bash or PowerShell ask carries no reason type; or when `claudeAsk` is
  present but is not an object (`null`: the engine's request was not read).
  Any other ask with no reason type, and a request with no `claudeAsk` at all
  (another engine), is judged as before. Station's Claude sessions therefore
  prompt for safety checks, ask rules on a single command, sensitive-file
  edits and every PowerShell ask, under a session grant and under an agent's
  `tools.autoApprove`. A chained Bash command with no safety check is still
  answered by a grant. When more than one part needs approval, an ask rule on
  the chain or on one of its parts, a write or delete outside the working
  directories in an `&&` or `;` chain or behind a pipeline's redirect, and a
  part's warning that is not a safety check are not visible on the engine's
  request, as before this change.
- f98bffd: Clients now state their client API protocol in `X-Station-Client-Protocol`
  (`CLIENT_PROTOCOL_HEADER`, parsed by `readClientProtocolHeader`). A host
  refuses a protocol below its advertised `minClientProtocol` with HTTP 426
  `client_protocol_unsupported` and a malformed header with 400
  `client_protocol_invalid`; an absent header reads as protocol 1. The SDK
  request seam sends the header where no CORS preflight can refuse it
  (`@kontourai/station-shared/client-protocol`).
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
- 24205de: Export `validateWorkspacePackagePaths` from `@kontourai/station-shared/workspace-package` so registry acquisition can reuse the workspace codec's portable filename and path collision validation.
- 301fc96: Add explicitly granted remote-access management, typed relay invitation controls, and bounded native account proof support for IAM-authorized access changes.

  Publish the native relay link codec through Shared, preserving the Connect compatibility export.
- c6c7d4d: A request left open by an aborted turn is settled instead of staying pending.
  `@kontourai/station-shared/request-settlement` exports
  `requestIdsSettledByTurnAbort`, the fold the server and the CLI both apply.
  `station approvals list` and `station operate` no longer offer such a request,
  `approvals list` rows carry `requestEventId`, and `approvals respond` and
  `operate` bind a decision to the request event they showed. The contracts
  change is documentation of `request.opened.turnId` and of what a
  `request.resolved` with status `cancelled` or `expired` means.
- fac321f: Add host-observed installed visual Skill experience identity and inventory contracts,
  and export the shared inert definition reader used by author builds and runtime inventory.
  Inventory availability follows exact package admission and current Skill precedence;
  this does not authorize execution or render a guided workflow.
- 6601a65: Add inert visual Skill experience declarations and a versioned authoring contract.
  Portable author builds validate referenced definitions and bundled Skill digests;
  installed experience execution and rendering use their separate plugin admission
  and canonical Session owners.
- 19aff2a: Add local Skill library inspection and revision-bound experience author review commands. Include a Station-curated attributed Matt Pocock engineering Agent Plugin example with portable dependency materialization and explicit workflow stops.
- fac321f: Add validated visual skill inventory/session clients and React Query hooks, plus source-bound foreground start preflight and shared inert input parsers. Validate with the canonical wire reader only after a successful feature response. `sendExecutionMessageWithInventory` runs the start preflight with a caller-supplied inventory reader. Provide the opt-in workspace-pane producer for host-bound reads, canonical question answers and unsent stage preparation with pinned invocation preconditions.

### Patch Changes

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
- 306ebf4: Add optional `clientInputId` to turn steering and an explicit indeterminate
  result so acknowledgement retries preserve one engine invocation. Add a
  per-device Return preference. Preserve nonterminal retry errors in the runtime
  transcript projection instead of treating them as failed turns.
- 2d235b6: Publish retained-source statistics and measurement coverage types, conservative observation allocation, and authority-scoped station operator usage queries. Keep unknown attribution and measurements explicit.

  Expose separate station-usage-query and usage-rollup-query entries so lazy usage views can avoid startup analytics coupling while preserving existing root exports.
- 884f77c: `station start --temp-home` and `station fresh --temp-home` no longer fail
  when run by an agent Station spawned. That agent's `TMPDIR` is
  `<home>/tmp/engine-spawn`, so the temporary home either was refused as a
  non-leaf instance path or, under a self-rooted parent home, was admitted into
  a tree the parent reaps by age. A candidate under the `tmp/` tree of
  `STATION_HOME` or the resolved Station root, or one the runtime-home guard
  refuses, is now removed and the home is created under `/tmp/station` instead
  (not on Windows). When that retry is refused too, the error reports both
  refusals. `createStationTempDirSync` accepts an optional `root`.
- 112beed: Add optional durable source sequence to usage receipts. Reconcile sparse cumulative observations in source order and transfer deduplicated logical receipts within the aggregate bound.
- 67f8927: Follow literal Skill calls in bundled references outside the entry Skill directory.
  Called Skills and their bytes participate in dependency inspection and source
  review, while missing calls remain named gaps and reference cycles stay bounded.
- Updated dependencies [59ff630]
- Updated dependencies [31cac46]
- Updated dependencies [c2c67c2]
- Updated dependencies [7899c97]
- Updated dependencies [31cac46]
- Updated dependencies [300a272]
- Updated dependencies [c95a288]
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
- Updated dependencies [8396b7b]
- Updated dependencies [91ec8af]
- Updated dependencies [91ec8af]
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
- Updated dependencies [971eba6]
- Updated dependencies [f75829f]
- Updated dependencies [a097632]
- Updated dependencies [112beed]
- Updated dependencies [fac321f]
- Updated dependencies [fac321f]
- Updated dependencies [6601a65]
  - @kontourai/station-contracts@0.9.0

## 0.8.0

### Minor Changes

- d326e74: Add the React-free `@kontourai/station-sdk/agent` authoring and execution entry point, reusing canonical Station client operations. Keep plug-in UI on existing exports and document how a plug-in distributes an Agent that headless callers can execute.
- 3ab0959: Let a client check for and apply an update to a Station installed from a
  prebuilt release archive. The update status reports the `archive` and
  `archive-service` install kinds with the running and newest verified release,
  and a launcher-run service's update progress (`ServiceUpdateProgress`), read
  with `requestServiceUpdateProgress` or `useServiceUpdateProgressQuery`. The
  shared package adds `prebuilt-archive` and `service-launcher-protocol`
  subpaths for the archive and service-launcher facts the CLI and server share.
- 519f361: Extend chat contracts and SDK clients with bounded file and conversation references, streamed delivery metadata, tool-purpose projections, and owner-bound workspace checkpoint preview/restore. Add the corresponding CLI checkpoint commands and shared runtime projection fields while preserving existing event and authorization boundaries.
- ae258f0: Say what an approval's "for this session" answer grants (#2915, #2916).
  `tool-request-preview` adds `toolRequestSessionGrant` and
  `toolRequestSessionGrantFromPayload`, which compute a
  `ToolRequestSessionGrant` (`tool`, `edit-mode`, `read-folder`, `folder` or
  `none`) from a request's tool name, suggestions, blocked path and matched ask
  rule, and from the engine's permission mode (a file edit in `plan` or
  `bypassPermissions` offers none). It also adds
  `sessionGrantPermissionUpdates`, which returns the suggestions each grant
  forwards, and `directoryPermissionUpdateKind`.
  `toolRequestGrantLabel(toolName, grant)` now takes the grant as a required
  second argument and returns `undefined` when no session grant is offered.
  Callers that passed only a tool name must compute the grant first. The
  conversation `MessagePart` gains an optional `approvalSessionGrant`, set by
  the runtime event projection on a part bound to an open request.
- 4aca094: Add read-only cloud setup preview and AWS EC2 template preparation. Report credential enrollment, workspace review, and unavailable execution handoff explicitly; do not provision resources or transfer authority.
- 8d785cf: Add a versioned transport-only Station connection binding and maintained-JOSE
  signing/one-shot verification helpers. These proofs bind an independently
  approved signing key to one client challenge, enrollment generation, certificate
  pair and exact connection descriptions; they do not grant application access.
- 96290b2: Add the Device-local connection trust record and public-key validation helpers
  for independent approval, generation-checked rotation and retained revocation.
  These describe endpoint trust only and grant no account or Project access.
- 1344781: Record recovery-from-copy provenance atomically with an offline home restore. Show the snapshot time and explicit absence of transferred execution authority in CLI and JSON output, and expose a bounded read-only recovery-record reader.

  Expose a host-scoped system-status disclosure and show a persistent browser recovery notice with snapshot time and explicit authority limits.
- ad2f0d3: Add the Muse background-work codes: `MUSE_LINGERING_CHILD_REAPED_CODE` and `MUSE_HELD_TURN_UNFINISHED_CODE` (`runtime.warning` codes for a held Muse turn's unreported background work), and `MUSE_TURN_SLOT_RELEASING_CODE` (a retryable send refusal while the previous Muse process is still exiting). Document that an adapter may suspend a turn's declared `idleLimitMs`.

  The runtime-event projection now reconciles `turn.completed.outputText` against ALL text the turn emitted, as the live chat path already does: an equal text adds nothing, and a strict extension appends only the missing suffix. This changes how reloaded transcripts render for more than Muse, in each case to match what the live view showed:

  - Muse, Codex and station-agent turns whose `outputText` is the whole turn's text no longer repeat the text written before a tool (or across several tool segments) in the final paragraph.
  - Turns with reasoning between text segments (thinking-interleaved Claude) no longer repeat the text before the reasoning.
  - When `outputText` extends the streamed text only by a trailing suffix (a coincidental prefix, text reported only at the terminal, or a trailing newline), that suffix is now appended rather than dropped.

  Turns whose `outputText` is only the final answer (Claude without interleaved reasoning) render as before.
- 0a73a73: `observePluginTreeAsync` can also report, from the same walk, the digest of a
  tree with some named entries left out. `PluginInstallConsent` gains an optional
  `gitMetadata: 'excluded'`, echoing a preview that staged the source without its
  git metadata so the install stages it the same way.
- ce6ec59: Add encrypted, bounded Git workspace packages with shared capture, inspection, and fresh-directory import APIs and cloud CLI commands. Preserve supported staged and uncommitted work without transferring credentials or execution authority. Document self-hosted use, resource limits, and recovery.
- 9c5c353: Remove `outcomeFirstAllQuietHeadline` from `@kontourai/station-shared/notification-priority`. No Station surface read it; callers that composed an all-quiet headline should inline the two strings.
- 09bd7e6: Add applied registry-policy and untrusted package-claim contracts, explicit Node signing/digest leaves, and root/dependency trust-review transport. Keep signer fingerprints distinct from publisher identity and preserve offline retained recovery.

  Release the fixed contracts/shared/SDK group together. Shared and CLI dependency floors must include the contracts release containing the new public leaves; unreleased same-version candidate tarballs require an explicit override throughout the consumer graph and do not prove npm availability.
- 08370b2: Resolve Windows PowerShell by its System32 path for process-birth probes, give the
  lock's own-process lookup the Windows cold-start budget, and name the failed probe
  in lock errors. Removes `resolveProcessBirthFingerprint` (`./lifecycle-events`) and
  `WINDOWS_OWN_PROCESS_BIRTH_ATTEMPTS` (`./process-identity`), which nothing used;
  `ownProcessBirthProbeSchedule` now owns the retry schedule.
- 0c3d60e: Verify restored Git workspace contents through the bounded package codecs and emit a package-bound verification receipt. Check fresh local imports before target Project creation, preserving failed imports for explicit recovery and reporting platform limitations.

### Patch Changes

- b8417e5: Add bounded newest-first conversation history hydration and recover complete terminal text from a retained suffix. Expose full saved Station addresses and host-owned native profile editing without forwarding credentials to a changed origin.
- e4d61c8: Wake API initialization readers directly, bound diagnostic telemetry, and separate MCP transport construction from custody while preserving the published API.

  Align plugin preview component and conflict kinds with the emitted layout contract and share those types with server and UI producers.

  Canonicalize newly allocated temporary homes before admission so read-only source observation shares the writer home identity.
- d0ca944: Correct CLI help for supported option syntax, distribution boundaries, request
  deadlines, and checkpoint limitations. Update package documentation and examples
  to match current exports, hook signatures, build paths, and authorization limits.
  These documentation changes do not implement the separately tracked runtime fixes.
- f6f9497: Add a GCP development target to the shared read-only cloud preview, retaining explicit gaps for provisioning, credentials, and execution transfer. Document the isolated operator-run Compute Engine bootstrap.
- d209461: Keep plugin builds from reinstalling a containing Station workspace. Root-managed
  plugins use the managed dependency bootstrap; standalone nested plugins install
  only into their own directory, preserving the host's lock and dependencies.
- ae8f5d4: Resolve PowerShell 7 at its standard install path (`%ProgramFiles%\PowerShell\7\pwsh.exe`)
  before PATH for the own-process birth probe's retry, so a cold Windows PowerShell start
  on a minimal PATH no longer leaves the retry with nothing to launch.
- ae8f5d4: Run every Windows current-user ACL command through one shared runner with one
  120-second budget, sized for a cold or saturated host. The server's local-grant
  secret used 30 seconds and timed out on a loaded Windows runner; the CLI's profile
  store and triage storage had no bound at all. `station start` now fails as soon
  as the server process exits during startup instead of waiting out its readiness
  deadline.
- Updated dependencies [4f19d35]
- Updated dependencies [3ab0959]
- Updated dependencies [74af29e]
- Updated dependencies [058376c]
- Updated dependencies [e172b3d]
- Updated dependencies [519f361]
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
- Updated dependencies [0c3d60e]
  - @kontourai/station-contracts@0.8.0

## 0.7.0

### Patch Changes

- Updated dependencies [1fc735a]
- Updated dependencies [5cb0aaa]
- Updated dependencies [3f6b3c2]
  - @kontourai/station-contracts@0.7.0

## 0.6.0

### Patch Changes

- 4dfc08a: Expose declared provider prompt-cache inclusivity and cache-aware total helpers, which distinguish absent cache measurements from reported zeroes and refuse unverified sums.
- 6905e5f: Publish the bounded, cache-authority-aware usage receipt rollup fold.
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

### Patch Changes

- 0602467: Portable integration exports now explicitly distinguish ordinary legacy
  credentials, which `--include-secrets` writes as plaintext, from secret-binding
  references and binding-backed credentials, which never export.
- 737e343: `build`: load esbuild lazily, and stop assuming a `packages/` directory exists.

  `buildPlugin` now resolves esbuild through `await import('esbuild')` at the top
  of a layout-plugin build instead of a module-level static import, and reports a
  named, actionable error when it is absent. Nothing about the exported API
  changes — `buildPlugin` was always async — but consumers that only ever read
  config or parse manifests no longer pull esbuild's per-platform native binary
  (~9.9 MB unpacked) into their load path or their install. `@kontourai/station-cli`
  uses this to declare esbuild as an optional peer dependency.

  `buildAllowedInputRoots` also stops falling back to a
  `<package>/../packages/shared` path that `resolveWorkspacePackageRoot` has
  already rejected. Inside the monorepo the fallback never fired; outside it — a
  bundled CLI, where `shared` is inlined and no `packages/` directory exists — it
  fired every time and `realpathSync` threw `ENOENT`, so plugin builds were
  impossible from an installed package. A root that is not on disk allows
  nothing, so the containment set narrows rather than widens.
- Updated dependencies [fd9a422]
- Updated dependencies [051d372]
- Updated dependencies [62c5c0d]
- Updated dependencies [278bf3b]
  - @kontourai/station-contracts@0.5.0

## 0.4.0

### Minor Changes

- 2b01d6a: Align @kontourai/station-shared version with @kontourai/station-sdk and @kontourai/station-cli
