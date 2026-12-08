# Module map

For the high-level reading path, start with the [system overview](../architecture.md)
or [interactive learning atlas](../learn/README.md). This catalog owns the module
explanations used by both the reader and the shipped Station Docs MCP.

This is the contributor map for code that changes behaviour across a seam. Read it before restructuring a caller family. It records the Interface a caller and a test may use, where concrete Adapter choice happens, and the old shapes that must not return.

## Shared language

| Term | Meaning in Station |
| --- | --- |
| **Module** | Anything with an Interface and an Implementation: a function, class, package, or tier-spanning slice. |
| **Interface** | Everything a caller must know: type shape, ordering, invariants, error modes, configuration, and performance. It is also the test surface. |
| **Implementation** | Code inside a Module. An Implementation may have private seams without widening the caller Interface. |
| **Seam** | The place where a Module's Interface lives and behaviour can change without editing its callers. |
| **Adapter** | A concrete thing that satisfies an Interface at a Seam. It names a role, not how much code it contains. |
| **Depth** | How much useful behaviour an Interface offers compared with what callers must understand. A deeper Module hides more implementation detail behind a small, clear contract. |

Prefer an intent-shaped Interface over storage-shaped operations. Compose required Adapters at an external Seam; do not construct hidden dependencies, export raw storage keys, or mutate a Module with post-construction setters. A second real Adapter proves a seam; a hypothetical alternative does not.

## Index

The optional [Durable Station Agent](#durable-station-agent) owner sits above the engine-neutral kernel.

| Module | Intent | Primary source |
| [WalkthroughService](#walkthroughservice) | Import a local recording into an immutable validated manifest and selected frames. | `src-server/services/walkthroughs/walkthrough-service.ts` |
| --- | --- | --- |
| [AnalyticsSavedViews](#analyticssavedviews) | Persist principal-owned query definitions and render scoped private Insights without granting source access. | `src-server/analytics/saved-views.ts` |
| [PrivateUsageStorage](#privateusagestorage) | Store canonical private pages and checkpoints atomically under an opaque storage capability; Core owns person/source authority. | `packages/telemetry-broker/src/private-usage-store.ts` |
| [Local speech and media tools](#local-speech-and-media-tools) | Resolve consented media tools and transcribe bounded local audio/video. | `src-server/services/media-tools/media-tools-resolver.ts` |
| [TerminalSessions](#terminalsessions) | Authorize Project/binding terminal operations and preserve bounded numbered output across reconnects. | `src-server/services/terminal/terminal-sessions.ts` |
| [TerminalView](#terminalview) | Render a terminal session with Station's surface over Ghostty's libghostty-vt WebAssembly. | `packages/sdk/src/terminal-view/TerminalView.tsx` |
| [ProductTelemetryReceiver](#producttelemetryreceiver) | Commit and query disclosed product observations with scoped source credentials and explicit delivery coverage. | `packages/telemetry-broker/src/store.ts` |
| [PluginTelemetryPublisher](#plugintelemetrypublisher) | Validate signed public publisher declarations and deliver kernel-owned, per-publisher counts under notice/consent policy. | `src-server/services/plugin-telemetry-service.ts` |
| [VirtualApplicationIngress](#virtualapplicationingress) | Dispatch encrypted connector requests into ordinary application authorization without socket or cookie authority. | `src-server/services/connections/virtual-application.ts` |
| [AccountPreferences](#accountpreferences) | Keep personal choices account-scoped and hardware preferences device-local. | `src-server/services/identity/account-preferences.ts` |
| [DeploymentAuthentication](#deploymentauthentication) | Resolve operator-configured account identity independently of device and Project authorization. | `src-server/services/identity/deployment-authentication-service.ts` |
| [StationControlDispatchScope](#stationcontroldispatchscope) | Resolve server-owned dispatch targets for the shared Station-control scope rule. | `src-server/runtime/mcp/station-control-dispatch-scope.ts` |
| [StationOrchestrationInstructions](#stationorchestrationinstructions) | Compose the Station tool guidance an Agent receives from the tools its session is actually offered. | `src-server/runtime/agents/station-orchestration-instructions.ts` |
| [SessionMessageDelivery](#sessionmessagedelivery) | Put one message into another Session once: start a turn, steer the running one, or answer busy. | `packages/monument/src/session-message-delivery.ts` |
| [SessionDigest](#sessiondigest) | Account for a Session's turns from recorded events alone, in pages that never exceed a byte cap. | `src-server/services/orchestration/session-digest.ts` |
| [MilestoneFeed](#milestonefeed) | Answer, at once from the durable event record, which of the Station's operator's own chats ended a turn or need a person, for that one reader. | `src-server/services/orchestration/milestone-feed.ts` |
| [DestinationRegistry](#destinationregistry) | Project one immutable destination inventory into routing, navigation, commands, and badges. | `src-ui/src/app-shell/destination-registry.ts` |
| [Keyboard shortcuts](#keyboard-shortcuts) | Register actions, resolve local bindings, and dispatch only under current input and modal conditions. | `src-ui/src/contexts/KeyboardShortcutsContext.tsx` |
| [ColorThemes](#colorthemes) | Resolve a stored named palette and put it in force before first paint without changing Station's default. | `src-ui/src/lib/color-theme-catalog.ts` |
| [UnifiedSearchService](#unifiedsearchservice) | Aggregate bounded owner-qualified search pages without flattening authorization or source truth. | `src-server/services/search/unified-search-service.ts` |
| [WorkspacePaneHostContributions](#workspacepanehostcontributions) | Bind package-level Pane-host actions and explicit Agent selection without treating Pane requirements as routing authority. | `src-server/services/plugins/workspace-pane-host-contributions.ts` |
| [WorkspacePaneHostAdmission](#workspacepanehostadmission) | Admit one captured package action at the existing foreground invocation boundary. | `src-server/services/plugins/workspace-pane-host-admission.ts` |
| [InstalledPluginInventory](#installedplugininventory) | Keep valid and rejected installed plugin directories visible from one filesystem-backed inventory. | `src-server/services/plugins/installed-plugin-inventory.ts` |
| [PackageMcpAdmissionJournal](#packagemcpadmissionjournal) | Retain package-incarnation admission evidence without inventing destructive retirement authority. | `src-server/services/plugins/package-mcp-admission.ts` |
| [DesktopStartupReadiness](#desktopstartupreadiness) | Admit the main desktop window only after an exact sidecar identity ticket commits. | `src-desktop/src/startup_readiness.rs` |
| [NativeRelayGrantRenewalSupervisor](#nativerelaygrantrenewalsupervisor) | Maintain existing saved-route grants while a native renderer is visible, without granting new trust or application access. | `src-ui/src/platform/native/nativeRelayGrantRenewalSupervisor.ts` |
| [Native relay enrollment](#native-relay-enrollment) | Enroll one explicitly approved Device without exposing its credential to the WebView. | `src-desktop/src/native_enrollment_host.rs` |
| [Native relay link intake](#native-relay-link-intake) | Review untrusted routing intent and keep bound invitation secrets in native custody. | `src-desktop/src/native_relay_link_intake.rs` |
| [Native relay account and requests](#native-relay-account-and-requests) | Compose selected Device transport with separate person sessions and bounded member reads. | `src-ui/src/platform/native/nativeRelayConnectionOwner.ts` |
| [NativeApplicationSignaling](#nativeapplicationsignaling) | Own a native peer transcript and one bounded Device request proof for the opt-in application transport. | `src-desktop/src/native_application_peer.rs` |
| [PendingPairingCompletion](#pendingpairingcompletion) | Complete one accepted device-pairing request once, with shared subscribers and bounded retry. | `packages/connect/src/core/pendingPairingCompletion.ts` |
| [SessionQueryModule](#sessionquerymodule) | Authorize and project one conversation from one ordered event stream. | `src-server/services/orchestration/session-query-module.ts` |
| [SessionGoalModule](#sessiongoalmodule) | Inspect and control an exact live Session's advertised Goal capability. | `src-server/services/orchestration/session-goal-module.ts` |
| [MuseCodeAdapter](#musecodeadapter) | Run Muse Code sessions on `muse serve`, with `muse exec` as the per-turn fallback. | `src-server/providers/adapters/muse-adapter.ts` |
| [ConversationSessionLineage](#conversationsessionlineage) | Establish and inspect durable conversation-to-execution-session lineage. | `src-server/services/orchestration/conversation-session-lineage.ts` |
| [SessionCommandModule](#sessioncommandmodule) | Execute the closed session-command vocabulary and return an outcome with explicit receipt certainty. | `src-server/services/orchestration/session-command-module.ts` |
| [SessionLifecycleModule](#sessionlifecyclemodule) | Mutate one session lifecycle without racing provider turn startup. | `src-server/services/orchestration/session-lifecycle-module.ts` |
| [SessionTurnBoundaryAuthority](#sessionturnboundaryauthority) | Persist the one-way provider invocation boundary that lifecycle completion must not cross. | `packages/monument/src/session-boundary.ts` |
| [TurnDeduplicator](#turndeduplicator) | Give exactly one owner the right to create a client turn. | `packages/monument/src/turn-dedup.ts` |
| [AdoptionLedger](#adoptionledger) | Own attached-session adoption reservation, legal transitions, and atomic commit. | `src-server/services/orchestration/adoption-ledger.ts` |
| [RecoveryLedger and private CredentialApplicationFactory/Handle](#recoveryledger-and-private-credentialapplicationfactoryhandle) | Persist recovery dispatch truth and exact credential-application settlement. | `packages/monument/src/recovery-ledger.ts` |
| [CredentialRecoveryModule](#credentialrecoverymodule) | Sequence profile staging, replay, settlement, and compensation. | `src-server/services/orchestration/credential-recovery-module.ts` |
| [ConnectionInspector](#connectioninspector) | Return one bounded, provenance-aware connection inventory. | `src-server/services/connections/connection-inspector.ts` |
| [NativeModelStdioChannel](#nativemodelstdiochannel) | Retain bounded native request/delivery and terminal custody before authority composition. | `src-server/services/connections/native-model-stdio-channel.ts` |
| [SecretBindingAdministration and IntegrationSecretResolver](#secretbindingadministration-and-integrationsecretresolver) | Keep binding metadata authority separate from one child-establishment materialization capability. | `src-server/services/secrets/secret-binding-administration.ts` |
| [ExtensionNotificationBindings](#extensionnotificationbindings) | Bind exact observed extension tuples to functional consumers without promoting vendor semantics. | `src-shared/extension-notification-bindings.ts` |
| [JsonFileMutationAuthority](#jsonfilemutationauthority) | Serialize bounded JSON read/derive/publish work without blocking the server event loop. | `src-server/domain/file-storage-helpers.ts` |
| [LocalSkillMutationAuthority and SetupImportEffectJournal](#localskillmutationauthority-and-setupimporteffectjournal) | Serialize every local Skill mutation and retain each reviewed import effect through recovery. | `src-server/services/agents/skill-service.ts`, `src-server/services/setup/existing-agent-setup-import.ts` |
| [SkillExperienceRuntime](#skillexperienceruntime) | Admit one pinned Skill selection at canonical turn boundaries and project immutable Session presentation history. | `src-server/services/orchestration/skill-experience-runtime.ts` |
| [AgentPluginLoader](#agentpluginloader) | Consume one installed Agent Plugins package without copying portable components or widening failure boundaries. | `src-server/services/plugins/agent-plugin-loader.ts` |
| [StationHomeArchive](#stationhomearchive) | Validate, back up, and atomically restore one inactive Station home. | `packages/shared/src/station-home-archive.ts` |
| [StationHomeRecoveryPreflight](#stationhomerecoverypreflight) | Observe bounded recovery metadata without granting mutation or execution authority. | `packages/shared/src/station-home-recovery-preflight.ts` |
| [ProjectFileTransactions](#projectfiletransactions) | Serialize Project lifecycle and nested record mutations under exact revision capabilities. | `src-server/domain/project-file-transactions.ts` |
| [ProjectIdentity](#projectidentity) | Prepare and attach portable identity while preserving receiver-local Project identity. | `src-server/services/projects/project-identity-service.ts` |
| [StationKnowledgeMcpServer](#stationknowledgemcpserver) | Serve scoped read/capture tools separately from platform controls. | `src-server/tools/station-knowledge-mcp-server.ts` |
| [KnowledgeStoreProvider](#knowledgestoreprovider) | Register canonical roots and resolve their record adapters. | `src-server/knowledge-store/knowledge-store-provider.ts` |
| [SqliteVecIndexProvider](#sqlitevecindexprovider) | Rebuild and query derived root partitions, scoped to one embedding generation. | `src-server/knowledge-index/sqlite-vec-index-provider.ts` |
| [Workspace checkpoints](#workspace-checkpoints) | Capture turn-associated file snapshots and restore one through current workspace and caller checks. | `src-server/services/checkpoints/checkpoint-restore.ts` |
| [Custom appearance](#custom-appearance) | Let a person, or an agent proposing for them, restyle Station with a palette and sandboxed CSS. | `src-server/services/identity/custom-appearance.ts` |
| [Personal Board authoring](#personal-board-authoring) | Preview, edit and publish personal dashboards through user and chat authoring. | `src-server/services/layouts/personal-board-authoring.ts` |
| [Personal Work Board](#personal-work-board) | Arrange exact work references without copying their owners' state. | `src-server/services/spatial-board/spatial-board-store.ts` |
| [BrowserSessionService](#browsersessionservice) | Own browser acquisition, profile-scoped sessions and authorized automation independently of viewers. | `src-server/services/browser/browser-service.ts` |
| [Shared live surface](#shared-live-surface) | Fan out current frames and arbitrate input through producer-owned authorization and a fenced lease. | `src-server/services/live-surface/registry.ts` |
| [KnowledgeFileTransactions](#knowledgefiletransactions) | Publish one multi-file knowledge mutation with durable rollback and exact conflict detection. | `src-server/knowledge-store/adapters/shared/file-transactions.ts` |
| [SharedWorkingState](#sharedworkingstate) | Converge one authorized text document through versioned causal operations and bounded resync. | `src-server/domain/shared-working-state.ts` |
| [LiveWorkSession](#liveworksession) | Project bounded, separately authorized ephemeral work presence for one exact Project/Task/surface/session. | `src-server/domain/live-work-session.ts` |
| [ProjectTaskRoom](#projecttaskroom) | Present one Task's shared text document, presence, and cursors through the server-owned task room. | `src-server/services/orchestration/project-task-room-runtime.ts` |
| [ProjectRoom](#projectroom) | Own Project discussion, shared notes, presence, and explicit Agent requests independently of Tasks. | `src-server/services/projects/project-room-service.ts` |
| [SharedWorkingStateEditingCapability](#sharedworkingstateeditingcapability) | Plan exact text-edit operation batches from #2889 atom snapshots and prove preview/operation identity. | `src-server/domain/shared-working-state-editing.ts` |
| [RevisionEvidenceModule](#revisionevidencemodule) | Freeze immutable shared-state revisions and resolve Station-local evidence references. | `src-server/domain/revision-bound-evidence.ts` |
| [ActionOperationModule](#actionoperationmodule) | Retain one authorized platform mutation's reconnect-safe execution status without owning its domain lifecycle. | `src-server/services/operations/action-operation-service.ts` |
| [OperationalEventOutbox](#operationaleventoutbox) | Persist validated operational facts before isolated notification and expose bounded replay truth. | `src-server/services/operational-events/operational-event-outbox.ts` |
| [OperationalEventDelivery](#operationaleventdelivery) | Claim, settle, retry, and dead-letter one scope-filtered operational fact without duplicate effects. | `src-server/services/operational-events/operational-event-delivery.ts` |
| [OperationalEventSubscriptions](#operationaleventsubscriptions) | Authorize declarative subscribers and isolate projected at-least-once delivery. | `src-server/services/operational-events/operational-event-subscriptions.ts` |
| [LearningReviewProjection](#learningreviewprojection) | Present an owner-issued learning lifecycle without adopting learning authority. | `packages/contracts/src/learning-review.ts` |
| [KnowledgeSourceObservation](#knowledgesourceobservation) | Observe one registered canonical record without bootstrap, repair, or learning authority. | `src-server/knowledge-store/knowledge-store-provider.ts` |
| [PluginCompositionModule](#plugincompositionmodule) | Stage and atomically activate scoped, reversible plugin capability graphs. | `src-server/services/plugins/plugin-composition.ts` |
| [PluginGrantReconciliation](#plugingrantreconciliation) | Converge runtime capability generations after a durable plugin grant change. | `src-server/services/plugins/plugin-grant-reconciliation.ts` |
| [PluginCommandEffects](#plugincommandeffects) | Admit plugin palette effects for browser documents, one per request, and report withdrawals honestly until each captured effect settles. | `src-server/services/plugins/plugin-command-effects.ts` |
| [RegistrySourceManager](#registrysourcemanager) | Persist connected catalogs and bind discovery, inspection and acquisition to the exact current source. | `src-server/providers/registries/registry-source-manager.ts` |
| [RegistrySupplyChainPolicy](#registrysupplychainpolicy) | Verify registry package signatures and prepare exact pins and rollback sources. | `src-server/services/plugins/registry-supply-chain.ts` |
| [ReviewEvidenceModule](#reviewevidencemodule) | Run independent read-only reviewers over one exact revision range and retain attributable findings without minting a verdict. | `src-server/services/evidence/review-evidence-module.ts` |
| [VerificationCoordinator](#verificationcoordinator) | Coordinate one provenance-bound verification request through admission, execution, and receipt publication. | `scripts/lib/verification-coordinator.mjs` |
| [RuntimeResourcePostureController](#runtimeresourceposturecontroller) | Report host CPU diagnostics without influencing product work. | `src-server/services/infra/resource-posture.ts` |
| [OutboundDispatchModule](#outbounddispatchmodule) | Queue and dispatch one offline message without replaying a possible provider effect. | `src-ui/src/lib/outboundQueue.ts` |
| [SchedulerLedger and BuiltinScheduler](#schedulerledger-and-builtinscheduler) | Own scheduled-job state, occurrence receipts, and safe unattended execution. | `src-server/services/scheduling/scheduler-ledger.ts` |
| [IsolatedRepairController](#isolatedrepaircontroller) | Bind a canonical Task to immutable source, an isolated execution, exact operator review and one draft-publication grant. | `src-server/services/automation/repair-controller.ts` |
| [TaskDispatcher and TaskGraph](#taskdispatcher-and-taskgraph) | Dispatch a task while keeping graph state and orchestration detail local. | `src-server/services/projects/task-dispatcher.ts` |
| [StationInstanceReconciler](#stationinstancereconciler) | Observe and converge one installed Station instance safely. | `packages/cli/src/commands/station-instance-reconciler.ts` |

### Directories without a module entry

These directories have no module entry yet. Each row says what the code owns
and where to start reading; it is a pointer, not a reviewed interface contract.

| Directory | What it owns | Read next |
| --- | --- | --- |
| `src-server/services/access/` | Station groups, personal access tokens, and the principal a paired device is tied to (#3557) | [Principals](../design/principals.md) |
| `src-server/services/automation/` | Default-off GitHub intake, bounded native Tasks, isolated repair execution and separately granted draft publication (#3439) | [Automations proposal](../design/automations.md) |
| `src-server/services/board/` | The Board store for one Task or Session (tabs and ordinal widgets; contract in `packages/contracts/src/board.ts`), behind `src-server/routes/board.ts`, which authorizes the owning reference before any store read | Source |
| `src-server/services/chat-apps/` | Messaging bindings, identity links, kill switches and delivery receipts in the orchestration database; Discord imports its legacy authority once. Live Discord validation remains outstanding. | [Messaging core](../../src-server/services/chat-apps/chat-app-core.ts) |
| `src-server/services/config/` | The idempotent log-level edit with retained terminal receipts | [Logging configuration](../reference/config.md#logging) |
| `src-server/services/discord/` | Discord transport and ordered, bounded reply chunks with separate receipts and linked busy refusals; the private token stays in `<home>/security/discord-gateway.json`, whose live policy remains an additional authority ceiling | [Gateway service](../../src-server/services/discord/discord-gateway-service.ts) |
| `src-server/services/feature-previews/` | The registry of feature previews this build can run, persisted per Station and shown under Settings → Advanced; served by `src-server/routes/system/feature-previews.ts`. [Contributor workflow](../guides/feature-previews.md) | Source |
| `src-server/services/kits/` | Installed-Kit observability lifecycle and persistence for the host | Source |
| `src-server/services/presence/` | Process-local, non-durable focus presence per paired device or client session (#2585) | Source |
| `src-server/services/read-markers/` | Server-kept read state per person and conversation: agent conversations by content version (the event store's maintained `orchestration_thread_content` projection), Project rooms (every channel, `#general` included) and Task rooms by record sequence, all in `read-markers.json`; monotonic, never past the current version, batched summary, one-time upgrade from the time-based format (#3075) | [Read marker contracts](../reference/contracts.md#read-marker-contracts) |
| `src-server/services/relay/` | Durable relay and native-relay enrollment journals; they hold references and proofs, never credentials | [Native relay enrollment](#native-relay-enrollment) |
| `src-server/services/session-summary/` | Session summary records and the server-observed intent source they are derived from | Source |
| `src-server/services/share/` | Answer share permalinks: token-hashed records, projection and revocation | [Answer share permalinks](../design/answer-share-permalinks.md) |
| `src-server/services/tailscale/` | This Station's public tailnet origin, asked of Tailscale rather than taken from a request | [Remote access threat model](../security/remote-access-threat-model.md) |
| `src-server/services/webhooks/` | Station's bindings for the Telltale `webhook` source that verifies `POST /api/webhooks/inbound` (credential lookup, durable replay ledger, audit store), plus the start-grant check; configured in `<home>/security/inbound-webhooks.json` | [Route](../../src-server/routes/webhooks/inbound-webhooks.ts) |
| `src-server/services/work-item-providers/` | Local and flow-agents work-item provider backends behind one provider seam; GitHub tracker reads and Task follow-up polling (#4508) | [TaskDispatcher and TaskGraph](#taskdispatcher-and-taskgraph) |
| `src-server/openapi/` | Builds the checked-in [OpenAPI subset](../reference/openapi.json) from route schemas; the documentation tests compare its output with the file | [Endpoint authorities](../reference/endpoints.md) |
| `packages/basis-pane/` | First-party Basis Workspace Pane, answer-basis affordance and session inventory views | [Whole Task Basis collection](#whole-task-basis-collection), [README](../../packages/basis-pane/README.md) |
| `packages/board-pane/` | The Console Board as an in-process Workspace Pane over published contracts | [README](../../packages/board-pane/README.md) |

## Durable Station Agent

The [runtime owner](../../src-server/runtime/agents/durable-agent-owner.ts)
consumes `@kontourai/agent-runtime` through its root contract and explicit `/internal` host integration entry. Its retained SQLite connection uses shared immutable native text, compressed frame blocks, overwritten partial tails, indexed headers and per-turn change cursors. Completed output owns its checked partial prefix; admission and settlement schedule idle reclamation through protected typed reference counts and indexed expiry/garbage queues. Retention pauses while any turn is running; SQLite FULL commits remain synchronous. Terminal replay expires after seven days, leaving a compact refusing identity tombstone and synthesized expiry frames. Uncertain nonterminal turns retain evidence. Model prefixes flush at 16 ms, 64 KiB or 1024 parts; foreground projection transactions flush at 16 ms, 64 KiB or 1024 frames. Each frame keeps its identity. Owner checks and dispatch grants remain transactional. It is bound during
[runtime initialization](../../src-server/runtime/bootstrap/runtime-initialize.ts)
behind the off-by-default **Crash-durable Station Agent** preview. The private
SQLite journal owns the conversation fence, tool/model receipts, approval
revision and deadline, cancellation request, terminal timestamp and transport
frames. Station retains current Session authorization and native output authority. The frame ceiling is 1,048,576 per turn, above the default 200-step/400-chunk workload. New turns keep provider chunk boundaries; recovery retains the layout recorded by the original turn. Capacity reserves error/terminal positions and yields a typed output-limit message with blocked turn state. Prompt additions for post-tool steers are captured before dispatch and replay without a fresh inbox claim.

[Recovery composition](../../src-server/runtime/agents/durable-agent-recovery.ts)
waits for the original agent and Session, claims only a proven-dead owner, then
re-enters the actual framework loop. Completed tapes replay, unsafe interrupted
tools surface indeterminate results, and uncertain model dispatch never resends
automatically. [Foreground handoff](../../src-server/runtime/agents/durable-agent-lifecycle.ts)
retains delivery and cleanup across disconnect; explicit Stop cancels. Stable
frame and invocation identities let publication reconcile after settlement.

The native conformance suite is
`src-server/runtime/agents/__tests__/durable-agent-conformance.test.ts`; the
route-level disconnect control is
`src-server/routes/chat/__tests__/chat-primary-stream.durable-disconnect.test.ts`.
These use real framework loops and local SQLite with scripted model transport.
See the [package contract](../../packages/agent-runtime/README.md) for supported
forms and the separate provider, performance and release boundaries.

## StationOrchestrationInstructions

[StationOrchestrationInstructions](../../src-server/runtime/agents/station-orchestration-instructions.ts)
is a pure composer: from a capability description it returns short, bounded
sections (orchestration or delegated-child, Sessions, replies, Browser, devices,
tool loading), their joined text and a digest. The Session resolver applies
the Agent's switch and chooses the channel. The turn provenance fold exposes
the recorded text and delivery status.

**Interface and ownership.** Every tool name in the text is gated on the
`controlTools` set the caller passes, which `effectiveStationControlTools`
derives from the Agent's selection and `stationControlToolListable` at the
engine's assurance (`stationControlAssuranceFor`: Claude `bound`; Codex `bound`
when its bound channel carries the catalog, otherwise `delegated-custody`; ACP
`delegated-custody`; other engines none). A section with no offered tool is
omitted. A delegated session gets child instructions and can start another
tracked child when its recorded depth and inherited tool policy allow it.
That request stays on the current Station in the caller's Project or global
space. Station derives the parent and root from the caller's session record.
`list_delegation_targets` is available within the caller's Project scope.
Discovery on a saved Station still requires a bound operator.
Sections stay within 3,500 bytes and the whole within 12,000;
composition throws rather than truncating.

**Evidence.** The
[registry and composition tests](../../src-server/runtime/agents/__tests__/station-orchestration-instructions.test.ts)
check every named tool against the real control catalog, the Browser tool names
and the discovery tools. The
[tool-choice case set](../../src-server/runtime/agents/__tests__/station-orchestration-tool-choice.test.ts)
is a deterministic table of what the text names per session shape; it does not
measure model behaviour.

## Local speech and media tools

**Interfaces.** [MediaToolsResolver](../../src-server/services/media-tools/media-tools-resolver.ts)
finds host-installed ffmpeg/ffprobe or a previously verified pin without network
access. [Transcriber](../../src-server/services/transcription/transcriber.ts)
returns timed local speech, explicit unavailability or a typed failure. The
Walkthrough importer and the preview-gated Station (local) voice provider consume these seams;
the device decoder also uses media resolution.

**Adapters and composition.** [MediaToolsAcquisition](../../src-server/services/media-tools/media-tools-acquisition.ts)
owns pinned downloads, byte progress, integrity, safe extraction and installation
in the Station home. Only its separate download operation accepts consent.
[SherpaTranscriber](../../src-server/services/transcription/sherpa-transcriber.ts)
owns temporary conversion, silence-aware chunks, absolute timing, limits and
owned child processes. The runtime binds one acquisition instance to the
operator routes, importer, recognizer and device decoder. One recognizer serves
both imports and transcription requests: one runs, four wait FIFO with queued
cancellation, and overflow returns `busy`. The 15-minute deadline includes waiting.
[Runtime composition](../../src-server/runtime/bootstrap/local-media-runtime.ts)
binds the default-off Walkthroughs and Local speech previews. Both media-tools
routes require either switch; transcription requires Local speech. Existing
device decoding uses already-present tools independently of these switches.
Device setup is a second consent path for ffmpeg alone, independent of the
previews: the operator-only, person-only `POST
/api/mobile-devices/toolchain/ffmpeg` passes the literal consent to the same
acquisition's download operation with only the ffmpeg component
([device toolchain service](../../src-server/services/devices/toolchain/device-toolchain-service.ts)). The
[guide](../guides/local-speech.md) owns platform choices and limits; the adjacent
service and route tests own executable evidence. The UI reconciles the
Station (local) registration with the live Local speech preview and selected
Station, records with MediaRecorder, uploads through the SDK, and publishes only
a final transcript. Its `transcribing` state and cancellation are public SDK
contracts. Disabling removes the client provider and aborts its pending work
when the preview query refreshes; server recognition already admitted continues.

## AccountPreferences

**Purpose.** Portable display and interactive-start preferences follow one verified
person across devices connected to the same Station. Hardware choices, grants
and geometry remain device-local; Project and Station configuration retain their
existing owners.

**Interface and persistence.** The [contract](../../packages/contracts/src/account-preferences.ts)
and [personal route](../../src-server/routes/me/account-preferences.ts) expose
GET/PATCH without a caller-supplied owner. The canonical principal resolver and
trusted tenant context partition the [account store](../../src-server/services/identity/account-preferences.ts).
Atomic field patches preserve unrelated settings; model-picker replacements use
a revision precondition. Migration fills missing portable choices explicitly.

**Client and authority.** The [provider](../../src-ui/src/contexts/AccountPreferencesProvider.tsx)
binds requests and pending projections to their originating authority. The
[settings facade](../../src-ui/src/lib/device-settings-store.ts) keeps account
values out of origin-wide local storage. First-send approval choices retain their
account namespace through outbox replay; unknown authority holds them, while a
different verified account retires inherited choices. Preferences grant no
execution authority and provide no cross-Station synchronization.

**Evidence route.** [HTTP persistence tests](../../src-server/routes/me/__tests__/account-preferences.test.ts),
[real account-device admission](../../src-server/routes/system/__tests__/authority-observation.routes.test.ts),
and [client lifetime tests](../../src-ui/src/contexts/__tests__/AccountPreferencesContext.test.tsx)
cover distinct storage, authentication and projection boundaries. They do not
establish physical-device or hosted release behavior.

## DeploymentAuthentication

This boundary answers who signed in to a Station. Account identity augments Device and
Project authorization; it does not replace either. Follow the [authentication
service](../../src-server/services/identity/deployment-authentication-service.ts),
[application-session
service](../../src-server/services/identity/application-session-service.ts) and [HTTP
admission](../../src-server/runtime/bootstrap/runtime-http.ts).

`ApplicationSessionService` owns the proof-bound continuation store and current
provider-session/Device composition. `application-session-routes.ts` exposes its bounded
control surface, and `application-session-runtime.ts` installs it before request
admission. `account-response-guard.ts` rechecks delivery with zero prefetch. The SDK
application-session client owns key/proof construction; a relay only carries the
authenticated encrypted request/response stream. Provider hooks resolve private session
references; no virtual response installs a browser cookie.

Host-issued `ui-bootstrap` browser sessions can create and cancel Device
invitations, decide pending requests and manage paired Devices while their
current grant retains `access:manage`. Admission uses the private mint record
and exact route leaves. On a personal Station the owner's own paired Devices that
already hold a host shell get the same standing (owner-device standing,
`DevicePairingService.credentialHasOwnerStanding`,
[threat model](../security/remote-access-threat-model.md#owner-device-standing-2026-11-02));
other paired Devices do not inherit it. A preapproved
invitation records its access decision privately at creation and permits one
redemption before expiry or cancellation. The native consent broker still
requires its distinct `local-grant` mint proof.

Explicit device administration is independent of operator identity.
`EnvironmentSecurityService.authorizeCredential` admits `access:devices` only
on existing-device list/scope/rename/revoke/remove leaves. `DevicePairingService` checks
the current device credential and group ceiling before mutations; only the
operator may grant or remove `access:devices`. CLI and Devices with access UI use the
same authenticated principal. See the [CLI reference](../reference/cli.md#environment)
and [threat model](../security/remote-access-threat-model.md).

[RoutePublications](../../src-server/services/connections/route-publications.ts)
owns the default-off `dynamic-route-publications` preview's live app/approval
origin split and persisted operator override/legacy environment precedence.
It reads existing host Serve mappings, not browser-provisioned infrastructure.
LAN TXT `appOrigin` is an untrusted connection hint, not approval or saved-route
merge authority. See the [route design](../design/station-routes.md#dynamic-https-publications-preview)
and [HTTPS deployment guide](../guides/deployment.md#reaching-the-consent-origin-over-https)
for failure behavior and physical-device verification limits.

[Native route authorization](../../src-desktop/src/native_route_authorization.rs)
owns `station_profile_refresh_routes`: authenticated canonical-anchor discovery,
credential-free candidate proof and temporary same-Station HTTPS admission.
The credential dispatcher in [lib.rs](../../src-desktop/src/lib.rs) enforces
binding epoch, profile revision, exact origin and expiry before scoped credential
use and pooled-agent reuse; the saved canonical credential binding is unchanged.

Operator passkeys are a separate operator identity (#3257). The
[enrollment service](../../src-server/services/identity/operator-passkey-enrollment.ts)
owns the confirm-by-code request and the single-use WebAuthn ceremony, and the
[registry](../../src-server/services/identity/operator-passkey-registry.ts) owns the
private SQLite file of public keys. The browser half is mounted on the consent
listener ([routes](../../src-server/runtime/consent/operator-passkey-enrollment-routes.ts));
the host half is the [operator-only route set](../../src-server/routes/operator-passkeys/operator-passkey-host-routes.ts)
behind `station environment operator passkeys`. The
[session service](../../src-server/services/identity/operator-sessions.ts) verifies
single-use sign-in assertions on the [consent origin](../../src-server/runtime/consent/operator-sign-in-routes.ts)
and stores hashed, device-bound sessions in that same private registry. WebAuthn
initialization waits for the first ceremony; its code remains in the server bundle.
The HTTP
boundary admits exact session read leaves, including pending pairing requests,
and per-action access-change requests.
Those writes return 202 without mutation. The
[consent store](../../src-server/services/consent/consent-transactions.ts) owns the
single-use transaction and target fingerprint; the separate consent listener
requires a UV passkey assertion from its owning session before commit. Cancel
uses that session and the render nonce on the consent origin to record terminal
denial without a passkey; it cannot commit. Ordinary and account-bound Device pairing approval,
Device scope/revoke/removal, people groups, personal tokens and different-passkey
revocation share this boundary. Turning on Project sharing
([step-up](../../src-server/runtime/routes/project-sharing-step-up.ts), #4306) uses
the same store and listener, but its request is admitted as the paired Device
itself, and the session must be bound to that Device. Token secrets appear once in the commit response,
never in transaction reads. Server-side idle/absolute expiry and live pairing,
passkey and credential-rotation checks remain enforced; step-up and its status
polls do not extend session lifetime. See
[Operator passkeys](../guides/operator-passkeys.md) for the origin boundary,
plugin-readable inventory and host recovery limits.

Outside-client management (#4115) is still inert through the R6 release gate.
The [passkey adapter](../../src-server/services/outside-agent/consent-service.ts)
wraps [shared host decisions](../../src-server/services/outside-agent/management-service.ts)
in [typed targets](../../src-server/services/outside-agent/consent-targets.ts).
Its [request/status registrar](../../src-server/routes/outside-agent/consent-routes.ts)
is composed only in isolated tests; the production consent listener additionally
refuses outside targets on its shared review/decision paths. See the
[R2b evidence and limits](../design/outside-agent-mcp-r2b-evidence.md).
The [R3 protocol composition](../../src-server/routes/outside-agent/oauth-routes.ts)
adds metadata, public registration, browser wait/completion and token endpoints
only in isolated builds. Its [ingress policy](../../src-server/security/outside-agent-ingress.ts)
checks raw Host/socket/header evidence before any protocol effect; the
[OAuth reference](../reference/outside-agent-oauth.md) owns budgets and lifecycle
contracts. The released runtime remains inert; `/mcp` transport belongs to R4.

The opt-in native continuation uses a separate protocol and headers. Its
challenge/exchange routes require server-owned provenance from an admitted
native application peer, an approved account-bound Device and provider session
verification. Missing browser `Origin` alone never selects native authority.
The [native Connect transport](../../packages/connect/src/core/nativeApplicationTransport.ts)
and [SDK client](../../packages/sdk/src/client/application-session-native.ts)
consume host-supplied trust and structured peer/account operations. The ordinary
selected native route now composes these owners for separate account sign-in,
invitation acceptance and bounded member reads. This source integration does not
establish physical iOS or released Nightly qualification.

The [relay management routes](../../src-server/routes/system/relay-management-routes.ts)
compose the runtime-owned [connector invitation issuer](../../src-server/services/connections/relay-invitation-owner.ts)
with exact native-surface approval/revocation and pending Device decisions. The
[actor currency owner](../../src-server/security/relay-management-actor.ts)
retains the canonical human actor, account state and Device binding;
[management authority](../../src-server/security/relay-management-authority.ts)
rechecks explicit Device scope and provider currentness after asynchronous work.
Target approval/revision is rechecked before issuance or revocation. Public SDK
projections expose route/trust facts, never issuer credentials. The
[SDK read owner](../../packages/sdk/src/relay-management.ts) validates every
wire row's Station scope before excluding legacy Beta approvals and pending
Devices from actionable arrays and reporting their counts. Active setup links
use Stable/Nightly; the protocol-1 wire response retains the old public Beta
route-intent link only for old readers, without enrollment authority.

The [operator panel](../../src-ui/src/views/connections-hub/RelayOperatorPanel.tsx)
serves desktop and selected native relay views. `relay:manage` (**Manage remote
access**) requires explicit operator promotion and is excluded from default
and preset scopes. Only closed relay and Project access management leaves are
admitted; Project `manage-members` remains independently necessary. A dedicated
native account host operation prepares the management POSTs without widening
the generic GET/HEAD signer. Agent, terminal and Task share/unshare authority
are excluded. The [account-bound gate](../../src-server/runtime/bootstrap/account-bound-device-gate.ts)
uses the same exact relay-leaf classifier and admits account-bound management
only with current native proof/account binding and separate `relay:manage`.
Credential-only account-bound Devices remain gated; capabilities are neutral
false without management authority. Without a relay connector only the
capability probe is mounted, answering `configured: false`. This source composition has no released Nightly,
physical-device or two-human qualification receipt.

The native [account-proof key owner](../../src-desktop/src/native_account_proof_key.rs)
is a separate foundation. It stores a software P-256 key through the existing
OS keyring adapter, under an account-proof namespace distinct from broker
routing keys. Its owner tuple names the app, channel, client instance, Station
and approved Device; validating that tuple's shape does not establish actual
Device approval. The separate [account operation owner](../../src-desktop/src/native_account_operations.rs)
registers bounded commands for public-key/challenge preparation, local
username/password exchange-body preparation, supported GET/HEAD account proofs,
and fixed invitation-acceptance and session-revocation bodies. The prepared
context exposes its actual host deadline; the SDK clamps the continuation's
usable expiry to that deadline and the server's expiry. It derives identity/hashes/JTI/time from the reconciled host owner,
fences handles/replay/expiry/key identity and exposes no raw signing input.
The SDK's typed proof-provider path validates and retains the ordered body before
the Device transport signs its complete bytes. Commands are registered on desktop
and mobile, and the ordinary selected-route owner uses them. OS-keyring software
custody does not establish hardware-backed non-exportability; physical iOS and
process-lifecycle qualification remain separate. Follow the
[native capability boundaries](../design/native-capabilities.md).

The [Device proof key vault](../../src-desktop/src/native_device_proof_key.rs)
uses a separate keyring namespace and adds the Device binding ID to its owner.
Both vaults share a [private custody core](../../src-desktop/src/native_proof_key_core.rs)
while preserving the account vault's stored format. The native
[candidate manager](../../src-desktop/src/native_device_binding_candidate.rs)
persists a provisional owner snapshot and binding ID in a separate private
Keychain namespace before it creates the Device proof key. The main-window
`station_native_device_binding_candidate` command joins the selected relay-route
profile to the separately host-authorized Device profile under one profile-store
snapshot; both must share its revision, client instance and exact Station
origin. Approved Station trust, route grant and surface come from the selected
route; the current paired Device comes from host authority. It returns only the
public JWK and thumbprint. Reauthorization resumes the same key while the
profile revision, Station, Device, trust, route and surface remain exact. The
command does not submit approval, reconcile a receipt, authorize a peer session
or sign a request; no renderer caller currently consumes it. The native Device
path also has a [binding sidecar](../../src-server/services/ssh/native-device-proof-binding-service.ts),
[JWS verifier](../../src-server/services/identity/native-device-proof-verifier.ts),
[replay store](../../src-server/services/identity/native-device-replay-store.ts)
and a separate credential-free Request principal. The
[native runtime factory](../../src-server/runtime/bootstrap/native-device-proof-runtime.ts)
composes server admission behind explicit opt-in and provider/native connector
checks. The [binding management routes](../../src-server/routes/system/native-device-proof-binding-routes.ts)
require current operator credentials and expose historical/current binding
readback. A separate [Device self-receipt route](../../src-server/routes/system/native-device-proof-self-receipt-routes.ts)
admits only the owning current ordinary Device bearer. The Desktop
`station_native_device_binding_self_receipt` command restores its existing
candidate and reads that fixed endpoint through the native HTTP owner. It
rechecks owners under the profile/authority locks before recording an
observation, distinguishes cached history from fresh readback, and retains the
key on unknown outcomes. The [peer owner](../../src-desktop/src/native_application_peer.rs)
and account operation owner require a positive observation scoped to the current
owner/epoch; cached history is not returned as fresh reconciliation.
Native proofs authorize only the pilot account and Project-read
surface, with independent account and membership checks. Host peer/Device and
account proof commands are registered, while ordinary native route selection,
actual IPC/packaged acceptance and fresh relay-only enrollment remain unqualified; the
[broker design](../design/connection-broker.md#native-device-proof-on-the-application-channel-2893)
owns their integration and acceptance requirements.

The separate [paired-Device custody owner](../../src-desktop/src/native_device_custody.rs)
captures authenticated pairing identity in an app/channel-bound keyring
companion and resolves it under current profile authority. Its retirement
journal permits cleanup retries without restoring credential authority.
See [native capability boundaries](../design/native-capabilities.md#desktop-paired-device-identity-custody)
for legacy, crash-recovery and platform qualification limits.

**Intent and Interface.** The public `deployment-authentication` contract lets an
operator supply a versioned authentication module at startup. Its factory receives the
selected Station identity, public origin, fixed authentication base path and private
state directory. It declares exact account cookies and operation paths; Project plugins
and requests cannot install an authority. Verified issuer/subject pairs produce bounded
stable principals; contact and display fields grant no access.

**Implementation and callers.** `deployment-authentication-loader.ts` validates explicit
startup configuration and storage custody. `DeploymentAuthenticationService` validates
provider results, bounds authentication and declared-operation response waits, rejects
expired/malformed credentials and keeps request identity through bounded-body
replacement. `runtime-http.ts` composes this before personal-device admission, while
`runtime-routes.ts` refuses conflicting verified people and supplies the actual account
principal to existing execution and room authority.
`deployment-authentication-routes.ts` owns the narrow login/self surface, its
origin/body/attempt bounds and declared-operation dispatch. Account authentication does
not bypass device scope or implement Project membership. The ten-second request
acceptance deadlines do not bound module import, provider startup or provider close, and
do not undo an external effect already invoked.

`local-account-runtime.ts` composes the built-in username/password provider, private
persistent signing authority and real Project enrollment eligibility. With the
Member passkeys Feature Preview on, `local-account-passkeys.ts` adds member
passkeys through Better Auth's passkey plugin, with Station deciding the account
for each ceremony; while it is off, `DeploymentAuthenticationService.describe()`
withholds the passkey operations and the provider refuses them.
`local-account-administration-routes.ts` exposes operator-only account disabling,
session revocation and recovery links. `ProjectMembershipService` holds the current
local Project revision while `ProjectMembershipStore` atomically manages scoped members,
invitation acceptance and ownership transfer. The SDK's `project-access`,
`local-accounts` and `account-authentication` subpaths serve the Project/admin controls
and the separate browser account entry. Account entry does not mount personal connection
providers or persisted Project caches.

Without deployment configuration, the operator can also choose the built-in provider in
Settings (#4305). `account-sharing-setting.ts` owns the stored choice in
`<home>/config/account-sharing.json` and its boot protocol: a change is staged unarmed,
armed after supervisor drain begins, then `StationRuntime` marks it attempted before use,
commits it after initialization, and rolls back
an attempted change that never committed; a stored choice that fails to load starts the
Station with sharing off. `account-sharing-origins.ts` derives the offered sign-in
origins from UI ingress and UI-targeted Serve evidence, filtered by browser admission. `account-sharing-routes.ts`
(`/api/operator/account-sharing`, operator only, `project-sharing-setting` Feature
Preview) creates an action-bound consent transaction; its separate-origin approval
validates and stages a change and asks the process supervisor for a handoff.
Deployment variables lock the setting; the stored shape cannot name a module.

**Evidence and limits.** External-module HTTP fixtures and the real runtime
principal-composition suite exercise refusal and identity propagation. They do not prove
a production identity provider, email delivery, visual design or physical two-human
acceptance. See [deployment authentication](../guides/deployment-authentication.md) for
the operator contract and the remaining account/member delivery boundaries.

### Optional local-account OIDC

`local-account-oidc.ts` reads bounded operator configuration and secret references. The
local account provider composes pinned Better Auth verification and server-controlled
invitation state with the private session/administration owners. The descriptor, SDK and
account entry view expose configured browser choices alongside passwords. A failed or
mismatched discovery response disables the external choice. A stalled discovery request
can instead delay all account startup; optional OIDC has no independent Station-owned
discovery deadline. The HTTP issuer fixture in `local-account-oidc.test.ts` exercises
identity and callback failures. It does not qualify a production issuer or Windows
custody.

## VirtualApplicationIngress

[VirtualApplicationIngress](../../src-server/services/connections/virtual-application.ts)
lets an admitted connector call the protected application without inventing a local
socket or bypassing its middleware.

**Intent and Interface.** A trusted connector receives the protected Station application
through `StationRuntimeOptions.virtualApplication` only after startup completes. Its
Fetch-compatible dispatcher and retirement signal do not supply account, Device or
Project authority. The canonical Station origin is fixed at composition time; the
connector supplies actual client Origin and the existing scoped credentials inside its
authenticated encrypted channel.

**Implementation and callers.** `services/connections/virtual-application.ts` under
`src-server` constructs fresh Requests, refuses cookie and proxy authority, limits open
response custody to 32 requests, and fences late or streaming delivery. Abort rejects
delivery; a handler that has not settled still occupies its request slot. This is not a
guarantee that its application effect stopped. `runtime/bootstrap/station-runtime.ts`
captures the already protected Hono app at route composition, publishes after
initialization, and retires it at replacement or shutdown. No Node socket metadata is
synthesized. See [protected application
dispatch](../design/connection-broker.md#protected-application-dispatch) for lifecycle,
limits and the remaining encrypted-path acceptance.

## RegistrySourceManager

[The source manager](../../src-server/providers/registries/registry-source-manager.ts)
composes the existing visible Skill/plugin providers with sources a person
adds by location and optional ref. [Detection](../../src-server/providers/registries/registry-source-detection.ts)
reads each source within fixed bounds, refusing rather than truncating past
them, and [reads a folder source only inside itself](../../src-server/providers/registries/confined-local-read.ts),
following no link. Root indexes (a Station manifest, a Claude Code marketplace) decide the
kinds they declare, a structural scan finds the rest, and one source can supply
skills, plugins and agents through one catalog entry per kind
([decision](../decisions/registry-sources-detected-by-structure.md)). It
persists source configuration, detections and last successful bounded snapshots
under the Station home. [The configuration reader](../../src-server/providers/registries/registry-source-configuration.ts)
refuses corrupt/unsupported or nonregular files and bounds the file to 8 MiB
and retained snapshots to 32. [Installed-state projection](../../src-server/providers/registries/registry-catalog-installed-state.ts)
uses the current local inventory and source ownership aliases for live and
offline plugin rows. Manifest providers supply one fresh coherent observation
for rows, source locations and untrusted publisher claims. Each local plugin
row also carries [what the app is](../../src-server/providers/registries/registry-app-facts.ts),
read from its package's manifest and layouts within fixed bounds and cached
until those files change; a remote package is not fetched to list it. A snapshot is discovery evidence; source removal/disable and
plugin generation replacement/revocation are checked again before publication
and use. A revoked provider cannot publish its in-flight result or fall back to
its previously cached rows. Plugin-owned Skill catalogs also use the route's
existing caller visibility projection, before inspection/acquisition reads.
Installed-name/conflict projection also withholds provided plugin Skills from
callers who cannot see the owning legacy or portable Agent Plugin.

[Registry routes](../../src-server/routes/plugins/registry.ts) expose source
management and source-qualified catalog tuples. The marketplace retains an
inspected selection through filtering/refresh, preserves equal names, names
partial/stale sources and returns installed content to the existing Library.
[SkillService](../../src-server/services/agents/skill-service.ts) sends exactly
one selected provider through the existing staging/publication owner, records
its reviewed source/catalog revision and observed package digest, and stages
updates before replacing the installed tree. Plugin acquisition retains the
ordinary preview/consent/installer, raw publisher-signed item ID, source key and
applied trust policy; host source IDs cannot authenticate a publisher.

The public shapes and provider interfaces are in
[`catalog`](../../packages/contracts/src/catalog.ts). SDK source actions
invalidate the existing Registry query family. Route tests exercise source
collision, unavailable sources, revision changes, retained installed packages,
signed acquisition, caller projection and provider revocation; UI tests cover
source actions and retained selection. These are local behavioral evidence,
not hosted marketplace, native device, release or arbitrary private-source
qualification. Other index formats and credential-bearing URLs are refused.

## Registry trust policy decisions

[Registry trust policy](../../src-server/services/plugins/registry-trust-policy.ts) owns
bounded policy identity and EventStore compare-and-set decision publication.
`registryTrust` in AppConfig is only candidate configuration; the existing applied
startup/reload owner publishes its epoch after successful configuration construction and
rechecks the candidate under the existing mutation authority. Observations use
`observeAppConfigFile` without initialization or migration. The journal stores SPKI
fingerprints, not PEM keys. The applied decision, acquisition receipt, and local
admission fences are described in [Applied registry trust
policy](../design/registry-trust-policy.md).

## SkillExperienceRuntime

[SkillExperienceRuntime](../../src-server/services/orchestration/skill-experience-runtime.ts)
binds explicit foreground selections to the installed source owner and the
canonical Session turn. The package-content lease/journal and Skill scope owner
revalidate pinned source/dependencies; source admission wraps actual send, steer
and accepting request effects. The existing exact turn attribution mechanism
adds only the bounded retained-snapshot reference to an accepted `turn.started`.

[Immutable snapshots](../../src-server/services/orchestration/skill-experience-snapshots.ts)
live in the same EventStore. Bounded history follows the existing conversation
lineage and Session read authorization. A snapshot without a canonical turn is
not invocation truth; removed sources retain inert history and fail future
admission. Rich pane actions additionally bind the exact current event and hold
the current `agents.invoke` grant. Presentation controls and package-defined
transitions create no second execution lifecycle.

The [contract guide](../reference/skill-experiences.md) links author/schema,
foreground routes, storage and the independent rich example. Controlled route,
provider-bound and frame transport evidence lives in
`src-server/routes/agents/__tests__/skill-experiences.routes.test.ts`,
`src-ui/src/__tests__/framePaneHost.test.tsx` and
`packages/sdk/src/__tests__/skill-experience-pane.test.ts`. Those tests do not
establish a live model, native-device renderer or release receipt.

## AgentPluginLoader

[AgentPluginLoader](../../src-server/services/plugins/agent-plugin-loader.ts) reads
portable package components in place. It is distinct from installation, permission
grants and provider/server-module activation.

**Intent and Interface.** `AgentPluginLoader` selects only locally vendored Agent
Plugins 1.0 schemas, reports component failures, and projects read-only Skill sources
and live ToolDefs from installed package bytes. Manifest-only parsing is shared with
public author builds through `packages/shared/src/agent-plugin-manifest.ts`; it has no
home/data provisioning side effects. Its generated standalone validators retain vendored
schema hashes and are checked by `scripts/agent-plugin-validators-gate.mjs`. Runtime
component discovery remains with this loader. `ConfigLoader` accepts that projection
through its read-only integration-source Interface; Station-owned files retain collision
precedence. Package ToolDefs remain definition-read-only: probes may return ephemeral
health, while mutations refuse until an owner-bound overlay exists, so no Station
integration snapshot can mask an updated or uninstalled package.

**Contract.** Fatal manifest failures discover nothing. Retired Station root fields
`layout`/`layouts` are fatal; other unknown root fields and a non-object `extensions`
value are reported and ignored. Only `io.kontourai.station` is validated. An
object-valued `extensions` map still requires every namespace member to be an object,
without inspecting unknown namespace contents. Vendored schemas resolve from the source
or bundled module asset tree and immutable compiled validators are shared across reads.
Skill, MCP-document, MCP-entry, and unsupported-transport failures remain isolated at
their specified boundary. Every recognized package root is excluded from legacy
recursive Skill discovery, even when the package fails fatally or none of its portable
Skills validate. Unreadable Skill enumeration is isolated to that component. Recognized
packages never enter the legacy `prompts` or copied-`integrations` contribution paths,
and the shared hidden-content manifest scan runs before format dispatch. Stdio path and
environment projection owns containment, default cwd, single-pass placeholders, and
persistent plugin data. Streamable HTTP owns URL and literal-header validation and
refuses redirects so package headers cannot cross origins. No portable component is
copied into a Station integration or Skill directory.

**Seam, Implementation, callers, and tests.** Runtime bootstrap composes the loader into
`SkillService` and `ConfigLoader`; the shared MCP transport consumes the projected cwd
and headers.
The Skill routes also expose an inert installed experience inventory. The loader
uses the existing content lease, yielding digest reads and admission journal to
bind validated definitions to an exact package incarnation/materialization;
SkillService applies the current discovered Skill precedence. Neither that
snapshot nor author capability requirements authorize execution. The controlled
route proof is `src-server/routes/agents/__tests__/skill-experiences.routes.test.ts`.
Directory/git install validates recognized packages through the same loader
while the legacy parser remains an explicit #346 fallback. Behavioral and
real-child-process evidence lives in `agent-plugin-loader.test.ts`,
`plugin-install-transaction.test.ts`, and `mcp-v2.test.ts`. **Do not reintroduce:**
recursive Agent Plugin Skill discovery, copied MCP snapshots, schema fetching,
whole-plugin failure for an invalid Skill/server, or placeholder expansion in
commands/URLs/headers.

## DestinationRegistry

**Intent and Interface.** `createDestinationRegistry(definitions)` composes one
immutable destination inventory. Callers read registered destinations, advertised
destinations for an explicit flag set, ordered sidebar, Customize-navigation or
command-palette projections (a palette entry's `goTo` places it under the empty
palette's Go to list, and an entry without one is found by typing), exact root routes, the destination owning a
`NavigationView`, and the Customize items a person pinned
(`resolveCustomizePins`). Labels and badges resolve when projected, after locale, branding, and
live attention facts exist. The built-in application composition is
`APP_DESTINATION_REGISTRY`.

**Contract.** Composition rejects empty or duplicate IDs, non-absolute routes, duplicate
exact-route owners, duplicate management-view owners, and duplicate sidebar or palette
order slots. A destination's `aliases` are retired ids published plugins may still name
(`registry` for Apps, `connections` for Customize): `get` answers to them, no projection
lists them, and an alias that is empty or already an id or another alias is rejected. Customize rows have unique order within each group and cannot declare a
static `sidebar` slot or be hidden from navigation, so no Customize item is a sidebar
row for everyone. A Customize row is a sidebar entry for the person who pinned it:
`resolveCustomizePins(ids, flags)` maps that person's saved ids onto the advertised
Customize items, in the order saved, and skips an id that names no advertised
Customize item (an unknown id, a place that is not a Customize item, a surface whose
preview is off) or repeats one already listed. The ids are account data
(`customizePins`, `AccountPreferencesStore`), never part of the registry. The Customize page's groups are
`CUSTOMIZE_NAV_GROUP_ORDER` (Your agents, What they run on, What they can reach), and its
projection orders by group, then by order within the group. `customizeItemForView`
names the item a view belongs to, from the same management ownership, so the page's
list and the sidebar's Customize button cannot disagree about it. Composition and
filtering do not invoke labels or badges; Customize projection resolves its optional
label/route overrides. A
flag-gated surface stays registered and routable while `getAdvertised` hides it.
Developer advertisement uses the device-scoped `device:developer-tools` flag; other
flags can come from server previews. `hiddenFromNav` removes the sidebar affordance;
route, palette, badge, and header callers remain independent projections. Parameterized
Project, layout, Task, Agent, connection, and Workspace Pane routes retain their domain
parsers. Dynamic Workspace Panes use their typed availability catalog and join the
palette after static destination projection.

**Seam, Implementation, callers, and tests.** The UI shell composes built-in
descriptors. `routing.ts` consumes exact routes and semantic management ownership;
`ProjectSidebarNav`, the Customize page (`app-shell/CustomizeShell.tsx` and
`views/customize/`), the sidebar footer's Customize button, the sidebar's pinned rows
(`PinnedRows`, from `useCustomizePins`), `CommandPalette`, and the
notification header badge consume their ordered projections. Icons are a presentation Adapter keyed by the registry's finite
icon vocabulary. Future trusted plugin surface contributions must enter at registry
composition and pass the same validation; there is no mutable global `register()`
operation or renderer callback in persisted plugin data. Contract coverage is
`src-ui/src/app-shell/__tests__/destination-registry.test.ts` (including the pins'
resolution) plus sidebar (`PinnedSidebar.test.tsx`), palette, routing, and header suites. **Do not reintroduce:** component-local static destination
arrays, route-to-sidebar switch statements, hard-coded badge copy outside the registry,
mutable post-construction registration, or treating a contributed renderer declaration
as navigation authority.

## Keyboard shortcuts

**Interface and owner.** [KeyboardShortcutsContext](../../src-ui/src/contexts/KeyboardShortcutsContext.tsx)
owns registered handlers, priority, conditional dispatch and local binding
overrides. `useKeyboardShortcuts` exposes registration/binding actions;
`useShortcutRegistry` subscribes readers such as the settings list and palette.
Registration must not re-render registering components into a loop. A replaced
handler's identity and registry order remain observable even when its display
metadata is unchanged.

**Persistence and dispatch.** [Shortcut preferences](../../src-ui/src/settings/shortcutPreferences.ts)
use the [device store](../../src-ui/src/lib/device-settings-store.ts), separately
for ordinary overrides and command skills. [Settings import/export](../../src-ui/src/views/settings/utils.ts)
carries those values. Dispatch skips disabled registrations and matches the
normalized key and modifiers before evaluating the registered `when` expression
and live modal/input ownership. Unmatched typing does not scan the document for
shortcut eligibility; matching candidates still read current ownership on every
press. Priority wins, then registry order. Browser or OS interception remains
outside that matcher.
Plugins register through the SDK's `useShortcut`, which the
[SDK shortcut binding](../../src-ui/src/core/sdkShortcutsHost.ts) files under
`plugin.<owner>.<id>` (owner: the verified installed-plugin name,
percent-encoded; none means refused `unbound`) at priority -1, below Station's
default 0. Dispatch skips a plugin shortcut on a
[reserved kernel or text-editing chord](../../src-ui/src/contexts/kernelReservedShortcuts.ts),
and registration refuses one.

**Editor.** The [settings list](../../src-ui/src/views/settings/KeyboardShortcutsSection.tsx)
describes registered `when` rules and the dispatcher's modal and focus guards.
It checks the first matching effective chord when offering replacement. Key
matching, chord comparison and capture share the same Space normalization,
including saved bindings with the `Space` name. The
[user guide](../guides/keyboard-shortcuts.md) covers device persistence,
platform interception and read-only mobile settings.

**Evidence.** [Editor tests](../../src-ui/src/__tests__/KeyboardShortcutsSection.test.tsx)
and [registry tests](../../src-ui/src/__tests__/KeyboardShortcutsContext.test.ts)
exercise prompt-free dispatch under changed registration and focus rules.
A [Chromium fixture](../../src-ui/src/__tests__/shortcuts-cheatsheet-layout.browser.test.tsx)
captures, saves, reloads and dispatches a Space chord through the production
editor and provider. Physical keyboard and native-shell interception require
their own evidence.

## ColorThemes

**Purpose.** A person chooses a named palette (Catppuccin, Rosé Pine, Gruvbox,
Nord, Tokyo Night) on top of light and dark; `station` sets nothing. The
[decision record](../decisions/user-color-themes.md) owns settings,
compatibility and precedence.

**Interface.** The [catalog](../../src-ui/src/lib/color-theme-catalog.ts) is the
single source of every value: per family, flavors mapped onto the `--k-*`
roles and Station's functional colours, named accents and per-flavor channel
brands. [color-theme-selection.ts](../../src-ui/src/lib/color-theme-selection.ts)
resolves the `colorTheme`, `colorThemeFlavor` and `colorThemeAccent` settings
against a small generated index (unknown ids fall back, nothing throws), so
the startup path never loads the catalog;
[color-themes.ts](../../src-ui/src/lib/color-themes.ts) exposes
`COLOR_THEME_OPTIONS` for a picker; the one picker is the lazily loaded
[Appearance page](../../src-ui/src/pages/AppearancePage.tsx), which reads the
root attributes and shows a chosen family as loading until they name it.
[color-theme-apply.ts](../../src-ui/src/lib/color-theme-apply.ts)
loads the selected family's stylesheet, stamps `data-color-theme*` and
`theme-color` once it has loaded (a failed sheet is not claimed, is marked
with `data-color-theme-failed` and is requested again only when the selection
changes or on `retryColorTheme()`), records the rendered appearance in
[appearance-cache.ts](../../src-ui/src/lib/appearance-cache.ts), and stays
bound to the settings store from `main.tsx`.
[branding-theme.ts](../../src-ui/src/lib/branding-theme.ts) re-rates a
white-label brand on the theme's surfaces.

**Generated artifacts.** [color-theme-css.ts](../../src-ui/src/lib/color-theme-css.ts)
renders one stylesheet per family, the splash subset, the runtime index and
the index block in [startup-theme.js](../../src-ui/public/startup-theme.js);
[gen-color-themes.ts](../../scripts/gen-color-themes.ts)
(`npm run gen:color-themes`) only writes them. Selector weight, not load
order, decides precedence against `index.css` and the channel blocks.

**Evidence.** [Contrast](../../src-ui/src/__tests__/color-theme-contrast.test.ts)
rates every family, flavor and accent with `@kontourai/ui/contrast`;
[artifacts](../../src-ui/src/__tests__/color-theme-artifacts.test.ts) fails on
drift or a startup bundle that reaches the catalog;
[cascade](../../src-ui/src/__tests__/color-theme-cascade.test.ts) runs the real
startup script, store and applier against the real stylesheets in Chromium,
including the appearance cache, a slow sheet and Station's unchanged default.
A signed-in person's appearance is in force before first paint only once this
device has rendered it. No native shell or rendered screenshot is covered.

## UnifiedSearchService

**Intent and Interface.** `UnifiedSearchService.search(request, signal)` asks
one to eight immutable typed Providers for independently authorized pages and
returns a versioned result envelope whose key includes provider and semantic
owner identity. Results retain kind, exact scope, matched fields, currentness,
and a typed open intent that must be re-resolved by
its owner before navigation.

**Contract.** Query, provider, result, string, count, byte, continuation, and
result-acceptance deadlines are fixed by the host. Elapsed monotonic checks
reject late results even when synchronous work prevents the timer from firing.
This in-process aggregator cannot preempt synchronous provider callbacks and
does not establish a server responsiveness bound. The production Task and
transcript providers use the isolated read owners described below; arbitrary
providers do not inherit that isolation. Returning a Promise alone would not
establish it.
Provider output is cloned and validated;
unknown shapes, duplicate identities, excessive pages, throwing accessors,
timeouts, and exceptions become source-level unavailable state without error
detail. Restricted sources return no results or resource counts. A partial,
stale, restricted, or unavailable source never erases authorized results from
another source, and ranking uses provider relevance only—not trust or inferred
correlation. Same-text ids from different Station/tenant/Console owners cannot
collide. Provider continuations are wrapped by the host and bind provider
owner/version, normalized query, and exact filters. Providers are composed over
request-bound read authority, but the aggregate result does not invent a host
authorization receipt; navigation must re-resolve current authority. Console
projection is a contract owner only: Station has no sibling
store reader, and cross-product results remain blocked on a published Console
Adapter.

**Seam, Implementation, callers, and tests.** Public shapes live in
`@kontourai/station-contracts/unified-search`; server composition and validation
live in `src-server/services/search/unified-search-service.ts`. Initial local
Adapters map the existing authority-filtered Session message index and the
personal-mode TaskGraph list. The Task Adapter is deliberately not eligible for
hosted composition until a tenant-bound Task store exists. The runtime/API/SDK
slice below adds read-only transport for the palette’s Task and message results. File scans, output/receipt providers, and a published Console adapter are
not part of this composition. Focused behavioral evidence lives in
`src-server/services/search/__tests__/`. **Do not reintroduce:** a universal
resource graph, sibling-repository scraping, provider-supplied owner stamping,
unauthorized hit/count projection, cached-snippet authority, inferred identity,
unbounded fan-out, or a second command-palette registry.

The current Task and message providers return bounded result windows and do
not issue search-page continuations; they reject a provider continuation if
one is supplied. The generic aggregator's continuation support is a separate
contract from the inspector's content-bound message pagination.

**Task-only isolation prerequisite (#1413).** `TaskGraphService.createPersonalSearchReader(stationId)`
binds one explicit-lifecycle reader to that owner's canonical file. Its fixed
worker operation reuses TaskGraph validation, ordering, and JsonFileStore's
missing-primary `.previous` recovery; corrupt primary data never falls back.
The worker accepts files up to 8 MiB (with a bounded one-byte overflow probe;
oversize is unavailable, not empty). Project and Task filters select the
scope before the 1,000-Task content window. An exact query-ID match is selected
from the whole authorized file before that window and ranks above title and
message matches. Description snippets center on the match when one exists.
A larger scope still reports a partial window; only a bounded provider page
crosses the port.
One request may execute per reader; there is no queue. The runtime warms both
workers at composition and awaits the readers needed by each operation before
starting its read deadlines. Readiness is bounded by the worker's own deadline;
a cold or replacement worker can therefore add wait time outside the read
budget. Deadline/cancellation fences result acceptance and retains the
exact worker until exit/termination is confirmed. An uncertain or rejected
cleanup occupies the slot; `inspect()` reports retiring/incomplete and bounded
`close()` reports winding-down/incomplete. Repeated close joins pending cleanup
and retries only settled rejection. The owner must close the reader. This is
trusted first-party CPU isolation, not a hostile-plugin security sandbox, and
is not a host-wide pool or a new authorization authority. Do not allocate one
reader per request. Runtime composition below owns the caller; supported-platform
responsiveness qualification remains open. Existing arbitrary Provider callbacks remain in-process and do
not acquire an isolation guarantee from this Task-only slice.

**Transcript read/auth isolation (#1413).** `OrchestrationService.createIsolatedTranscriptSearch()`
is the explicit-lifecycle composition seam used by the runtime owner.
Runtime initialization/recovery must precede query admission; it is not hidden
inside the request deadline. Canonical FTS ranking/scope terms and owner SQL
live in `transcript-search-queries.ts`, reused by EventStore and a read-only
worker. The worker never constructs EventStore, migrates a database, or receives
a branded SessionReadAuthority. Missing databases/schema and oversized read
facts are unavailable, never empty/ownerless success. Candidate content is
bounded before leaving SQLite; excerpts, identities and the current authorized
conversation title cross the worker port. A missing or oversized title falls
back to the message role label; it does not invent a conversation name.
For ACP completions without a final output field, the index and exact reader
use the text deltas recorded before that completion in the same execution Session
and turn. Existing indexes recover those replies in bounded backfill windows.
The existing single SessionAuthorization applies the same personal/hosted/
legacy policy with async cold owner lookups and positive-only caching. Its
generation fence invalidates in-flight lookups on owner/tenant changes. Parent
principal currentness and the generation are rechecked before publication.

**Owner-backed exact open reads (#1363).** The same Task reader now supports a
fresh personal-only Task/project point read, and the same transcript reader
supports exact Session metadata and indexed-message event point reads. Hosted
Task authority is rejected before worker admission. The search route first
resolves a Project filter given as id or slug to the Project's slug (refusing
one that names no Project). Transcript owner/tenant and
optional project filtering happen in SQL before the search limit; parent
SessionAuthorization, principal currentness, cancellation and runtime generation
still gate returned facts. Indexed messages carry an exact `matchedEventId`
separately from the legacy `messageId` navigation anchor, which multiple events
in one turn may share. Unified hit identity uses the exact event when present;
old providers' navigation-anchor API remains compatible. New message opens
require an exact Session/event pair, verify the canonical event still exists,
and never follow lineage to a newer child. Typed open locators are not cached
authorization receipts. These methods reuse one reader slot and its retained
cleanup, with no new worker per call or synchronous fallback.
The complete query plus authorization sequence has one two-second acceptance
deadline, one active query and no queue. Task and transcript workers share
private termination custody, not a plugin execution framework. EventStore
close reports pending/unavailable while its read worker remains outstanding;
Orchestration shutdown also fences and settles its reader. Native SQLite work
may defer thread termination until its native call returns; uncertain cleanup
retains the occupied slot and is never reported complete. This is CPU isolation
for fixed first-party reads, not a sandbox or a hard-real-time/preemption claim.
**Runtime/API/SDK slice (#1363).** `StationRuntime.configureRoutes` constructs
one `RuntimeSearch` after initialized Orchestration is published. It uses the
existing handshake `environmentId` as result `stationId`, without inventing a
machine/logical-Station identity. Request-bound lightweight adapters reuse one
Task owner and one Orchestration transcript owner; hosted Task search is
restricted and never invokes its worker. `POST /api/search` and
`POST /api/search/resolve-open` use closed 12 KiB bodies and the same
`orchestration:read` pairing scope as existing Task GET routes. No owner or
authority fields are accepted. The ingress-derived SessionReadAuthority,
request abort and live principal scope are checked before and after owner I/O.
Responses are private/no-store. Search/read outcome telemetry contains only
bounded operation/state labels, never queries or resource identities.
Shutdown fences admission synchronously before initialization/configuration
drains, keeps the Task close capability when retirement remains pending, and
leaves transcript shutdown to Orchestration/EventStore. SDK cached hooks require
the existing API-base/authority-epoch request scope and hide cached snippets
until a fresh successful read. Real owner+Hono tests live in
`services/search/__tests__/runtime-search.test.ts`; mounted SDK tests cover
same-origin epoch replacement. The palette caller is described below. Additional
source kinds and supported-platform responsiveness qualification remain deferred.

The SDK root publishes hooks/query keys only; direct operations stay on the
existing React-free `/client` entry. Hooks load that client lazily after
capturing request/scope, recheck cancellation, and use the existing live
credential-authority guard. This avoids introducing a shared search chunk
into the first-paint dependency table while retaining the full typed API.

Search routes bind the same exact ingress principal and home-possession fact
as conversation reads, not the server's OS display alias. A streaming bounded
validator preserves the authenticated Request object and its WeakMap bindings.
The single SessionAuthorization owner derives at most one legacy owner bridge,
only for a personal local-operator authority with home possession; SQL groups
the canonical/legacy owner postings before tenant/project/content filters and
the result limit. Paired, WhoIs, hosted, and remote-operator-only authorities
cannot claim the bridge. Final parent authorization still checks each result.
Failed initialization synchronously fences the captured runtime search, then
retains both retirement capabilities until actual closed proof. EventStore can
release only that identical closed source, never pending/replaced/closing
storage. Retry constructs a fresh Orchestration reader; old wrappers and old
async authorizers remain stopped and cannot borrow its worker. No broad provider
shutdown or source replacement is inferred from a failed search cleanup.

**Exact-message inspector (#1436).** The Global find preview combines local work results with
the shell’s command registry. Connected message search remains an explicit
choice. With the preview off, the command palette offers local Workspace
search as a separate mode. A lazy read-only inspector consumes
`POST /api/search/read-message` through the public SDK with captured authority.
The same isolated transcript owner selects prompt/output text from the exact
canonical event, bounded in SQL before JavaScript materialization. Search-index
text is never a displayed-message authority. Content-bound pages preserve the
Session/event and reject mutation, deletion and authority loss. An optional
assigned Agent identity is projected only from recorded owner metadata. No
ChatDock current-conversation resolution, default Agent, second index or worker
is introduced. Task navigation passes existing unsaved guards, then performs a
fresh exact-open read and a final synchronous currentness check before the
canonical route commit. The managed-browser exact-message proof and focused
owner/SDK/UI tests are the evidence route for this tracer; broader source and
platform qualification remains separate. The runtime warmup regression suite
is `services/search/__tests__/runtime-search-worker-warmup.test.ts`; it tests
worker ownership, cold-start readiness and shutdown rather than a production
latency guarantee.

## WorkspacePaneHostContributions

**Intent and Interface.** `createWorkspacePaneHostContribution()` binds one versioned
package-level contribution to an exact plugin installation generation and Project. It
projects host-level prompt actions plus explicit available/default Agent state and
dispatches only an owner-qualified action key. Pane-local actions remain on their
descriptor; a host action is declared once and is never duplicated across every Pane.

**Contract.** An `own-plugin-agent` declaration carries only a clean Agent id; the host
adds plugin and installation-generation identity and re-resolves that exact ownership
before every launch. A `station-agent` is explicit and still passes Project availability
policy. Every action Agent and default must appear in the declaration's available set.
`requiredAgents` remains only a Pane availability requirement and is not accepted as
action or selection authority. Projection and dispatch recheck installation authority
around awaited Agent resolution, and a resolver that returns a different owner,
generation, or Agent is unavailable. Legacy migration is deterministic and read-only:
exact `<plugin>:<clean-agent>` spellings become owner-relative references and
`globalSkills[].prompt` remains literal prompt data. Legacy `prompt` actions require
manual review because the old path ambiguously used both `data` and `label`; another
namespace, an external/internal action, or an action with no explicit/default Agent
likewise returns `manual-review` rather than inventing routing.

**Seam, Implementation, callers, and tests.** Public data shapes live in
`@kontourai/station-contracts/workspace-pane-host-contribution`; validation,
deterministic legacy projection, owner/Agent resolution, and prompt-launch dispatch live
in `src-server/services/plugins/workspace-pane-host-contributions.ts`. The injected
prototype dispatcher is not production admission. WorkspacePaneHostAdmission below
supplies the real invocation guard; WorkspacePaneHostActions composes its production
route, SDK, host UI and example semantic migration under #1372. Focused tests execute
dispatch through the bound launcher and prove owner retirement, identity equivocation,
namespaced migration, and refusal without an Agent. **Do not reintroduce:**
first-required-Agent selection, punctuation-based owner inference beyond exact legacy
migration, ambient default Agent fallback, duplicated global actions, caller-provided
plugin ownership, navigation URLs in prompt intents, or persisted Layout rewrites.

## WorkspacePaneHostAdmission

**Intent and Interface.** `createWorkspacePaneHostAdmission()` prepares one installed
package's inert `workspacePaneHost` action for an exact Project, then lends one
server-only invocation capability to the existing foreground execution owner. It
captures the installation journal incarnation and selected physical artifact digest,
explicit own-plugin clean Agent identity/ownership marker, Project revision, authored
Agent spec and exact literal or registered prompt body. Legacy direct installations
retain explicit compatibility. Preparation is not activation or permission to execute;
the capability is one-shot and valid only inside its installation lease.

**Contract.** Admission linearizes at the irreversible provider invocation, not when its
Promise later settles. The existing plugin-content full-effect lease is acquired outside
Session coordination. At the final start call, and before the existing turn
`beginInvocation`/provider call, the Project revision read guard precedes the short
Agent identity guard. These guards recheck the exact Project, Agent bytes/owner,
installation digest and body binding, then synchronously invoke and return a boxed
Promise; Project/Agent locks release before network settlement. The identity lock never
spans an awaited provider operation. Reentrant installed-content changes are checked
again, not hidden by the outer lease. After invocation, existing receipts retain
accepted/pending/unknown effect truth; policy change cannot turn that into cancellation
or permission to replay. Captured Agent, Project, credential, presentation and
stall-window inputs are passed through the existing resolver rather than rereading
ambient replacements.

**Seam, Implementation, callers, and tests.** `ProjectFileTransactions` owns the
additive exact-revision read guard; `capturePluginAgentInvocation` reuses the canonical
Agent parser and identity mutation lock; installation and admission share one
plugin-Agent marker parser. Prompt-file discovery remains the in-place command-skill
source with bounded invocation reads. `OrchestrationService` and the existing foreground
tool adapter accept the server-only capability, never public JSON. The production
WorkspacePaneHostActions bridge below adds the route, SDK and host UI caller, with a
separate grant admission and one-shot delivery ticket. Its controlled-provider tests
exercise actual Session commands, turn invocation and EventStore receipt/event readback,
including pending-resolution and final-boundary races. Native execution carries a
private companion through the existing authorized-turn relay and repeats captured
admission at the native model-call boundary. Worktree provisioning enters the canonical
execution owner through a guarded phase and mints a private exact Session/Project/CWD
binding; start cannot use a pending, cross-Session, or different-directory binding.
Explicit non-plugin Agent references remain unavailable; none silently substitutes
another execution path. This is not Agent Plugins namespace activation or migration
completion. **Do not reintroduce:** a content lock acquired inside Session coordination,
a network await while holding the Agent identity lock, label/colon inference for
registered prompts, mutable captured snapshots, first-required-Agent defaults, raw
database authority or an automatic retry after possible invocation.

## PackageMcpAdmissionJournal

[The admission journal](../../src-server/services/plugins/package-mcp-admission.ts)
remembers selected package generations and whether an MCP effect may have started. Its
records constrain later admission; they are not proof that a process tree or remote
effect has stopped.

**Intent and Interface.** EventStore composes one journal on its existing SQLite handle.
Host installation observations mint exact incarnation identities; `reserve` retains a
pre-effect claim, `enterEffectBoundary` is one-way, and `requestRetirement` fences new
admission for that package. The returned claim alone may release a proved never-started
reservation. SDK settlement retains possible effects, and foreign, crashed or PID-reused
owners are never pruned.

**Contract.** The active journal bounds generations and claims; settled effects and
retired empty generations move into separate SQLite history tables. That compaction is
not a bounded total-history or safe-deletion guarantee. Corrupt or oversized metadata
and uncertain commit acknowledgement fail closed. No filesystem path, integration
definition or secret is duplicated. `inspectMutationImpact` reports positive recorded
history or unclassified/unavailable, never a negative safety proof. Every inspection
says `mutationAllowed: false`: compatibility and native/descendant/remote terminal
proofs are absent. No destructive permit API exists. This is shared control-plane
evidence, not a supervisor or sandbox.

**Seam and tests.** EventStore owns schema/open/transaction lifetime and exposes the
memoized journal before later runtime service composition. `PluginInstallationService`
composes asynchronous installation-state and materialization backends; the local
implementation reuses this journal. Portable loader definitions carry captured admission
into existing MCP custody, and portable install/remove routes publish or withdraw
generation selection while retaining old code and the independent data scope. Two real
EventStore processes in `package-mcp-admission.test.ts` cover concurrent
reservation/fencing, owner crash, exact no-effect release, same-content incarnation ABA,
commit uncertainty and fixed-capacity refusal. See [MCP UI
host](../design/mcp-ui-host.md#shared-package-admission-evidence-control-plane-prerequisite).
**Do not reintroduce:** new database opens, bare SDK-close drain receipts,
dead-parent/TTL release, declaration absence as historical proof, or a mutable caller
flag that upgrades this evidence into package deletion authority.

Public executable readers use `capturePluginRuntimeArtifact()` in
`src-server/services/plugins/plugin-runtime-artifact.ts`: the local installation adapter
supplies the selected physical root and admission state, and the reader checks its fresh
content digest. Pending activation cannot supply manifests, bundles, or server imports.
Public routes retain the captured artifact through module acquisition and recheck
currentness and grants before plugin callbacks; bundle delivery checks currentness again
after the asynchronous read. The runtime helper has no activation bypass and no
independent persisted state. `plugin-runtime-readiness.test.ts` exercises the real
journal and HTTP routes across pending/ready selection, content mutation, and stale
caller declarations. Operational subscription discovery unions journal-selected
identities with legacy inventory, binds each observer to the captured generation and
digest, and rechecks before dispatch. Reviewed-source resolution carries the same
capture through owner module reads and the final contribution publication. Neither
background reader accepts the installer's private pending-activation composition
capability. Ordinary provider boot also passes ready captured manifests to the existing
provider resolver, carries the physical artifact into preparation, and checks
grants/currentness before construction and at registry publication. An object exported
before a failed post-import check is disposed through the existing provider owner; a
refused factory is not run. Registry entries retain a separate ordinary readiness guard
and explicit activation-view predicate. Ordinary getters hide pending entries; a view
expires with its issuing activation owner. Returned methods recheck that same authority,
including previously captured method references. The existing retirement owner can still
call cleanup methods after revocation. A failed replacement keeps registry ownership
unchanged but does not leave changed source bytes callable through an older handle.

Inert installation discovery is separate from invocation capture:
`plugin-catalog-installation.ts` may project a validated pending declaration with typed
readiness, while executable readers still require ready admission. Plugin inventory
finishes awaited Git metadata reads before its synchronous current-selection projection.
Distribution catalogs discover journal-selected identities without aliases and preserve
disabled pending Panes with an explicit availability reason. The UI does not fetch
pending bundles, and recovery uses the SDK's fresh-preview consent flow. Post-ready
events refresh Project Pane and host-action queries as well as plugin inventory; they do
not authorize retries.

**Required slots.**

The [required-slot contract](../../packages/contracts/src/required-slots.ts)
owns the single override → default → default-failed decision. The
[installation adapter](../../src-server/services/plugins/required-slot-service.ts)
reads the existing Home-role grant against live installation state for each
`GET /api/plugins/home-role`; the visibility projection also covers its slot
metadata. No second persisted selection or cross-request resolution cache is
created. The [UI host](../../src-ui/src/workspace-panes/RequiredSlotHost.tsx)
serves Home and the shared Inbox/Chat pane. Default render errors reach the
pane recovery frame; selection refusal and repeated default boundary catches have
non-authoritative renderer diagnostics. Slice f must use a kernel-owned
channel for safe-mode authority. Default mutation protection is
shared by the installer, lifecycle/configuration routes and distribution
lifecycle service. See [the guide](../guides/plugins.md#required-home-and-inboxchat-slots)
for consent and extraction limits and the route/component evidence owners.

## InstalledPluginInventory

[The inventory scanner](../../src-server/services/plugins/installed-plugin-inventory.ts)
keeps broken installations visible so a user can repair them. It does not make a
directory name into a validated plugin identity.

**Intent and Interface.** `scanInstalledPluginInventory()` freshly scans installed
directories and local managed aliases in deterministic order. A readable valid manifest
returns its parsed manifest; a missing, unreadable, unsafe, malformed, or invalid
manifest returns a rejected entry naming only the directory plus a bounded path-free
reason and recovery instruction. Rejections are not persisted in a second registry.

**Contract.** The scanner reuses the canonical manifest loader, including its Agent
Plugins dispatch when that loader is present. Hidden staging directories remain absent.
Malformed JSON never echoes source bytes, and filesystem diagnostics never reach the
collection response. Missing-manifest and manifest-read/validation rejections emit a
structured warning through the supplied logger. A failure resolving a managed alias
currently returns a rejected row without that warning; collection visibility and logging
are separate. Provider resolution and Registry installed-state consume only valid scan
entries, while `GET /api/plugins` projects both valid and rejected entries. A rejected
directory has no trustworthy plugin version, permissions, bundle, settings, update, or
removal claim. Apps › Library therefore gives it a distinct selection identity,
renders the exact rejection and repair instruction, and offers only the existing Reload
plugins recovery action.

**Seam, Implementation, callers, and tests.** The canonical collection route, provider
resolver, and JSON manifest registry share this scanner; the SDK validates the
rejected-row union and Apps › Library renders it. Unit tests cover
classification, secret/path suppression, fresh repair recovery, logger routing, SDK
validation, view-model reload ordering, and visible detail controls.
`tests/plugin-rejection-visibility.spec.ts` is the managed-browser repair/reload
acceptance route; unit tests do not establish that browser journey. **Do not
reintroduce:** catch-and-continue inventory loss, `console.debug` rejection reporting, a
persisted rejection cache, a fake version, valid-plugin controls on a rejected row, raw
JSON parse snippets, filesystem paths, or treating a directory name as validated plugin
identity.

## DesktopStartupReadiness

**Purpose.** The [pure readiness transition](../../src-desktop/src/startup_readiness.rs)
keeps a packaged desktop window from revealing application content before two
facts agree: the native host has proved the current sidecar identity, and the
main WebView has committed its React mount. The ticket binds generation,
instance ID, child boot ID and API base. A native page-start callback permits
identity proof but is not proof that the renderer mounted.

**Packaged runtime.** Desktop's registry helper and owned backend use the private
`station-node` executable beside the app, without changing the user's PATH.
Before claiming a home, Desktop validates the shared saved-connection list.
An unmarked legacy runtime root can offer explicit empty-list creation only
when filesystem and credential inspection find no saved-connection history;
confirmation revalidates under shared locks. Missing metadata after prior
initialization stays a restore-backup refusal. See [desktop build](../guides/desktop-build.md#packaged-runtime)
and [missing saved connections](../user/native-recovery.md#missing-saved-connections).

**Identity and reveal.** [Tauri composition](../../src-desktop/src/lib.rs) owns
the current ticket, credential-bearing profile selected for the exact channel
home, OS-held credential and authenticated `/api/system/identity` check.
It rereads profile binding after network I/O and the supervisor ticket before
commit. Renderer-selected profiles and historical `setupSource` do not authorize
this bundled-startup proof. Native page/ticket callbacks request the proof;
the [eager React liveness sibling](../../src-ui/src/platform/native/rendererLiveness.tsx)
reports only mount through `useLayoutEffect`, outside `PlatformBootstrap`.
StrictMode/remounts share one module-owned attempt. The host retains early
page/mount facts until DesktopServerState exists and replays them in order.

While waiting on macOS, the host can show a native startup cover drawn like the
renderer startup screen at rest: its background and text colors for the
window's appearance, the channel mark and "tation" in Fraunces as one centered
wordmark, the river track (with its moving crest unless Reduce Motion is on)
and a short centered status line below it. The WebView
stays alive at zero opacity, and the temporary accessibility hierarchy exposes
the cover rather than hidden application content. Reveal removes the cover,
restores opacity and normal AppKit accessibility children, then focuses that
same WebView. Merely hiding the WebView or copying a reveal-time accessibility
snapshot would change those guarantees. Covering always clears first
responder before the default **Restart** may take it, and WebKit can still
retake it for the hidden WebView, so while the cover is up a window-scoped key
monitor evicts the WebView from first responder and routes every key-down and
key-up event (modifier-only changes still reach the page; they type nothing):
Return chooses **Restart**, Tab/Shift-Tab/Space operate only the cover's own
buttons, Escape and typing are swallowed, and only the Quit, Close, Hide, Hide
Others, Minimize and window-cycling Command shortcuts pass, identified by the
typed ASCII letter or, when the layout types a non-ASCII character, by the US
ANSI key position (editing shortcuts would target the page). Reveal or
main-window destruction removes the monitor and the retained button target.
Closing the main window only hides it; until the next explicit activation,
startup recovery is deferred, and each cover change decides on the main thread
when it applies whether to order the window front, so neither a queued cover
nor a late reveal brings the hidden window back. Cover
content is requested while the readiness lock is held, so it cannot land after
the reveal of an admitted window.

**Recovery.** Server loss invalidates a pending identity proof without erasing
an already mounted renderer. A new main page invalidates its pre-ready mount
without inventing server loss. Proof is single-flight; a relevant profile write
can wake a bounded retry while waiting. The 30-second deadline is a waiting
threshold, not a liveness verdict: it marks the epoch overdue and offers
recovery once, but never restarts or signals the sidecar. An overdue epoch
still admits the exact late ticket, identity proof and mount, which reveal the
window without user action. The renderer's
[bundled-profile bootstrap](../../src-ui/src/platform/native/bundledLocalProfileBootstrap.ts)
treats `starting`, `restarting` (the supervisor's attempt cap ends that in
`failed`) and `stopping` (set only by a manual restart, which always respawns)
as progressing. It asks the host whether its WebView is already shown
(`startup_window_admitted`: a non-main window, or the main window once
readiness is Ready or bypassed) when the owned sidecar is `failed` or
`stopped`, and after its fast-poll budget of about a minute. A covered main
window has no wall-clock limit: it keeps waiting in place behind a cover that
offers Restart/Quit after the deadline, so a fresh home still gets the profile
its identity proof requires after a long boot, and an explicit Restart lets the
same bootstrap author and authorize on its normal path. A shown window has only
the in-app recovery UI, so it releases the loader at once for a terminal
sidecar, or after that budget for a progressing one, and then stops polling.
Because the mount commit sits outside `PlatformBootstrap`, identity commit plus
renderer mount can reveal the window while the bootstrap is still authorizing. On macOS the cover switches
in place to a "taking longer than usual" message, a line naming the usual cause
(a one-time upgrade after an update), **Restart** (the default button) and
**Quit**; a background (tray-only) launch defers it until
activation. Hosts without a cover (Windows, Linux, a macOS cover dispatcher
that did not start, or an overdue cover task that failed) show a native dialog
with **Restart**, **Quit** and **Keep Waiting**. The dialog does not block the
main thread; dismissing it keeps waiting and re-offers the choice after 30,
then 60, then every 120 seconds while that epoch is still overdue. Like the
Windows/Linux dialog, a macOS fallback alert can outlive the condition that
showed it (for example after the window reveals); its buttons are then inert.
Restart starts a new epoch: with a current owned ticket it first reprobes
without restarting; a later Restart or a missing ticket restarts only the owned
sidecar. A service-owned/unowned backend re-runs the native recovery commit
instead of signaling a durable service, so a late renderer mount still
reveals. Quit exits only while that same epoch is still overdue. Routing is
exercised through a recording host in the
[desktop crate tests](../../src-desktop/src/lib.rs).
Activation never restarts anything. Dev has an explicit bypass. Activation
waits for the appropriate state, and startup readiness does not re-hide a
window already admitted as ready.

The status bridge projects sidecar generation/instance/boot identity and clears
child fields after loss; the generation-tagged stdout handshake remains a
separate admission check. The supervisor has no boot or handshake timeout of
its own: it waits for that handshake or for the child to exit. No browser
timer, automatic renderer polling, cache reset or CSP weakening supplies
readiness.

Pure Rust state/claim tests and
[startup wiring tests](../../scripts/__tests__/startup-readiness-static.test.ts)
cover the decision boundaries, including the fronting decision for a window
the user hid. That AppKit code applies that decision is only a
source-structure pin: each occurrence of a fixed list of window-raising
spellings (order-front, activate, unhide, show and focus variants) in the cover
code must sit inside the fronting gate; other ways of raising a window would
not be detected. These tests do not prove
AppKit pixels, the cover's buttons, OS dialogs, real IPC or packaged
behavior. The [native verification guide](../guides/native-shell-verification.md)
and [recovery guide](../user/native-recovery.md) keep those platform checks
separate.


## NativeApplicationSignaling

Desktop clients need to exchange connection offers and answers through a broker
without exposing routing credentials to their renderer. The native shell's
[peer owner](../../src-desktop/src/native_application_peer.rs) uses the existing
[relay custody](../../src-desktop/src/native_relay_redemption.rs) and registers
prepare/open/read/sign/close commands in [lib.rs](../../src-desktop/src/lib.rs).
The existing binding command supplies public profile, surface and approved-trust
metadata. The retained diagnostic signaling path cannot mint peer proof authority.

**Interface and custody.** Prepare names a saved profile and exact revision;
the host derives current Device/binding/receipt, trust and grant and mints an
opaque handle and nonce. Open adds only the exact bounded offer SDP; read names
the handle. Rust verifies Station's signed nonce, connection identity, both SDP
digests and DTLS fingerprints before accepting the transcript. A verified
transcript does not establish browser DTLS connectivity or account authority.
Sign constructs one Device proof for an allowlisted method/path/query and bounded
body, using current host owners. No caller supplies claims, hashes, signing bytes,
keys, bearer or a fabricated connected assertion.

**Results and recovery.** The handle exists before network opening, so an
uncertain open is recovered by reading the same handle. Each peer admits one
proof; owner/epoch changes, stale transcripts, replay and expiry refuse. The
client may shorten a read deadline but cannot extend a prior one. Bounded handle
tracking retires failures, late completions, cancellation, close and expiry.

**Integration boundary.** The [native adapter](../../src-ui/src/platform/native/nativeApplicationSignalingBridge.ts)
and [Connect transport](../../packages/connect/src/core/nativeApplicationTransport.ts)
consume the host lifecycle. Browser RTC remains client-owned; Connect verifies
the Station proof before applying the answer, then adds the exact Device proof
through the post-open request hook. Independent structured account operations
prepare the complete account exchange body before that hook freezes/signs it.
These opt-in libraries do not select a default route, enroll a Device or bypass
server account/Project checks. The browser/Node diagnostic lab does not exercise
this Tauri interface. Source and service tests do not establish
executed IPC, native keyring behavior or a packaged/device journey. See the
[native command contract](../design/native-capabilities.md#desktop-application-signaling-commands).

## Native relay enrollment

The [host coordinator](../../src-desktop/src/native_enrollment_host.rs) owns one
profile-bound enrollment attempt, its OS journal, recipient key, exact Device
candidate and activation publication. The
[contract](../../packages/contracts/src/native-relay-enrollment.ts) exposes
public preparations and opaque operation handles. The
[UI controller](../../src-ui/src/platform/native/nativeRelayEnrollmentClient.ts)
and [wizard](../../src-ui/src/views/connections-hub/NativeRelayEnrollmentWizard.tsx)
use fixed host operations through a fresh verified encrypted peer. Network
cleanup does not cancel a staged or committed enrollment. Explicit cancellation
retires only the owned attempt. Recovery reads host state; an active transition
must pass the host's currentness lookup before accepting its profile revision.
Expired candidates can use a newer routing generation only for signed terminal
cleanup under the unchanged broker, Station, enrollment, installation and trust.
The original ceremony remains bound to its old generation; no active or staged
Device can use this exception.

The [Station service](../../src-server/services/identity/native-relay-enrollment-service.ts)
requires supported pending account verification and a real operator's approval
of the exact person/Device candidate. Signed, HPKE-encrypted delivery contains
the Device credential only. Activation grants neither an account continuation
nor Project membership. The [native enrollment record](../design/native-relay-enrollment.md)
traces cryptography, journals, revocation and the evidence boundaries. Combined
Rust tests and mounted frontend/server composition pass; fresh packaged iOS,
actual process recovery and two-person public delivery remain unqualified.

## Native relay link intake

The public [link codec](../../packages/shared/src/native-relay-link.ts) belongs
to `@kontourai/station-shared/native-relay-link`. SDK and server consumers use
that published leaf; Connect retains a compatibility re-export of the same
implementation. Moving its package owner preserves parsing, wire format and
refusal rules; it does not grant trust or move native secret custody.

The [host intake](../../src-desktop/src/native_relay_link_intake.rs) owns bounded
invitation custody, public pending handles, cancellation and expiry. The
[typed envelope](../../packages/contracts/src/native-relay-link.ts) separates a
public first-contact route intent from an invitation bound to an already
approved native installation. The application address is an untrusted routing
hint. Opening a link grants no trust, Device, account, Project or execution
authority and does not select a Station.

iOS uses a distinct relay scheme and a
[Station-owned delivery boundary](../../src-desktop/src/native_relay_ios_launch.rs)
instead of the generic deep-link runtime, which retains its last raw URL. The
owned boundary captures cold launch options and consumes relay URLs before
the upstream warm URL parser. Pairing remains a separate journey. Android
does not register these relay schemes. Existing native candidate comparison,
explicit trust approval and grant redemption remain the authorization owners;
cancelled late grants use exact-grant retirement and durable cleanup.

The invitation review has its own React Query client so cold intake can precede
the main providers. [Native setup refresh hints](../../src-ui/src/platform/native/nativeRelaySetupState.ts)
notify the mounted [saved Station list](../../src-ui/src/views/connections-hub/RelayRouteProfiles.tsx)
when confirmation, redemption, Device activation or cleanup operations settle.
The hint names only the saved profile. Consumers refresh native profile metadata,
invalidate that profile’s trust, routing-grant and enrollment-recovery queries,
and validate fresh host responses; the hint
contains no credential, approval result or application authority. Closing the
review does not remount the protected root, and late replies still trigger
the host-state refresh.

Host and codec tests qualify their recorded source boundaries. The iOS-specific
callback ABI, installed cold/warm delivery, secret-log inspection and physical
collaborator journey require separate evidence. See the
[enrollment design](../design/native-relay-enrollment.md#native-link-intake)
for those limits.

## Native relay account and requests

The [selected connection owner](../../src-ui/src/platform/native/nativeRelayConnectionOwner.ts)
composes an opaque host Device binding with the
[application runtime](../../src-ui/src/platform/native/nativeRelayApplicationRuntime.ts).
Each request obtains fresh short-lived ICE and a verified Station peer; there
is no direct HTTP fallback. Exact supported health, authority and member Project
reads are admitted before allocation. Operator Workspace resources and writes
remain unsupported. The CLI does not select these routes as defaults.

The [account bridge](../../src-ui/src/platform/native/nativeAccountSessionBridge.ts)
uses the SDK native continuation client and fixed host proof operations. The
person session is independent of Device custody. The public account scope
qualifies query caches and requests by the current selected owner and session;
account rejection retires that scope without erasing the approved Device.
Changing the saved route, trust or binding fences prior results. The
[ApiBaseProvider](../../src-ui/src/contexts/ApiBaseContext.tsx) mounts this owner
into ordinary SDK requests and health probes. Its executed composition tests
mock native IPC and peers; they do not prove an installed client, arbitrary
provider support or a physical iPhone journey.

## NativeRelayGrantRenewalSupervisor

**Purpose and Interface.** The [supervisor](../../src-ui/src/platform/native/nativeRelayGrantRenewalSupervisor.ts)
maintains already redeemed native broker routing grants across the saved route
set. `start()`, `stop()`, `refresh()` and `getIssue()` expose lifecycle, fresh
observation and the route-limit outcome. The storage and renewal adapters are
constructor inputs; the currently selected Station does not choose which grants
are maintained.

**Composition and lifetime.** [ApiBaseProvider](../../src-ui/src/contexts/ApiBaseContext.tsx)
constructs it for desktop and mobile Tauri, starts it from the owning effect and stops
it on cleanup. It listens for saved-profile changes, online, focus, pageshow and
visibility changes. The work pump runs while the renderer is visible; waking
requests fresh host status. Visibility is rechecked after asynchronous status
lookup before a renewal starts. A host RPC already issued may finish after
hiding; this is foreground scheduling, not background continuity.
`stop()` removes listeners and timers and invalidates
route entries. More than 64 saved routes pauses all maintenance and reports a
route-limit issue, rather than silently maintaining a subset. The saved-route
view explains that limit.

**Renewal authority.** The [typed adapter](../../src-ui/src/platform/native/nativeRelayGrantRenewalAdapter.ts)
admits one existing grant with no pending cleanup and validates its exact saved
profile and host revision. The supervisor schedules renewal in the last 12 hours of the
24-hour renewal window and re-reads host status immediately before renewing.
Retries are bounded; removed/replaced profile generations cannot publish a stale
renderer result. This does not cancel a host request already in progress. The
[Rust renewal owner](../../src-desktop/src/native_relay_redemption.rs) serializes
renewal with retirement, records an exact retry intent in keyring custody before
network I/O, and checks profile/trust/grant identity again before accepting the
receipt. The renderer receives no routing credential or signing key.

**Evidence boundary.** [Supervisor tests](../../src-ui/src/platform/native/__tests__/nativeRelayGrantRenewalSupervisor.test.ts)
and [adapter tests](../../src-ui/src/platform/native/__tests__/nativeRelayGrantRenewalAdapter.test.ts)
exercise lifecycle, stale observations and bounded renewal decisions. They do not
prove background/suspended delivery, OS keyring parity or a deployed broker. This
module never approves Station trust, redeems an invitation, selects a native
application route, pairs a Device or grants Project access. See the
[broker lifecycle](../guides/self-hosted-broker.md#native-routing-grant-foundation-v2).


## PendingPairingCompletion

[The completion owner](../../packages/connect/src/core/pendingPairingCompletion.ts)
shares one exact pending exchange across screens and hands the accepted credential
to the first subscriber's durable completion policy.

**Intent and Interface.** `completePendingPairing(pending, { completePaired,
signal?, isCurrent?, onProgress? })` returns a total outcome, including `paired`,
`indeterminate` when an exchange may have been consumed, and `not-started` when
local recovery storage cannot admit a send. The cached dynamic loader shares an
in-flight import and permits a failed import to be loaded again without spending
the request.

**Contract.** The [exchange journal](../../packages/connect/src/core/pendingPairingExchangeJournal.ts)
serializes claims across tabs with an origin-and-request-kind IndexedDB
readwrite transaction. Strict durability support is required and transaction
completion precedes the send. The caller's signal, exact intent and currentness
are checked after that asynchronous claim; a flight stopped by that check has
sent nothing, releases its claim as unconsumed and reports `aborted`; when the
journal cannot record that release, the claim stays held and the outcome is
`indeterminate`. The first subscriber owns durable completion; later
subscribers share it rather than competing.

Only exact `request_not_confirmed` 409 and `rate_limited` 429 responses release a
proven unconsumed claim for bounded retry. A lost response, redirect refusal,
malformed response, changed environment or failed local custody leaves the
attempt held; abort and expiry do not erase that uncertainty. A failed-custody
`indeterminate` outcome carries the completion owner's `failure`. Approved access
must reach durable local custody before a successful receipt permits pending-slot
cleanup. Held entries survive ordinary clear/save and reload. Completed and
explicitly retired receipts remain through the original offer expiry; the server
remains the expiry authority. Recovery inventory distinguishes available empty,
unavailable and corrupt/partial results. Explicit retirement follows review of
paired devices on the computer and does not revoke remote access. Persistence
relies on browser storage and does not promise recovery after site-data deletion
or storage/device loss.

**Callers and evidence.** Join and `PendingPairingReconciler` supply local custody
and currentness. `pendingPairingCompletion.test.ts` covers coordinator behavior;
`pendingPairingExchangeJournal.test.ts` exercises the storage authority; the real
Chromium `scripts/__tests__/pending-pairing-journal.browser.test.ts` covers
independent tabs on a nonsecure HTTP origin. These checks do not establish native
WebView or physical-device persistence. Do not reintroduce per-screen polling,
transport-error replay, competing completion policies or a localStorage admission
lock.

## SessionGoalModule

**Interface.** The [Session Goal contract](../../packages/contracts/src/session-goal.ts)
defines observations, advertised operations and mutation outcomes for engine-
or Station-owned implementations. Unsupported, unavailable and indeterminate
are distinct. A Goal's completion never completes a Task or passes a gate.

**Ownership and authority.** The [module](../../src-server/services/orchestration/session-goal-module.ts)
uses the exact current live adapter from Orchestration, refusing replaced and
read-only attached adapters. The [route](../../src-server/routes/orchestration/session-goals.ts)
is behind the default-off Session goals preview. Reads use Session-read
authority; writes require a person and Session mutation authority. Both recheck
authority and adapter identity after provider I/O. SDK hooks partition data by
Station, authority and Session; Chat settings consumes the same capability.

**Current implementation.** The [Codex adapter](../../src-server/providers/adapters/codex-goals.ts)
uses an already-owned app-server connection and validates native thread identity.
It supports read, save paused, pause and clear, with bounded waits and no
automatic mutation retry. An unacknowledged mutation remains pending after a
timeout. The [Muse adapter](../../src-server/providers/adapters/muse-adapter.ts)
supports read, pause and clear on a `muse serve` Session and reports no
accounting figures; a mutation applies only once Muse's own `goalChanged`
confirms it. Reads never start or resume an engine. Activation and Station-managed
execution remain unavailable pending durable admission and recovery integration.

**Evidence.** [Route tests](../../src-server/routes/orchestration/__tests__/session-goals.test.ts)
cover authorization and preview; [service tests](../../src-server/services/orchestration/__tests__/orchestration-service.test.ts)
check replaced-adapter eligibility. [Adapter tests](../../src-server/providers/__tests__/codex-goals.test.ts)
exercise a fake app-server pipe, timeouts and foreign native identity. They do
not establish installed-app or autonomous execution qualification. See the
[delivery plan](../plans/integration-completion-program.md) for remaining work.

## SessionQueryModule

This is the read boundary for a Session’s messages and exact answer/input/result references. It keeps authorization and event interpretation together so routes and Knowledge readers do not each reconstruct a different answer. The [query implementation](../../src-server/services/orchestration/session-query-module.ts) separates transcript replay from bounded Basis descriptors.

**Interface.** `read({ type: 'conversation', threadId }, authority, prefetched?)` returns a conversation with ordered messages, `not-found`, or `unavailable`. A caller that already read the Session's whole history in the same request (the conversation-open point read) passes those events as `prefetched`; the session lookup and read check still run, and only the second history read is skipped. The same module exposes exact `readAssistantTurn`, `readUserInput`, `readToolResult`, and `readAnswerBasis` operations. It has no mutation operation.

**Behavior.** The Implementation resolves the session, checks authority, then replays its events exactly once in stored order. An absent session and denied authority are both `not-found`, preventing disclosure. Title and messages are derived from that same event set. Exact assistant-answer reads require a normally completed, non-cancelled turn and return its latest eligible answer. Input and result reads use event identity, not transcript position. Basis reads use an exact descriptor-only turn window (at most 1,000 events and 128 KiB at the storage owner); raw replay fallback is rejected, and corruption has a separate outcome. Durable query failure becomes `unavailable`, not an empty successful read.

**Code and evidence.** `OrchestrationService` composes the Module from private session lookup, authorization, and event-reader Adapters. The migrated callers are the orchestration conversation route and `knowledge-store/adapters/conversation-store.ts`; runtime composition passes that same Interface to hosted callers. Quote-source, answer, tool-result, and Basis callers use the corresponding exact-read operation. The connected Chat inventory also reopens exact authored inputs through
`GET /sessions/:threadId/inputs/:eventId?turnId=...`, with route-level current
principal and Session checks adjacent to publication. Its selected-row reader
uses scoped SDK queries; bodies stay outside inventory descriptors. Other inventories remain with their owning modules. Conversation replay carries stored attachment references; the attachment route fetches retained bytes on demand. Large runtime event content is stored out of line in `orchestration_event_content` and the event keeps a typed reference ([event content spill](../design/event-content-spill.md)); readers that owe exact content opt in to `EventStore.resolveEventContent` or join the table in SQL, and the session content route serves a body on demand under the window read's authority. The request content-binding route returns the server's single definition of what an allow must load (the request and its bound `tool.started` events) and the digest the gate expects. Internal binding and lifecycle readers select their event methods, and inbox existence gates use an authorized session point read. Lifetime usage keeps each session's fold in the event store (`orchestration_usage_projection_cache`) and refolds only sessions with events past a durable `global_sequence` watermark; delete and update triggers drop a session's fold whichever connection edits its events, and a missing, other-version or ahead-of-store watermark, or **Rebuild usage**, refolds every session (#373). Token, cost, activity, attribution and relay-mirror rules still belong to the shared usage fold. These caches hold read results, never authorization. The message-list route maps `not-found` to an empty list; exact-answer routes use non-disclosing refusals. The focused real contract is `src-server/services/orchestration/__tests__/session-query-module.test.ts`. **Do not reintroduce:** route-local authorization plus event replay, or expose the event store as a query Interface.

## StationControlDispatchScope

An agent tool can cause the server to resolve an Agent, use a Connection or
contact another Station. The scope decision must happen before those later
server operations. [StationControlDispatchScope](../../src-server/runtime/mcp/station-control-dispatch-scope.ts)
reads the target facts used by the shared
[caller policy](../../src-server/tools/station-control-policy.ts).

**Interface and ownership.** `target(ref, action)` resolves a new Session,
thread or Conversation from Station-owned records. The caller supplies a
reference, not trusted owner/Project facts. The result identifies the recorded
owner, effective Project/global scope, remote placement, required Project
action and whether the Conversation lineage includes host execution. A
Conversation target uses its newest started Session. Directory scope uses the
deepest containing canonical Project directory; missing or unreadable paths
cannot establish a target. This does not rewrite a Session's stored Project.
`ownProjectSlug(caller)` names the slug of the caller's own session-record
Project when that Project has a working directory, the slug still leads
back to it and the caller's owner holds `execute` there; any other caller
gets none.

**Admission.** A bound operator retains operator reach under ordinary route
authorization. Other callers must target the same recorded owner, stay local
and satisfy the required Project action. A caller without bound assurance must
also stay within its own Session's Project/global scope and avoid host
execution. Approving a global target requires the operator. These are verified
Station-control caller rules, not additional restrictions on every paired
person UI request. A scope refusal of the caller's own owner's target,
including one whose Project Station cannot confirm, is
`station_control_out_of_scope` with a `reason` and fixed copy that names no
Project; a target Station cannot read at all, or another owner's, keeps the
refusal that reads like a missing Session. For a new Session, a named Project
the owner may not dispatch in reads as one Station cannot confirm.

**Composition and evidence.** [Runtime routes](../../src-server/runtime/routes/runtime-routes.ts)
supply record readers and Project authorization. The
[dispatch route helper](../../src-server/routes/orchestration/dispatch-scope.ts)
applies the shared rule before privileged downstream hops and passes the
resolved directory rather than the caller's original alias. Before that, for
`/chat` and its siblings and `/delegations`, it gives a new Session on this
Station that names no workspace the caller's own Project
(`withCallerProjectWorkspace`), so the rule, the dispatch and the start-time
repeat all see that Project's workspace. The
[execution-target resolver](../../src-server/services/execution-target/execution-target-resolver.ts)
also requires local Project cwd overrides to exist inside that Project when
there is no separately verified remote path. Source tests include the
[scope reader](../../src-server/runtime/mcp/__tests__/station-control-dispatch-scope.test.ts),
[mounted route composition](../../src-server/runtime/routes/__tests__/runtime-routes-station-control-dispatch-scope.test.ts)
and [target resolver](../../src-server/services/execution-target/__tests__/execution-target-resolver.test.ts).

**Not only dispatch.** `rename_session`'s
[route](../../src-server/routes/chat/agent-conversation-title.ts) holds a
caller to the same rule for a stored conversation, which has no Session record
to read: it asks `target` for the Project named in the conversation's own
metadata (global when it names none) and passes that to the shared rule, after
the owner check (which a bound operator caller skips). A named Project Station cannot read refuses.
The [fork route](../../src-server/routes/chat/conversations.ts)
(`fork_conversation`) applies the rule twice before it writes: the source as a
Conversation target with Project `view`, then the fork's Project as a new
Session target with `execute`, so an agent forks only what its scope admits
and only into a scope where it could start a Session. The
[mounted fork test](../../src-server/runtime/routes/__tests__/runtime-routes-station-control-fork-conversation.test.ts)
drives each caller kind through it.

**Start-time repeat.** The resolved directory is still a string when the engine
starts. For a new Session and any caller except a bound operator, the route
helper also returns its decision as a
[DispatchCwdAdmission](../../src-server/services/orchestration/dispatch-cwd-admission.ts).
The dispatch carries it in the start's command context, never in a request
body or to another Station. `OrchestrationService` runs it when it prepares
the start and again directly before the adapter call, outside the start
boundary so a refusal is recorded as a rejected start rather than an uncertain
one. It decides on the directory the start is bound to: the Session's own
`cwd`, or, when the Session has none, the directory its ACP connection
configures (`resolveConnectionDefaultCwd`, wired by
[runtime initialization](../../src-server/runtime/bootstrap/runtime-initialize.ts)
from the config the adapter reads). For a delegated worktree, the scope
check uses the source Project directory and separately verifies the worktree
path. Station records the canonical execution directory in the Session's
start metadata as `dispatchCanonicalCwd` after removing any caller-supplied
value. Recovery and the credential-profile restart compare
the re-resolved folder with that record before starting an engine, and a
continuation child in the same folder inherits it. An adopted attached-session
child (Continue in Station, #3386) records its resolved folder the same way,
so its recovery gets the same comparison. The same record binds a
conversation's follow-up: a `/chat` request whose workspace names only the
conversation's Project continues it in the recorded folder rather than the
Project folder ([continuation check](../../src-server/services/execution-target/execution-target-execution.ts), #3429). The refusal reaches the
dispatch route as an error with a station-control code and becomes a 403.
The repeat does not hold a directory handle: the adapter resolves the path
once more when it spawns the process. Conversation forks and non-engine uses
of the folder are outside it. So is a later start for a Session that carries
no record, one the operator started or one started before the record existed:
a constrained caller's follow-up to it gets the route's admission check only,
not the check before the engine starts. The
[spawn composition test](../../src-server/runtime/routes/__tests__/runtime-routes-station-control-dispatch-spawn.test.ts)
drives both dispatch routes into a real `OrchestrationService` with a recording
engine double, and the
[runtime wiring test](../../src-server/runtime/bootstrap/__tests__/runtime-initialize-connection-default-cwd.test.ts)
covers the connection reader. The retained-workspace recovery suite exercises
credential restart, direct replay and cold materialization with a recording
provider; it does not qualify a real provider or remote device.
Their presence is not a new executed or remote-device receipt. See
[agent configuration](../guides/self-configuring-agent.md#dispatch-authority) for tool-level
restrictions and caller binding.

## SessionMessageDelivery

An agent that messages another Session must not deliver twice when it retries,
and must not start a second turn on a Session that is already running one.
[SessionMessageDelivery](../../packages/monument/src/session-message-delivery.ts)
in `@kontourai/monument` owns the decision and record-before-effect sequence.
Station Control's `send_to_session` and delegated task result delivery import
it through the package's public root entry point; no server copy remains.

**Interface.** `deliverSessionMessage(ports, { threadId, text, mode,
deliveryId, decided?, recordDecision? })` returns `started`, `steered`, `session_busy`,
`no_active_turn`, or `indeterminate`. `decideSessionDelivery(mode, busy)` is the
pure rule: `auto` steers a running Session and starts an idle one, `start`
refuses a running one, and `steer` refuses an idle one. The module performs
no engine invocation itself: the caller supplies the ports for the busy check,
a turn start, and a receipted steer, each already authorized. Monument calls
those ports only after recording a new branch and maps their outcomes without
retrying another branch. Station retains the lifecycle fold, invocation,
authorization, key storage and result consumption. Its existing steer receipt table
is bound to Monument's `steerReceipts` commands; a pending claim is never
reclaimed, and only a matching unconfirmed digest can be confirmed.
The same public module supplies `conversationKeyDecision` and
`startUnlessDelivered` for inbox, foreground and delegated-result starts: the
host inspects the whole conversation before a successor Session can take the
key. A prior started turn replays, a live claim stays in flight, and an
expired or indeterminate effect is never started again. This
primitive adds no storage command or inbox. Recovery-ledger extraction remains open under #3565. Steer receipts use
Monument over the existing EventStore connection, including host rollback and
explicit thread deletion. The conversation inbox below separately persists steer text and placement. Separately, Station atomically records child-steer instructions and target-bound claims, retains key tombstones on Session deletion, and serves authorized instruction pages. See [child steering](../reference/session-api.md#lifecycle-control-commands) and [instruction reads](../reference/session-api.md#child-instructions-get-sessionsthreadidchild-workchildidinstructions).

**Provenance.** Station's `send_to_session` and delegated-result host callers
validate their server-owned sender and frame the message (`frameAgentMessage`)
through Monument's optional synchronous `prepareText` host port. Preparation
runs after the deliverable branch decision, before recording or effect. The
kernel imports no Station types or framing code; hosts without preparation
pass opaque text unchanged. The engine reads the sender's lines
quoted under a fixed header the text cannot imitate. The host stamps the same
sender on the turn's
`clientOrigin.sender` beside the unchanged `internal` actor, which is what keeps
`isPersonActor` false and a link in the message from granting `read_conversation`
access. The transcript projection reads the sender from that record, never from
the prompt, and unframes the text for display. The digest reads this sender
from the recorded start event. Engine-opened turns use the adapter's durable
`metadata.trigger: 'provider'` fact; projected assistant rows retain that
cause through settlement and rehydration. Phone transcripts show a compact
cause disclosure, while desktop incoming bubbles keep their sender treatment.
Exact send/receive navigation uses the recorded request key, reads at most
20 older pages to rule out ambiguity, and focuses a uniquely resolved record.
Missing, ambiguous and page-limit outcomes remain visible. The public
`SessionMessageAnchor` travels through the existing region outbox and Chat
binding as one consumed intent, with repeat activations keyed by its token.
Its parser requires a matching Session of 1–512 characters, sent/received
direction and a request key of 1–128 characters; invalid anchors grant
neither exact navigation nor conversation access. Delegation-result delivery
records the settled child Session as its sender on both start and steer,
while retaining the internal actor and the delegating owner’s authority.
Its text uses the same agent-message frame; declaring a sender kind grants
no additional access.
An internal turn with no sender still reads as unattributed, but when its
recorded `dispatchOrigin` is `delegation` or `automation` (and it is not
person-authored) the projection marks the row `stationOrigin`
(`stationTurnOrigin`), and the row names that flow, a delegated Task's brief
or an Automation run, instead of "sender unknown". It grants nothing.

**Idempotence.** `deliveryId` is the `clientTurnId` of a start and the
`clientInputId` of a steer, so the durable turn claim and the steer receipt
deduplicate a re-driven delivery. `decided` pins the branch a first attempt took
(recorded through `recordDecision` before its effect), so a re-drive never turns a
steer into a start because the turn ended in between. An engine without mid-turn
input answers the steer as `session_busy`, never as a start.

**Composition and evidence.** The
[route](../../src-server/routes/orchestration/session-agent-control.ts) checks
the caller's scope and keys each request in the durable
[request-key table](../../src-server/services/orchestration/sqlite-session-control-request-keys.ts)
(owned by `EventStore`, with the claim, quota and retention rules in
[`@kontourai/monument`](../../packages/monument/CONTEXT.md)'s request-key commands)
before it reaches this module. `wait_session` observes
the same lifecycle fold the steer path reads through
[SessionTurnWaiter](../../src-server/services/orchestration/session-turn-wait.ts),
which never acts on the Session. One waiter per Station also serves the
person's `station sessions wait` leaf (#3427), so their caps are one budget.
That leaf alone asks the waiter to report a turn a restart cut off
(`interruptedTurn`); `wait_session`'s answer is unchanged. The
[Session control guide](../guides/self-configuring-agent.md#session-control)
distinguishes ordinary idle from a verified requested-work acknowledgement,
including the conservative untagged-history limit. Source tests are the
[delivery decision table](../../packages/monument/src/__tests__/session-message-delivery.test.ts),
the [key table on SQLite](../../src-server/services/orchestration/__tests__/session-control-request-keys.test.ts),
the [provenance chain from route to transcript and `read_conversation`](../../src-server/routes/orchestration/__tests__/session-agent-message-provenance.integration.test.ts)
and the [mounted boundary matrix](../../src-server/runtime/routes/__tests__/runtime-routes-station-control-session-control.test.ts).
Their presence is not an executed receipt against a real engine. See
[agent configuration](../guides/self-configuring-agent.md#session-control) for the
tool-level behavior.

**Delegated task results (#3158).**
[DelegationResultDelivery](../../src-server/services/orchestration/delegation-result-delivery.ts)
delivers a local child's result to the conversation that delegated it through
this module in `auto` mode. The `POST /delegations` route records ownership
only from a `caller-derived` delegation context, so the parent is the calling
Station Control session's own conversation, never an id the request names.
`caller-derived` covers every caller channel, including a copied or app-held
token. The route therefore also records the owner attribution the dispatch
carried: `verified-bound` only for a bound caller acting for an authenticated
owner, otherwise `unattributed-agent`. Delivery replays exactly that attribution
and principal, which is no more than `send_to_session` allows the same caller.
Child settlement is read from the persisted lifecycle fold
after the event bus publishes it, and again at startup. Each transition is one
durable row in `EventStore`, holding the text composed from the child's stored
output. A dispatched child turn that a Station restart interrupted settles nothing, so
it gets its own row instead, keyed by the recovery abort's event id: it tells
the parent the task was cut off and quotes no output, since that turn's text
cannot be attributed to the run without inferring an invocation from a turn
id; a turn the engine opened on its own gets none. Every transition row,
settled or interrupted, is the consumption record shared with `get_task`: the recorded
parent's read of its own child at rest consumes it. `interrupt_task` from the
recorded parent, or from the delegating owner in person, cancels it and
suppresses the one turn it stops. An interrupt that names a turn suppresses only
that turn, whether or not the log shows it yet, and it is suppressed even
if it completed normally. A turn not yet in the log when the interrupt arrived
is matched as the service matches its one pending interrupt (the next turn to
start, until a completion, abort or Session exit on the child's Session, or the
pending-interrupt TTL), and is suppressed only
if it did not complete normally. A transition found after a restart, rather
than as its terminal landed, never takes a suppression made since, and a turn
that runs after a restart never takes one made before it. A refused
interrupt, or one the orchestration service reports stopped nothing
(`no-active-turn`, for example a `turnId` that is not the running turn), undoes
only its own records: a row a read consumed or another interrupt also cancelled
stays closed. An engine without mid-turn steer leaves the row pending
until the parent's turn ends. A start is re-driven only into the Session it
named, and a row that keeps failing or stays unconfirmed is settled
`undeliverable` after five attempts. The same store records child requests that need the person. Session-message
subscriptions persist an intent before sending, then bind it to the exact
started or steered turn using the recorded delivery receipt. Pull request
status subscriptions consume the feedback poller's observations without
owning a feedback claim. They record each selected transition and its delivery
row in the same write transaction. Remote and SSH children and hosted Stations
do not use this local delivery. The
[route-level integration test](../../src-server/routes/orchestration/__tests__/delegation-result-delivery.integration.test.ts)
and the [runtime composition test](../../src-server/runtime/routes/__tests__/runtime-routes-delegation-result-delivery.test.ts)
use recorded start and steer effects, not a real engine; the integration test
runs its interrupt-outcome cases through the real orchestration service with a
test adapter.

A lifecycle at rest alone does not authorize a result. Before recording a
delivery and again before each effect, the host requires either the exact
invocation terminal disposition or a read-only disposition proving genuinely
inputless storage. Retained capture history, unavailable or contradictory proof,
and ambiguous legacy delivery identity hold the result. Output reads retain the
proved invocation; a reused native turn ID cannot supply another invocation's result.

**Held follow-ups (#3568).**
The chat dock can read and remove server-held entries through
`ConversationInboxMessages` and `useConversationInbox`, with captured request
authority and explicit unavailable and removal-unknown states. This does not
switch all composer follow-ups from the per-tab queue to server placement;
that routing change remains separate.

[ThreadInboxDelivery](../../src-server/services/orchestration/thread-inbox.ts)
holds a person's follow-up for a busy conversation, so it is sent even if the
app that wrote it closes. `POST /chat` with `whenBusy: 'queue'` submits it when
the conversation's current Session has a turn open (the persisted fold or the
live coordinator) or earlier follow-ups are still waiting, and also when the
dispatch is refused before entry with `provider_turn_in_progress` or
`provider_session_starting`. A begun keyed refusal with one of those busy codes
returns `client_turn_settled` HTTP409 only when the same authorized inspection
of the original key proves its retained settlement. Other first definitive
adapter refusals preserve their original actionable error envelope even when
the key has closed; a subsequent authorized lookup or same-key retry reports
the retained closed-key409. A settled key is never queued again, and Station
does not automatically generate a replacement key. Fresh-input placement may
proceed after guarded interrupted
recovery when the actual durable possible-effect read is available/inactive,
the local coordinator is clear, and the shared structured anchor still names
the fold's open slot. A newer provider or legacy anchor keeps its normal busy
hold. That disposition supplies no wait ACK, result
receipt, invocation association or ordinary retirement witness.
Only a plain continuation qualifies: one the caller may read, whose target
names exactly the conversation's bound Agent and workspace
(`followUpTargetMatchesBinding`), from a sender placement would accept;
otherwise the send takes the live path. Inbox ids are canonical conversation
ids (`conversationOf`). The entry is a
[`@kontourai/monument`](../../packages/monument/CONTEXT.md) inbox entry on
`EventStore`'s connection: idempotent by `clientTurnId` with a digest of the
sender and input, one `placing` at a time. An in-flight or unconfirmed
entry takes precedence, then steers, then follow-ups. Submission order is the
default. The sender can swap adjacent waiting follow-ups, or edit the text
in place while the observed text still matches. Placement runs after a turn
or Session-state event on the conversation, after each submit, at startup,
and on bounded re-checks (the schedule, then two-minute checks up to 30 while
entries wait, reset when a new message is accepted, and after a drive that
failed mid-placement). An explicit promotion atomically withdraws a waiting
follow-up and admits a steer to the observed open turn. Otherwise, placement
starts the next turn. Before each start it re-checks
the sender with the live continuation's rule (`mayContinue`) and the sending
device's or personal access token's route scope (`deviceMaySendChat`, one
by-id lookup in the pairing service, `credentialHoldsScope`, which for an
account-tied device or token also requires the account enabled and not signed
out everywhere since the entry was queued), then reads the turn
ledger for the key across the whole conversation
(`startUnlessDelivered`, `inspectTurnDelivery`): `started` is settled
`placed` without a send, `indeterminate`/`expired` is `unconfirmed`, a live
claim waits, and only a key no Session holds is started, through the same
`continueExecutionTargetMessage` continuation delegated results use, as the
recorded sender. Delegated results use `startUnlessDelivered` too, so neither
can send twice into a successor Session a continuation reserves, and every
live keyed continuation (`executeForegroundMessage`) applies the same rule
(`conversationKeyDecision`, through `inspectConversationTurnKey`) before it may
reserve one. Known original input is compared before replay: a changed model
conflicts instead of reserving a successor, while matching input (or legacy
unknown proof) can replay or join the earlier turn even after its Session ended. A start that
has not answered within ten minutes is `unconfirmed` (`start_deadline`) until
a later drive reads the ledger: `started` settles it `placed`, a key no
Session holds queues it again (Monument's `inbox.resolveUnconfirmed`). The
ledger is not read for it while the abandoned start is still running in this
process (a cold start claims the key only once its Session exists), so it is
never started a second time alongside itself.
Someone else's entry that may still be sent (`queued`, `placing`,
`unconfirmed`) is listed without its key, and `/chat` and
`/chat/:id/continue` refuse a send under such a key (`inbox_key_held`), and a
live send under a key the inbox is starting now, from before the start begins
until it answers, including past its deadline (`client_turn_in_flight`,
`inFlight`, the in-memory `startsInProgress` set): to its own sender, or to
anyone once the entry is dismissed (a dismissal does not end the start, so
the key stays refused until it answers or Station restarts). Both go only to a
caller who may read the conversation. An `unconfirmed` entry
is never sent again and holds the ones behind it until someone who may send to
the conversation dismisses it; only the sender withdraws a waiting one.
Refusal reasons are stable codes with fixed messages. The delivery lookup
answers `queued` for a waiting entry. `GET`/`DELETE /conversations/:id/inbox`
list it and withdraw it. `deleteThread` forgets a conversation's entries.
Hosted Stations have no inbox. The same machine now holds steer and display
kinds. Submission compares an optional expected head atomically with the write;
steer requires the observed Session-qualified head. Display is immediately
visible and never reaches the model. Display notes have a separate 50-note
capacity and expire after the seven-day settled retention period on the next
submission. Steer keys and dismissed uncertain claims retain their replay fence.

New steer rows persist the text, head and the observed turn's opening event
sequence before the durable claim. Both placement paths recheck that the
target is still current. An ended target settles as refused before any handoff.
Previously stored rows without a target retain their original placement rules.
Recovery settles a confirmed receipt or surfaces an unconfirmed handoff.
The current Station tool-loop hook calls
[inbox step preparation](../../src-server/runtime/conversation/inbox-model-step.ts)
through VoltAgent's prepareStep after tools settle. The
[post-tool inbox owner](../../src-server/services/orchestration/post-tool-inbox.ts)
refuses ambiguous runtime ownership without aborting the turn and unregisters
on stop. Prompt preparation leaves the claim in flight; the carrying model
request must return before memory, the canonical steer event and receipt are
recorded and the entry is settled. Tool-call IDs anchor the input before its
later model responses, even when earlier history is compacted. A request error
or an owning turn ending without acknowledgement settles the claim unconfirmed;
late callbacks cannot record it into a successor turn. The existing explicit
review/dismiss barrier then releases following input without a restart.
Delivery rechecks sender/placement policy and current turn confinement before
injecting the text, retains it in later model steps and records the acknowledgement. Other loops use the terminal boundary.
The UI renders server entries and an explicit Review and resend action.
New busy sends and outbox replay use whenBusy queue; replay retains its
background resource-admission class. Unscoped sessionStorage input is retained
for destination review and excluded from automatic drain and authority reassignment. The
[service test](../../src-server/services/orchestration/__tests__/thread-inbox.test.ts)
restarts a real `OrchestrationService` and `EventStore` around a counting
adapter. The
[route test](../../src-server/routes/orchestration/__tests__/thread-inbox.routes.test.ts)
runs `/chat` through the production foreground execution with a scripted
engine, including a Session that ends between a crash and its re-drive. The
[runtime composition test](../../src-server/runtime/routes/__tests__/runtime-routes-delegation-result-delivery.test.ts)
covers the production ports for both deliveries. Runtime shutdown stops both
before the orchestration service shuts down
(`registerConversationDeliveryShutdown` in
[`runtime-shutdown.ts`](../../src-server/runtime/bootstrap/runtime-shutdown.ts)),
so the `session.exited` events that shutdown publishes place nothing and what
is still waiting stays queued for the next start. Before that shutdown it
waits up to one second per delivery for a placement already in flight.

**Agent check-backs and job proposals.**
[AgentWakeUpDelivery](../../src-server/services/orchestration/agent-schedule.ts)
holds the one-shot follow-ups an agent schedules into its own conversation
(`schedule_wake_up`), as rows on `EventStore`'s connection beside the agent's
job proposals (`propose_job`). The [route](../../src-server/routes/orchestration/agent-schedule.ts)
reads the conversation and the sender from the verified station-control
caller (`resolveDispatchActor`), and the central guard refuses a body or a
cancel that names another conversation. Bounds are refusals, counted inside
the insert's write transaction. Timers are in memory: startup re-arms each
waiting row, and a due one is handed to the thread inbox above under a key
derived from its id, so it waits for a running turn and is placed as its
recorded sender with the conversation's existing permissions; a hand-over
repeated after a restart is accepted once. A proposal creates nothing: the
scheduler's `POST /scheduler/jobs`, from a person's own request naming the
proposal with exactly its job, claims it, creates the job and records it
approved. A check-back from an unconfined Session's unbound caller waits for
a person's approval (`needs_approval`), and every due check-back has the scope
rule decided again for its recorded caller before it is handed over.
Hosted Stations have no inbox and so no check-backs, and refuse proposals.
[The composition](../../src-server/runtime/routes/agent-schedule-composition.ts)
builds the person gate, the delivery and the routes' ports; the
[authority test](../../src-server/security/__tests__/agent-schedule-authority.routes.test.ts)
drives that composition through the real boundary, guard and routes per
credential channel, with a real thread inbox. A person reads a conversation
schedule with conversation read access; an agent may read its own.
Session read-model lists batch the earliest pending check-back time once per
request, emitting only `nextWakeUpAt` for readable conversations. The shared
work-status selector uses that fact for **Working · Waiting** after a turn settles;
approval proposals are excluded.

**Automation proposals (#4830).** `propose_automation_source` and
`propose_automation_rule` follow the same pattern for Automation sources and
rules ([decision](../decisions/agent-proposed-automations.md)). The
[routes](../../src-server/routes/orchestration/automation-proposals.ts) read
the conversation from the verified caller. Only a Session that acts for a
recorded owner may propose, and only from a calling turn that started with
the shared person mark (#4848). The calling turn is the Session's running
turn by its persisted lifecycle fold
(`OrchestrationService.stationControlCallingTurn`); it is `pending` while
`ClientOriginTurnPropagation.holdsTurnStart` holds a start not yet stored.
`proposingTurnId` decides, and the insert decides again inside its write
transaction for the same turn. The calling turn is inferred, not known: a
concurrent steer can clear a delegated continuation's reservation (known
race), and an invocationless legacy start can leave a Session stuck
`pending`; a turn-bound credential replaces the inference ([#4882](https://github.com/kontourai/station/issues/4882)). Everything else
refuses (fail closed), including a delegated result that continues in a
person's chat with `dispatchOrigin: interactive`.
[Validation](../../src-server/services/automation/automation-proposals.ts)
refuses anything wider than the caller's dispatch scope: actions other than
`dispatch-task`, `auto` approval, and authority-bearing keys. The proposal
records the untrusted-content mark (#3483) of the conversation, or of a child
it delegated to, with Station's plain description, as a row on `EventStore`'s
connection. It creates nothing. The chat schedule read lists open proposals
as `automationProposals`, with the conversation's current untrusted mark
(`untrustedContentNow`). A person's Confirm also needs the operator in
person. It reruns the scope rule for the recorded proposer and requires each
recorded Agent binding (slug, Project, definition digest and incarnation) to
match. The Agent identity lock holds across the store's creation and activation
writes. Confirm refuses an older proposal whose target lacks the incarnation
binding. It creates through `AutomationStore` under an id derived from the
proposal (`automationIdForProposal`), so retries and startup reconciliation
adopt rather than duplicate. It creates sources disabled and rules observing,
then attempts activation if the confirmation sets `enable`. The chat displays
the distinct save and activation outcomes after the open list refreshes.
Confirm also records the untrusted-content mark. The
[authority test](../../src-server/security/__tests__/automation-proposal-authority.routes.test.ts)
drives the composition through the real boundary, guard, `EventStore`,
`AutomationStore` and untrusted-content ledger.

## SessionDigest

An agent deciding whether a peer Session is worth a full transcript read needs
a cheap account of it, and that account must be what Station recorded, not a
model's summary. [SessionDigest](../../src-server/services/orchestration/session-digest.ts)
folds the recorded facts of a conversation's turns into that account for Station
Control's `get_session_digest`, and the
[route](../../src-server/routes/orchestration/session-project-activity.ts) that
serves it also serves `list_project_activity`. The same module serves the
person-facing leaves behind `station sessions digest` and `station activity`
(#3427). They share the list and digest code through a viewer, which decides
visibility per Session: the agent's Project scope rule, or the person's
Project `view` action.

**Interface.** `EventStore.readTurnDigestFacts(threadIds, { beforeGlobalSequence,
turnLimit })` selects and aggregates in SQLite the facts of a window of turns,
newest first: the turn's `turn.started` (a steer is not a turn) with a bounded
prompt prefix, its last terminal event, a count of `tool.started` by tool name,
the path argument of a successful call whose own `tool.completed` reported an
`edit`, `delete` or `move` kind (and whether any call of the turn reported a
kind at all), and the `pull-request` rows the turn declared.
`EventStore.listThreadIdsStartedIn(projectId)` selects the threads that could
be in one Project's scope from their start records (`session.started` and `session.configured`, as the scope owner reads them), so the list narrows before
it folds; it is a candidate list, never the check.
`digestTurn(facts, children)` bounds each field and `fitDigestPage(turns)` takes
the longest prefix under 8 KiB, refusing (`DigestTurnTooLargeError`) rather
than serving a turn that alone exceeds it; a lineage past 500 Sessions is
refused the same way (`TurnDigestLineageTooLongError`). `encodeDigestCursor` and `decodeDigestCursor` carry the paging
position, the oldest returned turn's `turn.started` global sequence.

**Invariants.** Nothing is summarized and nothing is named that nothing
computes: a fact that was not recorded is absent, and a turn whose engine
reports no tool kinds says `filesReported: false` instead of implying no files;
and a turn with no terminal event is `open`, not
guessed. A Station tool's count also carries a bare-form `label` from
[`station-tool-phrases`](../../packages/contracts/src/station-tool-phrases.ts)
(#3418). Each field is bounded and says when it was collapsed, so a page ends
for the byte cap, never by cutting a turn, and paging covers each turn once.
Delegated children are the Sessions Station derived as launched from the
conversation (`listSessionsNamingParents`, `stationDerived`) that started within
a turn's window (the parent is recorded per conversation, not per turn), and a child the caller may not see is not counted.

**Composition and evidence.** The route decides authority per Session before
reading anything: the owner-scoped read model, the shared scope rule
(`stationControlScopeRefusal` with the owner's Project `view` action), and no
remote host. A Session out of scope reads as not found. The status word is
`sessionLadderWord` in the
[session-attention contract](../../packages/contracts/src/session-attention.ts),
the derivation the UI's status ladder also reads. The
[mounted matrix](../../src-server/runtime/routes/__tests__/runtime-routes-station-control-project-activity.test.ts)
drives every caller kind against same-Project, other-Project, global, other-owner
and remote targets over real events, and the
[fold tests](../../src-server/services/orchestration/__tests__/session-digest.test.ts)
pin the bounds. Their presence is not an executed receipt against a real engine.
See [agent configuration](../guides/self-configuring-agent.md#project-activity)
for the tool-level behavior.

## MilestoneFeed

The Station's operator, following several of their own chats from a script or
a terminal, should not have to ask each one to learn that a turn ended or that
a chat needs a person.
[MilestoneFeed](../../src-server/services/orchestration/milestone-feed.ts) is
a read, not a subscription: each request is answered at once from the durable
event record, and nothing is held between requests. There is no buffer, no
waiter, no slot, no timer, no hook into the code that writes events and no
state to lose in a restart. A follower is a client that asks again after a
pause.

**What a milestone is.** One stored Session event of a Session whose recorded
owner is the operator, in the Project the request names (the Project the
Session's own start record names, with no lineage or host-scope work):
`turn.completed` (`turn.finished`, or `turn.stopped` when the engine reports
it cancelled), `turn.aborted` (`turn.stopped`), `runtime.error` on a turn
(`turn.failed`) and `request.opened` (`person.needed`). The turn kinds are the
server's own terminal classification (`canonicalTerminalOutcome`) read as the
Session digest reads it (`digestTurnOutcome`). Pull request feedback belongs
to a conversation, not to one stored Session event, so it is not a milestone.
A row is the kind, the Session and the time Station recorded the event, and
nothing else: it names no conversation, because that is lineage work. Rows are
never dropped and nothing is counted. The
[contract](../../packages/contracts/src/milestone-feed.ts) states the shape.

**One row per turn.** A turn is its first terminal event in store order. A
Stop writes `turn.aborted` at once and the engine may later write
`turn.completed` with `finishReason: cancelled`; the digest selects the last
terminal event, which changes after a reader has been given a row, so the feed
takes the first, which cannot. Whether a terminal event has an earlier one is
looked for among the 200 events of the same Session and turn that immediately
precede it, newest first, stopping at the first terminal one
(`readMilestoneTurnEnd`, through the existing `idx_events_thread_turn_sequence`;
no new index). **Limit:** a turn that records a second terminal event more than
200 of its own events after its first would produce a second row. Station does
not write turns that way. Only an event that would become a row (the operator's
Session, in the Project) is looked up, never one skipped for owner or Project.

**Cursor and bounded work.** A cursor is the event record's own position
(`global_sequence`), tagged with the record's identity; one that this record
cannot have produced is refused. One read examines at most 2,000 events after
its cursor, through `idx_events_global_sequence`
(`EventStore.scanMilestoneEvents`: an index-only range seek that stops after
the bound, then a range seek bounded by the last event it saw, with the
store's high-water mark read in the same read transaction). A window that is
not full reached the end of the record, so the cursor moves to the high-water
mark and `more` is false, even when the tail it passed was deleted. `more` is
true while the record has events past the returned cursor. Worst case, in
rows visited: 6 for the cursor and the Project's own record (the record's
identity and head, the head again inside the window's read transaction), 2,000
index entries for the window and 2,000 rows for its candidates, an owner lookup
and up to two Project lookups for each distinct Session with a candidate in the
window (3 x 2,000 at the extreme of 2,000 Sessions), and for each terminal
event that could be a row, at most `limit` (100) of them in one request whether
or not the lookback gives a row (the page ends before the next one, with
`more`), one read of the event and a lookback of
at most 200 index rows (100 x 201): at most
6 + 2,000 + 2,000 + 6,000 + 20,100 = 30,106 rows, and a few hundred in
practice. No lineage is read, whatever the Session's history.

**Whose Sessions.** A Session is in a Project only when its own start record
names the Project's id. A Session attached from outside Station records the
Project's slug and no id, so it is not in the feed yet: it produces no row, and
the cursor moves past it. Matching on the slug is not done, because a slug can
be reused.

**Archived events.** The read covers the events in the live table.
`ConversationRetention` (behind the `conversation-retention` Feature Preview)
moves a conversation's events to the archive only
after every Session of the conversation has been idle for the retention period
(`STATION_CONVERSATION_RETENTION_DAYS`, default 30, least 1:
[`oldEnough`](../../src-server/services/orchestration/conversation-retention.ts)).
A milestone in a Session archived before it is read is not returned; when the
Session is reopened its events return at their old positions behind the
cursor and are not returned either. The read neither fails nor repeats across
an archived range.

**Admission.** The [route](../../src-server/routes/orchestration/milestone-feed.ts)
decides first and synchronously, before it reads the query or looks up the
Project: the preview is on, the request is a person's own, it resolves (once,
through the resolver every orchestration route uses) to the operator, and it
has the owner's standing as the pairing records stand
([standing](../../src-server/routes/orchestration/milestone-feed-authority.ts)).
Everyone else is one `403` `insufficient_scope`, whatever they asked for, and
every response the handler produces is `no-store`. Nothing the route decides
outlives the request, so a revoked device, a turned-off preview or a lost
standing ends a follower at its next read. A hosted Station does not mount the
route (one function, `servesMilestoneFeed`, decides it for the runtime
composition and for the tests, from the host's tenant registry and whether
hosted tenant execution is required); with the preview off the handler passes the request on and Station
answers as for any unknown path under the prefix.

Evidence: the
[read tests](../../src-server/services/orchestration/__tests__/milestone-feed.test.ts)
write real events to a real `EventStore` and pin the kinds, who and which
Project, one row per turn, the cursor, the limit, the examined-events bound
(also past 2,000 unrelated events), the lookback bound (rows visited by a
terminal event after 5,000 events of its own turn, through the real GET), an
attached Session, a deleted tail, an archived range, a restart and the query
plans; the
[route tests](../../src-server/routes/orchestration/__tests__/milestone-feed.test.ts)
drive admission (with the real principal resolver and the real standing
check), the headers of the handler's responses, the preview-off answer
against an unknown path, and the SDK over HTTP; the
[mounted matrix](../../src-server/runtime/routes/__tests__/runtime-routes-station-control-project-activity.test.ts)
drives the operator and the CLI over real session records and the bound
through the real GET; a
[tool-list test](../../src-server/tools/__tests__/station-control-no-milestone-feed.test.ts)
pins that no Station Control tool reaches the feed. None of them is an
executed receipt against a real engine.

Not built: holding a request open until something happens, pull request
feedback, scheduled runs, readers other than the operator, naming a
conversation on a row, reading archived Sessions, Sessions attached from
outside Station, a second terminal event of a turn more than 200 of its own
events after the first, a Station Control tool for agents in Station, a stream,
and hosted Stations.

## CoordinatorWakeDelivery

A person's coordinator Session (#3628) learns when their work needs them,
fails or finishes, without polling. Its product names live only in the UI copy
source ([`productNames.ts`](../../src-ui/src/lib/productNames.ts)), which a
guard test enforces.
[coordinator-session.ts](../../src-server/services/orchestration/coordinator-session.ts)
holds the designation and the wake, on the orchestration database.

**Interface.** `EventStore.coordinatorStore()` returns `designate`,
`undesignate`, `designation`, `designationForConversation`, and the item and
wake records. `wireCoordinatorWakes` subscribes to `NOTIFICATION_DELIVERED`,
maps each record through `coordinatorAttentionOf` (needs-input, failed and
done tiers that name a Session; a requested stop is left out) and hands one
framed turn per burst to `ThreadInboxDelivery.submit`. The person's
[routes](../../src-server/routes/orchestration/coordinator.ts) read and set
the designation. The agent resolver's `isCoordinatorSession` requests the
coordinator's built-in Station tool servers
(`withCoordinatorCapabilities`).

**Invariants.** One designation per person and at most one person per
conversation; a second is refused unless the request says `replace`. An item
is recorded once per person and remembered for
`COORDINATOR_WAKE_DEDUPE_WINDOW_MS` (7 days), so a repeat in that window is not
sent; producers key items per turn or request, so only a replay can repeat one
later. Read access to each item's Session is decided again when a wake is
composed, and an unreadable item is dropped. A burst waits
`COORDINATOR_WAKE_COALESCE_MS`, and at most `COORDINATOR_WAKE_MAX_PER_HOUR`
wakes go per rolling hour: items past the cap wait for the next slot, and past
`COORDINATOR_WAKE_MAX_PENDING_ITEMS` a new item is refused. The coordinator's
own conversation does not wake it, nor does a delegated child's finished or
failed turn (#3158 already delivers settled turns); a delegated child that
needs the person does. The wake row is committed before the inbox call under a key
derived from its id, so a restart re-submits it and the inbox accepts it once.
When the inbox takes nothing, the items go back and the wake is tried again
after `COORDINATOR_WAKE_RETRY_DELAYS_MS`, within the hourly cap; the attempt
and due time are durable. Replacing, removing (`retire`) or deleting the
coordinator conversation withdraws the wakes still queued in its inbox in one
operation (`ThreadInboxDelivery.cancelQueued`) and clears the old backoff.
The inbox's sender policy (`placementRefusal`) checks each wake at placement:
a retired target, a wake queued over `COORDINATOR_WAKE_QUEUED_MAX_AGE_MS`, or
an unreadable Session refuses it. The routes' `delivery`
(`readCoordinatorDelivery` over `coordinatorDeliveryPorts`) says whether
wakes are blocked (#4051: last turn ended, boundary still held) and whether
the live Session still lacks the Station tools.
The turn replays the person's dispatch actor and an internal client origin.

The default-off `coordinator-session` Feature Preview gates all of this, read
at each branch. While it is off, the routes refuse (DELETE excepted), nothing is
recorded or sent, waiting items are dropped, and the designated chat gets no
coordinator tools or credentials; designations are kept. `station-runtime.ts`
binds it and hands it to the routes, the wake, Station Control caller records
and Project supervision.

The default-off coordinator-picture preview, which also needs
`coordinator-session`, adds bounded, person-scoped conversation notes. The bound designated caller writes through Station Control;
the person and coordinator reads recheck each conversation's access. Finished
notes expire after seven days. The preview and normal caller scope both gate the
operation; the picture is authored context, not an authoritative live status.

For an already-running coordinator, the Claude adapter refreshes its own MCP
server set before the next turn. Other supported engines use the normal
conversation continuation path to start a successor, carrying the native
cursor or an admitted transcript seed. The successor reservation records the
tools-restart reason atomically, and a started Session exposes it to the chat.
Station Control and Knowledge credentials added solely by designation recheck
the designation on every call and are revoked across the conversation's
Sessions on removal or replacement. A process-local generation fences a late
provider start; an independently Agent- or Project-authored server retains its
separate credential. A Claude Session with an earlier coordinator credential
starts a successor after re-designation.
An engine that declares tool servers unsupported remains selectable and the
card and chat show the limitation; no host-wide Codex reload is used.

**Composition and evidence.** The runtime mounts the routes and the wake in
`runtime-routes.ts`, withdrawn on a hosted Station (`servesCoordinatorSession`).
Tests: `coordinator-session.test.ts` (designation across a restart, coalescing,
the hourly and pending caps at max + 1, exclusions, restart hand-over),
`coordinator-wake-dispatch.test.ts` (a worker's turn ending reaches the
coordinator's engine once, on ACP and a Claude-provider seam),
`coordinator.routes.test.ts`, `session-agent-resolution.test.ts`, and
`coordinator-tools-successor.test.ts` (real service and store with a fake
Codex adapter; it does not establish live provider behavior). The preview's
wiring: `runtime-routes-coordinator-preview.test.ts`,
`station-runtime-coordinator-preview.test.ts`,
`runtime-initialize-coordinator-preview.test.ts` and
`context-efficiency-runtime.test.ts`.

## WorkClaimStore

A Session in a Project says what it is on so peers do not duplicate it.
[WorkClaimStore](../../src-server/services/orchestration/work-claims.ts) holds
those claims in the orchestration database for Station Control's `claim_work`,
`renew_claim` and `release_claim`, the claims `list_project_activity` shows per
row, and the UI's Session-row chip.

**Interface.** `EventStore.createWorkClaimStore({ maxActivePerClaimant })`
returns `claim`, `renew`, `release` and `listUnexpired(query)`, where a query
narrows by scope, Task and claimant Sessions or conversations.
`createActiveWorkClaimReader` and `composeActiveWorkClaimReader` add the
claimant's liveness, read from the runtime's Session state
(`readWorkClaimantStates`), and expose `listActiveClaims({ projectId, taskId? })`
(`projectId: null` is the global space), the read a Task brief composes. It
applies no caller's authority; a route that answers a caller decides that
caller's reach first.

**Invariants.** A claim is information, not exclusion: no claim refuses
another. The claimant is the verified caller's Session and its conversation,
never an argument, and only that claimant renews or releases it. "Active" is
derived when read and never stored: unreleased, unexpired, and its claimant
(the conversation's current Session) not ended (`workClaimSessionEnded`:
closed, dead or completed, or no record). A claim keeps the scope its claimant
had when it claimed. Bounds are refusals: a claimant's active claims, the paths
of a claim and the UI's read each have a maximum.

**Composition and evidence.** The
[routes](../../src-server/routes/orchestration/session-work-claims.ts) take the
claimant and scope from the verified station-control caller and stamp the Task
from the Session's room execution binding; the
[activity route](../../src-server/routes/orchestration/session-project-activity.ts)
attaches each row's claims in the caller's scope. Claims are Station-local
because the pinned Flow Agents assignment contract is exclusive, has no renewal,
and stores its record beside the repository, and host-provider selection is
still open upstream (kontourai/flow-agents#1436); this store is the seam a
Flow-backed one would stand behind. The
[mounted tests](../../src-server/runtime/routes/__tests__/runtime-routes-station-control-work-claims.test.ts)
drive every caller kind against same-Project, other-Project, global and
other-owner targets, and the
[store tests](../../src-server/services/orchestration/__tests__/work-claims.test.ts)
pin expiry, renewal, release, the bound and the Task scope. See
[agent configuration](../guides/self-configuring-agent.md#work-claims) for the
tool-level behavior.

## ConversationSessionLineage

History listing, execution-provider presentation and accepted-model lookup use
canonical `orchestration_conversation_sessions` mappings. They do not infer a
Conversation from event metadata when that mapping is absent. The accepted-model
read seeks only the mapped Sessions through its partial receipt index;
Environment identity uses a separate partial index on Session and descending
sequence. These indexes keep absent metadata and unrelated histories from
turning each displayed row into an event-log scan.

A conversation is the continuing human thread; an execution Session is the engine instance serving part of it. [Lineage](../../src-server/services/orchestration/conversation-session-lineage.ts) records their immutable order. [Continuation policy](../../src-server/services/orchestration/conversation-lineage.ts) decides whether to reuse the current Session or reserve a successor.

**Interface.** `establishInitialSession` records the legacy root,
`sessionsForConversation` returns immutable ordinal lineage, and
`reserveNextSession` atomically chooses one child when the current session
cannot take the next turn.
`backfillLegacySessions` is startup-only composition work. No caller receives a
table operation, SQL handle, or an ability to select a current session.

**Behavior.** This additive slice preserves
`orchestration_conversation_history.thread_id` as the legacy conversation id.
For every persisted provider session it writes at most one ordinal-zero mapping
whose conversation and session ids are equal. The unique session identity and
per-conversation ordinal make repeat startup and concurrent Store instances
idempotent only when every immutable lineage fact matches. A session claimed by
another conversation, an occupied ordinal, or a changed immutable fact fails
with a typed conflict instead of being accepted as an existing mapping. It
copies only an existing provider-session identity and creation
time; a history row without a provider session remains intentionally unmapped.
The unique predecessor index means concurrent continuation attempts receive the
same reserved child instead of creating sibling execution sessions.

A conversation keeps one live execution session (#2540). A turn's outcome
is independent of a provider handoff: handoffs append execution Sessions to
the same Conversation, while explicit forks create separate Conversations.
Compatible built-in engine returns reuse the earlier native identity with
bounded intervening context. The private durable native-ownership tables fence
old aliases and require confirmed engine retirement before transfer. The compact
history contract preserves ordered provider boundaries and explicit fork
ancestry; neither a return request nor lineage alone proves native identity.

An ordinary follow-up after a native return requires observed completion of
that handoff's seed-bearing turn. A failed or uncertain catch-up refuses ordinary
continuation before reuse or cursor resume; it does not reopen the accepted-start
boundary or automatically resend context. The same synchronous handoff
check runs at the final provider-effect boundary for fresh dispatch and prepared
resumption, so a native rebind during awaited preparation cannot borrow proof.

New cursorless continuations and history-preserving context starts also pin
text and source cutoffs before provider start. The
[context-start fence](../../src-server/services/orchestration/conversation-start-context.ts)
uses the [completion witness](../../src-server/services/orchestration/conversation-context-seed-witness.ts)
for the exact prepared invocation, terminal event and required native identity.
Known native identities are captured with the prepared invocation. A first
identity learned during the turn can be witnessed only by the correlated engine
terminal; conflicting observations do not qualify delivery. A later mutable
carrier rebind cannot borrow that acknowledgement. A failed witness projection
rolls back only that derived update; the observed canonical terminal remains
independently persistable. These private projections remain in the existing EventStore. A consumed start
boundary is not a delivery acknowledgement; uncertain or failed seed delivery
refuses ordinary reuse. A handoff (not a native return) or a plain continuation
(no deliberate context boundary) whose seed-bearing turn definitively failed or
was stopped does not strand the conversation: the next ordinary turn starts a
successor Session with a freshly pinned transcript seed of the whole
conversation, never the failed Session's native cursor, and a stopped
redelivery is redelivered the same way. An open or uncertain seed turn, a
failed boundary seed and a failed fork seed stay refused. These refusals carry the closed
`conversation-context-unavailable` code. Deliberate empty context and the
framework's native memory companion retain their separate contracts.

[Saved fork context](../../src-server/services/orchestration/conversation-fork-context.ts)
is an owner-scoped immutable copy with an independent Conversation identity.
The fork route reads its source through
[`readConversationForkSource`](../../src-server/services/orchestration/conversation-lineage.ts),
the same authorized whole-Session read a handoff's carried history uses
(including rows an earlier fork copied in), before any stored Agent record,
and cuts it at the branch-point turn. Its size is read from SQL first (event count and
stored bytes, out-of-line content included), after authorization, and a history
past the fork read bound is refused before any payload loads. The copy keeps messages whole within its
2 MB bound and only their text past it.
A fork request may mark the fork as a side chat of its source
(`relation: 'side-chat'`, behind the `side-chats` Feature Preview, on a
person's own request, into the source's own Project): the saved context and the
fork provenance carry the marker, and nothing is appended to the source's
stream. A request naming another Project is refused 409
(`sideChatOtherProject`) after the source has been read and authorized.
The marker is a `relation` column of the saved context row (migration 031, which
adds `relation` and `branch_point_turn_id`), written in the reservation's own
statement. `readConversationForkProvenanceBatch`
reads a side chat from that row (indexed by source), so the source's `forkedTo`
list does not depend on any event of the source, and survives its archive. A
source lists at most 50 side chats, counted from the column inside the
reservation, so no snapshot can free a place. Rows saved by earlier development
builds, before the column, read as ordinary forks and are not migrated (nothing
has shipped). The conversation list rows and the
conversation point read return the marker beside fork provenance only while the
preview is on (`gateSideChatMarker`); `read_conversation` and every other read
never carry it. With the preview off the gate asks the store not to look at side
chats (`includeSideChats: false`), so those two reads run `main`'s statements
and a side chat has no fork facts in them. The read-marker version source asks
for no side chats whatever the preview says (a version uses no fork fact), as do
the legacy fork lookup and the legacy replay-seed check; the nested-side-chat
refusal asks for them, and `read_conversation` (the reference read) takes the
store's default, which includes them, so it names a side chat's parent and branch
turn with the preview on or off, without the marker or `sourceSessionId`. The
saved title is an ordinary fork's
(`Fork of …`). A source's
ordinary facts are listed in stream order whether or not it has side chats; the
side chats follow, in creation order, and a deleted unsent side chat leaves no
fact. A side chat's list fact is made of its row's own columns (`relation`, and
`branch_point_turn_id`, written in the same reservation): no inventory read
loads a fork's snapshot, and a damaged snapshot cannot change what is listed,
counted or marked or break a read of another conversation. The fact does not
carry the answering Session. Reading the damaged fork itself is
`main`'s behaviour for any fork, marker or not: the point read answers as it
always did for a fork whose saved context is unavailable.
Opening it returns `fork-ready` without inventing a provider Session. First send
creates the actual Session and carries the saved text projection; canonical
refresh combines copied parent rows with subsequent runtime turns. Deletion
before first send tombstones the context under the lifecycle guard before file
cleanup, so failed cleanup cannot reactivate the seed.

A conversation continued from a paired Station is saved the same way.
`POST /agents/:slug/conversation-imports` in the
[conversation routes](../../src-server/routes/chat/conversations.ts) builds the
fork context from the sender's bounded text history
([peer-conversation-handoff](../../src-server/services/peers/peer-conversation-handoff.ts)).
Its source identity names the other Station, so it never resolves to a
conversation here. The sending side is the
[peer chat routes](../../src-server/routes/environments/peer-chat-routes.ts)'
`conversation-handoffs` leaf, which reads history through
`ConversationLineage.readConversationCarriedMessages`.

Native-fork persistence has a separate, fail-closed recovery boundary. Its
[private SQLite intent](../../src-server/services/orchestration/event-store.ts)
joins the existing Session-start claim before invocation. A possible native
effect cannot be published as a replay fork or deleted as an unstarted context.
Committing a native child binds its exact owner, workspace, Agent, tenant,
identity and canonical started/configured/fork facts in one transaction.
Event and lineage observers run only after the outer commit is confirmed;
rollback or an uncertain commit publishes no live success.

Recovery reads verify the retained receipt and current stored child separately.
They admit SQL byte and row budgets before transferring payloads, and bind reads
to the runtime's original Request, principal, current credential scope and
release lifetime. The cached activity path accepts only already-warm singleton
source/child lineages with an actual child-work report. Cold caches, growing
lineages and missing affected tenant facts refuse without loading history or
inventing an empty seed. A warm observation is not activation authority.

This is a persistence and read foundation, not built-in native-fork dispatch.
Retained native attempts still return a context-unavailable response at the fork
route, including after a successful warm read; they cannot fall through to
replay success. Native provider activation, general successor-lineage recovery
and live provider/account qualification remain separate work. Ordinary saved
replay forks retain their existing behavior.

A turn's outcome
never ends its session. A finished turn rests it `idle` (at rest and reusable,
not the terminal `completed`), and a failed or stopped turn rests it `failed`
or `canceled`. Once required context delivery is confirmed, the next turn runs
in that session, with its engine still resident, or restarted in place from its
resume cursor. A child is
reserved only when the current session cannot take the turn:
- it was explicitly closed (terminal `completed`);
- its engine binding is `closed`, `dead`, or `error`;
- the engine cannot apply a requested model switch per turn;
- an explicit handoff or a context boundary asks for one;
- what an external engine was launched with (its Agent, tool servers or
  connection) was replaced and the engine cannot resume; the old engine is
  then stopped. A resumable one is instead parked by the turn's dispatch and
  restarted in place under the current configuration.

One caller never takes a child: a stepped automation's turns ask the
resolver for `sameSessionOnly`. Wherever one of the reasons above would
reserve or start a child, the resolver refuses instead
([`ConversationSameSessionRequiredError`](../../src-server/services/orchestration/conversation-same-session.ts)),
before it reserves, retires or starts anything. Such a turn also names the
Session it belongs to (`expectedInboxSessionId`), so the resolver refuses it
as well once the conversation's current Session is another one, including a
child that has already started
([steps](../design/automations.md#steps)).

The conversation-open read reports that decision for the next ordinary turn
without reserving anything (`nextTurnStartsSession`, from
`ConversationLineage.nextTurnStartsSession`, #4179): the first two reasons, or
a reserved child that has not started. A model switch depends on the send that
asks for it and is not counted. It reports nothing for a turn the send would
refuse: a handoff awaiting its target, or a continuation, fork, or handoff
context delivery not yet completed on the current Session. The composer only
predicts a new Session when the open read describes its current child and
permits continuation.

An authorized, unstarted empty-context reservation opens as
`fresh-context-ready`. The predecessor's messages remain in Conversation
history and the next ordinary send starts the reserved Session with fresh
engine context. The read publishes the two reservation identities separately
from a current Session or execution binding. Claimed, cancelled, and
indeterminate boundaries do not receive this ready state.

`OrchestrationService` parks an at-rest engine left unused past
`idleSessionParkAfterMs`, provided it is at rest, has no active turn or reported running child work,
has a saved resume cursor, and is not known to lack resume support. "Unused" is
measured from the later of the session row's `updatedAt` and the engine's latest
event, so a backgrounded subagent's progress keeps its engine. An adapter that
implements `hasOpenEngineWork` also vetoes the park while its engine still runs a
task it never reported an end for, whatever the child-work record says.
Parking stops the process but absorbs its exit, so the session stays dormant
rather than ending: the next turn restarts it in place. No worktree, claim or
room effect fires. The same check guards the recovery replay into a failed
Claude turn and the relaunch for full access, so nothing below reaches them.

A Session that is finished by design does not wait for that threshold.
[`FinishedSessionParking`](../../src-server/services/orchestration/finished-session-parking.ts)
watches every turn terminal the service commits. It parks the engine
`finishedSessionParkAfterMs` (15 seconds) after the turn settled when all of
these hold:

- The Session's newest turn a send produced was unattended: `dispatchOrigin`
  `delegation`, `automation` or `task-dispatch`, or `unknown` in a Session
  started as a delegated child whose context Station derived or attested (a
  delegator's `continue_task` follow-up records no origin). A turn the engine
  opened on its own (`metadata.trigger` `provider`) does not decide.
- No person has, or may have, sent into it. Counted as a person's: a turn
  start placed `interactive` or marked person-typed, every steer (a steer
  inherits its turn's origin, so a person's steer from an unmarked surface
  reads as the turn's) except a child's result Station steered in (Station's
  internal actor with the server-stamped `delegation-result` sender), and a
  turn start with no origin this build recognises (history from before the
  field). Engine-opened turns do not count.
- The engine's adapter declares `openEngineWork: 'complete'` and its
  `earlyParkRefusal` gives no reason. Only Claude declares it. Claude runs
  with `includeHookEvents`, and Station's own hooks are SDK callbacks that
  report no hook events, so any reported hook is one Station did not install
  (user, project, local, plugin or managed): from then on that engine refuses,
  since an `async` or `asyncRewake` hook can outlive the turn. It also
  refuses on a Claude Code older than the one this was checked against, or
  one whose `init` reported no version. It refuses
  while it has a housekeeping task running (`skip_transcript`, such as a
  post-turn memory save), while its last `init` reported any MCP server that
  is not one of Station's in-process (`sdk`) servers or reported none, and
  while its scheduled wakeups (CronCreate, ScheduleWakeup, a loop) are
  non-zero or unknown. They are unknown before any Stop hook reported
  `session_crons` and after any scheduling-tool call until one does again;
  a turn that ends through StopFailure runs none. The refusal is read again
  under the lifecycle lock. Codex, whose background command processes nothing
  tracks, and ACP engines, whose own tools can run processes Station never
  sees, do not declare it, and neither does any engine until it can.

So a delegated child, a dedicated Automation run or a Task dispatch nobody
typed in qualifies when it runs on Claude with only Station's own MCP servers
and hooks, scheduled nothing, and has no housekeeping running. Not seen: a
hook that is configured but has not fired in that engine (nothing of it is
running; one that fires only after idling, such as an idle `Notification`,
does not fire once parked, as after the idle park), and a process a command
leaves running after its tool call returned without making it a background
task. The park is the idle park
with that grace as its threshold, so every refusal above still applies under
the lifecycle lock. An engine event after the settle restarts the grace. A
delegator's follow-up or a queued inbox entry starts a turn, which the park
never stops, and that turn's own settle decides again. A refused park is left
to the sweep, which never reads `earlyParkRefusal`. Everything else, a
person's chat included, keeps the ordinary threshold.
`idleSessionParkAfterMs: 0` turns both parks off.
`isSessionLifecycleStateAtRest` answers "is this session doing anything";
`sessionLifecycleOutcome` is the one lifecycle-to-outcome mapping.

A model change on a Session that never ran a turn also names it for retirement.
The stop is `OrchestrationService.retireNeverRanSession`, decided under that
Session's lifecycle lock: it refuses a Session with turn facts, a dispatched or
active turn, or one that is the conversation's current Session again. A send that
has resolved the predecessor but not yet called `dispatch` is not visible to it.

A child reservation is not an engine start and carries no caller-controlled workspace,
owner, tenant, cursor, or transcript fact. Those remain composed by the
foreground/orchestration seam from the immutable predecessor binding.
Conversation closure and multi-session event/history aggregation remain outside
this Module. Readers aggregate through the lineage order it records: the
conversation event window and the conversation message read
(`conversationSessionIds`) both cover every Session, oldest first.

**Code and evidence.** `EventStore` composes the
private SQLite persistence Adapter at startup and while it first persists a
provider session. `OrchestrationService` uses its intent-shaped EventStore seam
to reserve one child only after it has observed that the predecessor cannot
take the next turn; foreground execution starts that child with copied binding/cursor or
a bounded transcript fallback. Real SQLite fresh-store, legacy-backfill,
rerun, uniqueness, concurrent reservation, and preservation proof lives in
`conversation-session-lineage.test.ts`; lifecycle-backed service proof lives
in `orchestration-service.test.ts`. **Do not reintroduce:** raw lineage-table
access from routes/services, event/cursor rewrites, inferred workspace
ownership, or an implicit change to completed-session behavior.

## SessionCommandModule

The dormant [Ensemble preparation owner](../../src-server/services/orchestration/ensemble-presets.ts)
reads the selected preset and holds its file identity and caller binding
through local inventory resolution. It assembles member briefs with
observed Agent, Engine, and model bindings. Catalog validation of authored
model options, authentication in the selected context, and launch
admission have separate owners.

The dormant [Ensemble preset inspector](../../src-server/services/orchestration/ensemble-inspection.ts)
uses the same holder to project authorized roster and model declarations.
It returns the exact source digest and checks the original file identity
before handing out the observation. Member briefs and private source details
stay with the preparation owner.

The [CLI Session group owner](../../src-server/services/orchestration/cli-session-group.ts)
is reachable through the personal Station's **Session groups** preview. It
captures the plan before acquiring the storage lock and reserves each member
start before invoking authorized Task dispatch. Flow owns dependency readiness
and claims. Station checks the creating credential and exact reserved Session
and first-turn IDs at the provider boundaries. A missing receipt leaves the
reservation occupied. Cancel targets an accepted initial turn and checks
authority again before interruption or escalation. A zero dispatch allowance
closes admission at creation. The allowance counts reserved member starts.
Dollar, token, and physical-attempt caps are unavailable in this preview.

The [retained activation owner](../../src-server/services/orchestration/orchestration-service.ts)
serves context sync through the personal Station's Session groups preview.
The group journal reserves one operation and checks each completed member
before admitting an attempt. The retained owner waits for the previous process
exit and resumes the same persistent personal Claude Session with wildcard
tool denial. The adapter qualifies the launched runtime before accepting the
turn. The owner reads the exact terminal event and requires confirmed release
before returning its receipt. An uncertain activation remains fenced until
explicit teardown. A matching group operation can read its stored receipt
without another send.
The [service tests](../../src-server/services/orchestration/__tests__/retained-session-sync.test.ts)
exercise restricted activation, authority withdrawal, and exit custody.

Starting a Session crosses two boundaries: an engine may start, and Station must record the command’s result. The [command owner](../../src-server/services/orchestration/session-command-module.ts) reports those facts separately; losing a receipt must not invite a second engine start.

**Interface.** `execute({ type: 'start-session', input }, context)` is the closed caller Interface. It always returns one of `accepted`, `rejected`, `failed`, or `indeterminate`, together with a receipt and `receiptStatus: persisted|unavailable`. `accepted` has a persisted accepted receipt and a session. `rejected` and `failed` report whether their terminal receipt is durable. `indeterminate` covers uncertain provider creation as well as missing accepted-receipt durability; a Session is included only when one is known. The server-only `executeInternal` also carries recovery, Task dispatch, owned-workspace, and portable-execution admission capabilities. Those options are not accepted from public command JSON.

**Behavior.** The Module initializes and records dispatch before launch, then starts, attaches, and binds before persisting `accepted`. For an attributed fresh start, the service binds the prepared owner for command authorization while the adapter's startup event is pending. The first turn can proceed during publication retries; durable ownership and public read access still depend on persisted events. The command check continues to refuse other callers and prefers the durable owner once available. A fault before the provider call can return `failed`; a terminal receipt persistence fault returns `failed` or `rejected` with `receiptStatus: unavailable`. After a session effect, an accepted write/readback fault returns `indeterminate`, never overwrites the accepted attempt with `failed`, and must not be retried automatically. A durable readback matching command ID, thread, command type, and accepted status turns a write-success-then-throw into `accepted`. Ordering and receipt-fault classification stay inside the module. `failed` is not a universal proof that no engine started: ordinary errors in later attachment or binding work also use that outcome. Those attachment/binding failures revoke all Session MCP credentials and attempt to stop the newly started engine. A failed or timed-out stop logs the cleanup failure, preserves ownership and the original error, and retires only a replaced adapter; unrelated Sessions on the current adapter survive. Inspect the known Session and receipt rather than inferring retry safety from that word alone.

For an adapter that announces `session.started` before its start returns, acceptance also awaits that start’s durable event. Built-in adapter queues report announcements synchronously at enqueue, independently of consumer progress, and refuse a second active iterator. EventStore closure revokes the service’s consumer and registry subscription; failed runtime initialization shuts down the retained orchestration service. An announced, uncommitted start returns a typed indeterminate failure immediately on consumer loss or settlement by a different service. A committed start retains accepted truth after a later stream fault. A recoverable stream fault settles only a lost announcement already pulled by that consumer; other pending starts keep waiting across its restart. The wait uses a per-thread commit signal and the five-second background publication budget. The same event-settlement hook ends the interim start owner and resolves the commit waiter: only an appended event confirms creation. A declined, abandoned or faulted announcement returns `indeterminate`; expiry does too. Failed-start cleanup settles any interim owner even if provider teardown fails, retaining the Session handle for inspection. Deferred announcements retain their existing acceptance and owner-fallback semantics. The contention, timeout, deferred-owner and failed-stop regressions live in `src-server/services/orchestration/__tests__/start-owner-publication-contention.test.ts`.

**Code and evidence.** `OrchestrationService` composes receipt, session-state, launch-policy, and binding Adapters; orchestration routes and Station Control tools use the public Module. Receipt initialization, dispatch recording, accepted persistence, terminal persistence, and exact readback are total at this Interface: warning observation is best effort and cannot make `execute` reject. Evidence lives in `src-server/services/orchestration/__tests__/session-command-module.test.ts`, `orchestration-service.test.ts`, orchestration route tests, and Station Control tool tests. **Do not reintroduce:** exported callback bags, route-specific start sequencing, an untyped command string, a receipt fault that rejects `execute`, or an automatic retry of `indeterminate`.

### Harness question interaction

`packages/contracts/src/input-request.ts` owns `station.input-request/v1`
(#3390); `@kontourai/station-shared/input-request` owns reading and the one
content validator. Provider normalization
(`src-server/providers/adapters/harness-questions.ts`) maps Claude
AskUserQuestion, Codex requestUserInput, the ACP extension requests
Cursor's `cursor/ask_question` and Grok's `_x.ai/ask_user_question`, and
Muse's `userInput/request` (single or multiple choice; free text only on a
single-choice question) into a form on the canonical
request event, and the MCP edge maps a tool server's elicitation the same
way. SessionCommandModule validates content against the current event's form
before the adapter, which checks it again against its own copy, translates it
back to the harness. Stored pre-#3390 `questionnaire` events read as the same
form.
Optional Codex requests carry `blocking: false` through resolution and
snapshot projection so they do not pause or revive turn progress.

The lazy InputRequestRequest captures the scoped SDK transport and exact
event identity. InputRequestCard renders every form (inline on desktop, in
`RequestSheet` on a phone), marks invalid fields and owns submission. For an
engine's own questions its IndexedDB draft owner keys non-private answers by
the verified durable authority namespace and exact request; transport epoch
changes fence the rendered card without discarding that authority's draft.
Private answers are excluded from drafts and masked as typed. Approvals render
their `decision` options through InputRequestDecision and keep their own
authority path. The transcript keeps one `input-request` record per request
with no tool row, taking its outcome from `request.resolved`. This boundary
does not redact engine history or establish engine acknowledgement.


### Turn dispatch origin

Each `turn.started` a send produces records who caused the turn
(`dispatchOrigin`, #4512): `interactive`, `task-dispatch`, `delegation`,
`automation` or `unknown`. Station classifies it when it admits the
`sendTurn`, never from a request body or an engine. The same classification is
passed to server-owned turn admission observers, which is how the Automation
runtime admits a person's own turn into an automation Session (#4511). A server caller passes
its own classification in the dispatch's internal options
(`dispatchOrigin`); without one, `classifyTurnDispatchOrigin` in the
[orchestration service](../../src-server/services/orchestration/orchestration-service.ts)
reads a person's client (operator or paired device) as `interactive` and
anything else as `unknown`. Who passes what:

- The delegation start, and any foreground send carrying a delegation
  context Station derived or attested (`executeExecutionTargetMessage`, by
  its `caller-derived`/`runtime-attested` provenance; Station Control
  `send_message` arrives through `/chat/delegated`), pass `delegation` when
  it starts a new conversation (including one whose id the send names but no
  Session holds yet, #4830; an unreadable lineage counts as new) or the
  conversation's current Session is
  itself unattended (`OrchestrationService.sessionDispatchFacts`: bound to a
  Task, or a Station-derived delegated child); an agent's message into a
  person's own chat passes `unknown`. A requester's own `direct-claim`
  context never counts.
- A scheduled Automation's first run on its dedicated conversation passes
  `automation` ([`scheduledDedicatedStartPort`](../../src-server/runtime/routes/conversation-start-ports.ts)).
- The conversation inbox's placement ([`inboxPlacementStartPort`](../../src-server/runtime/routes/conversation-start-ports.ts))
  uses [`inboxTurnDispatchOrigin`](../../src-server/services/orchestration/thread-inbox.ts)
  over the entry and the placing Session's room execution binding, first
  match wins: an Automation action's entry is `automation`; then the
  origin the Station sender wrote on the entry (`dispatchOrigin`: a
  scheduled run's `automation`, a person's memory Continue or Task review
  send `interactive`, an automatic memory continuation the killed turn's
  own origin, coordinator and Project supervision wakes `unknown`);
  then a person's entry is `interactive`; a delegated child's result
  (server-stamped `delegation-result` sender, also delivered through
  `delegationResultStartPort`) is `delegation` when the parent Session is
  itself unattended (bound to a Task, or a delegated child whose first
  start carries Station's provenance stamp; an in-place restart after a park
  does not repeat the stamp), and otherwise takes the parent's own
  newest non-result turn's origin (`readSessionDispatchFacts`), so a
  person's chat stays `interactive`; Station's other entries (a
  Task question wake, a check-back) are
  `task-dispatch` on a Session bound to a Task and `unknown` elsewhere.

[`ClientOriginTurnPropagation`](../../src-server/services/orchestration/client-origin-propagation.ts)
stamps the value. A classified origin holds an early start back until the
send is accepted, as a client origin does, and an engine-supplied value is
dropped. Readers use `turnDispatchOrigin` from
`@kontourai/station-contracts/runtime-events`, which reads a missing or
unrecognised value, including every event persisted before the field, as
`unknown`. Steers and engine-opened turns carry none. The value is the
admitting Station's claim: a `turn.started` mirrored from another Station
carries that Station's, so restart recovery must act only on this Station's
own Sessions. The [approval guardian](../../src-server/services/approvals/guardian-conversation.ts)
reads it only as a routing fact (#4827): an `interactive` newest turn is what
lets an external engine's guardian escalation ask a person. It never reads the
field as authorship, because a child's result delivered into a person's chat
is `interactive` too. Authorship is a separate, positive mark: the same
propagation stamps `authoredBy: 'person'` only for a send or steer that a
composer route proved a person typed (`personTypedRequest`), or that such a
route queued on the inbox, and drops any value an adapter supplies.
[`isPersonAuthoredTurn` and `isCurrentTurnPersonAuthored`](../../src-server/services/orchestration/turn-authorship.ts)
are the one shared reading of it. The dispatch origin's one consumer that
acts on a Session is [`RestartContinuation`](../../src-server/services/orchestration/restart-continuation.ts)
(preview `continue-unattended-after-restart`): after boot it continues each
`task-dispatch` or `delegation` turn interrupted-turn recovery settled
(`whenInterruptedTurnsRecovered`), once, through the conversation inbox under
the chat's Continue key, oldest Task first, skipping restart continuations,
moved-on Sessions and done/canceled/blocked Tasks. A turn that recovery
settles only on its once-a-minute retry, after `whenInterruptedTurnsRecovered`
has answered, is not continued. An Automation's run is never continued or
replayed: the scheduler records a run whose owner died after invocation as
`indeterminate` (`reconcileDeadClaims` in
[`scheduler-ledger.ts`](../../src-server/services/scheduling/scheduler-ledger.ts)),
while a turn that run had already queued on the conversation inbox is still
placed at the next start. `isStationRestartContinuationTurn` marks that turn **Continued after
restart** in the transcript. Evidence for the continuation:
`restart-continuation.test.ts` (real service, inbox and production start port
across two restarts) and `MessageBubble.stationRestartContinuation.test.tsx`. Evidence: `turn-dispatch-origin.test.ts` (real service and event
store, early engine start), `client-origin-propagation.test.ts`,
`conversation-start-ports.test.ts` (the production start ports over a real
room binding), `scheduled-conversation-run-dispatch.test.ts` (a scheduled
run into a Task-bound chat reads `automation`), `coordinator-wake-dispatch.test.ts`,
`task-review-send.test.ts`, `task-dispatch-agent-binding.routes.test.ts`
(a real dispatched Task Session) and the classifier table in
`thread-inbox.test.ts`.

### Delegation grants

[DelegationGrantStore](../../src-server/security/confinement/delegation-grants.ts)
stores operator choices and resolves the narrowest matching scope. The
[configuration route](../../src-server/routes/system/delegation-grants.ts)
requires a current operator principal. The
[delegation executor](../../src-server/tools/station-control-delegation.ts)
combines caller proof, resolved target, and verified workspace ownership
before handing a grant to the session lifecycle. The runtime's worktree
provisioner uses the same per-repository queue for delegation and Task
worktrees. The
[turn-admission boundary](../../src-server/services/orchestration/orchestration-service.ts)
refuses further turns when the standing grant ends. The
[Codex profile owner](../../src-server/providers/adapters/codex-confinement.ts)
gives confined children private objects and refs, with the shared object
store as a read-only alternate. It protects upstream reference snapshots and
the grant signing key alongside worktree metadata such as `config.worktree`.
Station preserves worktrees with private Git storage at session exit.

## SessionLifecycleModule

Marking a Session complete can race a new turn. The [lifecycle module](../../src-server/services/orchestration/session-lifecycle-module.ts) coordinates the transition with provider invocation and reruns its checks after completion preparation, so an old view cannot close newly active work.

**Interface.** `transition({ threadId, authority, to, ... })` is the single public lifecycle-mutation Interface. It authorizes and reads the session, validates the legal transition, runs completion gates, revalidates after the awaited completion preparation, publishes one canonical transition, and returns the resulting session projection. A missing or denied session is indistinguishable at this boundary.

**Behavior.** Distinct provider turn startups serialize at the invocation boundary; a caller joining the same client-turn idempotency claim does so before that boundary. Lifecycle mutation takes exclusive ownership with writer preference and the same durable cross-process thread fence. A provider acceptance becomes an active local and durable fact before its asynchronous `turn.started` event can arrive. Completion refuses provisional, accepted, and indeterminate provider effects. If lifecycle wins first, a queued turn start re-reads the completed state and never invokes the provider. Completion gates cannot publish from a stale pre-await lifecycle projection: state and active-turn evidence are checked again before workflow delivery and the terminal event. Observer failures cannot overturn a published transition. Publication precedes the final Session read; a failure of that read can reject the request after publication, so a missing response is not proof the transition did not occur.

**Code and evidence.** `OrchestrationService` composes session reads, Flow/policy completion, workflow publication, canonical event publication, and observation Adapters into `SessionLifecycleModule`; the lifecycle route calls that Module directly. `SessionExecutionCoordinator` composes the durable boundary below and owns process-local waiter fairness; neither is a caller mutation Interface. Direct contract and synchronized integration evidence lives in `session-lifecycle-module.test.ts`, `session-execution-coordinator.test.ts`, `session-turn-boundary.test.ts`, `orchestration-service.test.ts`, and orchestration route tests. **Do not reintroduce:** a lifecycle method on the broad service, a check-before-await without post-gate revalidation, an untracked gap between provider acceptance and `turn.started`, a process-only provider boundary, or a mutex around idempotency-claim joining.

**Owned delegation.** The [ownership projection](../../src-server/services/orchestration/ownership-tree.ts)
records an exact initiating execution Session as `verified` only from a start's
server-derived caller context. Conversation names, historical mentions and
conversation-only runtime attestations remain `claimed`. The naming index keeps
its existing read contract. A verified owned start enrolls before the provider
effect, so cancellation can discover a child whose start has not returned.
The confirmed edge and its allocated global sequence share the start append.
An explicit `metadata.backgroundBoundary: true` excludes that subtree.

The [cancellation store](../../src-server/services/orchestration/cancellation-fence.ts)
co-commits each child/trigger-event stop intent with its turn-admission fence.
Explicit Stop and cancel record `session.cancellation-requested` before effects;
canonical exits, aborts and cancelled lifecycle transitions also derive child
obligations. Targeted cancellation validates the committed event prefix under
the writer lock. The request records intention; adapter terminal and settlement
events determine execution outcomes. A fence that wins admission refuses the
new turn inside that same writer transaction. Previously prepared claims also
check the fence before begin or resume, inside their writer transaction.
Available children stop deepest first. A pending local or peer stop holds its
ancestors; unknown child custody never holds an ancestor's own Stop.

`OrchestrationService` consumes pending stops through startup, committed-event
observation (including provider turn completion), adapter binding and the
existing runtime health tick, independently of idle parking and further turns.
Health pickup runs before analytics and provider health checks. Each pass
examines at most 64 pending entries; unknown custody is probed again after
30 seconds. Explicit commands and adapter binding request an immediate recheck.
A held binding delivers locally;
a live peer requires matching PID and birth. This process is never its own peer.
An unbound local claim is surfaced instead of silently waiting on itself.
The process registry has no Session-to-engine mapping and cannot authorize a
guessed stop. Missing, dead or unverifiable child custody stays pending and is
reported while the ancestor proceeds. Delivery is at
least once, and adapters make repeated stops harmless. Muse serve retains its
Session and original host when termination is unconfirmed; a retry does not
signal a departed leader or turn its departure into confirmation. Pending cleanup also
prevents deletion of its evidence. Boundary facts reduce to one row per Session:
the greatest creation sequence defines the activity cutoff, and an unresolved
boundary supplies its owner before historical accepted rows. Any `prepared`,
`invoking` or `indeterminate` boundary prevents settlement, even after an exit
event. Without such a boundary, a current terminal Session with no held binding
or newer admission has nothing left to stop. Delivery and deletion share that
rule. A child stop whose invocation remains unresolved stays pending and is
surfaced as unknown rather than acknowledged complete.

Appending the intent uses SQL facts and one runtime-composed local-binding
dependency. StationRuntime binds each EventStore once at construction to its
current authoritative OrchestrationService. Constructing another service does
not bind or replace that dependency, and a second explicit bind is refused.
Commit observers supply no binding authority. Append performs no process probe
in the writer transaction.
Delivery probes outside that transaction, rereads the boundary afterward, and
compares its snapshot again while recording custody. Completion and release recheck durable facts
under the writer lock. The health tick starts at most one owned-work
maintenance pass without waiting for adapter Stop before other health work or
future ticks. Shutdown first stops cascade delivery and aborts an in-flight custody
probe, then stops future health passes and drains maintenance with a five-second
deadline before closing orchestration services. A late probe cannot write custody
or deliver further stops.

Open reconstructs edges through the naming index and derives stop obligations
from retained request and terminal events. Constructor backfill and append-time
derivation use durable settlement facts before runtime binding exists; reopening
finished children must not create stop obligations or fences. Explicit delivery
rechecks targets at the original trigger sequence with the binding-required guard. Completed, permanently fenced
children are excluded from fresh stop targets; pending stops still redeliver.
Completing root stop delivery releases its temporary root fence while child fences remain.
Ownership candidate and activity reads use one SQLite snapshot. Inventory and conversation-history reads batch owned activity per request. Session
summaries report `running` while verified owned descendants run or stop
obligations remain pending, retaining the own fold in `ownedWork`.
Descendant work activity uses the same event-based lifecycle projection as
the descendant's own summary. An attached child awaiting its first turn and
a finished child with stale provider status both count as idle. A start
reservation enrolls the child for cancellation. The parent shows activity
when a child has an admitted start, an unresolved invocation, active work,
or a pending stop obligation. Parking and archival checks also account for
children whose starts are still reserved.
Turn coordination continues to describe the parent's own turn.
`ownedWork.pendingStops` exposes grouped custody, reason and count;
`ownedWork.state` distinguishes `running`, `stopping`, `waiting-on-peer` and
`unknown`. The shared status ladder carries custody through its existing fact
record and shows **Stopping**, **Waiting on another Station process**, or
**Unknown** in Session lists, detail headers, project work and Inbox status
lines. Unknown cleanup alone goes in the idle lane. Live turns, child work and
cleanup with known custody stay in the busy lane. Approval and failure retain
their existing priority.
Unknown custody also names its reason in plain words. Session detail offers
**Release and remove**, with explicit confirmation that child processes may
still be running and will no longer be tracked by this Session. The command
closes an at-rest parent's retained adapter and removes its unknown cleanup with
the parent record. It preserves cancellation fences against replay, child history and independent stop
intents. Known child owners, changed custody snapshots, and observations not refreshed
after the release recheck refuse release. A probe captures the recheck generation
before awaiting its adapter; custody writes and settled acknowledgements compare
that generation under the writer lock. Effectful delivery and deletion cannot
infer that an unbound terminal child has no local adapter. The raw custody reader retains its
existing default, but service delivery supplies an explicit adapter observation.
This is untracking, not a claim that the child's process stopped.
Lifecycle transition validation and the completed-session send guard use the
own fold, preserving those execution boundaries while the aggregate is busy.

**Ownership evidence and limits.** The real service and SQLite cases are
[`ownership-cascade.test.ts`](../../src-server/services/orchestration/__tests__/ownership-cascade.test.ts),
[`ownership-tree.test.ts`](../../src-server/services/orchestration/__tests__/ownership-tree.test.ts)
and [`cancellation-fence.test.ts`](../../src-server/services/orchestration/__tests__/cancellation-fence.test.ts).
[`ownership-cascade-review.test.ts`](../../src-server/services/orchestration/__tests__/ownership-cascade-review.test.ts)
covers retained-boundary ordering, active invocations, own-PID rejection,
transactional custody checks, probe budgets and confirmed release. These are
ordinary focused tests; the mutation runner remains unchanged from main.
[`ownership-cascade-gaps.test.ts`](../../src-server/services/orchestration/__tests__/ownership-cascade-gaps.test.ts)
covers direct service confirmation, stale release observations, unbound settlement
and event-window/history readers without modifying the review fixture.
[`cascade-stop-delivery.process.test.ts`](../../src-server/services/orchestration/__tests__/cascade-stop-delivery.process.test.ts)
uses a real peer owner and abrupt requester exit, including delivery before a
failed completion write. Built-in repeat-stop behavior is exercised by
[`adapter-conformance.test.ts`](../../src-server/providers/__tests__/adapter-conformance.test.ts);
[`muse-serve-adapter.test.ts`](../../src-server/providers/__tests__/muse-serve-adapter.test.ts)
retains unconfirmed host custody. These scripted cases establish local protocol
behavior, with their existing unrelated expected failures and skips preserved;
they do not qualify live providers, devices or installed releases.

## SessionTurnBoundaryAuthority

This owner records when a provider call may have crossed into an external effect. A restart must not turn an unknown outcome into permission to replay. The [Monument authority](../../packages/monument/src/session-boundary.ts) owns the claim protocol; Station supplies the [event and provider binding](../../src-server/services/orchestration/session-turn-boundary-binding.ts) and [SQLite composition](../../src-server/services/orchestration/sqlite-session-turn-boundary.ts).

**Interface.** Legacy `claim` retains prepared/invoking/accepted behavior. Production sends explicitly reserve a boundary, capture their final immutable input, and atomically begin the boundary and any independently owned linked dedup claim. The private claim retains the full begun records, including purpose, creation sequence, complete owners, revisions, intent and submitted digest. Acceptance latches the provider response and revision before its first attempt and uses `turnBoundary.acceptInvocation`; it never rebuilds custody from a UUID. Missing, stale, ambiguous or unavailable acknowledgement preserves the no-replay fence. Explicit authorized resume uses the same protocol and stored bytes. Cancellation and definitive refusal remain distinct trusted settlement operations; the first acknowledged refusal preserves its actionable diagnosis, while a later same-key send reads the retained settled outcome.

**Terminal ownership.** Canonical events supply origin only when the producer has an actual request or stream association. The [host source](../../src-server/services/orchestration/sqlite-session-turn-boundary.ts) decodes real columns and payload eligibility on the same connection. Its complete eligible invocation set is checked before native/event candidate filters through the shared pure selector. An old or untagged terminal sharing a native ID cannot settle a new invocation; an exact backward-clock terminal can. Deferred errors, recovery aborts and Session-start-indeterminate facts cannot retire an ordinary invocation. A request-owned error without a native ID remains turn-scoped. Unknown or contradictory source evidence retains the fence.

The exact raw observation read checks every field, including false eligibility and an absent boundary. Retirement writes a validated full witness on the same existing `orchestration_prepared_turns` audit row before deleting its boundary. Event insertion, witness, deletion and linked fences share the append savepoint, so an outer rollback restores all of them. There is no second terminal store or independent commit. Complete-set contradiction after a committed deletion makes later acknowledgement stale and holds new result-delivery effects or definitive handoff status. Those reads validate the actual current boundary or its same-audit retirement preimage against the canonical complete scope in one read transaction. They do not recreate a fence or retract an earlier release. Retained witnesses can grow until explicit thread deletion, and dedup retention can make acknowledgement stale.

Stopping an unstarted, lineage-reserved successor does not create a session projection. On boot, legacy closed successor stubs with only exit/warning events, default Station-owned control, no model, folder, cursor, tenant binding or attachment/continuation/retention metadata, and no command receipt or turn intent are removed from the projection. Their lineage and events remain intact, so continuation can retry the reserved identity without granting access to an ownerless session.

**Projection and coordination.** Read-only possible-effect projection and physical observation use the same pure terminal decision. SQL provider-ID/time cleanup applies only to inputless legacy rows. Create and engine-opened acceptance precompose cleanup in their owning writer transaction before kernel dispatch; participant admission never issues another command. Pending retries propagate whole-transaction loss before cleanup can issue another statement or dispatch. Polling uses a deferred read, drains no pending transition and writes no witness. Writer cleanup drains existing private retries before selecting current marker-bearing boundary targets; it collects complete terminal facts only for applicable threads. A no-target cleanup does not read unrelated terminal payloads. Boot cleanup precedes raw dead-owner recovery. Session-wide termination preserves the persisted global-sequence fence and NULL legacy timestamp fallback. Station's own shutdown exit (`reason: 'orchestration_shutdown'`) keeps only turn rows (sent and engine-opened) that may have reached their engine (invoking, accepted or indeterminate): such a turn keeps its row at a graceful stop, and the next boot's interrupted-turn recovery settles it as after a crash. Every other row, an unresolved session start or a sent turn that never invoked among them, retires as on any exit, since that recovery settles nothing else. Recovery's own events project over the closed session row rather than a blank one, so the conversation keeps its folder and engine cursor and continues as after any stop. A retained invocation fence alone does not establish an interrupted turn:
recovery suppresses its notices when that turn has a recorded successful
completion, while preserving captured input's fence when the native completion
has no invocation identity. Transcript and lifecycle projections also ignore
historical recovery aborts and banners after a successful completion of the
same turn; known invocation identities must match, and bounded single and
batched reads retain completion evidence scoped to the current turn. A new
start with a reused native ID resets that presentation evidence. Codex binds
invocation identity and publishes acceptance synchronously with the start RPC
response, before a completion in the same transport chunk can arrive. Unknown
or reused native IDs remain unattributed on notifications. Teardown terminals
use the departing record's attribution even after it has been unregistered. Embedded memory uses local event/fence ordinals and the public pure decisions without a restart claim; unavailable linked custody refuses.

**Held turn starts.** A send whose engine call failed after invocation leaves its row `indeterminate` under this live process, and later starts on that Session are refused, because the turn may be running. Before such a refusal answers, the [execution coordinator](../../src-server/services/orchestration/session-execution-coordinator.ts) hands this process's own held rows to the service, which settles them through [interrupted-turn recovery](../../src-server/services/orchestration/interrupted-turn-recovery.ts) once the adapter that dispatched the start reports that its engine has ended. The refusal codes, and what clears each, are in the [Session API](../reference/session-api.md).

Local begun/accepted identity, early-terminal memory, lifecycle anchors and workspace release follow actual invocation disposition. Acknowledged definitive refusal removes only its local invocation; uncertain settlement retains it. Cold and batched activity seeds preserve the selected invocation, and live tool updates select that identity before changing its tool ledger. Untagged non-provider starts remain observed facts while structured identity and its tools persist. Bounded reads retain the latest structured or genuine provider start before selecting terminal/error companions; a newer provider start prevents reviving an older invocation. A matching partial index on canonical events bounds positive-start seeks, including long raw suffixes and legacy-only histories. Malformed start rows remain decode blockers. Migration builds the index atomically; required-name and definition checks refuse absent or replaced indexes rather than falling back to a history scan. A terminal cannot release workspace custody while a durable effect remains. Untagged terminal acknowledgement and new native/sequence result effects require a read-only host disposition proving inactive, genuinely inputless storage: full current records and retained prepared audits must contain no captured input. This deliberately makes untagged legacy acknowledgement unavailable on a thread with retained capture history, even after its active fence is gone; exact positively scoped current/witness proof remains a separate path. Missing or corrupt proof holds, and local busy state alone grants no authority. Wait and delegated-result consumers carry the proved settled invocation into bounded output reads; keyed native-return status reads the retained prepared association and canonical terminal disposition. Untagged start observations cannot consume an exact invocation reservation or receive invocation or Skill credit. A separate bounded legacy routing slot can stamp the principal, client origin and send key after matching the accepted native turn; that routing key is not invocation or terminal authority. Internal result keys use distinct versioned invocation/native/sequence tuples. Retained older rows deduplicate by semantic identity across states without changing their delivery ids; ambiguous old encodings hold rather than granting effect authority. Earliest native-only result rows retain their format provenance and block a new invocation-key delivery when the native association is ambiguous; their pending effects cannot borrow a later invocation's proof. Stop uses the same retained-start identity decision while preserving deferred-retry targeting. Inputless engine-opened turns retain their separate accepted-row and event co-commit protocol, capacity, provider-trigger provenance and legacy retirement. Task-dispatch, lifecycle and passive settlement audits remain outside ordinary terminal cleanup.

**Evidence and limits.** The owning regressions are `session-turn-boundary.test.ts`, `session-execution-coordinator.test.ts`, `session-lifecycle-service.test.ts`, `session-turn-wait.test.ts`, `delegation-result-delivery.test.ts` and the real service/process fixture `prepared-turn-intent-crash.process.test.ts`. Legacy oracle and append owners remain `monument-boundary-host.test.ts` and `monument-boundary-append.test.ts`; session sequence and migration owners remain `session-turn-boundary-sequence.test.ts` and `turn-boundary-sequence-migration.test.ts`. Fixture execution and source review do not qualify installed providers, supported old writers, hosted landing or release. Raw reused-ID native notifications without positive origin remain unattributed and cannot release an identity-aware fence. Neither terminal disposition nor row absence authorizes another adapter call.

## TurnDeduplicator

A repeated client message should join the same turn instead of invoking the engine again. The [deduplicator](../../packages/monument/src/turn-dedup.ts) maps a retained `(threadId, clientTurnId)` to its provider turn; the separate invocation boundary records whether a provider effect remains possible. A claim is per Session; a keyed continuation that may move to a new Session first reads the whole conversation's claims (`inspectTurnDelivery`, applied by `conversationKeyDecision`; see Held follow-ups under SessionMessageDelivery). `inspect` marks an unresolved claim that is `indeterminate` only by age (`ageOnly`: past the in-flight bound, owner alive or unknown); the lookup still answers it `indeterminate`, but that pre-check treats it as live. A live claim names its Session, and the continuation joins its turn through the same bounded wait a contended `sendTurn` claim uses (`OrchestrationService.awaitHeldTurnKey`, exposed as `joinHeldTurnKey`). A claim given up after a possible effect, a dead owner's unreclaimable claim, or an expired one is refused as indeterminate. A dead prepared linked claim is also refused conservatively without reclaiming it; explicit settlement has the separate typed refusal below. `client_turn_in_flight` answers `409` on `/chat` and `/chat/:id/continue`.

Before a Session exists, [CreateRequestClaims](../../src-server/services/orchestration/create-request-claims.ts)
binds request kind, authenticated user/tenant/principal, verified calling
Session and key to input and the reserved reference. A per-request owner lock
prevents concurrent reclaim. The start ports and peer POST boundary persist `starting` before their
effect; an unmarked dead reservation is reclaimable immediately, even with
changed input, without consulting Session existence. Live or unreadable ownership,
a starting mark, and indeterminate tombstones still refuse changed input. A typed
rejected start with no Session releases it. Started/unconfirmed creates stay
indeterminate with an inspection reference. Completed receipts replay for seven
days of elapsed host uptime, then expire. Each ledger write persists the remaining
duration and uptime observation under the mutation lock; forward or backward
wall-clock jumps neither shorten nor extend that duration. If host uptime resets,
the remaining duration is re-anchored without credit for the unobserved interval;
repeated reboots can conservatively prolong protection. Legacy timestamped rows
begin a full window on first observation; unfinished rows without a start time
remain indeterminate. This host-local clock uses the same host scope as the owner
locks, not a cross-host lease. Unresolved claims remain inspection obligations:
after their window, a durable Session start leaves a tombstone; without such a
record the same key can retry and may repeat an earlier unrecorded effect. Before effects,
the owner enforces 1,024 records and 4 MiB with 3 KiB reserved per pending receipt
plus bounded ledger bookkeeping;
capacity is a typed HTTP 429. Legacy unfinished claims remain indeterminate.
Evidence: [claim lifecycle and capacity](../../src-server/services/orchestration/__tests__/create-request-claims.test.ts),
[SIGKILL cuts](../../src-server/services/orchestration/__tests__/create-request-claims.process.test.ts),
and the delegation/foreground start-port keepers.

**Interface.** `claim({ threadId, clientTurnId, inputDigest? })` returns an opaque owner `TurnClaim`, `conflict`, `contended`, `indeterminate`, or `expired`; `awaitResolution` observes durable resolution, and returns nothing at its next poll once the claim is released or its owner in this process retains it; `givenUp({ threadId, clientTurnId })` says whether this process's owner still owns the unresolved claim and retained it (never another owner's claim of the key, however old); `inspect({ threadId, clientTurnId, inputDigest? })` is a read-only peek that answers what a claim would meet (`absent`, `resolved`, `in-flight`, `reclaimable`, `indeterminate`, `expired`) without claiming, reclaiming or touching retention. Only the owner capability can `beginInvocation()`, `resolve(turnId)`, `release()` or `retain()`.

A retained explicit prepared settlement makes both `claim` and `inspect` throw `TurnIdempotencySettledError`, with closed code `client_turn_settled` and actual `cancelled | definitively-refused` disposition. Neither returns a provider result or new claim. The service records a rejected, non-retryable command receipt and forwards the code; an ordinary same-key send is refused, so a deliberate new request needs a new key. The delivery GET normalizes only this typed refusal to 409 with its fixed message and disposition, leaving the success DTO unchanged. Conversation read authorization precedes every ledger inspection: an unreadable local conversation retains its 200 not-received answer. Unrelated exceptions, even with matching code fields, retain ordinary error handling. These facade rules consume stored protocol evidence; they do not create a host settlement API.

**Behavior.** The rules below are grouped by concern.

- **Ownership and reclaim.** The SQLite store admits one current owner across concurrent connections and restart. A contending caller may receive an already-resolved turn ID or wait for one; the wait ends early when the owner releases the claim without a result, and that send is refused with the retryable code `client_turn_in_flight` so the client re-sends with the same key. An unresolved claim can be reclaimed only when its recorded process owner is provably dead or its exact birth identity changed, and only when that owner never called `beginInvocation`; unknown liveness remains contended.
- **Invocation record.** The owner calls `beginInvocation` durably before it moves the invocation boundary to `invoking` and calls the provider, and a failure there invokes nothing and releases the claim. A dead owner's claim that began invoking, or a thread row whose invocation is unknown, answers `indeterminate`, and the send fails with the same possible-effect error as a live indeterminate start. Invocation is stored inside the row's owner record, so a writer that replaces the owner without recording it (an older peer or a downgraded runtime) leaves it unknown rather than a stale `pending`. That rule lives on the claim row because the invocation boundary cannot answer it: boot recovery deletes a dead owner's boundary row once it has bannered the interrupted turn.
- **Giving a claim up.** An owner that gives a claim up after a possible effect (the provider call failed after invocation began) calls `retain()`: the row stays unresolved and unreplayable exactly as before, and only this owner's in-memory record (at most 4,096 keys) makes `inspect` answer it `indeterminate` instead of `in-flight` while the process lives, and makes a same-key `claim` in that process answer `indeterminate` instead of `contended`, so a resend is refused at once with the possible-effect error rather than waiting on a claim nothing will resolve; a resend already waiting in `awaitResolution` stops at the next poll and is refused the same way, because after an unresolved wait the service asks `givenUp`, which is true only for a claim this process retained (another process still meets the claim as `contended`). Any other unresolved wait, including one on a live owner's claim older than 15 minutes that `inspect` already calls `indeterminate`, is refused with the retryable `client_turn_in_flight`, because that turn may still be delivered; a read fault in `givenUp` falls through to the same retryable refusal. A fresh claim of the key clears the marker, so a key reused after `deleteThread` reads in flight again; once the owner dies the row answers `indeterminate` durably anyway.
- **Age bound and delivery lookup.** Any unresolved claim whose owner is not proven dead reads `in-flight` for at most `TURN_CLAIM_UNPROVABLE_IN_FLIGHT_MS` (15 minutes), then `indeterminate`. `inspect` backs the foreground delivery lookup (`GET /api/orchestration/conversations/:conversationId/turn-deliveries/:clientTurnId`, [session API](../reference/session-api.md)), which peeks every Session of the conversation.
- **Transition latch.** A claim latches its exact transition: after a durable write fault the same transition may retry, while a changed transition or double success is rejected.
- **Retry window and tombstones.** Each resolved key is replayable for at least seven days after resolution, measured by Station's wall clock; other threads' pressure does not evict it. The next dedup write expires older resolved rows and leaves key-only tombstones. Legacy resolved rows with no recorded resolution time begin a fresh window on first observation. A malformed resolution time is retained rather than treated as expired. Unresolved claims are never pruned. Thread tombstones last until `deleteThread`; direct `chat:` tombstones have no thread cleanup and remain indefinitely. Resolved rows within their window, unresolved rows and chat tombstones can grow without a count bound. A SQLite deletion fence blocks legacy count-based deletion of resolved rows; the current kernel issues short-lived permits in the same transaction for expiry and explicit thread deletion. This is not a general fence against arbitrary older writes, and a forward wall-clock jump can shorten the elapsed window.

**Bounded input-conflict contract (#3567).** Existing keyed orchestration sends capture a versioned SHA-256 digest after authorization, before transcript, first-turn instructions, ambient prompt composition or model-option preparation. The foreground executor captures exact submitted text and ambient context, requested model/options, target (Environment, Agent, workspace and engine preconditions), privacy and approval picks, selected Skill identity/effect inputs, and ordered authorized attachment metadata/content digests. The content digest excludes staging grants, expiry, stage IDs and base64 representation. A staged send also binds a digest of the authenticated owner and the exact ordered stage identities to the durable claim. Credentials never enter either digest. Direct dispatch captures its submitted text/model/context/attachments and thread scope before preparation; nonempty server metadata is explicitly refused as `client_turn_input_unsupported` because that bag's effects are outside this bounded contract. Keyless direct dispatch retains its prior behavior; the foreground, delegated, background and continuation routes refuse an omitted key.

Keyed owners copy submitted JSON intent before their first asynchronous resolution or session read and use those owned values for both identity and execution, including nested model options, targets and Skill inputs. Authorized attachment hydration is copied immediately on return. Cancellation signals and server-branded authority remain separate live references; the copy neither freezes caller objects nor replaces fresh authorization/binding checks.

Conversation-wide replay and live-key joins compare known original submission digests before returning a turn or reserving a successor Session. The foreground owner checks the existing authorized inbox entry before a live send: different known input conflicts, while identical input returns its existing FIFO receipt without sending. Only trusted placement context lets the inbox deliver its own entry. The durable inbox compares known proof before accepting a queued retry, carries only the server-generated digest alongside its existing payload, and checks it during placement and abandoned-start recovery. A queued start forwards that identity through trusted server context, so reconstructing its bound target cannot replace the original submitted identity. Older inbox entries without that digest retain unknown compatibility. The route's active-placement guard can first return retryable `client_turn_in_flight`; this refusal accepts and replays nothing. A matching staged retry returns the retained turn or authorized queued entry without hydrating or accepting the files again. A different stage under the same key conflicts even when its bytes match. The owner validates and binds staged bytes for a fresh provider send or first queue submission. No holder or proof is invented for a bare tombstone. The production foreground ports carry the request's read authority across the full materialized lineage, and an unavailable lookup refuses the send before any key inspection or staged callback; it never becomes an empty lookup or falls back to internal read authority. Queue admission refuses the same scoped null before submit; the inbox passes its recorded actor ID through its inspection port, and runtime binds current read authority for submit, placement and abandoned-start recovery before any retained proof comparison. Null or unavailable inspection cannot accept a queue entry or authorize replay.

Accepted handoff replay checks the retained turn row's known submitted digest read-only before returning its provider turn or evaluating the older handoff marker digest. This does not restart the terminal Session, claim a turn, resend, or stamp retry input as original proof. When the row has no original digest (or only a key tombstone remains), the older marker's prepared-effect comparison still governs replay; it binds trimmed text and does not prove original raw submission identity. No new marker version or migration is introduced by this replay check.

Canonical JSON sorts object keys, preserves array order and text exactly, and rejects unsupported values (including nested `undefined`, nonfinite numbers, accessors, sparse arrays and cycles) instead of silently omitting them. No whitespace or Unicode normalization occurs. A known digest mismatch returns `client_turn_input_conflict`, with no new adapter send or accepted result. The foreground, background, continue and explicit handoff transports return HTTP 409; SDK execution callers retain the code in `ChatHttpError`. Submission identity is distinct from the prepared model payload or durable turn intent (#3566); this digest slice adds no retrievable input body or resumable intent; the inbox retains its existing queued payload.

Legacy rows without original digest proof remain unknown, even after reclaim. SQLite mirrors the content digest in the current owner JSON and the digest column, and trusts it only when they agree. A staged retry cannot use a legacy resolved row as proof of its exact references. A matching reservation that provably never began invoking can be reclaimed, with the new witness recorded atomically for the new owner while the historical content digest stays intact. An older writer replacing the owner JSON drops that marker, so a leftover column is unknown. Mixed-version operation therefore cannot guarantee conflict enforcement; missing-digest callers and legacy rows retain legacy replay behavior. Tombstone expiry and unresolved-claim safety remain unchanged. This is only the existing-key conflict slice of #3567: mandatory/generated keys, `/chat`'s independent stream ledger, CLI coverage and retention-policy expansion remain outside it.

**Code and evidence.** `EventStore` composes Monument's turn-dedup owner and SQLite commands directly with Station-owned table bindings; orchestration callers receive the Monument Interface. The claim, begin, resolve, release, retention and tombstone rules are the turn-dedup commands of [`@kontourai/monument`](../../packages/monument/CONTEXT.md), run through its `node:sqlite` adapter on `EventStore`'s own connection and bound to the existing `orchestration_turn_dedup` and `orchestration_turn_dedup_expired` tables, which stay the source of truth. Additive migrations supply nullable `input_digest` and `resolved_at`; the owner id remains `token`. Older binaries can still read and write the tables, but cannot enforce input conflicts. Additive encoding compatibility does not qualify legacy writers for prepared intent; those need host-enforced fencing. What stays in Station is the key scheme (`turnDedupKey`, `chatTurnDedupKey`), the `chat:` rule that reads an unmarked legacy row as `untracked`, the persistent `chat:` tombstones, private prepared-claim custody, process-identity probing, and the metrics. The one-way owner handle lives in Monument. `monument-station-tables.conformance.test.ts` runs Monument's conformance suite against that binding, and `deleteThread` forgets a thread's claims and tombstones through Monument's `turnDedup.forgetPrefix` inside its own transaction, so the prefix comparison is byte-exact for any thread id. `src-server/services/orchestration/__tests__/turn-deduplicator.test.ts` uses real temporary SQLite for ownership, restart, and fault behaviour, and `turn-dedup-crash.process.test.ts` SIGKILLs a real owner process before and after its provider call.

**Direct chat claim lifecycle.** `/chat` claims are tracked like thread claims
([#3581](https://github.com/kontourai/station/issues/3581)).
The route generates a key when omitted and returns it in the exposed
`X-Station-Client-Turn-Id` header. The stream flushes headers before creating
the conversation or invoking the Agent.
[`streamPrimaryAgentChat`](../../src-server/routes/chat/chat-primary-stream.ts)
claims the key through the
[`/chat` facade](../../src-server/routes/chat/chat-turn-dedup.ts) before the
response starts. It records invocation durably immediately before
`agent.streamText`, inside the native foreground relay's final guard when
that guard applies. Admission, Agent identity and runtime configuration must
pass that guard first. Cancellation, guard refusal, a failed invocation record
or setup failure before the call releases the key: the Agent was not invoked.

After invocation, the key resolves only when Station drains the stream and
finishes its response without observing an abort, regardless of the model's
finish reason (`stop`, `length` or another value). A thrown or rejected call,
stream error, client cancellation or disconnect, runtime configuration change,
or thrown resolution write retains the unresolved key. This includes a
client disconnect after the model finishes but before Station finishes the
response. A store that silently fails to apply a resolution without throwing
is not detected. Direct `/chat` still aborts its turn when the client
disconnects; it offers no durable continuation or exactly-once model/tool
effects.

Retention uses the bounded process-local marker described under Giving a
claim up. While that marker remains, a new same-key request in the owning
process is refused before streaming with HTTP 409,
`code: foreground_message_indeterminate` and `outcome: 'indeterminate'`.
The SDK's `streamConversationTurn` surfaces this as a `ChatHttpError`. A
same-key request already waiting ends its stream with an error event on its
next poll. Another live process, or the owner after its marker is forgotten,
meets the claim as contended: it waits up to five minutes for resolution,
then ends its stream with an error event. After the owner dies, the durable
invocation record makes the unresolved claim indeterminate. An expired key
also receives the pre-stream 409 refusal. These protections depend on retained
records and compatible writers; the tombstone expiry rules above still apply.

A resolved-key replay sends `conversation-started` with the original
conversation ID and a `finish` whose `finishReason` is always `completed`.
It replays no output or original finish reason; the client reads the
conversation. An unmarked legacy `chat:` row still reads as `untracked` and
keeps the dead-owner reclaim rule; an unrecognised invocation record fails
closed. Newly keyed direct `/chat` sends bind the submitted Agent, plugin,
input, ambient context, project and request options (excluding the key) to a
canonical digest. Reuse with a different known digest returns
`client_turn_input_conflict` before streaming. Older rows without a digest
remain unknown, and this route does not separately bind an authenticated
caller to the key. Inspect the
conversation after an uncertain send; do not automatically resend under a
new key. Use a new key only for a deliberate new request. A pre-call refusal
can leave a created conversation with the user message and a failure marker;
retrying without that `conversationId` can create another conversation.
Unresolved `chat:` rows and their expired-key tombstones remain unbounded;
the resolved retry window is described above.

[`chat-primary-stream.dedup.test.ts`](../../src-server/routes/chat/__tests__/chat-primary-stream.dedup.test.ts)
drives the route over temporary SQLite, including the real native relay
companion with stub admission.
[`chat-turn-dedup-crash.process.test.ts`](../../src-server/routes/chat/__tests__/chat-turn-dedup-crash.process.test.ts)
SIGKILLs a real `/chat` owner before its call, while held in the native guard,
after the call and after a retained failure. These fixtures do not qualify
live providers or durable Station adoption. The separate `/chat` facade keeps
its own EventStore family for conversation-ID replay and direct-route
compatibility; it is not a second TurnDeduplicator caller family.
**Do not reintroduce:** a process-local map as the durable authority, raw
`(threadId, clientTurnId)` updates, elapsed-time takeover, pruning unresolved
claims, or a generic ledger wrapper around the retained chat-turn facade.


## AdoptionLedger

Adopting a discovered read-only engine session may fork a provider child before Station can save it. The [adoption ledger](../../src-server/services/orchestration/adoption-ledger.ts) retains that intermediate ownership so restart recovery can finish or compensate the exact attempt.

**Interface.** `reserve`, `reclaim`, `reservations`, and `reservesProviderCursor` own one attached-session continuation. Owner results carry immutable `OwnedAdoption` with legal methods for forking, provider cursor, Flow binding, rollback, cleanup, and atomic `commit`.

**Behavior.** Pending reservations may record legacy Flow compensation facts, then advance once to forking. New adoption does not attach a Flow run; these fields remain for reservations left by the retired path. Provider cursor is write-once except an identical retry. Commit needs forking, a provider cursor, and matching child/provider/cursor facts; it atomically persists the child and any supplied command receipt while removing the reservation. Rollback is terminal; only there may both cleanup facts be recorded before removal. Ownership loss and invalid transitions are typed outcomes. A durable Adapter failure keeps the exact capability retryable; snapshots cannot forge or alter its owner token.

**Code and evidence.** `EventStore` composes the private `src-server/services/orchestration/sqlite-adoption-persistence.ts` coordinator, injecting the child-session and command-receipt writes its atomic commit performs. `AttachedSessionFollowService` and orchestration adoption paths consume the Interface. Real SQLite contention, restart, fault, legal-transition, and atomicity proofs are in `src-server/services/orchestration/__tests__/adoption-ledger.test.ts` and attached-session/orchestration suites. **Do not reintroduce:** EventStore forwarding methods, unrestricted merge/update operations, caller-supplied ownership tokens, or split commit writes.

## RecoveryLedger and private CredentialApplicationFactory/Handle

Recovery must distinguish a requested retry, an observed provider turn, and an adopted credential profile. The [recovery ledger](../../packages/monument/src/recovery-ledger.ts) owns dispatch state; the [credential application protocol](../../src-server/services/orchestration/credential-application-ledger.ts) owns the separate profile mutation and its acknowledgement.

**Interface.** `RecoveryLedger` owns recovery arm, immutable projection, due/profile claim (plus the user's immediate claim of a waiting usage-limit stop; the user's per-stop resume choice is a separate table, [usage-limit-resume-choices.ts](../../src-server/services/orchestration/usage-limit-resume-choices.ts), which `SessionRecoveryCoordinator` reads in place of the setting when the resume is due), observed provider correlation, terminal/cancel, compensation, and startup reconciliation. A `RecoveryClaim` closes over one dispatch attempt and can replay with correlation, release only before invocation, accept provider evidence, become indeterminate, and prepare a credential application. `prepareCredential` passes the claim-local opaque application key to private `CredentialProfileRecoveryAdapter.stage`; its `ConnectionService` Implementation calls `CredentialApplicationFactory.start` and returns a state-bound `CredentialApplicationHandle` for reserve/stage/settle/ack. This is deliberate dual composition: RecoveryLedger owns dispatch truth while Factory/Handle owns exact credential evidence. The correlation key crosses only the server-owned recovery/connection composition; it is removed from snapshots, route projections, and configuration output.

**Behavior.** A prepared claim is releasable only before external invocation. After invocation, only durable provider acceptance can produce success; observed or unknown provider work is indeterminate and is never silently retried. Startup reconciliation fences abandoned prepared work and returns a typed scan: `available` with the records it observed or changed, or `unavailable` when the coordinator read failed. Only an `available` empty scan proves that storage has no remaining obligations. Boot-time interrupted-turn consumption retries a record whose banner write, publish or row close failed, up to three more times at 250, 500 and 1000 ms, then warns with the unrecovered boundary ids and retries them once a minute until they recover; a row not yet recovered stays for the next boot. Orchestration shutdown stops both the backoff (ending it early) and the once-a-minute retry, and logs a stop during the backoff distinctly (#3562). For the credential scans, rows fenced before a mid-scan failure stay durable and are read again by the next scan. The due scan returns rows successfully fenced before a later failure along with its unavailable result; `SessionRecoveryCoordinator` records those outcomes and retries the remainder every 60 seconds until the scan is readable or the coordinator stops. A write whose result is lost before it can be returned remains a separate uncertainty. Credential application is linked before profile mutation, has exact settlement and acknowledgement, and keeps unacknowledged evidence through restart. The private store retains at most 64 unacknowledged applications, while preserving terminal capacity for an already staged attempt. Claims, startup handles, immutable snapshots, and exact compare-and-set results prevent foreign settlement. Linked obligations receive scoped work; they never fall through to broad cleanup. An unlinked legacy prepared row is conservatively quarantined; it never authorizes a broad rollback. A still-waiting intent (armed, never claimed) can be retired without a dispatch as `manual` or `canceled`, with an `outcomeReason` the projection carries (#3157). Shutdown fences every pending intent except a usage-limit one that only waits for its reset or was left to the user because automatic resume was off; those hold no dispatch, and a restart rebuilds the waiting timer. The startup source-terminal repair and a per-intent `cancelIfSourceTerminated` share one rule (a shutdown cancel request, or a durable terminal event on the source turn). `SessionRecoveryCoordinator` arms timers at startup even when the bulk repair is unavailable, and only reports it; each timer applies the same rule to its own intent before it claims, cancels the intent if its source ended, and re-arms itself every 60 seconds while that check cannot be read. The recovery claim's compare-and-set carries the same rule, so a source that ends after the check is still never resumed. Only usage-limit intents are gated: when one is due, `SessionRecoveryCoordinator` reads the `usageLimitAutoResume` setting and retires the intent if a newer turn started in the conversation, a request is open, or the Session closed; a newer turn also retires one left to the user. Ordinary timed recovery is unchanged.

**Code and evidence.** `EventStore` binds Monument's recovery commands to the existing SQLite table, supplies the event-terminal predicate and composes the private CredentialApplicationFactory/Handle at runtime startup. Shared recovery conformance exercises memory, SQLite and Station's migrated table, including simulated commit and acknowledgement faults; that is not physical power-loss evidence. `SessionRecoveryCoordinator` uses ordinary recovery claims; `CredentialRecoveryModule` receives opaque startup/claim capabilities and the concrete credential Adapter. Real SQLite proof is in `recovery-ledger.test.ts`, `credential-application-ledger.test.ts`, `credential-recovery-module.test.ts`, and `session-recovery-coordinator.test.ts` under `src-server/services/orchestration/__tests__/`. **Do not reintroduce:** `RecoveryDispatchSettlement`, process-local correlation maps, raw attempt IDs, public storage reopen operations, or automatic retry of indeterminate work.

## CredentialRecoveryModule

An automatic profile change is a compensation protocol, not a switch followed by a blind retry. The [recovery module](../../src-server/services/orchestration/credential-recovery-module.ts) stages a candidate, dispatches through the existing session owner, and commits or rolls back from exact provider and registry outcomes.

**Interface.** `recover`, `complete`, `abandon`, and `reconcile` form one compensation protocol for credential-profile recovery. Each returns a total recovery or reconciliation outcome rather than making callers infer stage/commit/rollback order. A `recover` observation may carry `consentedProfileRef`, a person's "Continue on <label>" choice from a waiting usage-limit stop (`SessionRecoveryCoordinator.continueUsageLimitOnProfile`); the Adapter's `stage` then selects exactly that profile with the consent replacing only the `automatic` opt-in, and `listContinueOnProfiles` offers the candidates. The execution Adapter marks its pre-send boundary explicitly: a failure before the provider's `sendTurn` is called (the profile session cannot restart, posture or workspace checks refuse) throws `RecoveryNotSentError` and dispatches as `rejected` (with `sessionTouched` unless the restart refused before stopping anything, marked with `markSessionUntouched`), so the module rolls the profile back, restores a touched session, and ends the intent `failed`, which the coordinator records (or returns a person's Continue on to waiting, or retires it as `session-ended` when the session had to be quarantined). Any failure after `sendTurn` is called stays indeterminate.

**Behavior.** A recovery call waits for shared startup reconciliation and stages only when its result is `reconciled`. An `indeterminate` result or an unavailable durable scan blocks staging across connections, because an unreadable or unresolved obligation cannot prove that a different connection is safe. The coordinator backs off refused automatic recovery from 60 seconds to a 10-minute cap; only a `reconciled` result latches the startup pass. The module warns when readiness becomes blocked, when its blocking reason changes, and when it recovers. Refused automatic attempts emit `station.recovery.admission_refused` with a bounded reason. Session recovery projections expose a blocked admission reason and next retry time, while preserving the durable intent outcome; the existing usage-limit banner names the credential-read or unconfirmed-change reason and displays the next check time when known. An unavailable scan, like a visible linked receipt, suppresses the identity-free orphan sweep while independent scoped compensation still drains. `unavailable` stage truth alone permits ordinary recovery fallback; a staged or indeterminate attempt remains exact compensation work. Candidate session restore or quarantine happens independently of registry cleanup. Commit, rollback, inspect, and acknowledgement are exact, typed facts; cleanup failure keeps durable authority for later scoped retry. A live completion acts only through its original claim; bulk prepared reconciliation runs only in the startup pass, retried by later callers until it reconciles.

**Code and evidence.** `OrchestrationService` composes RecoveryLedger, `RecoveryDispatchAdapter`, credential profile Adapter, session restore/quarantine functions, and clock. `SessionRecoveryCoordinator` routes profile recovery to it. Real lifecycle, compensation, two-instance, and provider-truth coverage is in `src-server/services/orchestration/__tests__/credential-recovery-module.test.ts` and `session-recovery-coordinator.test.ts`. **Do not reintroduce:** credential callbacks on the coordinator, profile policy in a provider Adapter, broad rollback for linked work, or ad-hoc restart maps.

The existing connection recovery policy can optionally rank eligible accounts
with [allowance routing](../../src-server/services/connections/allowance-routing-policy.ts).
ConnectionService supplies current, authorized profile quota observations and
rechecks admission after probing. The selector adds no credential custody or
scheduler; ordinary application and provider settlement stay with the owners
above. Missing quota/lifecycle facts remain unknown.

## NativeModelStdioChannel

This [#91](https://github.com/kontourai/station/issues/91) prerequisite is not wired
into ordinary Session launch. Its required host callback owns model authority,
provider credentials, reservation, final fetch and accounting; the channel has
no fetch fallback. A request handle separates response delivery from terminal
settlement, and every actual frame write re-enters its captured delivery port.
Cancellation fences admission and signals active owners before awaiting cleanup.

[NativeModelContainer](../../src-server/services/connections/native-model-container.ts)
retains one namespace owner before startup, checks exact daemon/container/image
identity and isolates its loopback bridge from provider network access. Native
clients receive only a scoped bridge key. Unknown creation or cleanup remains
an explicit retained obligation. The
[contributor lab](../guides/native-model-channel-lab.md) owns commands, bounds,
actual kernel/native evidence and limits; its synthetic replies qualify neither
provider billing nor inherited delegation authority. The real-worker
[process suite](../../src-server/services/connections/__tests__/native-model-stdio-channel.process.test.ts)
owns byte-delivery revocation and terminal-lifetime regressions. Do not substitute
worker exit or response completion for accounting settlement.

## ConnectionInspector

### Engine setup handoff

The [ACP routes](../../src-server/routes/connections/acp.ts) expose a bounded,
owner-only setup read on personal Stations.
[engine-setup](../../src-server/services/acp/engine-setup.ts) projects existing
catalog, saved configuration and recorded probe facts into destinations for the
existing engine pane, without executable configuration or credential values.
Station Control's `list_engine_setup` and `open_engine_setup` use that read;
`station acp setup` is its CLI counterpart. Navigation preserves its refusal,
and install/sign-in remain in the person's existing authority boundary.
The [instruction composer](../../src-server/runtime/agents/station-orchestration-instructions.ts)
names these tools only when offered. Reconnect recovers a persisted-only
connection through the configuration mutation owner and the same probe/register
path as Retry check; it preserves authored Agent content.

The [person-owned actions](../../src-server/routes/connections/engine-setup-actions.ts)
choose only reviewed built-in installer recipes, preserve a saved alias during
launch repair, and update Station-tool selection under the existing Agent
persistence owner. Installer attempts use durable terminal operation ids;
Stop names its exact attempt. `TerminalSessions` and the supervisor's workload
host own lifetime and cleanup, including a core restart. Protocol 1.4 requires
a deadline capability observation before an installer can start.

[Route/process tests](../../src-server/routes/connections/__tests__/engine-setup-actions.routes.test.ts),
[MCP caller tests](../../src-server/tools/__tests__/station-control-platform-tools.test.ts),
[mounted action tests](../../src-ui/src/__tests__/EngineSetupActions.test.tsx), and
[fixture-backed browser journeys](../../tests/guided-engine-setup.spec.ts) exercise
these seams. They do not establish real provider login or native-device
qualification. See the
[setup journey](../guides/acp.md#set-up-an-engine-from-chat).

[ConnectionInspector](../../src-server/services/connections/connection-inspector.ts)
turns adapter observations into an inventory with explicit freshness and gaps.
[ConnectionService](../../src-server/services/connections/connection-service.ts) owns
when that observation may be published.

**Intent and Interface.** `inspect(request)` returns a total inventory: `inspected` with
freshness/provenance/partial facts, or `timed-out`, `aborted`, or `unavailable` with an
honest empty partial inventory.

**Contract.** Each call performs a fresh Adapter observation with bounded concurrency
and result projection. Cancellation and a deadline come from the optional caller signal;
the inspector does not start its own timeout. It distinguishes a `TimeoutError` abort
from other aborts. Built-in adapters declaring awaited abort settlement get a separate
bounded cleanup wait; arbitrary asynchronous work is not forcibly stopped. The
ordinary engine inventory routes supply a five-second deadline and propagate client
cancellation through the model and engine reads. A deadline refuses the incomplete
inventory without publishing fresh rows. An abandoned adapter operation remains owned
until actual settlement. Later reads report that operation as unavailable. Healthy
overlapping reads retain separate results. A sibling that fails within budget keeps its own unavailable catalog
and does not overwrite live observations from other engines.
ACP rows carry the last measured handshake time and the current probe state. Command,
model-catalog and prerequisite inclusion and discovery policy are
explicit inputs. The boot-time built-in agent binding excludes model discovery and
commands, because either can start an engine's program and readiness comes from
prerequisites alone.
Inspection detects an engine without starting it unless the engine is added and
turned on. For any other engine (turned off, or in the engine catalogue without
a registry entry), `ConnectionService` passes `engineAdded` and the inspector asks
the Adapter for `getPrerequisites({ detectOnly: true })`: the program is found on
the path and the sign-in is read from files, and no `--version`, sign-in status
command, SDK query or model-catalogue read runs. The catalogue then says its
models were not listed, instead of claiming none exist. The system status route
applies the same rule to the engine readiness and prerequisite reads, passing
each saved command engine's registration and effective switch
(`mayStartConnection`) so one saved after a failed first add is not run. The
inspector checks registry identity before it asks a Station-signed-in command
engine for its sign-in rows. The account, sign-in-profile, saved-profile and ACP
sign-in-panel reads and the quota read refuse to start a turned-off or
unregistered engine and answer from its credential files, the Station vault or
what was last recorded (a turned-off Codex reads `auth.json`). The connection
save path reads the connection without inspection, so turning one off starts
nothing before or after the save. It reads the registry binding and every other
refusal before it writes anything, asks the registry whether the identity can
ever be registered (a retired id, an Agent that owns it) before saving the
settings, and puts the settings back if a native engine's registration still
refuses at write time, so the two stores move together. The settings are written
first on purpose: an engine the person turned off is never registered on its
default (on) settings, so a settings write that fails registers nothing. It
never registers an already-registered identity again. A command-backed connection the person added
is not saved by this path at all: the save refuses it before reading anything for
writing (`EngineRouteRequiredError`, 400 `use_engine_route`), because its name,
switch and default model are the ACP route's (`PUT /acp/connections/:id`), which
also owns its process and registration. That route merges only the connection's
own `config` keys into the stored settings under the settings file's mutation
authority, registers nothing when only settings change, and keeps them under
`acpConnectionSettingsId` (the connection's id, or `acp-connection:acp` for a
connection called `acp`) so they never land in the global ACP adapter's entry.
The settings are written before the connection's record; if the record write
fails, the route takes its own settings keys back, so a failed save leaves no
model committed. A model-only save never touches `acp.json`, and a record save
normalizes only the fields it sent. A model an earlier version saved for a
connection called `acp` under the global entry is read as that connection's
model until it has its own key, and moves to it on the first save that changes
anything (a rename included): that locked write also removes it from the global
entry, which keeps its switch and other fields, and leaves no empty placeholder
key, so nothing can bring a cleared model back. Every later changing save removes
a model left on the global entry the same way and keeps the own value. A failed record write restores
both model fields and keeps a peer's commit to other keys.
The inspector projects the default model back on the connection. Boot warms Claude Code's probe only when it
is added and turned on. Background ACP probing (boot, a registry
reload, the periodic sweep) admits only a registered connection that is turned
on under a turned-on ACP switch, and `ACPManager.addConnection` retires the
probe of one that is turned off; the running periodic sweep reads the live ACP switch from the saved
settings before every round and starts nothing while it is off (`setSwitchReader`); an explicit Add or Retry still runs. The engine
page's sign-in panel does not check on open for an engine that is turned off
(`autoCheck`), only its own "Check again" does.
Adapters with no program to start (Station's own engine, Ollama, Bedrock) ignore
`detectOnly`.
Public connection identity is mapped at the composition Seam from the Adapter's
canonical EngineId. Partial results state whether facts came from live observation,
built-in fallback, or neither. Adapter failure cannot throw through the total Interface
or make diagnostics break inspection.

**Seam, Implementation, callers, and tests.** `ConnectionService` composes provider
Adapters, app/ACP configuration readers, public identity mapping, and clock, then keeps
`ConnectionInspector` private to its inventory publication path. A non-`inspected`
outcome rejects publication with an explicit retry-before-publish error; routes receive
the resulting projection rather than classify inspection facts themselves.
Engine attribution does not depend on that publication: the inspection is total, so one
failing Adapter or a timed-out read would erase every connection's engine.
`listEngineConnectionIdentities` derives each registered connection's `engineId` from the
Adapter (`engineIdForAdapter`; for an ACP connection, `'acp'`, or the engine of an
ACP-backed Adapter that claims it now) through the same public-identity
resolver, per Adapter, with no probe; the Agent catalog and `/:slug/binding` read it, while
readiness keeps the live read (#3355). An Adapter whose `metadata.connectionBacking` is
`acp-registry` (`OpenCodeAdapter`) has no connection of its own: it is not inspected,
listed or readiness-checked as one, and reserves no connection id. Its
`claimsAcpConnection(config)`, asked at each projection
(`acpConnectionRuntimeAdapter`, `adapter-identity.ts`), decides whether a saved ACP
connection projects its `engineId` and `provider`, and so which provider a new chat on
that connection starts with; the execution-target resolver reads that `provider`, and
`keepConversationProvider` keeps an existing conversation on the provider it started with.
See [the OpenCode native transport decision](../decisions/opencode-native-transport.md).
The projected `AgentConnectionView` carries the Adapter's declared `modelLaunch`
(#2266), so a consumer reads model selection from the declaration rather than
from whether the catalog listed anything.
`src-server/services/connections/__tests__/connection-inspector.test.ts` covers timeout,
abort, provenance, partiality, identity isolation, and bounded concurrency. **Do not
reintroduce:** route-local Adapter loops, runtime-id-as-public-id, a cache that claims
freshness it did not observe, or route-level mapping of inspection failure.

## MuseCodeAdapter

**Interface.** [`MuseAdapter`](../../src-server/providers/adapters/muse-adapter.ts)
is the provider Adapter for Muse Code. The Station runtime builds it with
`serve` (and the schema export runner), the shared credential-profile resolver
(#1942) and the engine MCP reader, so each Session runs one `muse serve` host
([session](../../src-server/providers/adapters/muse-serve-session.ts),
[RPC](../../src-server/providers/adapters/muse-serve-rpc.ts),
[child work](../../src-server/providers/adapters/muse-serve-child-work.ts)) and
falls back to a `muse exec` process per turn when that host cannot be used.

**Supporting modules.**
[`muse-serve-discovery.ts`](../../src-server/providers/adapters/muse-serve-discovery.ts)
runs a session-less query on a short-lived host (`model/list`, `usage/read`)
and terminates it before the read settles.
[`muse-serve-schema.ts`](../../src-server/providers/adapters/muse-serve-schema.ts)
decides which hosts are used: a verified schema fingerprint, or an unknown one
whose own `muse schema` export still declares the required surface Station
uses.
[`engine-command-dispatch.ts`](../../src-server/providers/adapters/engine-command-dispatch.ts)
is the engine-neutral slash-command half shared with the ACP and OpenCode
Adapters: parsing the invocation, finding an `adapter-action` route in the
Adapter's own listing, and the outcome line; how a route reaches the engine
stays with each Adapter. Its `dispatchEngineCommand` decides what each route
kind does for an Adapter that hands it a port (ACP, OpenCode).
[`muse-mcp-status.ts`](../../src-server/providers/adapters/muse-mcp-status.ts)
reads `muse mcp list --json` once per Session into `engine-mcp.status`.
[`muse-auth.ts`](../../src-server/providers/auth/muse-auth.ts) owns Muse's XDG
config root, credential presence (never opening the file), the unattended
launcher environment for probes, and keeping an ambient `META_API_KEY` out of
credential-profile runs.

**Behavior and limits.** The [contracts reference](../reference/contracts.md#muse-code-on-muse-serve)
lists what a serve Session supports and what is deliberately left out.
**Evidence.** [`muse-serve-adapter.test.ts`](../../src-server/providers/__tests__/muse-serve-adapter.test.ts)
replays scrubbed live Muse Code 1.4.18 and 1.4.20 captures and schema-built
frames, and drives the schema check with a stand-in export runner;
[`muse-adapter.test.ts`](../../src-server/providers/__tests__/muse-adapter.test.ts)
covers exec, and [`app-home-muse.routes.test.ts`](../../src-server/routes/connections/__tests__/app-home-muse.routes.test.ts)
the profile routes. They do not qualify an installed release or a completed
live sign-in.

## SecretBindingAdministration and IntegrationSecretResolver

[Secret binding
administration](../../src-server/services/secrets/secret-binding-administration.ts)
stores references and grants. The [MCP establishment
adapter](../../src-server/services/secrets/mcp-secret-child-env.ts) materializes
selected secrets only for a new child connection; metadata reads do not fetch secret
bytes.

**Intent and Interface.** `SecretBindingAdministration` owns metadata-only create,
replace, grant, ungrant, revoke, list, and get operations.
`IntegrationSecretResolver.resolveForIntegration` is a separate, narrower capability
that resolves only the exact bindings selected for one MCP child establishment.

**Contract.** The private file Adapter accepts only a bounded v1 document at
`<STATION_HOME>/security/secret-bindings.json`, with a private real directory/file,
strict ids/grants/timestamps, and Datum-parsed `AuthRef` values. Binding ids are never
reused; revoke is terminal. Replacement, grant changes and revocation compare the
expected revision under the file mutation lock and increment that binding revision;
creation allocates a new identity. List/get derive non-secret backend availability with
Datum only; they never materialize. Resolution requires one current, non-revoked exact
integration/env grant, materializes each distinct binding at most once per call, returns
no cache, and maps Datum failures to Station-safe reason codes.

`TelemetrySecretResolver.resolveForTelemetry` is a separate narrow capability
for an instance binding with an exact `instance-telemetry-destination` grant.
The transport (`product` or `otel`) and normalized complete destination must
both match. MCP/ACP grants confer no telemetry authority, and person-owned
bindings cannot supply a shared emitter. Materialization rechecks revision,
revocation and the exact grant before returning; the result carries an
`assertCurrent` check for dispatch and response settlement. The product sender
consumes that check and refuses stale authority without environment fallback.

Environment material resolves through Datum without a process. Keychain and
1Password materialization runs in a fixed private child with a three-second
deadline, bounded response and process-tree cleanup; the child carries only
platform/secret-backend environment, no Station bootstrap credentials. Backend
output and errors are not logged. Its entry is built beside the server bundle.
The owning process controls are
`src-server/services/secrets/__tests__/telemetry-credential-materialization.process.test.ts`;
their source does not certify packaged or native execution. Saved OTLP
bootstrap observes only the existing bounded app document before synchronous
provider registration, then dynamically loads the resolver on the first
export. Metrics imports therefore remain after provider registration. An
export's async-local authority supplies its headers and validates callback
settlement; a revoked grant cannot report an accepted export. Saved collector
changes require restart and fence the old owner immediately. Standard
environment-header inheritance is refused for saved destinations/references.

The mounted config writer applies the validated persisted telemetry settings
before unrelated Agent activation. External/default-Agent reconciliation also
applies them after its validated read, without publishing an Agent generation
early. Since HTTP starts before the product service is constructed, late
construction captures a current ConfigLoader snapshot, checks its revision and
assigns the service before awaiting disclosure restoration. Three superseded
captures reject before sender construction. These source boundaries need
executed interleaving controls; they do not establish generic embedded-runtime
service cleanup after a late startup failure.

`IntegrationSecretResolver.resolveOAuthClientSecret` materializes one remote
integration's OAuth client secret for its token requests. It requires an exact
`mcp-integration-oauth-client` grant for that integration on a non-revoked
instance binding; environment grants confer none. The integration records only
the binding id at `oauthClient.clientSecretRef`, written by
`SecretBindingIntegrationService.bindOAuthClientSecret` (grant first) and
removed by `unbindOAuthClientSecret` (reference first). Binding requires the integration's declared
`oauthClient.issuer`; the provider never presents the secret to another issuer. The grant
records the `issuer`, the resource identity and the integration's instance id
(`.station-instance`, created by `writeIntegrationConfigLocked` on first write
and removed with the integration directory) at binding.
`resolveOAuthClientSecret` reads the current instance id itself and releases
the secret only for that triple. The provider resolves it at every token
request and never caches it in a consent flow. A definition rewritten by any
path cannot redirect the secret, and an integration deleted and recreated
under the same tuple cannot reuse its grant, so grants are not tied to the
delete paths. A leftover grant stays visible as binding metadata until
unbound. Without a declared issuer, `claimIntegrationOAuthIssuerPin` records
the authorization server of the first completed consent for the resource
(`.station-oauth-issuer`, under the integration lock); the provider then
refuses any other issuer before registration or redirect. Unbind
removes every client-secret grant the binding holds for the integration. The
issuer/endpoint pin and the no-foreign-reference rule
(`assertToolOAuthClientWritable` in [the tool contract](../../packages/contracts/src/tool.ts))
run in `writeIntegrationConfigLocked`, the writer behind
`ConfigLoader.saveIntegration`/`updateIntegration` and `saveIntegrationConfig`.
`assertPluginIntegrationsWritable` runs before `copyPluginIntegrations`, which
copies bundles without that writer. The CLI portability import also calls the
check. Plugin backup restores put back bytes that were already on disk. The secret is never
cached or written to the credential store; see
[Use your own OAuth client](../guides/connections.md#use-your-own-oauth-client).

The v1 document retains legacy records unchanged and adds optional
`telemetryDestinationGrants` only when a telemetry grant is written, and
`oauthClientGrants` only when an OAuth client-secret grant is written. Older
strict readers reject that new property; an upgrade/rollback must preserve and
restore a compatible binding document, never delete grants to bypass admission.

**Ownership (#3279).** A binding has an owner: `instance` (absent on records written
before #3279, which keep their behavior), `principal`, or `principal-project`. The
owner id is an existing human `PrincipalRef.id` from request resolution; a paired
device without a person, a non-human principal, or a hosted request owns none
([connected-account owner](../../src-server/services/identity/connected-account-owner.ts)).
`create` currently refuses any owner but `instance` (`owner: "self"` on
`POST /api/secret-bindings` returns a typed 400, "Person-owned secret bindings are not
available yet."), because no consumer can use one; the rules below govern person-owned
records that already exist and the future single-principal consumer. List, get, replace, revoke, and integration bind/unbind (including the grant and
ungrant inside them) take the request principal as viewer. One typed not-found refusal
covers a missing binding and another person's, and `/api/secret-bindings` returns it as
the same 404 body on get, replace, revoke, bind, and unbind; request validation that
runs before the lookup still returns 400 for both. An instance-owned `create` with
an id already in use is refused, so it reveals that the id exists, including one held
by an existing person-owned record; that follows from the single global id namespace
and is accepted for now. A person-owned `create` is refused before the id check, so it
reveals nothing. A caller without a viewer, including
stored-env migration, sees and grants only instance bindings. Resolution refuses a
person-owned binding with `owner_mismatch` unless the invocation names that principal
(and Project). Stdio MCP children and ACP providers are shared and name none, so
`grant` refuses a person-owned binding for either consumer (a typed 400, checked after
the not-found lookup) until a child can serve a single principal; integration bind
always goes through `grant` for such a binding, even when a grant is already on
record. New integration env
references therefore name only instance bindings, and the integration binding
projection lists every reference, unfiltered, for every caller.

**Seam, Implementation, callers, and tests.** Runtime bootstrap constructs
`FileSecretBindingAdministration`, retains administration for `/api/secret-bindings`,
and injects the narrow resolver into MCP establishment. `establishMcpSecretChild()`
resolves fresh child-only environment values and records success only after
connection/handshake succeeds; unsupported transports and the built-in station-control
child refuse authored injection. Attaching a binding to a command-launching
server (bind, migrate-stored-env, or replacing a binding already bound to one) takes
the operator or a device holding `coding:exec` at the route (`routes/secret-bindings.ts`),
because the value becomes that command's environment. Changing grants does not erase values already delivered
to a running child. The same store separately implements `resolveForAcpProvider()` for
exact connection/provider/header grants, consumed by the ACP provider-configuration
route; that is not generic MCP header injection. The Datum adapter is the contracts
subpath `datum-secret-reference`, keeping Datum's public reference grammar and runner
private from the contracts root and browser consumers. Focused storage/resolution proofs
are `src-server/services/secrets/__tests__/secret-binding-administration.test.ts`. **Do
not reintroduce:** inline secret bytes in the binding store, local AuthRef parsing or
backend switches, a resolver list/get capability, materialization during inspection,
unscoped grants, process-wide secret caches, delete/reactivate, or raw Datum error
messages beyond this module.

### Engine identity boundaries

`EngineId` is the single canonical engine-implementation identity used by Adapters,
connection types, and capability-matrix keys. `EngineConnectionId` remains a separate
branded identity for a configured, navigable connection instance, and `AgentId` remains
a distinct branded Agent namespace. `adapter-identity.ts` derives an Adapter's canonical
EngineId and optional public connection identity without a private runtime selector.
`ConnectionService.listEngineConnectionStates()` publishes canonical `engineId`,
navigable `engineConnectionId`, and enabled state directly. The enriched-Agent API, SDK
query, and UI share `EnrichedAgentProjection`, which likewise carries capability
`engineId` separately from `execution.agentConnectionId`. Built-in Adapters use the
contract factories, while the plugin loader validates untyped metadata at admission and
ACP connection identities are validated before persistence and again on load.
Two engines run saved ACP connection records, `acp` and `opencode`
(`isAcpFamilyEngine`, `@kontourai/station-contracts/provider`); shared code asks it
where a behaviour belongs to the ACP connection a session runs on (its folder, its
Agent scoping, its usage family), never to tell the engines apart. The Adapter shape's
optional members `claimsAcpConnection` and `listedInProviderInventory` (an Adapter behind
an off Feature Preview leaves the provider inventory) are documented on
[`ProviderAdapterShape`](../../src-server/providers/adapter-shape.ts). `OpenCodeAdapter`
answers the generic session actions (`rewindSession`, `sessionContinuity`,
`reconnectMcpServer`) natively on OpenCode's own server and through its inner ACP
adapter otherwise.
**Do not reintroduce:** a generated runtime suffix, a second Adapter engine selector,
provider-name reconciliation, or read-time identity aliases.

### Finish-reason clear authority

`providers/finish-reason-authority.ts` owns `PROVIDER_PROVEN_FINISH_REASONS`: the
allowlist of `turn.completed` finish reasons that positively prove a provider ran a
whole turn — the single decision point for every "does this completion clear a recorded
failure" question. Runtime auth-health clearing (`runtime-auth-health-monitor.ts`),
session-scoped supersession in the event store, and same-turn failure
supersession in the session and run projections all use it. The bounded
projection retains displaced decisive facts for a turn when a late cancellation
occupies its latest-terminal slot. The full event log retains every observation.
A different turn determines its own outcome. Membership is typed against the
contracts `finishReason` union, and each consumer pins its own stake with tests, so
widening the set is a decision made once, visibly, for all of them. **Do not
reintroduce:** a per-consumer copy of the set, an exclusion-list ("everything except
`cancelled`/`other`") formulation (fail-open — station#3509), or clear authority granted
to `'other'`/absent reasons without a decision recorded here.

## ExtensionNotificationBindings

**Purpose.** Vendor extension notifications remain opaque until Station has an
exact handling rule for their `(namespace, type)` tuple. The immutable
[shared table](../../src-shared/extension-notification-bindings.ts) records that
rule, the adapter or protocol variant and an observation, pinned SDK contract or
published vendor contract tag.
`extensionNotificationBinding()` returns an exact match or absence. A matching
namespace prefix, version string or stored capability flag is not a match.

**Current callers.** The [ACP mapper](../../src-server/providers/adapters/acp-adapter-events.ts)
updates retained commands for `acp.commands.available` and retains bounded
same-turn error context for `acp.turn-error-cause`, and folds Cursor's todo
list into `plan.updated` for `acp.cursor.todos`. It still publishes the
opaque event. The [UI handler](../../src-ui/src/hooks/orchestration/extensionHandlers.ts)
handles Kiro authentication/compaction, Claude activity and retained task
history, and engine MCP progress. `acp.host-chrome` entries are intentional
transcript no-ops, not visible UI implementations. `transcript.marker` entries
are derived from the [marker table](../../packages/shared/src/extension-transcript-markers.ts)
that the [transcript projection](../../packages/shared/src/runtime-event-projection.ts)
reads: an attached-session source's context compaction or rewind, or a Kiro
compaction the ACP mapper saw complete (`kiro-acp/context-compacted`), becomes a
system row with a fixed label, drawn as a quiet line, and the UI handler
leaves it to the projection. The ACP mapper drops an engine notification in a
marker namespace, so only Station mints one. A marker never splits a turn: one that arrives
during a turn is held until the turn closes and follows its single answer row,
so the turn keeps its canonical id and answer eligibility. One table entry binds and renders a tuple; the
label never comes from the engine payload. Claude task registry/settled
bindings remain for older replay; current child work uses its canonical event.
Unknown tuples have no application semantics, though bounded diagnostics and
the [replay observer](../../src-ui/src/hooks/orchestration/replay/observe.ts)
can report their absence.

The `_kiro` v3 spelling never inherits `_kiro.dev` behavior. Its tuples, and
every other engine-to-client Kiro extension (requests and
`session_info_update._meta.kiro` kinds included), are rows of the exported
`ENGINE_EXTENSION_BINDINGS`: each names its exact wire shape, its basis
(`declared`, `client-announced` or `undeclared-engine`), what it was observed
against (the scrubbed kiro-cli 2.35.0 capture in
`src-server/services/acp/__tests__/fixtures/`, a kirodotdev/kirocrew
fixture path, or, for another engine's row, the vendor's own source at a
named commit) and its consumer. Qwen Code's subagent marker is such a row:
a `tool-call-meta-field` wire (top-level `_meta.provenance: 'subagent'`). A row's notification tuple binds only once
`ENGINE_EXTENSION_CONSUMERS` marks its consumer implemented, and never over a
tuple the table above already binds. Today eleven bind: Kiro v2's
`mcp/server_initialized` and `mcp/server_init_failure` (`engine-mcp.status`)
and `metadata` (`usage.context-percent`), v3's `_kiro/mcp/status`
(`engine-mcp.status`), and seven v3 notifications bound as `acp.host-chrome`. The notification table carries no promotion
metadata: a tuple's binding says nothing about which canonical event, if any,
should replace it. The `child-work` consumer is implemented in
[`acp-child-work.ts`](../../src-server/providers/adapters/acp-child-work.ts):
kiro-cli's `subagent/list_update` keeps its host-chrome notification row while
its engine row reads the roster into `child-work.updated`, and a `tool_call`
whose `_meta.kiro.kind` is `agent-subtask` is read the same way. Qwen Code's
nested subagent tool calls list the subagent under the Agent tool call that
runs it, until that call ends. An ACP engine whose handshake names no reporter
publishes `not-reported` at session start. History replay (`child-work-history.ts`) restores the
statement of a session that never exited (an unclean shutdown), so it does
not read "nothing running"; a later `session.started` on the thread clears it,
live or replayed, because the new start states its reporting afresh. The matrix cell's `perConnection` reason is what
`child-work-projection.ts` and the Agents pane fall back to for an ACP
session with no report seen in this process.

The transcript projection also draws an in-place engine rewind (a
`runtime.warning` with `ACP_SESSION_REWOUND_CODE`) as a marker row and marks
the turns it hid `rewound`, and a rewind the engine applied late
(`ACP_SESSION_REWOUND_LATE_CODE`) as a marker row that marks no turn; the UI
handler neither toasts them nor adds a notice. [`SessionRewind`](../../src-ui/src/components/chat/SessionRewind.tsx)
offers "Rewind conversation to here" on a user turn of the live session only
while `GET /api/orchestration/sessions/:threadId/continuity` says its engine
rewinds in place.

Engines Station installs and signs in itself have two owners.
[`services/engines/managed-install.ts`](../../src-server/services/engines/managed-install.ts)
installs a reviewed pin with consent (the manifest digest first, then each
artifact, entry names and the unpacked tree) under
`<STATION_HOME>/engines/<installId>/<version>/`, and `ACPProcess` resolves a
`station-managed:<installId>` command to it at launch (the ACP adapter's
readiness reads the same install, and the connection inspector takes an
engine Station signs in as ready only when that readiness has no required
row missing).
[`services/engine-host-auth/`](../../src-server/services/engine-host-auth/service.ts)
holds the vault (`security/engine-host-auth.json`), the issuer, the
`_kiro/secret/*` store and the Kiro sign-ins (the device-code flow, and the
Google/GitHub portal flow with its loopback callback in
[`kiro-oidc/social.ts`](../../src-server/services/engine-host-auth/kiro-oidc/social.ts)), and
`installEngineHostAuthResponders` registers the reviewed responders on a
session or probe registry. Its import graph never reaches Station's own
principals; launch facts are injected at bootstrap.

Remote task engines ([the decision](../decisions/remote-task-engines.md)) send
work to cloud coding agents.
[`services/remote-task-engines/service.ts`](../../src-server/services/remote-task-engines/service.ts)
owns connections, the vendor-naming acknowledgement, the gate (Feature Preview,
`limits.engines.remoteTasks`, acknowledgement, credential, capability) and every
vendor call. The credential sits in the engine host-auth vault, one bucket per
`remote-task-` connection
([`credentials.ts`](../../src-server/services/remote-task-engines/credentials.ts)).
Each vendor is a binding in
[`bindings/`](../../src-server/services/remote-task-engines/bindings/index.ts).
[`tracker.ts`](../../src-server/services/remote-task-engines/tracker.ts)
polls an active task only while a client has read it lately, storing a
bounded window of its messages under `<home>/remote-task-engines/tasks/`, and
[`remote-task-engine-routes.ts`](../../src-server/routes/remote-task-engines/remote-task-engine-routes.ts)
serves them under `/remote-task-engines`.
[`remote-task-adapter.ts`](../../src-server/providers/adapters/remote-task-adapter.ts)
is the same work as a chat: the `remote-task` engine, whose model picker lists
the ready connections, polling only inside an open turn.

[Exact-set tests](../../src-shared/__tests__/extension-notification-bindings.test.ts),
ACP mapper tests and UI handler tests check lookup and current handling.
Observation and pinned SDK contract tags are evidence pointers, not a fresh provider run.
Add or remove a tuple together with its actual handler and evidence; do not
replace exact matching with wildcard vendor routing.


## JsonFileMutationAuthority

**Purpose.** [json-file-storage](../../packages/shared/src/json-file-storage.ts)
provides whole-document publication and serialized read/modify/write.
`writeJsonFile()` writes the supplied value, optionally checking an expected
fingerprint. `mutateJsonFile()` reads under the path lock and passes the current
value to a synchronous updater. The guarded-read variant lets an owning service
supply its descriptor-based read inside that same lock.

**Commit and bounds.** Ordinary writes/mutations acquire the asynchronous
`${path}.mutation` lock and await publication before releasing it. A plain
whole-value write does not reread the target unless a fingerprint check asks
for that read. Publication serializes JSON, creates a same-directory exclusive
mode-0600 temporary file, writes and syncs it, then renames it over the target.
The rename commits the visible value. Directory sync is attempted afterward;
its failure does not turn already published bytes into a retryable failed write,
and the directory-sync helper is a no-op on Windows. This is not a tested
power-loss guarantee for every filesystem.

The `${path}.mutation` lock is published by hard-linking a
`${path}.mutation.<uuid>.tmp` owner record onto it
([lock protocol](../../packages/shared/src/lifecycle-events.ts)). Every exit of
an acquisition, including a thrown error, removes that temporary. A process
that dies mid-acquisition can still leave one, so server startup runs
`sweepOrphanedFileMutationLockTemporaries` over the Station home
([startup](../../src-server/runtime/bootstrap/runtime-startup.ts)). It walks
three levels and at most 20,000 entries, and removes only exactly-named
temporaries at least 24 hours old that are not hard-linked as a lock and name
no live owner. Results are counted as `station.file_mutation_lock.orphan_temporaries`
and logged once when anything is found.

A caller-supplied `maxBytes` limits the serialized document; there is no default
byte cap. Serialization happens before that size check. Schema validation,
path/root authority and appropriate input limits remain with the owning service.
Updaters are typed synchronous and must not be asynchronous callbacks.
`mutateJsonFile` publishes the returned value even when it equals the fallback;
a no-op that must not create a file needs a conditional transaction instead.

**Composed callers.** `publishJsonFileWithOwnedLock()` deliberately acquires no
lock and does not verify that the caller owns one. Project, integration,
review-receipt, summary and operation stores compose their own broader
capability around it. Summary regenerate/dismiss/show use the same path lock,
including the read for conditional mutations; deletion must share the publisher's
lock. Integration configuration takes integration then credential ownership,
publishes secrets before references and retires old secrets after configuration
publication. CLI portability import awaits those same owners.

Two important exceptions explain why the function name is not enforcement:
[memory-adapter conversations](../../src-server/adapters/file/memory-adapter-conversations.ts)
use their own per-conversation in-process queue, not this cross-process lock;
the [telemetry disclosure receipt](../../src-server/services/usage-telemetry-service.ts)
is a complete value with no read-derived update, so concurrent publication is
last-rename-wins. Its acknowledgement must name the displayed current inventory
revision; that consent check remains in the route/service, outside the publisher.
Atomic publication prevents torn values; it does not by itself
prevent a read/modify/write race or coordinate other processes' queues.

[FileStorageAdapter](../../src-server/domain/file-storage-adapter.ts) and
[integration storage](../../src-server/domain/config-loader-storage.ts) are
concrete callers. [Contention tests](../../src-server/services/__tests__/store-async-lock-cutover.test.ts)
and [cross-process configuration tests](../../src-server/domain/__tests__/config-loader-storage.process.test.ts)
exercise their ownership and failure paths. The source ratchet rejects direct
synchronous file-lock acquisition in production server code; it is not proof
that every transitive startup operation is asynchronous. Keep the owning
transaction and await its result instead of adding a second mutation protocol.


## LocalSkillMutationAuthority and SetupImportEffectJournal

[Local Skill mutation](../../src-server/services/agents/skill-local-mutation.ts)
serializes writers to the same discovered directory. [Setup
import](../../src-server/services/setup/existing-agent-setup-import.ts) records each
intended effect and its recovery outcome instead of treating a whole import as an
all-or-nothing success.

**Intent and Interface.** `SkillService` owns one cross-process capability for every
local Skill create, update, rename, remove, revision read, create-if-absent, and
compare-delete. `ExistingAgentSetupImportModule` persists one bounded effect record for
every reviewed import item before it may publish a Skill, then exposes that journal as
the sole itemized receipt projection: relative source ID, reviewed target,
state/outcome, stable reason/repair codes, known canonical target revision, and
retryable rollback state—never source bytes or filesystem identities.
Its source check applies the preview's own location checks, so a symlinked
Codex home or prompts folder is reported unavailable rather than offered. A
prompts folder past the 128-entry enumeration limit is refused as
`TOO_MANY_FILES`, and a file name holding a control or direction-changing
character is excluded as `unsafe-name`. A target that names an existing Skill in
any letter case or Unicode composition is refused on every host, since a Mac's
file system treats it as the same folder.

**Contract.** Capabilities are keyed by the discovered local Skill directory and
acquired in deterministic order for a rename, so ordinary, conditional, and registry
callers cannot bypass each other or deadlock. Registry providers write only to an
exclusive sibling stage; its bounded safe tree is validated and conditionally published
without replacing a target that another capability holder created. Create-if-absent and
compare-delete read their condition under that same capability. The canonical revision
is versioned and domain-separated, framing each sorted entry's type, UTF-8 relative
path, and content lengths/bytes; directory entries commit tree shape, and unsafe,
linked, oversized, or overly deep trees refuse revision. A two-file local publication
either completes or compensates its just-created package; a compensation failure is
indeterminate, never a false success. `expectedLocalSkillRevision()` is the pure
companion for recovery only when it has the exact canonical publication entries,
including directories; ordinary recovery reads the owned filesystem revision. A
target-review Interface issues an expiring witness for the exhaustive final target set
(including renames), binding each target's exact absence or revision before Apply;
changing choices resets it. Each reviewed item records source digest, adapter version,
intended target, and `pending` before moving through `applying`, `applied`, `skipped`,
`failed`, `compensating`, `compensated`, or `indeterminate`; pending recovery is failed
with `re-preview`, and applying is attributed only when the precomputed exact canonical
revision matches. Receipt reads and apply restart reconciliation inspect the canonical
Skill revision: incomplete publication is failed, a created package becomes applied with
its exact revision, and incomplete compensation is retained as an explicit indeterminate
item. Bounded receipt retention remains 64 entries/30 days. Workspace Skill lock paths
now follow the discovered Project directory; mixed old/new processes using the earlier
machine-root lock name do not share exclusion for those packages. This is a
same-protocol coordination guarantee, not an upgrade-wide filesystem lock.

**Seam, Implementation, callers, and tests.** `skill-local-mutation.ts` is the one local
writer/revision capability; `SkillService`, registry installation, and the setup-import
module compose it with their owned helpers and the guarded receipt-store Adapter.
Routes, React-free SDK transport, React query Adapter, CLI JSON, and the Skills page's
Codex import dialog pass that canonical receipt through without client reconstruction. Focused evidence is
`src-server/services/agents/__tests__/skill-revision.test.ts`,
`src-server/services/agents/__tests__/skill-service-install.test.ts`,
`src-server/services/agents/__tests__/skill-service.test.ts`,
`src-server/services/setup/__tests__/existing-agent-setup-import.test.ts`,
`src-server/routes/__tests__/setup-imports.routes.test.ts`, and
`src-ui/src/components/setup/__tests__/CodexPromptImportDialog.test.tsx`. **Do not
reintroduce:** a setup-only lock, a conditional check outside the local capability,
direct import target writes, pre-effect consumption without a durable item record, a
terminal aggregate that hides an unresolved item, browser-invented receipt rows, or a
retry that assumes an `applying` effect did not publish.

## StationHomeArchive

**Purpose.** [StationHomeArchive](../../packages/shared/src/station-home-archive.ts)
backs `station home backup|restore`. Backup returns a schema-bound manifest
and a published directory. Restore validates that archive, replaces the selected
home under maintenance ownership and returns the retained previous-home path
when one existed. It copies the selected home, not external Git workspaces,
the entire Station root or an OS keychain. A separate update-backup schema
serves a launcher-run service's supervised update (#2675 D): it omits the
store registry's external paths, records symbolic links as links instead of
refusing them, and has larger default caps. Neither restore accepts the
other's backup; the traversal and caps below describe `home backup`. Update
snapshots preserve real acquisition checkout directories as external working
copies, using the service's bounded UUID/attempt layout independently of receipt
metadata. Adjacent acquisition receipts, import originals, setup outcomes and
creation requests remain state; Room databases join the SQLite checkpoint list.
Rollback does not undo later external effects or grant execution authority, and
cross-home copies can retain machine-local paths. Full home backup still includes
in-home checkout bytes; update snapshots omit them. Both backup kinds exclude
re-acquirable `media-tools/` downloads. Update rollback retains versioned tool
installs; missing required files report `needs-consent` without downloading.
See [media rollback](../guides/local-speech.md#backup-and-update-rollback).
Restore checks saved file/link
collisions at or beneath preserved external directories and raw-spelling aliases
of retained state containers before removing state; a conflict requires operator
reconciliation. Older admissible POSIX snapshots keep raw filename
segments when excluding checkout descendants, including literal backslashes.

**Ownership and backup.** [StationHomeLifecycle](../../packages/shared/src/station-home-lifecycle.ts)
tracks runtime owners by PID and birth identity and gives maintenance exclusive
ownership against cooperating runtimes. Dead owners can be reclaimed;
unverifiable owners remain fenced. Runtime publication makes bounded exact
birth-probe retries for its own PID before refusing startup; probes of other
owners do not retry or fall back to PID-only authority. The lease can represent
multiple runtime owners, while individual callers can impose stricter same-home policy.
[StationRuntime](../../src-server/runtime/bootstrap/station-runtime.ts) retains
its lease through persistence shutdown. CLI wrappers also check lifecycle
observations for useful offline diagnostics. CLI clean and reset hold maintenance
ownership through their home removal or archive rename; clean also keeps it
through owned build-output cleanup. A live or unverifiable runtime lease refuses
these mutations. These checks do not stop an
unrelated external writer that ignores Station's ownership protocol.

Traversal is sorted and rejects symlinks/non-regular entries. Defaults cap an
archive at 100,000 entries (files and directories), 20 GiB total and 2 GiB per file. Paths are segment
arrays, so a POSIX backslash cannot become a directory separator on import.
Declared volatile files are excluded. SQLite is checkpointed and integrity
checked before copying; backup does not advance the home schema. Each copied
file is checked against its size/hash and synced before the staged archive is
renamed into place. The manifest records schema, creation time, segments,
modes, sizes, hashes and total bytes. Mode preservation follows platform support.
The v2 home and update manifests also record all retained directory paths,
including empty ones. Validation rejects missing/unlisted directories, aliases,
duplicate paths and incomplete parents before destructive restore. Update
restore preserves containers needed by external work. New readers retain v1
support without inventing the missing directory history; old readers reject v2.
This archive version does not change the runtime home-schema marker or provide
post-snapshot effect-history reconciliation.

**Restore and failure.** Explicit confirmation and an inactive home are required.
The owner validates the manifest and every archived/staged byte before
publication. It renames an existing home aside, then renames the staged home
into place. Each rename is atomic; the pair is not one filesystem transaction.
Publication/schema failure attempts rollback, and rollback failure remains an
error. Successful restore keeps the replaced home instead of deleting it and
records that recovery did not transfer execution authority.

EventStore and SchedulerLedger share the SQLite integrity policy before
schema/migration writes. A completed non-OK quick-check or explicit corruption
error is corrupt; lock, permission, I/O and unknown faults are unavailable.
Neither outcome authorizes an automatic reset.

[Archive tests](../../packages/shared/src/__tests__/station-home-archive.test.ts)
cover real SQLite round-trip, tampering, bounds, confirmation and publication
faults. Home-lifecycle process tests exercise runtime/maintenance exclusion.
The [operator drill](../guides/deployment.md#offline-home-recovery-drill) covers
restored Project/Task/room references and missing evidence. Those are offline
recovery checks, not cross-host execution fencing, tenant isolation or a live
workspace backup.

### Detached recovery candidate (fixture-first)

`stageStationHomeRecoveryCandidate()` accepts already-detached bounded UTF-8
JSON records and an absent output directory. It preserves original records as
mode-0600 `.payload` files beneath mode-0700 `inert-evidence`, verifies the file
set/hashes and returns a content-free plan. Its selected-field classifier does
not prove capture consistency or source schema. Credential payload records are
excluded, and ambiguous Agent records stay whole: dropping an external-engine
binding could otherwise change absence into Station-engine execution.

Every candidate remains `publishable:false`. It emits no active home marker,
configuration, Agent store or database; it has no CLI/apply caller. Unknown or
malformed records remain inert evidence. Interrupted/post-publication failures
can leave an inert artifact, so later use must revalidate bytes and acquire real
capture, destination, identity/account and import authority.
[Candidate tests](../../packages/shared/src/__tests__/station-home-recovery-candidate.test.ts)
exercise that archive entry point; they do not prove live-home capture,
hostile-filesystem containment or physical recovery under #1391/#1388.


## StationHomeRecoveryPreflight

**Purpose.** `station home recovery-plan` calls
[`inspectStationHomeRecovery({ homeDir })`](../../packages/shared/src/station-home-recovery-preflight.ts)
to inspect selected schema, Engine/Agent reference and owner metadata before a
possible recovery. The CLI requires an explicit home and avoids the normal
argument paths that create temporary homes or initialize keyring state.

**Observation, not permission.** The reader uses bounded no-follow reads and
runtime-home admission but never calls schema ensure, acquires a runtime or
maintenance lease, copies an archive, migrates data or launches a process.
Exact IDs are compared without guessing aliases. Historical, credential,
grant, scheduler and plugin payloads remain unopened where the catalog marks
them outside the selected-field inspection. Malformed metadata, unknown stores,
unsafe paths, changing files and bounds failures remain visible in the report.

The process-existence probe is `kill(pid, 0)`: it cannot establish process birth
or exclude a legacy owner. The report is explicitly non-atomic and always
`applyAllowed:false`. It neither rewrites/quarantines original payloads nor
authorizes a future import, Session resume or scheduled execution. Recovery
must acquire fresh ownership and validate the actual bytes at its own boundary.

The [CLI lifecycle wrapper](../../packages/cli/src/commands/lifecycle.ts) returns
the same report. [Preflight tests](../../packages/shared/src/__tests__/station-home-recovery-preflight.test.ts)
and the actual CLI fixture check selected fields, unsafe paths, privacy and
absence of writes/child processes/keyring setup. Keep conversion and publication
with the existing archive/schema/lifecycle owners; do not turn a readable marker
or a surviving PID into an apply token.


## ProjectFileTransactions

A Project can be renamed, changed, or removed while another request writes a Layout or document. This owner orders those operations so a late nested write cannot recreate a deleted Project. Start with the [transaction owner](../../src-server/domain/project-file-transactions.ts) and its [filesystem composition](../../src-server/domain/file-storage-adapter.ts).

Portable attachment uses `createProjectWithManifest`: the initial Project and
identity are prepared outside the visible catalog and their directory is
published once under the Project mutation lock. Existing or orphaned destination
directories are not overwritten. Known post-publication faults preserve the
applied result. `project-identity-service.test.ts` exercises visibility, retries,
faults, input capture and real checkout resolution through the filesystem owner.

**Interface.** `ProjectFileTransactions` is the single lifecycle authority for a Project tree. Callers create a Project, read a `ProjectStoredFileRevision<T>` or `StoredFileRevision<T>`, or request an intent-shaped nested record upsert/delete. A Project revision exposes its validated value and exact `replace`, `remove`, and `createLayout` capabilities. Its server-only `withCurrentRead` runs a callback against a captured Project value under the same revision lock; `replaceManifest` conditionally updates the sidecar. `mutateDocuments(projectSlug, root, operation, body)` and `readDocuments` lend one callback a checked multi-file capability over a Project document root: a knowledge namespace's `metadata.json` and `files/` tree, which may be a configured directory outside the Project tree. These are explicit storage-owner capabilities, not a general filesystem transaction API. HTTP callers receive none of them.

**Behavior.** One Station-owned, project-keyed lock outside the deletable Project tree orders create, update, delete, Layout, conversation, and document mutations across processes. Reads runtime-validate strict persisted schemas; only `ENOENT` means absent. Every revision snapshots its input, admits one exact transition synchronously, joins a concurrent duplicate intent without publishing twice, and rejects a different intent. Replace and remove compare the exact observed fingerprint after ownership. Layout creation is issued only by the Project revision whose validated agent scope, workspace, and namespace facts produced it, so a concurrent Project change conflicts before any Layout effect. Project deletion atomically renames the entire tree out of service before best-effort trash cleanup, so a nested writer ordered before deletion cannot resurrect it and one ordered after deletion is refused. Publication uses the shared same-directory sync-and-rename Adapter. A [document transaction](../../src-server/domain/project-document-transactions.ts) holds the Project lock, then the document root's own identity lock in the Station home's `coordination/knowledge-file-transactions` directory, so Project deletion is ordered against it and two Projects configured onto one directory never interleave. It stages writes, verifies the file, directory and legacy-source read set, durably writes a prepared journal, then publishes documents, metadata, and removals in that order. Before the callback runs it completes, rolls back, or refuses (as corruption) any journal a crashed writer left in the root. Its journal file, journal shape, and lock name are the ones Station's earlier `KnowledgeFileTransactions` document writer used, so a journal left by an earlier build is recovered and that build is excluded while the lock is held. A post-commit fault is classified by exact readback, and observer or cleanup failure cannot turn a committed effect into a retryable result. Legacy document callbacks are ordered by the Project lock but currently do not refuse a write merely because the Project was already deleted; this remains a compatibility limit of the document path.

**Code and evidence.** `FileStorageAdapter` composes one authority and exposes intent-shaped `IStorageAdapter` revisions to `ProjectService`, knowledge-namespace mutation, and Project routes. Plugin namespace convergence completes idempotently before catalog Layout creation; the subsequent Project revision binds every Project-dependent Layout decision. HTTP maps only typed absence to 404, exact conflicts to stable 409, and corrupt or unavailable storage to stable 5xx copy without filesystem diagnostics. Layout creation adds server-owned identity and timestamps before persistence. Real child-process ordering, same-capability concurrency, stale Project/Layout revisions, post-commit, strict-schema, non-file, and missing-file proofs live in `src-server/domain/__tests__/project-file-transactions.process.test.ts`, `file-storage-schemas.test.ts`, and the Project route/service suites. Document crash recovery (a killed writer, a journal from the earlier writer, a corrupt journal), exclusion by an earlier build holding the root lock, and Project-lock ordering are proven with real writer processes in `src-server/services/knowledge/__tests__/knowledge-document-transactions.process.test.ts`. **Do not reintroduce:** route- or service-owned read/merge/save, direct recursive Project deletion, Layout-local lock files, permissive `JSON.parse` casts at persisted boundaries, treating schema or I/O errors as empty or 404, raw storage paths in API errors, request-supplied code or callbacks under lifecycle ownership, or nested record writes outside the Project lifecycle lock.

## ProjectIdentity

A portable Project ID names the same Project across local installations; it does not carry a checkout path or permission to run work. The [identity service](../../src-server/services/projects/project-identity-service.ts) connects that portable record to one local Project under its storage revision.

**Interface.** `ProjectIdentityService` exposes explicit read,
preparation, attachment, and guarded execution-root replacement operations over the runtime's existing Project,
manifest and storage owners. `ProjectPortableIdentity` is the closed public
identity/reference snapshot; `ProjectIdentityAssociation` names its portable ID
and the receiver's distinct local ID and slug. Existing Project IDs and history
are preserved. Changing `executionRoot` compares both the expected portable
identity and receiver-local Project ID under the current Project revision;
an exact replay writes nothing, and clearing removes only that selection.

**Behavior.** Reads do not backfill. Explicit preparation uses the current
Project-revision admission and creates only a missing sidecar. Attaching a
portable Project validates its snapshot and any selected local directory, then
requires atomic Project/manifest creation from the storage adapter. Existing mismatched identity
or configuration is a conflict; unknown versions/fields, unavailable stores and
unverifiable directories are named refusals. A same remote or slug is not
membership, execution consent, a room locator or a history-merge instruction.

Adding a retained repository to an existing Project is a separate operation.
`attachRepository` verifies the pinned acquisition, compares the expected
portable identity and local Project ID, conditionally publishes its binding,
then conditionally publishes the manifest. Existing resources and primary
selection remain; an explicit code-work choice selects the execution root. An
empty resource list requires that choice to avoid an implicit fallback. The
binding may be recorded before an interrupted manifest publication; exact
intent retries recover it without cloning. Recovery rechecks the binding under
its mutation lock. Binding write, final staged manifest rename and response
release each check current operator authority. This is no setup or credential
grant.

Local operator setup is a separate owner in
`services/projects/operator-setup-service.ts`, mounted by
`routes/projects/operator-setup-routes.ts`. It resolves execution directories
through the existing session-directory owner pinned to the same storage adapter.
It retains reviewed command/deadline/input facts before execution, rejects stale
previews and never replays a started effect. The shared
`utils/process-group-exec.ts` owns process tracking/deadlines for Git, forge CLIs
and setup; Git retains its existing API names, while setup explicitly retires
same-group descendants at leader exit. Abrupt owner loss remains uncertain and
is not a surviving process deadline. These receipts do not replace portable
preparation, attempt claims, membership or recipe authority.

**Code and evidence.** Project routes inject the runtime-pinned stores
and checkout reader; repository attachment uses that same binding owner rather
than constructing another store behind the route. The SDK's
React-free client methods validate responses and capture the original attachment
request before asynchronous work. `project-identity-service.test.ts` covers
real Git checkouts, real filesystem publication/faults, conflicts and the HTTP
surface; `client-project-identity.test.ts` covers the public wire consumer and
incompatible/changed responses. Physical multi-machine and independent-human
acceptance remain separate from these tests.

## StationKnowledgeMcpServer

The [Knowledge MCP factory](../../src-server/tools/station-knowledge-mcp-server.ts)
registers five read/capture tools through the shared caller-policy wrapper.
Station Control retains index rebuild, migration, and its compatibility search.
[Runtime routes](../../src-server/runtime/routes/runtime-routes.ts) admit only
loopback MCP requests with a credential for this server and enforce the Session
owner’s store access before reading or writing records.

Claude uses a session-bound in-process server. Native agents use the
[custodied HTTP bridge](../../src-server/runtime/mcp/station-knowledge-native-tools.ts)
inside the accepted authorized turn, while Codex and ACP use their existing
wire delivery channels with separate Knowledge credentials. SDK cleanup and
cancellation bound local waiting; they do not undo a write already admitted by
the store. See the [Knowledge guide](../guides/knowledge.md#agent-tools) and
[mounted owner/access evidence](../../src-server/runtime/routes/__tests__/runtime-routes-station-control-read-scope.test.ts).

## KnowledgeStoreProvider

Experimental S3 sources use the separate
[ProjectS3Sources service](../../src-server/services/projects/project-s3-sources.ts),
not a fabricated file-store root. It owns immutable Project-bound registrations,
bounded read-only AWS calls and object provenance. The runtime binds current
Project/principal authority; the AWS HTTP handler checks it after credential
resolution and the response guard checks it at release. Project tool detection
adds Knowledge tools when an enabled S3 source exists, preserving Agent tool
restrictions. S3 data tools are omitted when the default-off server flag is
unset. [Routes](../../src-server/routes/projects/project-s3-source-routes.ts)
and [Sources UI](../../src-ui/src/views/project-settings/ProjectS3Sources.tsx)
own selection and live object reads. Local SDK fixtures do not qualify AWS.

The [document import service](../../src-server/services/knowledge/knowledge-document-import-service.ts)
uses the provider's optional registration lease for bounded canonical imports.
It retains exact originals and intent before publication, observes stable record
identities after lost acknowledgements, and requires explicit uncertain retry.
The [routes](../../src-server/routes/knowledge/knowledge-document-import-routes.ts)
bind current operator authority; shared file transactions recheck that scope
after lock waits and before publication, including receipt-read repairs. The
[Sources UI](../../src-ui/src/views/project-settings/ProjectDocumentImport.tsx)
previews files and retains per-request browser recovery pointers scoped to the
endpoint, account and Project. No import implicitly rebuilds the retrieval index.

**Purpose and interface.** `KnowledgeStoreProvider` registers roots and their adapters,
resolves a root by ID, and exposes the adapter that owns its records. It also publishes
notifications after mutations through its wrapped adapters. There is currently no
production subscriber that turns `onRecordsChanged` into index updates. It does not own
semantic retrieval or watch arbitrary external file edits; the separate index requires
its own write/rebuild path.

**Current behavior.** Roots are persisted through the injected storage adapter. The
built-in default-file and Obsidian adapters implement the checked-in Kit record
contract; the conversation adapter is a read-only projection of Session history.
Personal and Project are scope tags, not a universal uniqueness or authorization proof:
the registry can allocate suffixed personal IDs, and the conversation root also has
personal scope. The Settings card shows the first ordinary personal root the
operator can read, excluding author-private memory and read-only conversation
history. The Settings catalog calls this row `personal`; it uses the
operator-owned root registry through the Knowledge API. Root removal clears
the cached adapter. File storage registers newly allocated root IDs
with create-only conflict checks; concurrent providers cannot overwrite a registered
root. Exact disconnect compares the observed root inside the registry mutation and
refuses a changed incarnation. Neither removal form deletes source files. There is
no atomic replacement operation exposed by this interface. Project Settings Sources
composes repository repair and knowledge registration through scoped SDK requests. New Project
roots carry the server-resolved Project ID; member reads and automatic tool
delivery match that ID. Legacy unbound roots require an explicit operator
attachment, guarded by exact registry comparison, before joining that Project.
New managed paths use Project IDs so a replacement slug cannot reuse its
predecessor's default storage. Legacy upload/migration stays in Project knowledge;
Sources owns registration and attachment.

An internally registered author-private root carries its owner in the registry
and root identity. In personal mode, root and record reads admit that owner or
an approved personal-account device; delegation peers and unknown callers are
refused. Search rechecks the root and request authority at response delivery.
Hosted access and the local source-observation path refuse this classification.
Only an operator credential or home-possession authority, never an agent, may
mutate the root through the Knowledge routes.
Project Task learning and automatic Project tool discovery exclude it.
Existing roots without the policy retain their prior access rules.

The default-off Private memory preview registers a per-owner `corpus-private-memory`
root through the same registry. Its adapter validates the exact private
registration on each access and exposes ordinary record reads only; create
proposals use the explicit memory route. The registry and adapter reject paths
that alias another author-private root, with authorization and path identity
rechecked at response delivery. Corpus receives Station's coordination lock and
home-identity check; ordinary access does not enable purge. Pending proposals
are not records and do not enter the index. This does not provide distillation
or erasure. [Memory tests](../../src-server/knowledge-store/__tests__/memory-root.test.ts)
and [route tests](../../src-server/routes/knowledge/__tests__/memory.routes.test.ts)
exercise local fixtures; they do not qualify a live model provider.

[`MemoryReviewService`](../../src-server/knowledge-store/memory-review.ts) reads
the root's distilled claims (the Knowledge Kit's envelope, decoded by
[`memory-envelope.ts`](../../src-server/knowledge-store/memory-envelope.ts)), routes
them with the Kit, labels them with the Kit's `presentMemoryClaims`, and keeps the
person's Survey decisions and review-time events in
[`MemoryReviewStore`](../../src-server/knowledge-store/memory-review-store.ts), one
atomic file per owner beside the Corpus store. The reviewer kind comes only from
[`memoryReviewerKindForRequest`](../../src-server/security/memory-reviewer-kind.ts).
The first turn of a new Station-engine chat reads the brief through
[`createMemoryBriefProvider`](../../src-server/knowledge-store/memory-brief-provider.ts),
which repeats the route's authority, access and delivery checks. The public client is
`createPrivateMemoryClient` in the SDK;
[review route tests](../../src-server/routes/knowledge/__tests__/memory-review.routes.test.ts)
pin the rules above, including the refusals.

The separate [Neo4j graph routes](../../src-server/routes/knowledge/neo4j-graph-routes.ts)
require current access to the exact registered root. Graph and shortest-path
reads require view access. Sync requires edit access for writable roots;
non-Project conversation roots require current view access and the operator.
The routes recheck registration identity and authority after driver setup before
sync, and guard graph, path and sync-stat responses at transport release.
Conversation graph reads retain per-caller node and path filtering. Sync is not
atomic with later revocation, and delivered bytes cannot be recalled.

**Follow the code.** [The
provider](../../src-server/knowledge-store/knowledge-store-provider.ts) is constructed
by [service bootstrap](../../src-server/runtime/bootstrap/runtime-service-bootstrap.ts)
and passed into the store/record routes. [The guide](../guides/knowledge.md) explains
disk formats, setup, migration, and the separate index. [Provider
tests](../../src-server/knowledge-store/__tests__/knowledge-store-provider.test.ts),
[store-route
tests](../../src-server/routes/knowledge/__tests__/knowledge-store.routes.test.ts), and
[Settings tests](../../src-ui/src/__tests__/KnowledgeStoreSection.test.tsx) cover those
interfaces; they do not establish live external-provider behavior.

## SqliteVecIndexProvider

**Purpose and interface.** `SqliteVecIndexProvider` owns a derived vector index:
upsert/remove, scoped search, explicit root rebuild, per-generation chunk counts
(`generations`), and statistics. Callers supply the
store and embedder for a rebuild. Runtime composition selects this built-in index for
the store/index routes; the older `KnowledgeService` has a different,
configured-provider interface.

**Current behavior and limits.** One SQLite table contains partitions keyed by root ID.
A rebuild reads and embeds source records before deleting that root's rows. Embedding
failure therefore leaves the old partition intact, but a later write failure can leave
an incomplete rebuild: the replacement is not one atomic transaction. Changing vector
width recreates the whole table and clears all roots' rebuild timestamps. Each chunk
records its embedding generation (provider kind, model and width, from
[embedding-identity](../../src-server/knowledge-index/embedding-identity.ts)); an
identity-scoped search admits only that generation, and a table from before generations
is reported as unknown and replaced on its next write. The search route checks root
access, re-reads each record, returns an excerpt only while the record's current body
still contains it, refills withheld hits from further down the ranking (up to 1,000), and
reports readable stale roots and withheld records beside the results. It does not check
lifecycle state, so a retired record with an unchanged body is still returned.

**Follow the code.** [Index
implementation](../../src-server/knowledge-index/sqlite-vec-index-provider.ts), [HTTP
callers](../../src-server/routes/knowledge/knowledge-index-routes.ts), and [runtime
composition](../../src-server/runtime/routes/runtime-routes.ts) show the ownership and
access checks. [Provider
tests](../../src-server/knowledge-index/__tests__/sqlite-vec-index-provider.test.ts),
[partition tests](../../src-server/knowledge-index/__tests__/partition-scoping.test.ts),
[lossless-rebuild
tests](../../src-server/knowledge-index/__tests__/lossless-rebuild.test.ts), and the
[route tests](../../src-server/routes/knowledge/__tests__/knowledge-index.routes.test.ts)
for generations, excerpt currency and refill use controlled records and embeddings. They do not guarantee equal ranking after a
model/source change or prove live embedding-service availability.

## KnowledgeFileTransactions

[KnowledgeFileTransactions](../../src-server/knowledge-store/adapters/shared/file-transactions.ts)
keeps Station file writers and recovery on one protocol. Ordinary locked reads can
repair pending work; the separate source-observation path deliberately cannot.

**Intent and Interface.** `KnowledgeFileTransactions.mutate(operation, body)` gives one
writable knowledge root a serialized publication capability. The callback uses the
coordinator’s checked read/write methods within its owned transaction context; it
receives no lock token, journal path or raw commit operation. `read` supplies the same
recovery gate to read-only work. The built-in Kit default and Obsidian adapters use this
one shared Implementation. Project knowledge documents (`KnowledgeDocumentFileTransaction`)
moved to [ProjectFileTransactions](#projectfiletransactions)' document capability, which
keeps this journal and lock protocol so either writer recovers the other's crash.

**Contract.** A Station-owned coordination directory under `STATION_HOME` holds
process-identity file locks keyed by each root's real path, device, and inode. This
serializes Station writers across processes without requiring write authority over the
root's parent or reserving a sibling pathname. Every acquired capability enters a
release-owned `finally`. A mutation stages every change, verifies its file, directory,
and observed legacy-source read set, then durably records one prepared rollback journal
before publishing authoritative record or document files first, metadata and derived
graph/alias/path indexes second, and removals last. The composed root's device, inode,
and real path are revalidated before lock acquisition and immediately before every
rename or unlink. Every replacement uses a same-directory temp write, file sync and
rename. The parent directory is synced on non-Windows systems; on Windows the helper
opens and checks it but skips directory fsync, so equivalent power-loss durability is
not established. A callback rejection publishes none of its staged changes; a partial
publication failure rolls back exact bytes. On the next locked read or mutation,
recovery preserves a prepared journal whose complete after-image already matches disk;
otherwise it attempts exact rollback. A committed journal needs cleanup only. A rollback
conflict or storage failure can leave the obligation for a later attempt rather than
proving cleanup succeeded. Recovery never overwrites bytes that match neither the
recorded before nor after hash; it fails closed as a conflict. Only `ENOENT` means
absent. Authoritative records, nested provenance and mutation logs, requested record
identity, document metadata identity/path relationships, and Obsidian path metadata are
runtime-schema validated; journal paths are canonical and unique under host-native path
rules (so POSIX backslashes remain literal filename characters). A corrupt journal or
authoritative file is unavailable, never an empty store. Derived indexes may be rebuilt
from validated records through the adapter's explicit reindex path. Symlinked roots,
directory entries, and publication paths are refused.

**Seam, Implementation, callers, and tests.** Each writable adapter constructs the
coordinator at its root and routes record, graph, alias, path, archive, relocation, and
authoritative directory-tree reads through it. Project-document content and metadata go
through `ProjectFileTransactions.mutateDocuments`/`readDocuments` instead. Project-document vectors are a post-commit derived Adapter effect.
Every vector carries the authoritative content hash; search, content reconstruction, and
injected context join derived hits back to transaction-gated metadata and reject a stale
or missing hash. Legacy metadata without a hash is not authority for vector text and
must be rebuilt. A vector failure cannot roll back or replace committed files, and
vectors remain rebuildable from those files. The public KnowledgeStoreAdapter and
API/SDK/CLI/MCP record verbs remain unchanged; storage conflict/corruption is projected
at the existing API boundary with stable copy. Real child-process crash recovery,
cross-process lock interoperability, conflict, journal corruption, publication-order,
root/path symlink, and post-commit ambiguity proofs live in
`src-server/knowledge-store/adapters/__tests__/file-transactions.test.ts`; adapter
contract and project-document service tests cover both caller families. **Do not
reintroduce:** adapter-local `writeFileSync`/`renameSync`/`unlinkSync`, raw
authoritative directory traversal, whole-file mutation without the shared capability,
treating permission/I/O/schema errors as empty, deleting an Obsidian source before
publishing its replacement, splitting project document content from metadata
publication, returning an unverified vector hit, mutating vectors before authority
commits, or storing authoritative knowledge only in the derived vector index.

## SharedWorkingState

**Purpose and interface.** [SharedWorkingState](../../src-server/domain/shared-working-state.ts)
owns converged text for one exact Project/Task/document. Production callers
construct `new SharedWorkingState(options)`, which exposes only the untrusted
`apply(operation, authorization)` port. `createSharedWorkingState()` also
returns the adapter-owned `recovery.replay()` and
`recovery.reconcile(currentGrant)` ports; it has no production caller yet. Live results
are `applied`, `duplicate`, `deferred` or a named rejection. Trusted replay can
also return `replayed`; missing dependencies can still defer. The text,
content-addressed revision, snapshot, compaction and resync APIs expose document
state without granting transport, storage or participant-directory authority.

**Invariants.** Version-two operations require well-formed Unicode and exact
document identity. Actor ID and current writer epoch are checked before live
duplicate/defer decisions and again when deferred live work is released.
Same operation ID with a different digest is `operation_equivocation`.
V1 operations and stored atom snapshots remain readable. A v1 snapshot keeps
its exact revision until an accepted mutation writes canonical v2 runs;
resync requires explicit v2 support.
Authoritative replay of an identical deferred operation promotes it to trusted;
recovery without a current grant leaves live obligations pending. Causal parents,
predecessor atoms and tombstones determine ordering, not wall-clock timestamps.
Display labels and Session/run correlations are attribution, not authorization
or convergence identity.

Pending IDs, digests and admission class contribute to revision/checkpoint
identity. A snapshot preserves pending obligations and validates its claimed
revision on restore. Rejecting deferred live work invalidates the affected
replay window; resync returns a snapshot rather than an impossible delta.
Deferred count/byte and replay limits bound those windows, not total process
memory for an indefinitely growing document. Runs retain text once per insert
and compact deleted ranges without losing old scalar anchors. Operation
digests still grow with edits; worker admission enforces the same 512 KiB
snapshot bound as evidence and the unchanged SQLite CHECK. Each small save adds
about 180 B of metadata, for roughly 2.5–3k saves per document before explicit
`document-full`, depending on text and fragmentation. Inserts leave a 16 KiB
deletion reserve in both snapshot and evidence-record budgets; deletes can
spend it even when splitting a run grows stored bytes. That reserve is finite. Ordinary saves coalesce an unclaimed candidate; a
full Station-wide ledger can still refuse a requested immutable reference.
Presence and cursors never enter
the durable document facts. The [design record](../design/shared-working-state.md)
explains mechanism choices and historical constraints.

**Downgrade.** The pre-v2 reader's exact schema fence rejects v2 snapshots.
Its worker returns unavailable rather than an empty document; the runtime
propagates this and the document route returns HTTP 503 `Room unavailable`.
The stored snapshot is preserved and further settlements refuse. Like room
v4/v5 schema fences, this needs a compatible reader or a pre-upgrade home
backup for rollback; no implicit conversion or document reset is supported.
This compatibility conclusion is source-derived, not an executed downgrade.

**Current composition.** [ProjectTaskRoomWorkingState](../../src-server/services/orchestration/project-task-room-working-state.ts)
and its worker own private SQLite settlement and snapshots. They instantiate
the live-only `SharedWorkingState`; no production caller composes the
`createSharedWorkingState()` recovery ports yet. [ProjectTaskRoomRuntime](../../src-server/services/orchestration/project-task-room-runtime.ts)
supplies current authority and projects text/revision through the closed browser
contract. This persistence adapter exists today. The browser neither owns an
operation factory nor receives the atom graph.

**Evidence and limits.** `src-server/domain/__tests__/shared-working-state.test.ts`
checks permutations, duplicate and delayed delivery, compaction, snapshot/delta
recovery and stale/malformed authority. Room working-state/runtime suites test
the persistence composition separately. These are first-party document
contracts, not compatibility evidence for a third-party CRDT wire format.
`station.shared_working_state.operations` emits bounded operation/outcome labels.


## LiveWorkSession

**Intent and Interface.** `LiveWorkSession` owns one bounded, deterministic
ephemeral projection for an exact Project/Task/surface/session. Its public
Interface is join, heartbeat, explicit announce/withdraw/depart, watch, follow,
local input, typing, bounded material replay, projection, revision reference,
and system-authorized export/restore/recovery. Server identity/work and revision
authorities supply attributable product facts. Actor-facing operations re-evaluate
authorization, with independent join/read/write/watch/follow/announce/history-read
capabilities.

**Contract.** No current liveness is reconstructed from replay or recovery.
Private participants are self-only; only a confirmed announcement publishes
targetable state. Explicit departure removes presence; TTL expiry is applied
when the caller supplies time to an admitted operation or projection. The pure
module does not run its own wall-clock timer. Both retain a recoverable material
closure. One announcement owns one canonical closure and reserves its worst-case
count/bytes before publication. Fixed-size
IDs digest an explicit ordered scalar projection including durable occurrence
and request identity. Only indeterminate intents remain pending; terminal facts,
dependencies, ordinals, reservation, terminal-linked self-contained replay, and
safe clock survive a bounded, server-authorized restart record. Actor and recovery
retries have separate rate budgets. Revisions require exact resolver-owned ID/Project/Task/session/run
evidence. Missing Adapters fail before creating/restoring an obligation.

**Current composition.** `ProjectTaskRoomRuntime` constructs the live session,
binds server identity/grant resolution, persists private recovery records and
projects browser-safe presence. It does not restore participants as live after
a restart.
`ProjectTaskLiveWorkHistoryAdapter` is the history seam: it consumes only
`ProjectTaskRoomAuthority` plus a server grant issuer, revalidates an actor/scope/
capability grant for every append, and maps stable live intent IDs to room proposal
IDs. Its async settlement path projects exact committed or duplicate room receipts;
denied/rejected results refuse by named reason, while malformed/throwing/unavailable
results remain indeterminate. It owns no EventStore, worker, SQLite, route, or
transport. `src-server/domain/__tests__/live-work-session.test.ts` and
`src-server/services/orchestration/__tests__/project-task-live-work-history-adapter.test.ts`
are the focused contract evidence. **Do not reintroduce:**
an API/database/UI here, a second message/presence log, caller-authored actor/work
facts, insertion-order IDs, authority inferred from replay, or restored liveness.

## ProjectRoom

[ProjectRoomService](../../src-server/services/projects/project-room-service.ts)
owns Project discussion independently of Task rooms and private conversations.
Its scope binds the Station, portable Project identity, local Project incarnation,
and room. [ProjectRoomStore](../../src-server/services/projects/project-room-store.ts)
retains sequenced messages, actor-scoped duplicate-send receipts, revisioned notes,
and Agent-request records in private SQLite. A Project's room holds named channels
(`project_room_channels`): each channel is one room, keyed by its room UUID, and
the Project's original room is its default `#general`. Schema version 1
(`PRAGMA user_version`) added channels. A newer schema is refused before any table
is created; otherwise tables are created and every channel-less room is adopted as
`#general` under the writer lock, after re-reading the version there, so a racing
newer Station's upgrade is never overwritten. A room whose stored record does not
match its row is not adopted, and it refuses its channels as it refuses its reads. Channel limits, unique names and
archived read-only state are enforced in the store transaction. Schema version 2
adds message activity in separate tables: reactions (one per person and emoji),
superseding edit and delete revisions, the files each message links, and a
per-room activity counter. History projects the latest revision and the
reactions onto each stored message, which is never rewritten. The live
checkpoint counts activity so reactions and edits wake readers, while
`lastSeq`, the read-state version, moves only with new messages. Only a
message's person author may edit or delete it, and Agent messages are never
edited. Message files are stored by `ProjectRoomAttachments` (over the
`RoomAttachments` store Task rooms use) under a binding of Station, Project
incarnation, room and uploader. Deleting a message releases its files, and an
upload first releases its uploader's day-old unsent files. Uploads, releases
and messages naming files hold one store-wide cross-process file lock (the
yielding form, taken before the request's authority check so access revoked
while waiting refuses). Records are written whole (staging, then rename), and
a failed write removes only the staging file it created. A
release reads every record first, never deletes
bytes another record names, and keeps a record, its quota charge and its
retry until its bytes' deletion is confirmed (an unlink, or `ENOENT`). A
damaged record counts only with one whole `blobRef` hash; any record whose
reference cannot be known fails the release closed. Every upload re-derives
the store's health under the lock with the same scan (no cached state), and
any unknown record or unreadable or linked `bindings/` level refuses it with
`project_room_files_unavailable`, as does a failed write (typed as
`RoomStorageFailure`); the marker is a diagnostic only. Repair is offline
only: with every Station process stopped, fix or remove the damaged record
under `bindings/`. A non-empty, linked or unreadable `repair/` (an earlier
build's inbox) blocks uploads and releases and is never applied or deleted. The store never
evicts by age or size. Task rooms share the file lock and whole-record write
and reclaim only blobs a complete scan proves are unbound. Persisted records
are validated against their row identities before use. History reads use a deferred transaction;
discovery is lookup-only. Explicit opening requires current discussion authority.

The [access adapter](../../src-server/runtime/routes/project-room-access.ts)
composes Project membership with current transport grants and checks again at
mutation commit and delivery. Reading, discussion, note editing and Agent execution
are separate actions. Presence expires and is not restored as live after restart.
The [routes](../../src-server/routes/projects/project-room-routes.ts) expose bounded
history and guarded live delivery. [One live stream](../../src-server/routes/projects/project-room-live.ts)
per client and Project carries up to 50 channels, each admitted as its own history
read and re-checked before each frame (#4798). It sends the next message and the
messages a reaction, edit or delete changed, from the store's commit hints, with the
sequence and activity range each covers; a change it cannot describe exactly (an
other-process writer, a burst) is a `resync`. Typing and stream-bound presence live
in the service's memory and clear when their stream closes. Structured person
mentions (#4799) are validated against the access adapter's member directory and
told once per newly named person through the notification service's principal
feed (`project-room-mention-notifications.ts`). The stream also carries each room's
newest Agent request records and its newest 50 still working (unsettled with no
recorded failure), never their Sessions (#4800). The [SDK](../reference/sdk.md#shared-project-room)
retains exact send intents and retires protected content when authority changes.
The mounted SDK rolls its newest window within the 500-message span, reading
that range in 25-message spans even in a long-running room. Older paging starts
at the rolled boundary. A contiguous live append passes departed rows to the
Room's retained history without a network reread, and the same live updates
reach those retained rows. In-flight reads retain ordering and retry if a
live row they needed fell out of the merge journal.

[ProjectRoomAgentModule](../../src-server/services/projects/project-room-agent-module.ts)
journals explicit requests before canonical Session launch. It captures a bounded
shared context and selected execution directory; membership, compute and workspace
admission remain the production caller's responsibility. Ambiguous launch is not
automatically repeated. Completed answers publish through a stable intent;
oversized publication records a durable failure. Linking or reading a room does
not expose private Session transcripts or grant connector credentials.

`project-room-agent-publication.ts` observes terminal orchestration events through
bounded in-memory requester authority, refreshes authorization, and reconciles the exact
captured request without relaunching it. Request/reconcile routes register the observer;
restart or lease expiry requires fresh authorized recovery. Room checkpoint changes
refresh the UI request handle.

**Coordinator in #general (#5063, preview `project-room-coordinator`).** With the
preview on, a request in a Project's default channel carries a `coordinator` frame
(routing instructions and a report per coordinator Task) and its answer is routed
by [ProjectRoomCoordinator](../../src-server/services/projects/project-room-coordinator.ts)
before publication: an answer in place, a card of proposed Tasks bound to the posted
message, or a framed inbox turn to a coordinator Task's chat. The coordinator's
brief and memory arrive through its Session start (`composeProjectSessionContext`,
#5132), and each request rebuilds its picture from the
[store](../../src-server/services/projects/project-room-coordinator-store.ts)'s rows
and the room, so a replacement coordinator Session loses nothing (#3513).
The private `security/project-room-coordinator.sqlite` store is Station home
state. Home backups check and checkpoint the database before copying it.
Rows move
proposed → waiting → starting → working → done, failed or refused by compare-and-set,
and slots are claimed in one SQLite transaction against the Project's
`roomCoordinator.maxConcurrentTasks`. A starting row creates its Task with
`createTaskIdempotent` keyed by the row, dispatches it through the canonical
`TaskDispatcher` as the person who pressed Start, and queues the first turn through
the conversation inbox under a row key; boot, a turn-terminal subscription and a
60-second fallback resume rows without repeating an effect. A successful turn
leaves its slot held until the Task is Done. Cancellation or an unsuccessful
initial dispatch reports a stopped status. Before publishing, the coordinator
commits the exact linked status, which it reuses on transient room-write
failure or restart. Private answer text, prompts and engine diagnostics stay
out of settlement and sweep messages. Refusal cards project reviewed public
messages or fixed guidance. Detailed start and dispatch diagnostics stay in
the private coordinator journal. The sweep checks whether the Task has a
stored answer and links the independently authorized Task read. Earlier
preview text already in the private prepared journal is retained and withheld
from replay. The coordinator posts under a stable room intent via
[`coordinatorRoomPublisher`](../../src-server/runtime/routes/project-room-coordinator-runtime.ts),
which rechecks the Project incarnation, the room and the starter's `execute`
permission inside the room store's write transaction. `matchPullRequestOpen` in
`pull-request-watch-guard.ts` feeds the coordinator's stage of the
`pullRequestWatchPolicy` slot, refusing matching tool calls when a person did
not ask for a pull request. Coordinator routes and handshake capability are
available on personal hosts with Project sharing and deployment sign-in
disabled. Shared publication needs its own recipient authorization and
qualification.
Evidence: `project-room-coordinator.test.ts` (restart, cap and exactly-once, with
fault injection), `project-room-coordinator-module.test.ts` (the real agent module
and room store), `project-room-coordinator-runtime.test.ts`,
`project-room-coordinator.routes.test.ts` and `ProjectRoomCoordinator.test.tsx`.

The Room's **Recap Project** action prepares an editable scoped prompt without
dispatch. The normal Agent picker and explicit request remain the execution
owner; the prompt asks for citations, observed freshness, coverage and gaps.

Explicit Room Agent requests capture only Task summaries already shared to the
Project, even for an operator. The immutable snapshot includes Task/share
identities, title, status and observation time, with shared-subset coverage;
it includes no private Task counts, descriptions or inferred goals. At most
16 summaries and 4 KiB of Task evidence fit within the existing context budget.
Unavailable or omitted evidence is labeled rather than treated as an empty
Project. Exact share and Task incarnations are checked before dispatch and
publication. Short owner fences coordinate TaskGraph, sharing and Room writes;
no such lock spans provider execution. Unsharing can withhold a pending answer,
but does not retroactively redact text already published in the Room.

The operator and member Project pages mount the scoped Room. Focused store,
access, SDK and UI tests cover those owners; production mounting, provider-backed
execution and two-principal browser acceptance require separate runtime evidence.
Custom channels and Task hierarchy are not implied by this Room contract.

**Channel navigation (#4794, #4795).** The room destination's channel and open
thread are route state (`?section=room&channel=<id>&thread=<messageId>`;
[`project-navigation.ts`](../../src-ui/src/views/project-page/project-navigation.ts),
[`project-room-navigation.ts`](../../src-ui/src/views/project-page/project-room-navigation.ts)),
so the sidebar, links and Back all address them; opening one is a pushed entry
that asks the room's unsaved-send guard first. A thread is a channel message and
the replies whose `replyTo` chain reaches it; with threads on, those replies leave
the channel stream for the root's summary, and every send from the open thread
replies to its root, read from the route; an open thread keeps its own unsent
draft, so text never moves between a thread and its channel. A thread link to
a root older than the loaded history pages back to it, one window per settled
page, within `PROJECT_ROOM_HISTORY_MAX_PAGES`. Reading only through a thread
leaves the channel unread until the channel itself is shown. [`ProjectConversationList`](../../src-ui/src/components/project-conversations/ProjectConversationList.tsx)
lists a Project's live channels (the server's order) and the Task rooms the
read-marker summary can read, newest updated first and capped, in one summary
request per Project ([`useProjectConversationIndex`](../../src-ui/src/components/project-conversations/useProjectConversationIndex.ts)).
Unread is the summary's own `unread`; a failed summary keeps the rows at
normal weight with its own retry. A Task room's working mark is its Task's
Session in the Project's Running lane (`projectLiveLanes`). Channels have no
working mark and no row has a mention mark until #4800 and #4799 supply them. The
sidebar renders it under the expanded Project (lazily, off the shell bundle); a
phone renders it as the Project page, opens each channel as a full-screen
conversation and restores the list's scroll position on return
([`useListScrollMemory`](../../src-ui/src/views/project-page/useListScrollMemory.ts)).
[`useMarkRoomRead`](../../src-ui/src/components/room/useMarkRoomRead.ts) marks a
channel read through the newest message its history read showed (seqs count
messages, so that is the version on screen; a held or failed read marks
nothing) and a Task room through its history checkpoint's `throughSeq`, while
the document is visible.

## ProjectTaskRoom

**Mounted Task path.** [TaskWorkspaceView](../../src-ui/src/views/TaskWorkspaceView.tsx)
mounts one `ProjectTaskRoomProvider` across Overview, Conversation, Work chats, Plan and
Details. Overview shows status, completion criteria, subtasks, decisions, blockers and
kept deliverables; Plan owns the autosaved document, and Work chats opens independently
authorized canonical Conversations.
The UI-only, default-off `task-capabilities` preview mounts
[TaskCapabilityPath](../../src-ui/src/views/task-workspace/TaskCapabilityPath.tsx)
only in Overview. Its links use the existing Task view selector. Opening tool
inspection reads the SDK tool library's access projection, then the exact
Project catalog only for a person who can manage its Agents. Reads are bound to
the current Station authority and Task incarnation; mismatched Project or
principal data and failed refreshes remain unavailable. Catalog setup is never
execution admission or verification evidence. Collapsing inspection, leaving
Overview or disabling the preview unmounts the readers. It adds no engine,
installer, execution journal or receipt store.
`ProjectTaskRoomProvider` joins and publishes on mount and departs on teardown;
`TaskRoomEditorPane` stays mounted across tabs and autosaves through edit plans.
`ProjectTaskRoomConversation` shows named, timed messages and agent threads.
The provider serializes join, announce and departure across mount replacement;
reannouncing an already-published viewer refreshes it. Expired departures settle before a renewed join replaces their handles. Legacy checkpoints can recover a retired handle only from a retained principal whose original announcement receipt matches; a different policy remains unavailable. Browser message history
filters human presence lifecycle facts separately from the internal history.
Shared history pages retain their continuation cursor and human-only filter.
Room dispatch records a human-authored title separately from the provider prompt
that includes the brief. Failed runs retain retry and inspection controls.

`WorkspacePaneHost` remains in Details for Basis, with Kept answers (Answer
details) directly below it in the same panel. Open Basis and Open Whole Task
Basis reveal the pane, select it and focus its host tab. The page-published
open action retains the #3883 reveal behavior: unless the visible room's tab
strips were already in view, it scrolls the tab's pane group into view below
the applicable page header. An already-visible strip
and focused tab cause no extra reveal scroll. The host retains its tabbed
presentation; the Basis renderer uses chromeless presentation to omit duplicate
portable MCP App controls. Identity and workspace fields are collapsed by default.
The nonsecret `taskView` URL parameter selects the Task view; absent or invalid
values open Overview. It survives authority re-verification and is cleared when
navigation changes the route. The protected Room provider is recreated for the
current Station API, authority and Task incarnation. Explicit Basis reveal
refreshes current authority-scoped Task Basis reads, including an already-mounted
pane. Neither behavior preserves unsaved text across unmount or supplies effect
authority.
[ProjectTaskRoomRuntime](../../src-server/services/orchestration/project-task-room-runtime.ts)
owns server edit planning, request/principal checks, per-subscriber projection,
ephemeral cursor limits, working-state settlement and history composition.
The [route](../../src-server/routes/orchestration/project-task-rooms.ts) emits
closed browser DTOs; exact-order document events take priority over queued
presence events without bypassing the final currentness check.

For account-bound Devices, [Task member admission](../../src-server/runtime/routes/task-member-admission.ts)
requires current transport and account authority, the exact Task/share and
Project incarnation, and the member action. `view` admits reads and presence,
`discuss` admits messages, and `edit` admits edit planning. The account-bound
allowlist does not admit document batch settlement, attachments, review, memory
or agent-request leaves in this slice. Discovery reports message and document
write availability. A captured membership revision fences delayed effects and
stream delivery; post-commit membership notifications close stale streams, with
the 15-second idle check retained. The `task-collaboration` preview reveals
member message names and member avatars in the header; it does not grant access.
Local real-account route tests and fixture-based renders do not establish the
two-person, two-device acceptance journey.

Personal runtime composition also mounts the
[TaskRoomWorkModule](../../src-server/services/projects/task-room-work-module.ts),
a separate Station-wide JSON journal for explicit agent requests. It reserves
an execution identity before existing delegation runs, rechecks Task/Project
incarnation and requester authority, and never re-invokes a recorded operation.
The delegation route supplies a private admission that OrchestrationService
rechecks at provider start and initial-turn effects. The same private admission
supplies the existing room-execution binding so source seals and pending-work
joins cover independent room sessions. Known authority loss uses
clean pre-effect refusal; unknown failures retain uncertainty. The
[composer](../../src-ui/src/workspace-panes/TaskRoomComposer.tsx) selects exact
agent recipients and uses the [scoped SDK hooks](../../packages/sdk/src/query-domains/taskRoomWork.ts).
Ordinary composer messages also use captured transport authority and an expected
Task incarnation that the history grant rechecks before commit.
The [attachment intake hook](../../src-ui/src/hooks/useTaskRoomAttachments.ts)
serves both room and thread composers. The
[Task asset store](../../src-server/services/projects/task-room-attachments.ts)
binds descriptors to the Project, Task and creation time and keeps bytes in a
separate content-addressed store. Upload and provider resolution require current
message-write authority; downloads require history-read authority. Upload
rechecks the binding under the store-wide lock, which also covers capacity
admission and publication. Reclamation requires a complete binding scan.
New unique bytes must fit the budget after reclamation. Room messages
and request journals retain descriptors, while dispatch passes resolved bytes to
the provider attachment contract. Attachment-bearing history advances to at least
v4; member records advance to v5, with permanent old-writer fences. The private request journal advances to v4;
see [images and files](../design/task-room-agent-requests.md#images-and-files)
for limits and retention. Focused SDK/HTTP/worker tests cover restart and authority;
they do not qualify native image insertion or real-provider image understanding.
[TaskRoomConversationModule](../../src-server/services/projects/task-room-conversation-module.ts)
composes request publication, todo/ready to in_progress transitions, exact-session
thread replies, and canonical completed-answer reads. Turn events and startup
reconcile the existing agent-publish text append path; no new history body or
storage worker is needed.
An unavailable canonical answer remains visibly blocked and is logged with its
Task, Session, and turn identity. Lifecycle reconciliation continues with other
Sessions so that answer cannot prevent startup. An authorized agent-request list
read retries publication without restarting its provider. Other recovery errors
still fail readiness.
Browser records add optional timestamps, opaque actor identity and
execution/thread correlation. Older records remain readable;
older closed DTO readers reject the additive fields. Full runs open in the dock. Idle, resumable room-bound Sessions are parked
under the lifecycle lock at shutdown so replies retain their raw Session identity
after restart; authority is revoked before cleanup and rechecked before a new
turn. Retryable, uncommitted timer-flush failures retain text and event identity.
Final coalescer disposal cancels retry timers and reports undelivered text;
parking or recovery failures do not skip provider cleanup. History paging waits
for query refreshes rather than canceling them to fetch another page.
The request journal refreshes before fresh submissions and after acknowledgements.
Live presence and history use room SSE. Publication reconciliation is coalesced
and scheduled after HTTP responses. A bounded proposal cache and durable lookup
skip duplicate writes and history notifications, including after restart. Only
room-origin turns publish answers; private dock follow-ups stay private. Reply
origin requires a server-recorded admission in the private request journal;
a client turn prefix alone is insufficient. Abandoned publication holds expire
after 30 seconds. Each answer pass opens history once and truncates oversized
text precisely at a code-point boundary within both string and body byte limits.
The Project shared-work projection continues to publish human messages and the
document; it excludes agent answers and private execution metadata. The direct
personal Task room's admitted members can read its published history, including
room-published agent answers; private Session access remains separate.
Invited/public agent execution and actual-provider acceptance remain separate
qualification scopes.

Immutable output review uses the same room history, rather than a second
feedback journal. [TaskOutputModule](../../src-server/services/projects/task-output-module.ts)
validates fresh version targets against retained output and Task/Project identity;
permanent room identities resolve exact duplicates before output validation.
A per-room SQLite format fence prevents v2 writes after v3 adoption.
The [output surface](../../src-ui/src/views/task-workspace/TaskOutputsSection.tsx)
checks authorized downloaded bytes before offering a human review statement.
Reviewer acceptance changes no Task or workflow state. Source and focused
contract evidence do not establish a two-human or installed acceptance journey.

The [SDK](../../packages/sdk/src/client/project-task-rooms.ts) parses opaque
edit receipts and the shared SSE stream. Accepted document objects are offered
synchronously to mounted listeners before the same object enters query-cache
normalization. The [editor](../../src-ui/src/workspace-panes/TaskRoomEditorPane.tsx)
keeps unsaved text and an exact possible-effect receipt locally. It flushes pending saves before in-app navigation and retains failed or uncertain
drafts in place. Co-editing plan rejection refreshes and retries at most three
times. It uses host and browser-close guards, rechecks Task/authority generations after awaits,
and recovers from authoritative reads. A query gap or unavailable/error state
revokes edit authority even when previously applied text remains visible.
Terminal streams clear live presence; reconnect, duplicate/gap handling and
Task changes use the authoritative recovery path. Unsaved browser text is not
a durable server operation, and closing a stream does not undo a submitted edit.

**Evidence.** Room-runtime, working-state, route and SDK tests cover the
production composition. Mounted
`TaskRoomEditorPane.cache-integration.test.tsx` and `ProjectTaskRoomContext.test.tsx`
cover shared document delivery and recovery. `tests/project-task-room-collaboration.spec.ts`
is the two-browser acceptance route; a unit-test run is not that acceptance run.

The pure `CollaborativeEditorPaneController` that [the archive#2890 design](https://github.com/kontourai/station-archive/issues/2890) describes was deleted, and its design record with it: no pane host, catalog entry, or route ever composed it, and its own tests were its only callers. **Do not reintroduce:** editor-local CRDT/OT/LWW logic, client-owned authority, exported pending payload, opaque-epoch freshness guesses, JSON metadata equivocation, per-cursor document copies, caller-asserted revision verification, local paths, capability conflation, durable chat/history ownership, host placement policy, or renderer-specific transport.

The working-state worker samples another connection's SQLite `data_version`
only while subscribed. Unchanged samples back off from 250 ms to a two-second
ceiling; an observed external commit restores 250 ms sampling. Unsubscribing the
last watcher cancels sampling. Idle external edits can therefore take up to two
seconds plus scheduling delays to notify readers; this polling runs in the
worker, separately from the server event loop.

**Worker lifecycle.** The [working-state](../../src-server/services/orchestration/project-task-room-working-state.ts)
and [history](../../src-server/services/orchestration/project-task-room-history.ts)
workers are each a V8 isolate and start on their first request, not at
composition. Each is retired after 60 seconds with no request in flight (and,
for working state, no watcher), and the next request starts a fresh one over
the same database. Every reply follows its commit and the workers keep no
durable state in memory, so retirement is not a failure: it neither makes
working state terminal nor starts the history worker's failure cooldown. A
worker that fails is handled as before.

## SharedWorkingStateEditingCapability

**Purpose and interface.** [The editing capability](../../src-server/domain/shared-working-state-editing.ts)
turns a desired text value and selection into exact operations over a private
SharedWorkingState snapshot. `plan({ currentText, desiredText, selection, pending })`
returns unchanged, a bounded refusal, or a frozen batch. `projectPending()`
replays those exact operations; `transformSelection()` maps exact atom
boundaries through pending batches. Neither is an independent text-rebase
algorithm.

**Planning rules.** The capability restores and validates the snapshot, applies
pending batches, and requires the resulting text to equal the supplied editor
base. It clones actor/attribution data and maps UTF-16 selection boundaries to
Unicode scalars and visible atoms. Deletions name exact atoms; remote atoms
inserted later are not swept into that deletion. Insertion names the exact
predecessor. Where immutable RGA sibling ordering would put a retained suffix
before the inserted text, the planner reinserts that suffix to obtain the
requested text. Applying the resulting batch to a cloned document must reproduce
the desired text before the plan is accepted.

Deletion operations are chunked by measured JSON UTF-8 bytes, replacing the
older fixed 128-atom limit. [Shared limits](../../src-shared/collaborative-edit-limits.ts)
bound each operation to 256 KiB, the sum of operation bytes to 96 MiB, and a
batch to 384 operations. Text has separate 256 Ki code-unit and 256 KiB UTF-8
limits; atom IDs and selections are checked too. These are admission ceilings,
not a promise that every maximum-sized edit has acceptable interactive latency.

**Identities.** RGA siblings render in ascending atom-ID order, so a
mid-document insert lands in place only when its atoms sort below the
predecessor's existing children. The planner passes the planning state's lowest
atom ID to `nextIntentId`, and both server callers mint `lowSortingIntentId`:
`!`, a fixed-width base-36 counter one below that ID's, and a random suffix.
Derived from document state alone, it holds across restarts and writers;
UUID-era IDs sort above `!`. Any other identity stays correct, but the planner
may then delete and reinsert the retained suffix
([#4008](https://github.com/kontourai/station/issues/4008)).

**Callers.** `ProjectTaskRoomRuntime.editPlan()` and `publishAgentDocumentEdit()`
use this capability on the server. Browser edits receive an opaque intent ID
and digest plus text/selection preview, never atoms, operations or a writer
grant. The runtime keeps at most 256 private plans, expires a plan after five
minutes, and settles only its exact scope/principal/digest. If the in-memory
plan is absent, submit can read an already durable matching receipt; it cannot
reconstruct an unsubmitted plan after restart.

**Evidence.** `shared-working-state-editing.test.ts` checks Unicode, exact
preview, byte chunking, insertion ordering, deletion, clone ownership and
selection transforms. `project-task-room-runtime.test.ts` checks the production
server composition; mounted Task editor tests check opaque receipt handling.
Keep those layers distinct when changing planning, retry or browser payloads.


## RevisionEvidenceModule

**Purpose.** [RevisionEvidenceModule](../../src-server/domain/revision-bound-evidence.ts)
freezes a settled `SharedWorkingState` snapshot into an immutable,
content-addressed Station receipt. `revision()` reads a defensive copy;
`resolveEvidence()` and `resolveGateInput()` report `AVAILABLE`, `UNAVAILABLE`
or `UNVERIFIED`. Those names describe binding/availability, not a Surface
assessment, Flow gate verdict, Survey decision or Veritas readiness result.

**Identity and attribution.** Freeze restores the untrusted snapshot through
SharedWorkingState and refuses deferred causal work as `pending_state`.
A required server-owned authority derives actor and correlation from the exact
Project/Task/document scope, shared revision and request identity. Caller
attribution is ignored. The module computes its deterministic identity first;
the authority then attests that exact identity, parents, scope, actor and
canonical payload. The attestation cannot change the revision ID. Parents and
proposed-change before/after pairs must have the same scope.

`resolveProposedChange()` uses an injected lookup of the existing change owner;
it does not create a second change lifecycle. Without that lookup it returns
`UNVERIFIED`. The production room bridge currently supplies attribution only
and exposes no proposed-change resolution operation.
With the lookup present, it checks canonical decision shape, transitive ancestry,
exact correlation and snapshot content. Its diff preserves the owner's supplied
snapshots/hashes rather than inventing another hash convention.

**Persistence and limits.** Defaults admit 256 revisions, a 4 MiB portable
bundle, 512 KiB snapshots, 256 KiB text and 768 KiB records; identifier, label
and attestation sizes have separate limits. Import checks entry count before a
cycle-safe escaped-JSON byte traversal, then validates identity, restored state,
parent closure, scope and every authority binding as one batch. Arrays/objects
and nested byte budgets are bounded, including sparse arrays and surrogate
escaping; element and member counts are bounded by the byte budget itself, not
a fixed count (a 4,096-element cap refused Task documents of more than 4,096
atoms, [#4007](https://github.com/kontourai/station/issues/4007)). The room

working-state worker applies the same per-document bounds before it commits a
write (`revisionEvidenceAdmission`). A Task document uses run snapshots, admits
a 12,000-character proposal brief, and compacts deleted ranges while retaining
operation identities and scalar anchors. Runs make the 256 KiB visible-text and
768 KiB record limits reachable; the worker checks both alongside the 512 KiB
snapshot limit, reserving 16 KiB in snapshot and record budgets on inserts for
deletions. About 180 B of metadata per small save gives a document roughly 2.5–3k
lifetime saves before explicit `document-full`, depending on text and fragmentation.
Ordinary saves replace an unclaimed full-snapshot candidate. Task Review claims
the exact revision before creating a plan anchor; only requested references consume
the shared 256-receipt / 4 MiB ledger. A full ledger refuses new references; a
deterministic freeze refusal releases the unmarked claim so later saves can
replace the candidate. See the [freeze policy](../decisions/revision-evidence-freeze-policy.md).
Missing compatible attribution is `attribution_unverified`; a portable

file alone grants no trust. Returned records, exports and projections are cloned.

[EventStore](../../src-server/services/orchestration/event-store.ts) composes the
[SQLite persistence adapter](../../src-server/services/orchestration/sqlite-revision-evidence-persistence.ts).
It preflights count/text/byte limits before 32-row restore pages. A validated
ledger digest is rechecked under `BEGIN IMMEDIATE` before batch persistence;
a stale witness/response-loss path gets one bounded retry. SQLite
write batches use a temporary zero busy timeout so a room worker awaiting
main-thread approval cannot stall that thread. A contended freeze retains its
publication outbox; a later person or agent save drains and retries once on
`revision-publication-pending`, with current authority rechecked.
Proposal seeding also rechecks its empty-document precondition inside the worker
transaction, including retries.
Current persisted reads refresh canonical truth. Registration precedes callback-bearing restore,
and lifecycle generations fence every external callback and successful
projection so reentrant close cannot refill or disclose a closed module's cache.

**Production connection.** [ProjectTaskRoomRevisionEvidenceBridge](../../src-server/services/orchestration/project-task-room-revision-evidence-bridge.ts)
uses bounded freeze grants and domain-separated EnvironmentSecurityService HMAC
attribution in the personal Task room. A consumer requests a specific working
revision; the worker claims it durably before the bridge freezes that exact
private snapshot and publishes a scope-bound revision link. A save alone does
not request evidence. Unknown freeze failures retain the recovery obligation.
Its reader omits full snapshots and attestations; it is not a general ledger
CRUD/import endpoint. Room shutdown closes the bridge before EventStore.

[Domain tests](../../src-server/domain/__tests__/revision-bound-evidence.test.ts),
[SQLite tests](../../src-server/services/orchestration/__tests__/revision-evidence-persistence.test.ts),
and [room composition tests](../../src-server/services/orchestration/__tests__/project-task-room-revision-evidence-bridge.test.ts)
cover identity, authority, bounds, restart, witness races, corruption and
reentrant close. Keep this receipt owner separate from mutable buffers, text
convergence and downstream verdict semantics.


## ActionOperationModule

**Purpose.** [ActionOperationService](../../src-server/services/operations/action-operation-service.ts)
adds a small durable Activity record around an existing operation. Tasks,
Sessions, runs and domain receipts still own the work itself. The service
provides creation, revision-checked update, authorized get/list/watch and a
cancellation interface. Records use typed domain references/re-entry targets
and bounded progress, with account and optional machine/Session scope.

**Storage and observation.** FileActionOperationStore locks the existing JSON
path, reads inside that lock, derives a cloned ledger and atomically publishes
before returning. There is no process-local authoritative ledger cache.
Defaults allow 25 active rows, 25 retained terminal rows, 50-item pages and a
512 KiB store. List ordering follows creation; watch ordering follows
actor-visible changes. This prunable Activity ledger is not an execution or
evidence archive.

Authorized reads can persist a stale-operation progress change: after 30 minutes
without an update, an active visible row receives `reconciliation-required`
and a new revision/change sequence. It does not become failed merely because
it is old. This is durable observation maintenance, not a purely in-memory
projection. Store/schema failures do not become an empty trusted history.

**Cancellation and active callers.** A supported cancellation needs an adapter
for the exact domain kind and only becomes cancelled after that domain reports
its durable result. A concurrent completion is reread inside the transaction.
The current [StationRuntime composition](../../src-server/runtime/bootstrap/station-runtime.ts)
supplies no cancellation adapters, so its tracked operations declare cancellation
unsupported; the generic interface is not a working universal stop button.
Runtime passes one service to authenticated routes, conversation fork, attached
Session handoff and fleet observation. [Request authority](../../src-server/services/operations/action-operation-authority.ts)
derives the account/machine scope and current Session-read check.

[FleetDispatchActionOperationObserver](../../src-server/services/operations/fleet-dispatch-action-operation-observer.ts)
starts from exact authorized account/Session/correlation identity. The active
row does not yet have a routing receipt; settlement adds the sealed receipt ID
before terminal publication. [Tracking helpers](../../src-server/services/operations/action-operation-tracker.ts)
use stable handoff identities and catch observation-storage failures so those
failures do not replace the wrapped domain result. The SDK/Monitoring UI consume
these browser-safe records, not the private file store.

The [Monitoring section](../../src-ui/src/components/action-operations/ActionOperationsSection.tsx)
keeps platform actions separate from filtered sessions: operation records have
account and optional machine/Session scope, without the Project or client-origin
attribution those filters need. Its disclosure shows running and attention counts,
opens for work needing attention, and keeps recent history collapsed separately.
Terminal operation status owns the outcome text; retained progress does not make
a succeeded, failed or cancelled operation read as still working. Active
`reconciliation-required` operations remain visible as needing attention.

[Service tests](../../src-server/services/operations/__tests__/action-operation-service.test.ts),
[tracker tests](../../src-server/services/operations/__tests__/action-operation-tracker.test.ts)
and [fleet-observer tests](../../src-server/services/operations/__tests__/fleet-dispatch-action-operation-observer.test.ts)
cover concurrency, authorization, publication faults and cancellation races with
fixtures. Do not add caller-created rows, arbitrary URLs, global watch cursors
or claims that an Activity status independently proves the underlying work.


## OperationalEventOutbox

**Purpose.** This is a durable journal for operational facts, separate from
chat's orchestration-event stream. `append(envelope)` returns `appended`,
`duplicate`, `rejected`, or `unavailable`. The separate reader's
`readAfter({ afterJournalSequence, limit })` returns an ordered page, its
retention gap when applicable, or a typed rejection/unavailability.

**State and boundaries.** The [outbox](../../src-server/services/operational-events/operational-event-outbox.ts)
validates and clones the registered envelope and rejects ephemeral delivery.
Its [SQLite adapter](../../src-server/services/operational-events/sqlite-operational-event-outbox.ts)
uses the existing EventStore database. SQLite assigns `journalSequence`;
a producer's own `sequence` is not this cursor. Event-ID tombstones survive
payload pruning and restart, so reuse of an ID is a duplicate rather than a
second append. This is identity deduplication, not a promise that two payloads
with the same ID are compared as equal.

The default window retains the newest 1,000 payloads; identity tombstones are
not pruned with that window. Reads default to 100 and admit at most 1,000 rows.
Bounds and rows come from one SQLite snapshot. Reads recheck stored identity,
payload size, JSON and the full envelope schema. Corruption produces
`unavailable`, not a trusted partial page. An old cursor receives the earliest
available sequence as an explicit gap. Append and consumer-specific gap facts
commit together before old payloads are removed; post-commit ambiguity uses
exact readback rather than blindly appending again.

**Current callers and evidence.** [EventStore](../../src-server/services/orchestration/event-store.ts)
exposes separate publisher and reader capabilities. The production publisher
in [StationRuntime](../../src-server/runtime/bootstrap/station-runtime.ts)
currently records `ready` and `stopping` lifecycle facts. The registry also
admits a Workspace Pane lifecycle type, but a declared type does not establish
a production producer. A successful append wakes the internal EventBus;
listener failure cannot change its durable result. The
[general event route](../../src-server/routes/orchestration/events.ts) does not
broadcast the scoped operational-event channel.

[Outbox tests](../../src-server/services/operational-events/__tests__/operational-event-outbox.test.ts)
exercise real SQLite validation, deduplication, retained identities, readback,
corruption and replay bounds. Keep persistence before notification and keep
the reader's gaps visible. The journal is not an in-memory EventBus history or
a guarantee that a subscriber processed a fact.


## OperationalEventDelivery

**Purpose.** Delivery turns the operational journal into a durable cursor and
retry stream for one declared consumer. `EventStore.openOperationalEventConsumer(config)`
returns a private capability with `claim()`, `deadLetters()` and `close()`.
A claimed event carries a stable idempotency key and attempt; only that claim
can acknowledge it, request a retry or dead-letter it. Gap acknowledgement is
a separate opaque capability, not an arbitrary cursor setter.

**State and boundaries.** The [consumer owner](../../src-server/services/operational-events/operational-event-delivery.ts)
validates the consumer ID, up to 32 event types and up to eight required scopes.
Reopening an ID with different normalized policy conflicts. The
[SQLite adapter](../../src-server/services/operational-events/sqlite-operational-event-delivery.ts)
checks those policy rows and claims/advances under `BEGIN IMMEDIATE`. A gap is
recorded only for pruned events matching that consumer's type and scope filter;
nonmatching history does not manufacture a gap. Claimed envelopes are checked
again before exposure.

Each capability has a process/birth owner. A live or unprobeable owner remains
fenced; a dead or explicitly closed owner can be reclaimed. Retry starts at
one second and doubles, capped at 60 seconds. At most five delivery attempts
are admitted; the next eligible reclaim after exhaustion dead-letters instead
of invoking a sixth attempt. The first settlement intent fixes its action,
receipt identity and retry time, so retrying a storage failure does not change
the intended result. A transaction receipt preserves exact readback across
commit ambiguity and temporarily fences another claim until resolved.

The store admits at most 64 consumer identities and retains the newest 100
dead letters per consumer. Closing releases process ownership; it does not
delete the persisted consumer policy. Neither payload pruning nor delivery
cleanup discards the outbox's event-ID tombstones.

**Current callers and evidence.** [EventStore](../../src-server/services/orchestration/event-store.ts)
composes and tracks these capabilities over its existing database. The active
[subscription registry](#operationaleventsubscriptions) wraps them for installed
plugin observers; registration is no longer merely future work. HTTP, SDK,
CLI and plugin callbacks do not receive a raw consumer or settlement methods.

[Delivery tests](../../src-server/services/operational-events/__tests__/operational-event-delivery.test.ts)
cover real SQLite filtering, contention, process death, post-commit readback,
retry exhaustion, gaps and capacity. Subscriber effects are at-least-once:
a crash after invocation but before settlement can repeat the same event.
Consumers must deduplicate its stable key. Do not replace this journal with an
in-memory retry queue or silently skip a relevant retention gap.


## OperationalEventSubscriptions

**Purpose.** A subscription combines a declaration, host policy and an observer
without giving the observer delivery authority. The
[registry](../../src-server/services/operational-events/operational-event-subscriptions.ts)
returns `dispatchOne()` and `close()`. Observer input contains a selected
projection, stable idempotency key, attempt and AbortSignal—not a claim,
cursor, gap acknowledgement or database handle.

**Authorization and projections.** Admission snapshots the declaration and
host authorization. Policy is checked again before claiming and immediately
before invoking. A changed consumer/projection or denial retires the
subscription. Unavailable policy before claiming performs no claim; if the
second check becomes unavailable after claiming, that claim schedules a retry
without invoking the observer. Analytics declarations require redacted
identity/type/time metadata without payload, scopes or correlations.
Sandboxed-plugin declarations require metadata without payload; an authorizer
cannot widen either class to a full envelope. These are API projection rules,
not a process sandbox.

**Delivery and recovery.** One subscription dispatches at a time, with a
maximum 30-second observer deadline. Accepted results acknowledge; explicit
retry or thrown observers schedule a durable retry; rejection or malformed
outcomes dead-letter. Close before invocation records a pre-invocation retry.
Timeout or close after invocation fixes a dead-letter settlement. Storage
uncertainty retries that settlement, not the observer. An abort-ignoring Promise
keeps this subscription busy and its owning registry/EventStore close pending
until it settles. This fence is local to that owner: after the terminal
settlement, a separately opened registry for the same consumer can claim the
next event while the first observer is still running. It is not a global
execution lock across registries. A process crash can also redeliver an
unsettled event, so observer effects must use the stable idempotency key.

Retention gaps remain visible, and subscriber code cannot acknowledge them.
`close()` reports `closed`, `pending` or `unavailable`; callers must honor that
result before treating replacement or shutdown as complete.

**Active composition.** [StationRuntime](../../src-server/runtime/bootstrap/station-runtime.ts)
starts [PluginOperationalEventSubscriptionService](../../src-server/runtime/plugins/plugin-operational-event-subscriptions.ts).
It reads installed manifest declarations, checks the current artifact and
`plugin.server`/`events.subscribe` grants, and additionally requires
`events.read-payload` for an envelope. It derives the consumer identity from
the plugin/subscription identity and gives each subscription its own dispatch
queue. Install/update/removal/grant events reconcile that set. Replacement
quiesces subscriptions before server modules and releases those barriers in
reverse order after publication or rollback. Other declaration classes are
supported by the registry contract; this is the current production registrar.

[Registry tests](../../src-server/services/operational-events/__tests__/operational-event-subscriptions.test.ts)
and [plugin composition tests](../../src-server/runtime/plugins/__tests__/plugin-operational-event-subscriptions.test.ts)
cover authorization, projection, revocation, settlement, observer fences and
replacement. They do not establish arbitrary plugin cooperation or exactly-once
external effects. Keep grants with the host and keep unresolved close results
visible.


## KnowledgeSourceObservation

[The observation
policy](../../src-server/knowledge-store/knowledge-source-observation-policy.ts) and
[exact source route](../../src-server/routes/knowledge/knowledge-source-routes.ts) let
the local operator inspect one canonical record without read repair or invented learning
state.

**Intent and Interface.** The existing `KnowledgeStoreProvider` owns
`observeExactRecord(rootId, recordId, authority)`. It defaults to `restricted` and
admits only an exact target approved by its constructor-captured host policy, rechecked
before file access and before returning content. Caller-supplied booleans,
principal-shaped objects, localhost, and registry membership do not confer access. The
runtime captures a personal-root policy requiring a real middleware-bound local-operator
Request: an internal principal or a credential with home possession. It also requires
personal runtime/request context, current credentials and route scope, an exact route
target, and the matching registered root incarnation. The source-observation GET and SDK
query feed the Memory record browser's optional host action and source-only dialog. No
project-root authority or ordinary-get fallback is inferred.

**Contract.** The first slice supports only registered built-in `kit-default-store`
roots and exact path-safe record IDs, not alias/prefix resolution.
`FileStorageAdapter.observeKnowledgeStoreRoots()` reads bounded registry bytes without
repair or bootstrap. A separate construction-free observation port inside
`KnowledgeFileTransactions` shares the writer's journal/lock identity rules. It opens no
journal/lock payload, acquires/reaps no lease, launches no process, and writes no data,
events or indexes. Any observed transaction artifact, unsafe path, corrupt data,
detected replacement, or exceeded budget refuses the read. Every existing ancestor and
leaf identity is checked; leaves must be regular, single-link files, opened
no-follow/nonblocking and read with a fixed byte budget. The shared YAML codec applies
parser depth/alias/merge limits; bounded schema validation checks exact filename/id
before projecting only source fields.

**Truth boundary.** Before/after checks are not an atomic filesystem capability or
snapshot; an intervening transaction may start and finish between checks. Every result
therefore declares `consistency: non-atomic`, unknown transaction state and unknown
owner revision. Its content digest/time describe Station's observation, never owner
revision, commit proof or mutation CAS. Record type/provenance/status retain published
meanings; absent status stays absent. No source text becomes instruction, candidate,
approval, activation, deployment scope, evaluation or effect evidence. Unsupported,
restricted and unavailable outcomes carry no record identity or payload.

**Seam and tests.** Real registry → provider → canonical-file proofs live in
`knowledge-record-observation.test.ts`; actual writer lock/journal interoperability and
a real FIFO swapped at native open live in
`knowledge-record-observation.process.test.ts`. Only synthetic disposable fixtures are
used. Windows FIFO behavior is explicitly not verified. The public
LearningSourceObservation shape is explicitly source-only and does not populate the full
LearningReviewProjection below. Production-constructor/authenticated-route proofs are in
knowledge-source.routes.test.ts; managed-browser desktop/mobile viewport and
replacement-root acceptance is in `tests/learning-source.spec.ts`; this is separate from
physical mobile-device qualification. **Do not reintroduce:** ordinary read-repair under
a read-only name, private Kit imports, raw route-owned file reads, inferred learning
lifecycle, caller-created authority, unbounded scans, or an atomicity claim based on
absence of a journal.

## LearningReviewProjection

[The learning-review contract](../../packages/contracts/src/learning-review.ts)
keeps source, candidate, evaluation, decision, activation, effect and retirement
separate. [LearningReviewService](../../src-server/services/learning-review/learning-review-service.ts)
projects Knowledge Kit's public revisioned records. The
[runtime adapter](../../src-server/runtime/learning-review-runtime.ts) resolves
canonical standing Task records and rated responses, rechecks exact source
versions and Project access, and supplies approved active revisions to both Task
brief consumers. Station retains no parallel lifecycle index.

[Project routes](../../src-server/routes/projects/learning-review-routes.ts)
derive authority from the operator request. Intent JSON cannot supply actor,
scope or decision capability. The immutable Project header is a currentness
precondition, never authority. Guarded release and SDK cache keys also bind the
Project incarnation and host authority.

The [mounted panel](../../src-ui/src/views/learning-review/LearningReviewPanel.tsx)
is an off-by-default personal POSIX preview in Sources. It retains explicit
unsupported, restricted, unavailable, corrupt and not-captured states, and exact
owner receipt references. Approval does not imply activation; activation
registers guidance, rather than installing or deploying an asset. Empty effect
observations do not become success. A source without an owner-captured timestamp
stays not-captured. Retirement stops future context contribution while retaining
history. The private file adapter's host trust boundary is not hostile-same-UID
isolation.

The real owner/runtime integration test, route tests, SDK tests and component
tests own distinct persistence, authority, transport and presentation checks.
They do not establish live owner publication, provider consumption, causal
improvement or human usability. See [bounded agent work](../guides/agent-efficiency.md).

## Project Library

[Library routes](../../src-server/routes/projects/project-library-routes.ts)
project uploads from the Project's folder
([ProjectLibraryUploads](../../src-server/services/projects/project-library-uploads.ts))
and kept outputs from [TaskOutputModule](../../src-server/services/projects/task-output-module.ts)
(`listForProject`, `readContentForProject`). Nothing is copied. The
[composer](../../src-server/runtime/routes/runtime-project-library.ts) mounts
nothing on a hosted Station, and every route selects the `project-library`
preview. The station-control side reads the Project recorded on the verified
caller's Session.

## Project working configuration

[ProjectWorkingConfigurationService](../../src-server/services/projects/project-working-configuration.ts)
discovers bounded repository guidance and saves reviewed Project defaults. The
[runtime owner](../../src-server/runtime/project-working-configuration-runtime.ts)
feeds both Task brief callers and the operator Sources routes. Project/root
identity, source digest, review revision and current access fence reads and
writes. Apply never executes commands or grants setup permission. The brief
shares a hard total bound with Task state and approved learning references;
unknown scoped paths remain lazy pointers with omission disclosure. This is
ordinary personal-host functionality; unreviewed Projects skip source discovery,
including Projects without a local repository. Reviewed roots and sources remain
mandatory at model-effect admission.

Promotion preserves the retained no-guidance digest of preview-off Sessions.
This compatibility applies only while no configuration has been reviewed; new
reviewed guidance, learning changes and Task incarnation changes still refuse an
older execution. Personal Device callers follow the ordinary personal Project
rule; account-bound callers still require current Project read membership.

## Context compaction and Project supervision

[ContextCompactionService](../../src-server/services/orchestration/context-compaction.ts)
composes persisted threshold policy, confirmed generation observations, bounded
summary generation and the existing durable context boundary. Summary/Task-state
cold starts cut native and canonical model history while retaining the original
transcript. The private history companion suppresses automatic whole-namespace
Knowledge/RAG injection after that boundary; ordinary interactive continuation
keeps its existing policy. Engine-owned compaction and unknown capacity cannot
become Station automatic-compaction evidence.

[ProjectSupervision](../../src-server/services/orchestration/project-supervision.ts)
retains opted-in Task incarnations, checkpoints, coordinator generations and
known waits. Reconciliation uses the existing durable inbox and original-key
inspection rather than starting a second agent watcher. Canonical source,
current authority, capacity and uncertainty remain admission gates. Neither a
heartbeat nor idle time proves objective progress. See the
[operator guide](../guides/agent-efficiency.md) for scope and evidence limits.

## PluginCompositionModule

[PluginCompositionModule](../../src-server/services/plugins/plugin-composition.ts) is a
retained server-side composition mechanism, with fixture callers and no production
profile loader or activation route. Its guarantees describe the injected authorities
below, not the current global plugin provider registry.

**Intent and Interface.** `createPluginCompositionModule()` accepts one named Project-
or Agent-scoped profile and publishes a generation only after every selected
contribution has been authorized and staged. Contribution-instance identity binds
profile, scope, plugin, contribution, and local instance while configuration has a
separate content digest, so reconfiguration preserves identity without sharing state
across scopes. `inspect(scope)` projects active, pending, failed, and explicitly
shadowed contributions without exposing staged handles or disposer authority.

**Contract.** Each capability has one selected provider; multiple implementations
require an explicit selection and remain visible as shadowed. Exact-version dependency
edges are resolved inside one profile scope, topologically staged, and rejected before
activation for cycles, incompatible versions, duplicate local instances or plugin
contribution identities, invalid selections, or cross-scope references.
`station.identity`, `station.authorization`, `station.evidence-admission`,
`station.receipts`, and `station.event-store` are fixed host authorities and cannot be
provided by a profile. One whole-plan authorization lease binds every selected
declaration to its exact plugin owner, installed generation, and host staging factory; a
missing, mismatched, malformed, or stale binding cannot stage or publish. Host
capability wrappers preserve their original receiver. The prior generation remains
active through staging. Every staged handle receives a unique host-owned occurrence
lease, and the Module fences all prior or rollback occurrences synchronously before any
disposer begins. A failed stage, malformed-but-disposable stage result, or changed plan
lease reverses acquired handles, while a successful stage publishes the next generation
synchronously before retiring the prior generation in deterministic reverse dependency
order. Shared handle or disposer identities cannot be claimed by a second scope, so
retiring one Project cannot cross-dispose another Project's occurrence. Every selected
contribution remains visible after whole-plan refusal or rollback. Disposal is
deadline-bounded; an unresolved disposer remains visible by exact generation and
instance, and that identity cannot be reused until settlement. Activation attempts
serialize per scope and release their chain on settlement. Retained scopes are bounded;
`retire(scope)` closes a scope, disposes its active generation, and releases its
retained state when no disposal fence remains.

**Seam, Implementation, callers, and tests.** This retained #1362 component is
server-internal and composes one whole-plan authorizer whose granted lease carries
host-owned installed-contribution factories; it adds no manifest field, persistence,
route, SDK, CLI, UI, provider registry, hook registry, or Session override. Those later
adapters must stage behind this generation boundary rather than registering directly.
Focused proof lives in
`src-server/services/plugins/__tests__/plugin-composition.test.ts`, covering scope and
occurrence isolation, owner-qualified bindings, exact authorization outcomes, stable
identities, dependency restoration, cycle/version/scope refusal, shadowing, fixed
authorities, atomic rollback, synchronous fences, reverse disposal, live fences,
shared-handle refusal, and concurrent activation ordering. **Do not reintroduce:**
mutable global registration, plugin-owned generation numbers, implementation-only
factory lookup, per-contribution authorization snapshots, implicit provider choice,
cross-scope lookup, replaceable trust authorities, disposal in dependency order, or
staging that mutates the active generation.

**Admission and retirement receipts.** A retained-scope capacity refusal returns a
transient inspection of the requested selected and shadowed contributions, with
`scope-capacity` on blocked selected rows, without retaining another scope or invoking
the authorizer. Retirement remains `pending` while lifecycle or disposal fences survive,
including failed disposers; only settled cleanup reports `retired`. Queue admission
bookkeeping settles before that completion receipt becomes observable, so freed capacity
can be reused immediately unless a queued successor already owns it.

**Authorization cleanup custody.** Every owned authorization release uses one memoized
actual operation, including published generations, missing bindings,
recognizable-invalid grants, late authorization, and rollback. A bounded wait does not
erase that obligation: `authorization-release-pending` or `authorization-release-failed`
remains inspectable, retains scope admission, and keeps retirement pending until actual
release succeeds. Published contributions remain available during this cleanup debt.
Rollback releases only after all owned disposers settle successfully; unleased denial
creates no release obligation. Public fence lists are snapshots, and simultaneous
release/disposer failures remain separately visible.

Empty profiles still pass through whole-plan authorization and can retire a prior
generation. With no selected contribution, retained authorization or release debt is
projected in `inspection.scopeLifecycle` with its exact scope generation, status, and
reason; contribution rows and `liveFences` remain contribution-only, never synthetic
placeholders. Late authorization hands that scope diagnostic to the actual release
owner, and it disappears only on proved settlement. Configuration validation checks
remaining structural key/node capacity before sorting object keys or collecting array
descriptors, including extra array properties; accessors, symbols, and non-data
structures remain refused.

**Captured authority, bounded configuration and disputed resources.** Construction
captures the exact data-method authorizer and original receiver, including prototype
methods, without executing accessor capabilities or unrelated getters; later
options/method replacement cannot change the trust authority. Configuration
canonicalization counts JSON-escaped UTF-8 bytes incrementally before sorting keys or
allocating a complete serialization, including punctuation, control escapes and lone
surrogates. Oversized configuration is not retained; bounded declaration metadata still
projects every selected contribution on refusal. Structural/malformed-profile refusal
remains separate. Intrinsic own-key enumeration and hostile synchronous Proxy traps are
not preemptible by these data bounds.

An exact handle already in host custody is borrowed, not a newly acquired resource: a
late borrowed return completes its staging obligation and releases only that plan's
lease after all earlier rollback settles. A distinct handle sharing an owned disposer is
different. Its real handle/capability, exact handle identity, and whole-plan
authorization remain retained with `staged-resource-conflict`; admission and retirement
stay pending. The active owner's occurrence is neither fenced nor disposed by that
conflict. A separate disputed-disposer reservation survives retirement of the original
active claim, so fresh handles cannot adopt that cleanup function while disputed
resources remain. Retirement of the original disposer owner does not silently authorize
cleanup or adoption of the disputed resource. This tracer has no separate recovery
authority for that case and must not manufacture cleanup success.

Late null/undefined/primitive returns settle the no-returned-handle obligation, just
like rejection, without releasing ahead of earlier rollback or actual lease cleanup.
Invalid object/function returns are not proof of absence: ordinary and late paths retain
the actual opaque value, its identity and lease with `staged-resource-ambiguous`,
without invoking unknown cleanup capabilities. Recognizable disposers still follow
normal rollback; disputed identities retain their separate fences. Retained ambiguous
resources remain bounded by the existing per-scope admission gate and cannot be silently
adopted by a later scope.

## PluginGrantReconciliation

[Grant reconciliation](../../src-server/services/plugins/plugin-grant-reconciliation.ts)
updates runtime contributions after a permission decision. [Plugin
routes](../../src-server/routes/plugins/plugins.ts) compose its real module,
subscription, provider and connection adapters.

Whole-registry reloads capture their candidate resolution, registry epoch, and complete
home-bound grant-state fingerprint under one grant read lease. That lease is released
before importing plugin code. Publication checks the captured grant fingerprint again
under the ordinary grant publication lease before any registry mutation, including empty
generations and absent-plugin-directory clears. A changed grant snapshot refuses the old
reload and retains cleanup ownership of its staged resources; it cannot bump a newly
granted source's generation and strand the newer reconciliation. The fingerprint proves
current state equivalence, not a monotonic grant revision or detection of every
intermediate ABA transition. An unavailable grant store refuses the reload without
inventing an empty authority set.

Provider publication additionally acquires the same cross-process grants-store lock used
by revoke, rebind, approval, and restoration writes. It re-reads effective
`providers.register` under that lock and retains it through the provider registry
commit. The common install/rollback loader and bootstrap/full reload use this same
authority; source and whole-registry generation checks refuse staging superseded during
preparation, and refused adapters retain exact cleanup ownership. Reconciliation
additionally encloses preparation and publication in the installed-content lease. This
orders publication against durable grant writes even before the route resumes to advance
its in-memory reconciliation generation. This does not claim synchronous retirement of
already-published providers in another runtime.

Response-independent reconciliation starts without inherited re-entrant content-lock
context. Its authority-bearing adapters acquire the same actual content mutex for their
complete preparation/publication span. A caller that still owns a live content guard
receives `winding-down` immediately, allowing the consent decision guard to release
without a forced deadline wait; the retained work then owns its own lease. Ordinary
awaited nesting remains re-entrant, and callers outside a live guard retain the fast
completed-response path. This is cooperative, process-local exclusion, not cross-runtime
package coordination or a sandbox for arbitrary plugin background work.

**Intent and Interface.** `PluginGrantReconciliationService.reconcile({ pluginName,
permissions })` converges the runtime generation for one installed plugin after its
durable grant state changes. It returns `completed`, `superseded`, `incomplete`, or
`winding-down` with a stable operation identity and generation; it never rewrites the
grant store.

**Contract.** Reconciliation is serialized per plugin and bound to the exact installed
content generation. A newer revoke, regrant, update, or removal supersedes stale work
rather than letting it publish over the newer generation; the newer operation inherits
the complete pending lifecycle-permission vector, so a disjoint grant change cannot
abandon earlier provider, module, or subscription cleanup. Revoking event authority
first quiesces and closes that plugin's operational-event consumers; revoking server
authority advances the existing module-generation fence and drains active leases.
Provider revocation atomically removes only that plugin's registrations, waits for
provider-adapter retirement, and removes its engine connections while holding both the
exact installed-content lock and provider-generation CAS; a replacement cannot publish
between the final check and connection deletion. Regrant holds the same
content-generation lock through manifest read and provider preparation, then publishes
only while both its reconciliation generation and exact provider-source generation
remain current at the synchronous registry commit boundary before reconciling
connections. Independent cleanup stages continue after a sibling failure and report
their exact bounded stage names. The HTTP response waits for a bounded interval; work
exceeding it stays owned by the service and returns `winding-down` rather than a false
completion. Releasing subscription quiescence is followed by an awaited reconciliation,
so the revoke path never relies only on the EventBus observer. Trusted-approval records
retain the exact reconciliation projection after they become approved, rather than
leaving it only on a transient event.

**Seam, Implementation, callers, and tests.** Runtime route composition supplies the
existing plugin-module quiescence, operational-event subscription quiescence/reconcile,
provider registry, Adapter retirement, and engine-connection Adapters. Both direct
revocation and the distinct-origin trusted regrant path invoke the same service.
Apps › Library renders terminal, winding, and incomplete truth with an actionable
idempotent check/retry path. Adversarial evidence covers drain ordering, disjoint
supersession, stale revoke/regrant generations, content-locked activation,
content-generation replacement, timeout ownership, partial failure, retained consent
projection, durable-write-before-retirement, and truthful HTTP 200/202 projection in
`plugin-grant-reconciliation.test.ts`, `plugin-installation-generation-fence.test.ts`,
`plugin-public-routes.test.ts`, and `plugin-host-approval-routes.test.ts`. **Do not
reintroduce:** grant-route provider mutation, fire-and-forget subscription retirement as
completion evidence, unbounded response waits, source-wide provider clearing,
implementation import outside the content-generation lease, or cleanup that can publish
after its installation generation was replaced.

## PluginCommandEffects

**Intent and Interface.** A plugin command row in the palette is not authority (kontourai/station#1418). `createPluginCommandEffectAdmission().admit()` admits one argument-free `navigate` or `seed-composer` effect for one browser document and returns a receipt whose effect content Station read from the installed declaration. `PluginCommandEffectService` owns the durable ledger in the Station home (`plugin-command-effects.json`): `recordAdmission`, `settle`, `beginWithdrawal`, `withdrawal`, `listWithdrawals`, `listUncapturedEffects`, `awaitWithdrawal`, `resolveWithdrawal` and `abandonEffect`. Wire shapes, including the operational event's data, live in `@kontourai/station-contracts/plugin-command-effect`.

**Contract.** Linearization points (kontourai/station#1419): LP-A is the atomic ledger append of an `admitted` effect, reached only after visibility (an invisible plugin is refused as absent), then inside the plugin content lock the installed artifact, exact generation, declaration, target and requirements (a session the caller can read; Project read authority and Task membership in that Project), a fresh currentness check, for `plugin-server` commands the grants read lease, and finally the request-window check at the append. LP-W is `beginWithdrawal`, called after an authority change is durable and under the serialization admission of that authority uses: uninstall (including owned-dependency removal and install rollback) and install-over inside the install transaction's content locks, the legacy update route inside its content lock, and `plugin.server` withdrawal after the grants write admissions append inside. A plugin has at most one open withdrawal; a later change joins it, so a withdrawal is never refused for capacity, and a change is never vetoed or rolled back by ledger trouble (it reports `commandEffectsUnavailable`). LP-K is the atomic settlement write: first terminal outcome wins, the same outcome is idempotent, a different one is a counted 409 conflict, and a cancel before any admission is kept, never displaced, until no matching admission can still be accepted. LP-C is a ledger read finding a withdrawal with nothing outstanding. `closed-indeterminate` derives only from the withdrawal's own operator resolution. Request identity, cancels and settlement are scoped to the caller's principal and document key. Bounds refuse growth and never evict outstanding effects or open withdrawals; every write is measured with the writer's own serializer, and a ledger at every bound fits under the growth limit. The audit event follows the ledger commit; a crash between them loses the event, not the record. The ledger lock is always taken last.

**Seam, Implementation, callers, and tests.** `routes/plugins/plugin-command-effect-routes.ts` is the HTTP seam; `plugins.ts` composes it with principal resolution, plugin visibility and the `commandEffects` options `runtime-routes.ts` supplies (hosted-deployment check, the runtime operational-event audit publisher, `createPluginCommandRequirementResolver`). Hosted deployments, and a composition without those options, refuse every route; admission, `resolve` and `abandon` also refuse non-person callers. `plugin-install-transaction.ts`, `plugin-lifecycle-routes.ts`, `plugin-public-routes.ts` and `plugin-host-approval-routes.ts` call `withdrawPluginCommandEffects`; lifecycle, install, registry and grant routes call `settlePluginCommandEffectsForResponse`, and `GET /api/plugins/host-approvals/:id` re-reads the withdrawal from the ledger. The UI uses the built-in palette's page-placement path for region-surface destinations and checks the ordinary navigation guard before route destinations; a blocked route settles `aborted` rather than opening an asynchronous confirmation. Ledger invariants, bounds, coalescing, scoping and fault-injected commits are in `plugin-command-effects.test.ts`; the real withdrawal paths against forced interleavings are in `plugin-command-effect-lifecycle.test.ts`; dependency capture is in `plugin-install-transaction.test.ts` and `plugin-managed-dependencies.test.ts`. **Do not reintroduce:** a palette row or cached intent as effect content, an audit event as the admission record, eviction of outstanding effects or unexpired cancels, a second open withdrawal per plugin, a lifecycle change refused because its withdrawal could not be recorded, a withdrawal reported complete without settlement proof, or a lifecycle response that waits while holding a plugin lock.

## RegistrySupplyChainPolicy

[Package verification](../../src-server/services/plugins/registry-supply-chain.ts) and
[acquisition receipts](../../src-server/services/plugins/registry-acquisition.ts)
connect the host's registry policy to the source bytes reviewed for installation.

**Intent and Interface.** `verifyRegistryPackage()` checks the source digest and
validates a declared or required Ed25519 signature against host-selected keys.
`registry-acquisition.ts` binds a configured profile's result to the applied policy
epoch and exact signing principal, or an explicit unsigned result when that profile
permits one. Public Node leaves own the canonical source-tree digest and signature
payload; the server keeps installed-root resolution in its existing wrapper.

A registry without a matching applied profile can take the compatibility path only
without a supplied claim or retained trust receipt. A claim with no policy is refused;
an existing verified installation cannot silently lose its trust continuity. Registry
discovery alone does not mean a package was signed.

**Contract.** Preview and the central installer obtain a fresh coherent host-provider
observation. Root and dependency consent carry an opaque trust revision. The existing
selected-generation journal binds the activation receipt digest; aliases cannot
authenticate or remove this binding. Exact replay remains supported, while changed
source/claim/key/policy continuity refuses with retained data. Offline recovery reuses
captured built bytes and original verification under the same policy, never a new
registry lookup. Source-tree and installed-artifact digests are distinct. Local
ready/pending/MCP admission checks the authoritative applied epoch; a candidate edit
alone is not completed withdrawal, and no check claims to terminate started effects.

**Seam, implementation, callers, and tests.** Runtime configuration publication,
registry resolution, preview/install/dependency/recovery routes, provider preparation,
and EventStore custody compose these owners. Signed graphs, alias/receipt loss, offline
recovery, stale preview, signing-key rotation, provider cleanup, and pinned-provider
startup are exercised by the registry policy, installer, loader, and cold-start tests.
The older alias-pin/LKG helper remains compatibility/tracer code, not the production pin
authority; its `invalidateExistingGrants` flag alone does not establish
signing-principal continuity. See [Applied registry trust
policy](../design/registry-trust-policy.md) for the supported profile and explicit
hosted/migration limits. **Do not reintroduce:** registry-supplied trust anchors, alias
authority, content-only signer comparisons, unchecked legacy dependency builds,
synchronous remote-cache revocation claims, or direct live-tree rollback.

## ReviewEvidenceModule

**Purpose.** [ReviewEvidenceModule](../../src-server/services/evidence/review-evidence-module.ts)
runs a review of one immutable Git base/head range and records attributable
findings. A caller supplies a request ID and one to eight reviewer declarations,
or requests server-owned Repo Map selection. Status/read/list are durable
projections. A completed request means the review workflow produced its receipt;
the receipt can contain failed reviewers and is never itself a gate verdict.

**Selection and execution.** The host resolves Agent identities, rejects
self-review/duplicate reviewer Agents, and pins refs such as `HEAD` before opening
the workspace. Unavailable Repo Map selection records `not-verified` before
allocating a workspace/executor. The current
[runtime composition](../../src-server/runtime/routes/runtime-routes.ts)
uses [OrchestrationReviewExecutor](../../src-server/services/evidence/orchestration-review-executor.ts)
with Codex. It checks the engine's native read-only declaration and injects
server-only review isolation at Session start and turn dispatch; orchestration
maps that to read-only sandbox/never-approve settings. Caller input cannot
supply that internal isolation field. Distinct Agent identities and these
settings do not prove independent reasoning or a correct finding.

A durable prepared/invoking record precedes execution. The same request ID joins
in-flight work or returns its existing status; possible invocation is not
replayed after response loss or dead-owner recovery. Reviewer timeout, malformed
output and failure are recorded explicitly, not converted to a clean review.
Finding validation checks schema and the exact file/line in the reviewed Git
head. Confidence and `reproduced`/`reasoned-from-code` are reviewer declarations;
this parser does not independently verify a reproduction command receipt.
Delta mode follows bounded receipt ancestry and checks that each claimed finding
is assessed exactly once.

**Storage and cleanup.** [GitReviewWorkspaceSource](../../src-server/services/evidence/git-review-workspace-source.ts)
serializes detached workspaces and defaults to eight retained workspaces. Git
location checks read exact blobs and reject symlink entries. Review and Session
worktree creation run against the repository configuration copy Station judged.
Before that copy is removed, creation validates the new directory and Git
registration, then settles the workspace's `.git` pointer to the canonical
registration through its checked file handle. A symlink, hard-linked pointer,
changed identity, or inconsistent registration refuses creation and preserves
the created workspace for inspection. This retains the path-swap limitations
of the repository admission boundary.
[FileReviewReceiptStore](../../src-server/services/evidence/review-receipt-store.ts)
owns request and content-addressed receipt publication under Project filesystem
authority. Default per-Project receipt capacity is 256; protected evidence is
not silently pruned to admit another request. Aggregate reads cap the Project
inventory at 256 and materialize the newest 512 receipts. They may repair the
reference index under its lock. Unreadable/contended Projects are reported;
a missing workspace contributes no receipts rather than proving it has none.

A definitive start refusal with an exact persisted rejection receipt can release
the workspace. If the start was accepted but the receipt is unavailable, the
executor attempts bounded Stop only for the exact Session returned by the
dispatch owner. Confirmed Stop permits release. Unknown Session identity,
failed shutdown and a Stop that exceeds the cleanup deadline retain the
workspace. A repeated review request returns its original recorded cleanup.

**Task association.** [TaskCodeReviewModule](../../src-server/services/evidence/task-code-review-module.ts)
projects the submission owner's server-derived Task/Project incarnation binding.
The association is published with request admission, before reviewer invocation;
it is not guessed from titles, commits or receipt content. Requests retain the
original Project ID and creation time as equality preconditions. Recreating a
Project with the same slug and checkout cannot rebind a saved request.
Receipt publication retains the admitted storage identity and rechecks authority
at commit. Project and aggregate readers keep Task-associated evidence behind
the same personal-only boundary; delta ancestry cannot drop that association.
The personal-host [Task code-review routes](../../src-server/routes/evidence/task-code-reviews.ts)
recheck current Task authority and keep checkout observation, revision freshness
and reviewer outcomes separate. The [Overview panel](../../src-ui/src/views/task-workspace/TaskCodeReviewPanel.tsx)
uses Project-scoped SDK queries and preserves the original request across response
loss. Task checkout facts do not prove placement parity for independent room requests.

**Consumers and evidence.** API, SDK client, CLI and station-control MCP share
`REVIEW_EVIDENCE_OPERATOR_SURFACE`. Project Review UI uses that client; the old
global Review Queue is not its current route. SDK submission has a 30-second
transport bound and recovers/polls by request ID, respecting caller cancellation.
[Flow attachment](../../src-server/services/evidence/flow-review-evidence-attachment.ts)
uses `station.review-findings` with status `unknown`, never pass/fail/approval.

[Module tests](../../src-server/services/evidence/__tests__/review-evidence-module.test.ts),
[executor tests](../../src-server/services/evidence/__tests__/orchestration-review-executor.test.ts),
Git/store/route/SDK tests and the caller uncertainty probe establish specific
contracts. No live reviewer or native sandbox was exercised by this documentation
review. Keep model assertions, validated locations, execution evidence and gate
decisions distinct.


## VerificationCoordinator

**Purpose.** [coordinateVerification](../../scripts/lib/verification-coordinator.mjs)
coordinates a named verification lane across worktrees on one host. It can
execute, join or reuse matching work and return rejected/cancelled/timed-out
outcomes. `verificationStatus()` projects host scheduling state;
`explainVerification()` shows the request, lane, receipt destination and status.
Callers use these operations rather than mutating leases or output ownership.

**Identity and admission.** [Request identity](../../scripts/lib/verification-request-identity.mjs)
owns coordinator roots, request/output/receipt paths and execution-equivalence
keys. [Request context](../../scripts/lib/verification-request-context.mjs)
validates lane/time/capacity, binds revision/worktree and exact Node/npm toolchain
provenance, and checks a submitted request at admission. Once admitted, an
owner executing a lane, or each full-regression phase, first takes a
[host heavy-check slot](../guides/testing.md#host-heavy-check-slots) and runs its
children under it. Reuse and join take none. Provenance is checked
again before execution and each non-reused completion phase. A same-name lane
or green sentinel alone is not reusable evidence.

[Lease ownership](../../scripts/lib/verification-lease-ownership.mjs) owns atomic
lease changes, exact process liveness, output fences, cleanup/recovery and
finished-lease retention. [Admission](../../scripts/lib/verification-admission.mjs)
applies weighted/FIFO/host-pressure rules through that capability; it cannot
execute commands or publish receipts. Host verification pressure is separate
from the product's diagnostic CPU posture and cold-start lease.

**Execution, reuse and publication.** [Completion phases](../../scripts/lib/verification-completion-phases.mjs)
validate checkpoints and run ordered full-regression phases without taking a
second parent lease. Execution lifecycle, terminal-receipt publication, artifact
projection and submission have their own owners. Output remains fenced until
terminal publication and cleanup establish their required facts. Local receipt
reuse normally reads; an invalid reusable-output receipt can instead be quarantined
and replaced with a tombstone under a narrow artifact-mutation fence.
[Fast diagnostics](../../scripts/lib/verification-ci-fast-diagnostics.mjs)
attach changed-test evidence by digest/provenance without scheduling another run.

The [command entry point](../../scripts/run-verification.mjs), submission worker,
stress runner and status CLI compose this interface. The local coordinator
supports diagnostic and explicitly requested completion work; canonical release
promotion evidence comes from the exact-SHA hosted workflow described in
[Testing](../guides/testing.md). Neither a joined run nor a structural gate says
more than its actual selected checks establish.

[Coordinator tests](../../scripts/__tests__/verification-coordinator.test.ts)
and [terminal-receipt tests](../../scripts/__tests__/verification-terminal-receipt.test.ts)
exercise leases, same-worktree coexistence, phase reuse, cancellation, deadlines,
FIFO and publication failures. An import-direction check keeps the extracted
modules from importing the coordinator back; it is a structural check, not
proof of semantic completeness. Keep identity,
lease mutation and receipt construction with their single owners, and do not
bypass an output fence or add recursive command-entrypoint imports.


## RuntimeResourcePostureController

**Purpose.** [Resource posture](../../src-server/services/infra/resource-posture.ts)
separates diagnostic CPU observations from engine-start admission. `observe()`
returns raw busy percentage, sample time/age, logical CPU count and descriptive
healthy/degraded/critical/unavailable classification. Concurrent readers join a
sample; recent readers reuse it. The sampler computes busy time from two
`os.cpus()` snapshots separated by its configured interval.

`reserveEngineStart()` is a different capability: one in-memory lease per
controller instance. It does not sample CPU. An interactive start waits FIFO
for the lease, for at most 60 seconds and up to 32 waiting starts. When the
caller supplies an abort signal, aborting it removes that start from the queue.
Other starts are refused immediately with `resource_engine_start_capacity`
while the lease is held, including while it is handed to a waiting person.

A start for an existing Session derives its intent on the server. A cold
Session's respawn for a `sendTurn` waits only when Station classifies the turn
as a person's (`interactive` dispatch origin); an automatic send
(`/chat/background`, including automatic inbox delivery), Automation, Task,
delegation and unclassified turns keep the immediate refusal. A person
joining an in-flight background respawn that was refused starts again under
their intent. Their Stop cancels a respawn still waiting for the lease, and no
provider start follows. A credential-profile restart takes its intent from the
source turn's recorded `resourceAdmissionIntent`, independently of its actor's
`dispatchOrigin`. An automatic send can keep interactive source attribution
while retaining background admission. Legacy events without the policy field
fall back to origin; unrecognized policy values remain background. The recovery
owner's signal reaches admission and preparation. A credential restart takes
the lease before stopping the current provider, so a queued cancellation or
capacity refusal leaves that provider in place. While a person's
start for an existing Session is queued, its summary carries
`engineStartWait`, published through the session-projection update the
composer refreshes from. The wait clears on admission, cancellation, timeout
or failure. A brand-new Session's first start publishes the same wait on the
authorized `orchestration:engine-start-wait` stream, with a pending-start
identity owned by its authenticated caller and tenant. It grants no Session
read or successful-start claim. The identity remains cancellable through
preparation after admission, then clears when the provider start settles.
The stream rechecks read authority before writing; its unscoped event route
never forwards these statuses. Reconnection and overflow snapshots replace
transient status with current owned starts. A `/chat` request's own signal
never cancels a send Station has accepted.

A pending start binds targeted Stop to its accepted submission key, or to the
recovery source's recorded turn/key. A delayed Stop naming another target does
not cancel the current pending start. Untargeted Stop keeps its existing owner
authorization. Recovered portable starts retain a snapshot of the receiver's
admitted coordinate and recheck the offer after capacity and workspace
preparation, immediately before the provider boundary.

[Engine-start preparation](../../src-server/services/orchestration/engine-start-preparation.ts)
uses the canonical abortable async helper before the provider effect. Stop can
retire the caller's wait, lease and pending identity while a preparation promise
remains unresolved; its late continuation is fenced. Once the adapter is
invoked, cancellation no longer races its result into a pre-start refusal:
possible provider effects retain their normal outcome and uncertainty custody.

Other Station runtimes have their own controllers; this is not the verification
coordinator's host-wide scheduler.

**Composition and limits.** [Runtime initialization](../../src-server/runtime/bootstrap/runtime-initialize.ts)
creates the controller and supplies it to orchestration and the diagnostic route.
[OrchestrationService](../../src-server/services/orchestration/orchestration-service.ts)
holds start leases around the provider boundary. Foreground/delegation/webhook/
recovery composition derives intent; clients do not mint a posture override.
The developer System view reads the diagnostic projection.

Automatic Scheduler fan-out has its own deterministic published ceiling.
Excess initial occurrences are released; retries wait FIFO for invocation
capacity. Manual runs bypass admission but count while active. Neither this
ceiling nor the cold-start lease is a claim that the machine has enough memory
or that a provider will start successfully.

[Posture tests](../../src-server/services/infra/__tests__/resource-posture.test.ts)
and runtime/scheduler composition tests exercise progress at a synthetic
99-percent CPU reading and preserve the product/verification import boundary.
[Capacity tests](../../src-server/services/orchestration/__tests__/engine-start-capacity-recovery.test.ts)
drive first start, respawn, Stop, timeout and credential restart through the
real service and its published projection. The late-Stop cases hold the
production workspace reauthorization boundary after admission.
[Stream route tests](../../src-server/routes/orchestration/__tests__/engine-start-wait.routes.test.ts)
exercise principal isolation, reconnect replay, fresh `/chat` production
composition, accepted-request disconnect and the UI status consumer.
Keep CPU classification observational; do not make high load a hidden product
refusal, require an override token or import verification scheduling into the
application.

Linux user-service boot separately installs the
[workload resource launcher](../../src-server/services/infra/workload-resources.ts)
through the [shared child-process seam](../../packages/shared/src/child-workload.ts).
Owned engines and independent tool/terminal/MCP launches use bounded systemd
scopes outside the control server unit. The resource-posture route adds scope
results and slice memory/pressure accounting without using the CPU sampler as
admission authority. The [development guide](../guides/development.md#linux-service-workload-budgets)
owns budgets, failure behavior and platform limits; the
[process fixture](../../src-server/services/infra/__tests__/workload-resources.process.test.ts)
exercises OOM containment, descriptor/PTY behavior and lifecycle cleanup.

Memory budgets resolve in [workload-budget.ts](../../src-server/services/infra/workload-budget.ts)
(environment, then [saved settings](../../src-server/services/infra/workload-budget-settings.ts),
then a host-sized default). The launcher attributes a scope to the Session an
engine launch names, which the [workload routes](../../src-server/routes/system/workload-routes.ts)
and the [workload_status tool](../../src-server/tools/station-control-workload-tools.ts)
read from cgroup v2 files, including each scope's kernel `oom_kill` count
(scopes launch with `OOMPolicy=continue`, so a command, not the engine, is
normally killed). The launcher polls in bounded batches with a one-second
delay between passes and logs newly observed kills with the scope's largest
processes. It samples pressure less often for scopes well below their limits,
reports pressure transitions, and raises engine commands' `oom_score_adj` above the
active engine baseline. Orchestration raises the engine leader's score at
turn settlement and restores it at turn start. The workload status reads
report the slice's configured aggregate `MemoryMax`.
The idle sweep uses the existing park path for oversized idle engines,
rechecking turn, child and request state under the Session lifecycle lock.
Each pressure transition and
each kill announced while the engine lives is also a workload notice to the
engine process's subscribers (`watchChildWorkloadNotices`), never one per poll;
WorkloadResources knows no adapter. The
[engine notice queue](../../src-server/providers/adapters/engine-workload-notices.ts)
words, coalesces and counts them per session, and each adapter delivers through
its own channel: Claude through the `additionalContext` of its next
`PostToolUse`/`PostToolUseFailure` hook (a system reminder after the next tool
result) or, with no tool first, its next `UserPromptSubmit`; Codex through a
`turn/steer` into the running turn or, between turns or when refused, an extra
input item of the next `turn/start`. Both adapters also publish a
`runtime.warning` the transcript shows at once. Orchestration's first-turn composition adds the
Project brief and memory index a Session's start recorded
([`project-session-context-source.ts`](../../src-server/services/projects/project-session-context-source.ts),
read once at start, behind the `project-coordination` preview; its receipt
rides `turn.started` for every engine), the
budget statement for adapters declaring `workloadScope: 'engine-process'`
(omitted, with the chat-images line, when the Session's `session.started`
records that its engine resumed an existing native transcript, which already
holds them; delivered again, with the prompt, Station instructions and Task
brief, on the first turn after an `acp.session-started-fresh` warning, whose
new engine session holds none of them) and
the [memory-exhaustion recovery note](../../src-server/services/orchestration/memory-exhaustion-recovery.ts)
for a successor of a memory-killed Session. Otherwise, the first turn after any
engine ended with work still running gets the
[interrupted-work recovery note](../../src-server/services/orchestration/interrupted-work-recovery.ts):
the calls settled `unresolved` since the latest `turn.started` of the
predecessor (for a successor) or of the Session itself (after an in-place
restart). The
[continuation module](../../src-server/services/orchestration/memory-exhaustion-continuation.ts)
sends that successor's turn through the conversation inbox, automatically
(capped) or on a person's Continue, once per dead turn. The
[budget tests](../../src-server/services/infra/__tests__/workload-budget.test.ts)
drive the real launcher against a fake systemd manager; they are not Linux
enforcement evidence.


## OutboundDispatchModule

### Station connection ownership

The [connection registry](../../src-ui/src/connections/station-connection-registry.ts)
leases one authority-bound host, direct or relayed connection. The
[resolver](../../src-ui/src/connections/resolve-station-connection.ts) prefers a
verified direct candidate for new chats; a persisted binding pins the original
principal and route. [StationConnectionsContext](../../src-ui/src/connections/StationConnectionsContext.tsx)
retires leases at the authority boundary. No surface switches the selected profile
to borrow its credential. Native preparation still requires that profile's exact
host binding; missing custody and unsupported broker routes are unavailable.
JS fixtures do not establish installed-shell qualification.

[ConversationBody](../../src-ui/src/components/conversation/ConversationBody.tsx),
[useConversationController](../../src-ui/src/components/conversation/useConversationController.ts)
and the [transport](../../src-ui/src/components/conversation/conversation-transport.ts)
own the dock, attached-session and coding-tab conversation composition.
Record density changes framing; the adapters retain read-only access and explicit
continuation into an owned child. [SharedTaskHistoryList](../../src-ui/src/components/conversation/SharedTaskHistoryList.tsx)
receives owner/member/guest history projections and paging ports without changing
their publication or redaction rules. [useInboxPanelController](../../src-ui/src/components/chat-dock/useInboxPanelController.ts)
owns activation currency, search, snooze, dismissal and undo for both Inbox shells.

The owning connection also scopes the managed approval-policy summary; remote
controls never inherit the host's ceiling. Shared Stop awaits its action and
retains translated failures, including a failed Task-stop confirmation. Child-work
snapshots, retained reporter aliases and result notices stay in their Station
partition; a structured tool return can replace a provider summary while retaining
result provenance. [Merge integration fixtures](../../src-ui/src/components/conversation/__tests__/merge-integration.test.tsx)
exercise these boundaries without qualifying native shells or physical devices.

[describeStationFailure](../../src-ui/src/utils/stationFailure.ts) translates request
failures at this boundary, composing provider repair policy with source/target
attribution. A relay refusal needs the source-authored observation, current lease,
expected target and original mutation key before it proves non-delivery. Unknown
response text remains diagnostic. Locally authored validation and fixed domain
translations use [StationUiError](../../src-ui/src/utils/StationUiError.ts) to retain
actionable copy without promoting caught diagnostics into UI text. This marker
does not prove delivery or refusal. The [surface manifest](../../scripts/conversation-surfaces.json)
registers shared owners and error publishers; its exact host/domain and diagnostic
contracts are structural scope declarations, not permission or runtime evidence.

[Orchestration streams](../../src-ui/src/hooks/orchestration/ensureOrchestrationEventStream.ts)
and [work observation](../../src-ui/src/contexts/work-observation.ts) partition
runtime state by Station and authority. Peer snapshots cannot prune host chats,
and peer streams cannot publish general host-shell events. Retirement fences late
responses/chunks and clears only the retired partition; host authority teardown
clears all runtime partitions. Bounded initial history and SSE resume replace
the former peer transcript polling loop.

Outbox rows, claims, terminal evidence and lookup/flush operations carry Station,
principal and conversation identity. Edit, reorder, merge, undo and discard controls
pass that same Station and conversation to the durable queue. Dismissing an
unsent message removes its matching durable copy, without touching colliding
host or other-conversation keys. A chat's first-send row also keeps the engine and
account it was shown, a replay states them again unchanged, and a merge refuses such
a row rather than drop them. The [mounted queue tests](../../src-ui/src/__tests__/OutboundQueuedMessages.station.test.tsx)
exercise these actions against persisted queue state.

[OutboundQueueFlushMount](../../src-ui/src/hooks/OutboundQueueFlushMount.tsx)
keeps a stable supervisor per retained connection; a host flusher cannot adopt a
peer row. Remote uncertain work requires explicit delivery lookup, not automatic
replay. Legacy rows without an original namespace remain held. The
[legacy recovery view](../../src-ui/src/components/conversation/LegacyConversationRecovery.tsx)
requires source confirmation before durable import, then commits the canonical chat
before activation. Preview off retains content/drafts while stopping remote work.

The [real browser specs](../../tests/station-connection-chat.spec.ts) and
[surface adoption spec](../../tests/conversation-surfaces.spec.ts) use disposable
Stations and a deterministic HTTP provider. Their execution receipts, rather than
file presence or structural drift scans, establish the exercised journey limits.

An offline message is a draft until transport may have started it. After that, the [durable browser queue](../../src-ui/src/lib/outboundQueue.ts) retains evidence instead of silently resending. The [flush hook](../../src-ui/src/hooks/useOutboundQueueFlush.ts) supplies the live conversation and send adapter.

**Interface.** `outboundDispatch.enqueue(intent)`, `flush(transport)`, `open()`, projection subscription, and the safe pre-effect `edit`, `retry`, `discard`, reorder, merge, and unmerge operations, plus the user's explicit `dismissUnconfirmed` and the read-only `rowStatus` and `retiredKeys` (which the projection uses to drop a discarded message's bubble, and record a started one, in every window), form the UI's durable outbound Interface. `recordUnanswered(intent, error)` records a request that already ran without a receipt as `invoking`, released for lookup, even when it had no live row. `beginLive(intent)` records a composer or queue-drain send `invoking` (`origin: 'live'`) before its request and returns the send's hold on that row (`accepted`, `refused`, `undeliverable`, `unanswered`, `indeterminate`, `hold`, `notSent`, `observed`); `reconcile(lookup, { station })` and `check(clientTurnId, lookup)` settle rows by Station's delivery lookup; `syncHeld(intents)` keeps the durable copies of a renderer's held follow-ups (`heldBy`). `flush` supplies a state-bound `OutboundDispatchClaim` to its transport Adapter. The adapter returns `accepted(providerTurnId)`, `queued`, `not-invoked`, or `deferred`. A durable inbox `queued` receipt retires the browser row without waiting for a provider turn. The last two are pre-provider outcomes: `not-invoked` consumes an attempt, while a temporary `deferred` gate does not. After invocation it throws or records `indeterminate`. It receives neither IndexedDB storage nor a claim token, and callers cannot place a provider turn id on an intent.

**Behavior.** The rules below are grouped by concern.

After a request loses its reply, delivery lookups reporting either `received`
or `queued` keep the automatic observation backoff active. A `queued` lookup
leaves the browser's invoking row fenced; only a definitive not-received
answer permits replay with the same key. A started answer retires the row.
When its queue projection clears, it also removes stale automatic-retry notices
while preserving unrelated interruption messages.

- **States and outcomes.** The Module persists `pending → invoking` before transport. An explicit `not-invoked` outcome may return an intent to `pending` or `failed`; `deferred` restores it to `pending` without consuming an attempt and blocks that Session for the current flush; accepted transport becomes `accepted` with its exact provider turn id. A structured foreground indeterminate outcome, any transport throw or abort after invocation begins, or any post-effect persistence uncertainty is `may-have-started` evidence. `invoking`, `accepted`, and `may-have-started` are never replayed blindly and are never aged out or evicted; `invoking` and `accepted` block later work in the same session. A `may-have-started` row no longer blocks later rows of its session.
- **Settling an `invoking` row.** The one way back from `invoking` is Station's own answer: `reconcile` takes an `invoking` row whose renderer is gone (its Web Lock is no longer held; on a platform without Web Locks, a row older than `OUTBOUND_ORPHAN_GRACE_MS`), asks the delivery lookup about its exact key, and applies the answer — `not-received` returns it to `pending` for replay with the SAME key, `started` removes it, `received` leaves it to be asked again with backoff, `indeterminate`/`expired`/`unknown` make it `may-have-started`. A failed lookup, or an answer naming another key, never authorizes replay. After three consecutive failed lookups, automatic checks pause in `may-have-started`; the message and failure reason remain visible. A valid answer resets the failure count. A lookup its caller stopped (the flush hook throws `OutboundLookupPausedError` when the window was hidden, went offline or lost its connection while the lookup was out) ends the pass and is not counted. Refresh delivery makes one explicit lookup and reports its result without resending; Copy message preserves a way to recover the text. `check` is the user's version for one row and always stops (`failed`) instead of resending when the lookup proves never received; Retry is a separate explicit action.
- **Composer and queue-drain sends.** A composer send's row follows Station's own answer (its envelope): a refusal removes it; may-have-started keeps it `may-have-started`; a busy-engine refusal keeps it as a held follow-up; no answer through a paired Station keeps it `may-have-started`; otherwise a send this device refused before making its request (not a transport failure) removes it and returns the text to the composer, and anything else, including a non-Station response, releases its claim so `reconcile` settles it by the lookup at the next pass. A queue-drain send's row differs: a definitive refusal (Station's own 4xx that a retry would repeat) keeps it as a not-sent (`failed`) record, may-have-started keeps it `may-have-started`, and any other failure returns it to the queue as its held copy. A live row is hidden from projection (`liveInFlight`) while its own renderer waits on it, and so is a held copy. `beginLive` refuses a key whose row is on its way or possibly started (`OutboundRowInFlightError`), and neither the composer nor the queue drain sends it then; a re-send from the same renderer adopts that renderer's own late-landing `invoking` row instead. A refused queued follow-up's not-sent record carries the send's key, so the projection lists it once and its dismissal discards the durable copy.
- **Held copies.** A held copy (`pending` with `heldBy`) is never sent automatically: the live queue that holds it sends it under the same key, or the user does (`sendHeld`) once it is listed. The projection hides only copies this renderer's queue shows (`heldHere`) and lists every other one (another window's, or one that closed) first, with Send and Discard only (Edit, Merge and Reorder are refused on a held copy); a held copy never holds back later rows, and nothing releases one by a timer or a liveness guess. `syncHeld` takes over an earlier pending copy of a key its queue holds again (a reload restores the queue under a new renderer), and the flush hook syncs after each `reconcile`, before the flush, so a send that was mid-drain at a reload is taken back by the restored queue rather than also flushed.
- **Retired keys.** Discarding a row, or Station accepting its send, retires its key in the shared state: no held copy is re-created for a retired key and `beginLive` refuses one (`OutboundKeyRetiredError`), so a Discard in any window is honoured by the holder's queue and a delivered message leaves no ghost copy.
- **One Station per row.** Every row records its `station` (API base plus verified environment id); `flush`, `reconcile` and `check` act only on rows for the Station named, and the projection marks the rest as waiting for theirs.
- **Discard and dismissal.** `discard` refuses a `may-have-started` row; the only way it leaves is the user's explicit "I checked, discard it" (`dismissUnconfirmed`), which removes it and retires its key in one write. The same dismissal also withdraws an `invoking` row no renderer holds a claim on (a send that got no answer, released for the lookup; public rows mark it `awaitingLookup`), and refuses every other status.
- **Public row markers.** Public rows mark an `invoking` row `sendUnderWay` while another renderer that claimed it is proven running (its Web Lock is held), or while a flush pass of this renderer holds its own claim; a claim of this renderer's that no pass holds (a write-back that failed) is not. A claim whose renderer is proven gone (its lock no longer held) is public `awaitingLookup`, and `dismissUnconfirmed` withdraws it too, rechecking that renderer's liveness under the queue lock and refusing if the claim was re-taken; an unknown liveness is neither.
- **Flush passes.** The flush hook re-projects on another window's change notice. A pass starts from a projection only when a row the previous projection showed held back by an earlier row of its chat (`claimNext`'s rule) is now one this window may send (pending, held nowhere, for this Station, behind no unsent message, in a writable chat); a row that was sendable all along is not retried on every notice. That pass only sends: it neither reconciles (which can release a duplicate tab's held follow-up to pending) nor runs `syncHeld` (re-holding would take back a key a duplicated tab also holds, and that tab would answer in kind). A busy conversation with an identity can accept a durable inbox handoff; a busy chat without one remains blocked until its identity is known. Other non-mutable open states defer the send without spending an attempt. The hook starts a pass when a chat becomes sendable with a pending or `invoking` row, so a claim and its release never retrigger the next send. A queue change during a pass starts none, but when a full pass ends after one the hook reads the queue once: a released `invoking` row for its Station that it has neither asked about nor sent (released while the pass was in a transport call) starts one further pass, at most once per key. A queue read or settlement failure is reported ([`reportOutboundQueueUnavailable`](../../src-ui/src/lib/outboundQueueReporting.ts)) only on this Station's chats that hold a projected outbox row and have no turn in flight, and the next successful projection clears that report.
- **Deferral backstop and lock failures.** As a backstop, `releaseDeferred` stamps `deferredAt` and `claimNext` skips a row deferred less than `OUTBOUND_DEFER_RETRY_MS` ago, whatever started the pass; the hook keeps one timer for the earliest such wait; when it fires it re-reads the queue (arming the timer for the next row still waiting) and starts a pass, so a skipped row is not stranded even when that pass claims nothing. A renderer whose renderer-lock request failed records its boot id in a bounded shared list, and its claims read as unknown liveness, never as gone; a held copy listed from another window never counts as a waiting row that starts a pass; while any row is `sendUnderWay` it re-projects every few seconds.
- **Capacity and migration.** A full queue evicts the oldest ordinary `pending` or `failed` draft; protected evidence is never an admission victim. An older accepted row without a nonempty provider turn id migrates to `may-have-started` with an explicit migration reason, never a replayable public acceptance.
- **Terminal evidence and live settlement.** Exact `(sessionId, providerTurnId)` terminal evidence lives in the same locked durable queue state as its accepted row, is consumed once, and reconciles a persisted accepted/evidence pair on a later `open()` after an interrupted write; a bounded completed-tuple record ignores a duplicate terminal after that consumption. A terminal never needs to be the currently open turn, but cannot settle a different session with a colliding provider id. A live foreground send may settle its own key when a delivery lookup confirms `started`, or an explicit server-stamped `turn.started.clientTurnId` matches an existing authored bubble. A heuristic match from an older unkeyed event is not retirement evidence. A recorded `started` cannot be downgraded by a lookup already in flight. After such proof, a late transport error cannot queue that message again; acceptance removes overlapping attempts of the same key while retiring it. Durable flush dispatches (`options.dispatch`) retain exact `(sessionId, providerTurnId)` terminal evidence or a delivery-lookup answer for the row's own key. An accepted row has one more way out, for a renderer that never receives its terminal (reloaded, closed or cut off while the turn ran; a snapshot replays no events): [`applyOrchestrationSnapshot`](../../src-ui/src/hooks/orchestration/snapshotHandlers.ts) publishes the newest conversation activity record known for each conversation the snapshot names through [`outboundAcceptedTurnObservations.ts`](../../src-ui/src/lib/outboundAcceptedTurnObservations.ts), which the outbox takes as `completeAcceptedTurnsNotOpen` once it has loaded (the snapshot path loads no module itself, and observations made before then wait, the newest sixteen), and an accepted row recorded before that read whose record names another open turn, or none, is removed with the same completed-tuple record a terminal leaves. The record names the open turn exactly; a row whose turn it still names, or whose conversation has no record (an older Station), is left for its terminal. This settles only a row Station's receipt already proved started, never a possible start. The projection calls a chat `queued` only while a row that is not `accepted` remains. A read of the queue that changes nothing writes nothing. Error observers run only after claim classification and cannot undo it.

**Code and evidence.** The implementation privately composes IndexedDB transaction storage, optional Web Lock cooperation, renderer claim identity, pruning, and an in-memory fence for a same-renderer storage fault. `useActiveChatSessionMessaging` is the foreground/replay transport Adapter; `useOutboundQueueFlush`, queued-message controls, and terminal event handling use the same Module Interface. The local steer queue and durable outbound queue are optional ChatDock capabilities: both are dynamically composed only when queue state exists and share `QueuedMessages.css` beside those lazy components, so their code and styles do not consume the always-loaded entry budget. Evidence lives in `src-ui/src/__tests__/outboundQueue.test.ts`, `outboundQueueLiveReconcile.test.ts` (a fresh module instance settling a killed renderer's row), `useActiveChatSessionMessaging.delivery.test.ts`, `useOutboundQueueFlush.test.ts`, `tests/message-delivery-recovery.spec.ts` (a real Station and a reloaded page), `outboundQueueTerminalIntegration.test.ts`, `useActiveChatSessionMessaging.test.ts`, `OutboundQueuedMessages.test.tsx`, and `outbound-queue-css-boundary.test.ts`. **Do not reintroduce:** hook-local mark/release/accept writes, a DOM session-observation event, session-id settlement of a possible start, automatic retry/eviction of possible-effect evidence, or queue-only code/styles in the eager ChatDock/entry surface.

## StarterWorkRegistry

Starter Work correlates first-use actions on a personal Station. Home no longer advertises starter cards. It remembers which exact Task, Session, approval, or receipt the action refers to, then reads the owning service for its outcome. The [registry](../../src-server/services/starter-work/starter-registry.ts) does not manufacture tutorial success.

**Interface.** `StarterRegistry` catalogs Task creation and Session continuation.
Existing approval, review and scheduled-check endpoints retain compatibility
with saved bindings. Its
candidate, launch, observation, and
clear Interfaces accept intent-shaped typed references; clients cannot add
starter IDs, hrefs, owner payloads, evidence, or completion facts.

**Behavior.** The correlation ledger stores only one exact reference and
operation identity per starter. Task and Session launches retain their existing
effect fences. Inspection candidates and observations are re-derived from the
Approval Inbox, Scheduler RunService, or ReviewEvidence owner; no local boolean
or copied verdict overrides those reads. Approval inspection never decides the
request. Independent-review receipts remain input-only evidence. Exact
Project-plus-receipt identity prevents cross-Project collisions, and hosted
execution exposes no Starter route until equivalent tenant owners exist.
The scheduled-check launch prepares one Scheduler-owned run, binds its exact
receipt, and only then activates the opaque capability; completion never
becomes a pass verdict.

**Code and evidence.** Runtime composition builds the
registry only after the shared Notification, Run, and ReviewEvidence Modules
exist, then mounts one personal-only route family. The SDK owns HTTP and
Project Tasks retain guided actions with exact operation correlation; Notifications and Review Queue resolve server-built
deep links to the exact owner row. Contract, module, owner, route, runtime,
SDK, Home, Notifications, and Review Queue tests live beside those seams.
**Do not reintroduce:** a tutorial checklist store, synthetic approvals or
receipts, title-based selection, raw approval targets, a duplicate receipt
store, caller-authored href/evidence, or automatic action on inspection.

## NativeInvocationRuns

**Purpose.** Direct Agent invocation can return a result without creating an
orchestration Session. `NativeInvocationRuns` records that separate operation.
[EventStore](../../src-server/services/orchestration/event-store.ts) initializes
and reconciles the private owner before publishing `NativeInvocationStarter`
and `NativeInvocationRunReader`. `begin()` returns a canonical `invoke:*` ID and
an opaque claim, not SQLite or a global reconciliation API.

**Provider boundary and recovery.** The [run owner](../../src-server/services/orchestration/native-invocation-runs.ts)
persists `starting`, then `running` immediately before a possible provider call.
Only confirmed terminal persistence/readback permits a completed response.
A throw or configuration/settlement failure after that boundary is indeterminate,
including a local check after the provider returned. It has no automatic retry.
On startup, a dead starting owner becomes failed; a dead running owner becomes
indeterminate. Live or unprobeable owners remain fenced. Startup reconciliation
has a bounded retry gate and refuses construction if storage remains unavailable.
Terminal history retains 1,000 rows; active rows are kept independently.

**Actual callers.** The [invoke helper](../../src-server/routes/agents/native-invocation.ts)
wraps `generateText`/`generateObject` at the provider boundary. The
[Agent routes](../../src-server/routes/agents/invoke.ts) use it for
`/agents/:slug/invoke` and legacy-named `/agents/:slug/invoke/stream`; the latter
name does not turn its generated response into an SSE stream. [Global invoke](../../src-server/routes/agents/invoke-global.ts)
can have a completed primary text run and a separate structured-output run.
Its partial error keeps the primary ID and any real secondary IDs, with an
explicit `not_started` or `indeterminate` structure result.

The SDK's ordinary `invoke()` keeps its raw-result contract;
`invokeWithRunReceipt()` adds observation. A lost response is a possible effect
without an invented run ID. [RunService](../../src-server/services/orchestration/run-service.ts)
requires the reader and projects indeterminate as failed with unknown failure
kind plus `nativeInvocationState`. It deliberately omits invoke and voice
records for hosted tenant authority because those records lack tenant binding.
Recording a run does not grant invocation or read authority.

[SQLite/restart tests](../../src-server/services/orchestration/__tests__/native-invocation-runs.test.ts)
and [invoke route tests](../../src-server/routes/agents/__tests__/invoke.routes.test.ts)
cover boundary failures and response compatibility. Keep the durable boundary
beside the actual provider call and preserve uncertainty instead of retrying it.

### VoiceTurnRuns and correlated S2S v1

**Purpose and current path.** [VoiceTurnRuns](../../src-server/services/orchestration/voice-turn-runs.ts)
records provider-observed voice completions. This is post-effect observation:
`completionStart` means the provider has already begun. The base `IS2SProvider`
remains compatible with uncorrelated lifecycle and `toolUseId` events. A provider
opting into `S2SCorrelatedTurnsV1` supplies exact correlated start/end/tool facts.
The server [VoiceSessionService](../../src-server/voice/voice-session.ts), composed
in [runtime service bootstrap](../../src-server/runtime/bootstrap/runtime-service-bootstrap.ts),
receives the ledger. The browser voice registry and plugin clients do not.

The durable identity is the voice session, provider session, prompt and completion
tuple. Duplicate starts do not create another `voice:*` run. In correlated mode,
tool content must join that exact tuple and content ID before execution. Missing,
late, end-before-start or post-end correlation executes no correlated tool and
settles no unrelated run. Legacy tool events remain a separate unattributed path;
they are not evidence of a correlated turn.

The Nova parser emits provider identities; the Session service joins them to
private handles. A matching `END_TURN` becomes completed only after already
attached tool operations settle. A tool effect or acknowledgement that throws,
an unrecognized terminal reason, provider loss or dead owner leaves the result
indeterminate. A pre-effect denial/missing tool can be identified separately.
Teardown retains exact terminal obligations across storage unavailability; it
does not infer a turn from timestamps or substitute `toolUseId` as its identity.
These records describe observed provider boundaries, not audio quality or a
listener hearing the reply.

[Parser/Session/SQLite integration tests](../../src-server/voice/__tests__/voice-run-attribution.integration.test.ts),
[Session tests](../../src-server/voice/__tests__/voice-session.test.ts), and
[voice ledger tests](../../src-server/services/orchestration/__tests__/voice-turn-runs.test.ts)
cover correlation, ordering and recovery with fixtures. They are not a live
provider, microphone, WebSocket deployment or physical-device qualification.


## SchedulerLedger and BuiltinScheduler

**Purpose.** The scheduler owns jobs and durable attempts independently of an
open chat window. [SchedulerLedger](../../src-server/services/scheduling/scheduler-ledger.ts)
creates/edits/removes built-in jobs and issues `claimDue`/`claimManual` receipts.
Only the exact receipt can begin invocation, settle an attempt or advance a
proved pre-invocation failure. [BuiltinScheduler](../../src-server/services/scheduling/builtin-scheduler.ts)
executes those claims through a required `ScheduledTurnAdapter` whose result
is `completed`, `definitely-not-invoked`, `failed` (a turn that ran and ended
in failure, answered with its receipt) or `indeterminate`. A create or a manual
run may carry a `requestKey`: the ledger's `scheduler_request_keys` table binds
the key, in the insert's own transaction, to a normalized fingerprint of the
request and to the job (or, for a manual run, to the run). The same key and
request is answered with the first result; the same key with a different
request is refused as `request_key_reused` before anything is stored. The
table's `job_id` is a cascading foreign key, so the keys go with their job even
when a version that does not know the table deletes it, and opening the ledger
purges any that are left. A key an earlier version kept inside the job's data
is moved into the table on open under a fingerprint that matches any request,
so it answers its own job and makes no second; no read projects a key. A run
key is bound to the job and the run it started, kept seven days by age (not by
count), refused for the seven after, and then forgotten; the route compares a
sent job id before it claims. The built-in scheduler advertises the window as
`requestKeyReplayMs` on its provider row, and Run now's Check sends a key again
only while the press is younger than it less an hour (otherwise it only reads).

**State, retry and authority.** SQLite serializes claims and mutations across
processes. A stable `jobId` is distinct from the job's `name` (a slug that routes and
runs are keyed by) and from its optional `displayName`, the only name an edit
can change; deleting and recreating a job gives it a new scheduled-job
principal. The due claim records
its occurrence and firing time. Terminal outcomes consume that occurrence;
manual runs do not advance the recurring cursor. Claim and `beginInvocation`
persist before their respective effects. A dead initial pre-invocation owner
can release its claim, while an advanced safe retry retains its run/attempt and
budget and is returned to the tick executor even for a manual run. A dead invoked owner becomes indeterminate and is never automatically
replayed. A foreign owner's pid is probed before its recorded birth is read, so
a dead pid releases its claim even when no birth was recorded; a live pid
without one keeps the fence. One unreadable job record is quarantined in place:
`claimDue` skips it and reports it once per record revision (BuiltinScheduler
logs an error), and every other due job still claims. Settling a dead claim on
such a record advances `last_run_ms` without rewriting the unreadable bytes. Exact revision checks let a concurrent job edit/delete win over old
completion. Each claim snapshots its target; a dedicated target reserves its
conversation identity before starting and records the observed conversation
against that run, even if the job is retargeted. An unconfirmed start retains
the reservation without claiming that the conversation exists. A later run adopts an already-started conversation
through the inbox; a changed target gets a new reservation.
Run reads use that target. Pre-change records require the creator and current
conversation read access, except the local operator can read a creatorless,
untargeted legacy job. Scheduler failure and monitor notices use generic public
text because their notification audience is not conversation-bound. Fatigue excludes a claim still
waiting for retry. Post-commit uncertainty requires exact readback; unavailable storage
is a typed error, not an empty schedule or invented successful run.

Automatic invocations use the published
[`SCHEDULER_EXECUTION_LIMITS`](../../packages/contracts/src/scheduler.ts)
ceiling. Excess first attempts release their occurrence; durable retries wait
FIFO for an invocation permit. Explicit manual runs bypass this admission but
count while active. CPU diagnostics do not decide admission. This concurrency
accounting belongs to one scheduler process, while the ledger protects each
persisted job attempt across processes.

**Operator and internal interfaces.** Jobs accept `cron`, `every` or `at`
schedules; the legacy `cron` field remains for compatibility. The authenticated
scheduler routes, React-free SDK client, CLI and station-control MCP expose the
verbs in `SCHEDULER_OPERATOR_SURFACE`; scheduler SSE and the inbound webhook are
API transport surfaces. `SchedulerService` starts and registers the built-in
provider. `ISchedulerProvider` is an internal composition API, not a public
plugin scheduler-registration SDK. Manual outcomes carry a canonical
RunSummary ID when the owner actually created one; deferred provider output
cannot invent a receipt. In hosted mode, the
[scheduler route boundary](../../src-server/routes/operations/scheduler.ts)
refuses every read, mutation, SSE stream and webhook because scheduler storage
has no tenant binding. Hosted RunService reads also omit schedule records.

Starter Work uses `prepareStarterManualIntent` to bind one operation to an exact
run before activation. Its durable index admits 100 identities without eviction,
checks replay before capacity, and exposes activate/release only to the owner.
Pre-invocation restart reclaims that run; possible invocation stays indeterminate.
Recovery reads the stored Starter operation identity rather than reconstructing
one from a newer UI definition.

**Active composition and evidence.** [Runtime route support](../../src-server/runtime/routes/runtime-route-support.ts)
constructs SchedulerService after Agents exist, supplies notifications and the
scheduled-turn adapter, and derives the `{ kind: 'scheduled-job', jobId }`
principal through private async context. Omitted/legacy `default` selects the
public `station` Agent; the adapter alone maps it to the private runtime key.
The operator projection exposes the principal for standing-grant management,
but creation/update does not accept caller-declared execution authority.

**Project jobs and Project lifecycle (#5069, #5070).** A job with a
`projectId` replaces the scheduled-turn adapter with
[ScheduledProjectRuns](../../src-server/services/scheduling/scheduled-project-runs.ts):
each run creates a Task in that Project (keyed by run id), dispatches it
through the Task dispatcher, queues the prompt on the Task's chat through
ScheduledConversationRuns, and writes a run summary as the Task summary.
That Task and turn act as the job's `createdBy` exactly as recorded (#5126):
the dispatch's `ownerUserId` and owner attribution and the queued turn's actor
are the creator's, so the Session's station-control caller, Project role and
scope follow from them. The run first checks that the creator holds `execute`
in the Project (`createProjectPrincipalPermission`, the dispatch scope's
membership rule) and refuses before creating a Task otherwise; an ownerless
Project job starts nothing and its view carries `ownerNeeded`.
[Agent schedule composition](../../src-server/runtime/routes/agent-schedule-composition.ts)
supplies the Project existence and creator `execute` checks for creation,
edits, enablement and manual runs. Disabling and deleting use the existing
owner or person-operator admission even after the creator loses `execute`.
The built-in ledger verifies the admitted job ID on update, removal and manual
claim, so a replacement with the same name does not inherit admission.
Schedule composition uses Project `view` or person-operator authority for job and run reads,
with the run's recorded destination or legacy owner rule still applied.
[ProjectLifecycleService](../../src-server/services/projects/project-lifecycle-service.ts),
composed in [project-lifecycle-composition](../../src-server/runtime/routes/project-lifecycle-composition.ts),
is an orchestration turn admission (a paused or archived Project's chats admit
no turn), interrupts a Project's running turns through
`OrchestrationService.interruptTurn`, and tells the scheduler which Projects
hold their jobs: `SchedulerLedger.claimDue`'s `held` predicate leaves those
occurrences unclaimed. Both are behind Feature Previews (`project-pause-archive`,
`project-schedules`).

**Conversation targets (Automations).** A job with a `target` never uses the
scheduled-turn adapter. [ScheduledConversationRuns](../../src-server/services/scheduling/scheduled-conversation-runs.ts)
queues each run on the target conversation's thread inbox as a framed Station
turn under `scheduler:<runId>`, through the same hand-off check-backs use
([`submitStationFramedTurn`](../../src-server/services/orchestration/station-turn-handoff.ts)),
and settles from that turn's terminal event (a completion, an abort, or a
non-retried `runtime.error`) within a 30-minute deadline. It holds a permit
from its own pool (`maxConcurrentConversationHandoffs`) only until the turn is
queued, never while it waits. A dedicated target's first run starts its
conversation through the foreground execution seam; the ledger records the id
once, and only if the target is still the one the run started from
(`bindDedicatedConversation`). The run acts as the job's recorded
`createdBy`, which no edit changes, with no full-access grant. The scheduler
route admits a new target only for a person who may send to the conversation
or an agent naming its own (the `automation-target-stays-in-own-conversation`
guard rule), and admits every edit, run, enable, disable or delete of a
targeted job against its stored target the same way. A target refuses
monitors and retries. The ledger records a targeted occurrence more than six
hours late as missed (`skipped: 'late'`, with every passed-over occurrence in
`missedCount`, stamped so the failure outbox skips it). Fatigue disables a
job after five consecutive failed occurrences (retries of one occurrence count
once; a re-enable resets the count) through `applyFatigue`, one transaction
that disables the job and records its owed notification
(`scheduler_fatigue_announcements`), reconciled at startup, each tick and
after every failed run. The same row stores the one failure the paused runs
shared (`reason`, each occurrence's newest attempt compared as recorded; none
when they differed), and a pause stored before the column existed has none.
The row also stores whether the paused runs each recorded a reason and the reasons differed (`reasons_differed`, null on an older pause). The list read derives `pausedItself` (with that `reason` and `reasonsDiffered`) from that record
(newer than the job's last re-enable, so turning the job back on clears it) and `recentOutcomes`, the last 12
finished occurrences counted the same way; the route withholds both with the
other run-derived fields. Without an inbox (hosted) no runner is composed and a
targeted run fails before invocation. See the
[dispatch test](../../src-server/services/scheduling/__tests__/scheduled-conversation-run-dispatch.test.ts)
and [automation rule tests](../../src-server/services/scheduling/__tests__/automation-targets.test.ts).

External monitor jobs follow a separate path in the same owner: the
[monitor evaluator](../../src-server/services/scheduling/external-monitor.ts)
observes its configured source, and runtime support can create an idempotent
Task and dispatch it with explicit Project/Agent identity and monitor limits.
Missing authority or exhausted budget does not fall through to the ordinary
model-turn adapter. This path is not proof that an arbitrary external source
or provider is available.

Automation `github-poll` sources (epic #3439) ride the same tick without a
timer of their own: [BuiltinScheduler](../../src-server/services/scheduling/builtin-scheduler.ts)
calls the [GitHub poller](../../src-server/services/automation/github-poll.ts)
single-flight on each tick, and `stop()` aborts, awaits and closes it. The
poller enforces each source's `pollIntervalMs` from the
[Automation ledger](../../src-server/services/automation/automation-ledger.ts)'s
poll state, lists completed workflow runs through the external monitor's REST
transport and secret-binding credential path, takes the runs in the window and
the next cursor from Telltale's `githubPollStep`, and records each run through the
[normalizer](../../src-server/services/automation/github-workflow-run.ts) (over
Telltale's `normalizeGitHubWorkflowRun`) and
[intake](../../src-server/services/automation/automation-intake.ts) as matched,
no-match, refused or duplicate, opening and closing episodes. Observation alone starts nothing. Each rule has a mode: `off`, `observe` or `live`.
Only a `live` rule opens an episode or retains an intent. For every matched rule,
intake also records a per-rule decision with a bounded action snapshot. An
`observe` rule's `would-start` or `suppressed` decision is evaluated without
claims or attempts
([observe mode](../design/automations.md#per-rule-observe-mode)). Separately enabled native Task actions and
isolated repairs consume retained intents after source/rule/grant and `live`-mode checks; the
scheduler invokes both consumers and awaits their shutdown before closing the
shared ledger. Both compare an authority-only policy fingerprint, and the native
runtime adopts an instructions/budget amendment or stops a revoked action with
a reason on its Session and Task ([policy changes](../design/automations.md#policy-changes-and-the-start-mandate)).
The [operator routes](../../src-server/routes/operations/automations.ts) serve
`AUTOMATION_OPERATOR_SURFACE` ([operator surface](../design/automations.md#operator-surface)).
Behind the `automation-steps` preview a native Task action may run in ordered
steps: the intent waits in the ledger between steps, and only the operator's
recorded answer, naming that wait, admits the next one, in the same Session
and under the approval posture the run started with
([steps](../design/automations.md#steps)). The operator check for every
Automation mutation is
[`automationOperatorProof`](../../src-server/routes/operations/automation-operator-proof.ts).

[Ledger tests](../../src-server/services/scheduling/__tests__/scheduler-ledger.test.ts),
[execution tests](../../src-server/services/scheduling/__tests__/builtin-scheduler-execution.test.ts),
[monitor tests](../../src-server/services/scheduling/__tests__/external-monitor.test.ts)
and [service tests](../../src-server/services/__tests__/scheduler.test.ts)
exercise these boundaries. Legacy JSON import is one-time/atomic; corruption,
unsafe database/log paths and output symlinks are refused. Keep occurrence,
principal and retry identity in the ledger, and never replay an indeterminate
provider effect just to obtain a clean log.


## IsolatedRepairController

[IsolatedRepairController](../../src-server/services/automation/repair-controller.ts)
consumes only `isolated-repair` intents. The native
[Automation action runtime](../../src-server/runtime/automation-actions-runtime.ts)
continues to own `dispatch-task`; Docker execution never fabricates its native
Session/inbox contracts. Runtime support binds one default-off preview and
scheduler consumer. [Operator routes](../../src-server/routes/operations/repairs.ts)
are unavailable when hosted and require current in-person operator authority;
MCP/unattended and paired-device authority cannot grant publication.

The [source owner](../../src-server/services/automation/repair-source.ts) reads
admitted immutable Git objects, materializes bounded regular files outside the
Station home, and captures bytes/modes only after the exact owned worker is
removed. It derives the review patch and expected Git tree together. No host
Git runs in the model-owned workspace. The [worker adapter](../../src-server/services/automation/repair-worker.mjs)
uses published Flow Agents Docker/broker APIs, a bounded front relay, durable
request reservations and request-time authority checks. The
[credential owner](../../src-server/services/automation/repair-credentials.mjs)
parses public Datum references and bounds asynchronous process-group lookups.
Ordinary bridge networking is not outbound confinement.

[RepairStore](../../src-server/services/automation/repair-store.ts) persists private
profile revisions, run/source/result custody, reviews, grants and publication
checkpoints with file-lock CAS. The [publisher](../../src-server/services/automation/repair-publisher.ts)
uses GitHub REST APIs, including Git Data APIs for blobs/trees/commits/refs, after
separate reviewed-grant consumption and
worker-stop checks; App keys never enter the worker. Only draft PR publication
is authorized. Operation ids/process identities fence concurrent and late
callbacks. Unknown effects never replay. Explicit operator resolution releases
ledger admission before recording its release receipt, preserving the unknown
run/episode and consumed grant. Archive checks that durable release separately.

The [caller fixture](../../src-server/services/automation/__tests__/repair-controller.test.ts)
crosses normalized event, actual ledger/Task/Git source, proposal, operator API,
review, grant, publication and recovery controls. Worker and GitHub transports
there are controlled fixtures. The
[broker test](../../src-server/services/automation/__tests__/repair-worker.test.ts)
uses the real published broker with synthetic transport and a started/canceled
secret-tool child. [Container qualification](../guides/agent-efficiency.md#qualify-the-container-boundary)
is independent actual Docker/CLI evidence. None proves live inference/billing,
Windows execution, hosted support or successful release. See
[operator setup and recovery](../guides/agent-efficiency.md#run-an-isolated-github-repair).

## Whole Task Basis collection

Whole Task Basis shows the answers, tool results, and Process receipts deliberately kept with a Task. Immutable Task Outputs with recorded declaration provenance appear in the exact producing answer's outcomes. The private Output owner supplies that Session/turn join; matching names, paths or digests never establish it. Manual Outputs and Outputs from other turns remain in the unassociated kept collection. The public Output record keeps its existing shape. It does not combine them into one trust score. The [collection view](../../packages/basis-pane/src/task-basis-collection-view.ts) supplies Station’s navigation and labels; Surface supplies each answer’s meaning. When individually valid input/result contexts exceed Surface's aggregate
parser budget, Station reports execution context, then input context if needed,
as unavailable. Malformed individual references remain invariant failures. This does not publish a partial execution
list; exact retained tool-result inspection remains separate.

**Interface.** `buildStationTaskBasisCollectionView` in the first-party
Basis Pane package accepts an explicitly declared full authorized collection or
bounded page. It presents exact server-ordered answers, collection availability,
and unassociated kept items without an aggregate Task standing. Kept Flow gate
evaluations are a separate Process group: their original verdict and current
retained-bundle standing remain Flow-owned and do not become answer standing. Surface's public
`buildBasisPanelViewModel` owns every answer's standing, evidence partitions,
context notice, relationships, and gaps.

**Contract and Seam.** The `task-basis-mcp` contracts subpath parses and builds
bounded pages over an already-authorized `station.task-basis-collection/v4` value.
The native `StationBasisPane` consumes the shared collection view without the
portable page-size limit. Page offsets only describe an in-memory slice; they
are not authorization or a stable snapshot across owner reads. Network
continuation must separately pin the subject, reauthorize, and reject stale
collections. **Do not reintroduce:** Task semantics inside Surface, a synthesized
Task trust score, silent truncation, or first-page-only native browsing.

**Portable App seam.** `station-control/get_task_basis` serves static
`ui://station/basis/task/v3`. A private read session binds each bounded page to
the exact Task, caller, and authority. Opaque metadata continuations rotate,
expire, and revoke; only `BasisMcpWorkspacePane` composes the code-issued narrow
adapter, while all ordinary read-only App calls remain denied. The browser
replaces pages and delegates selected-answer semantics to Surface, never
fetching protected data or deriving Task standing.

**Exact execution seam.** `ConnectedStationBasisPane` supplies inspection and
type-specific Keep actions through the pane's public render slot. Surface's
public result ref and Thread's bounded inert projection remain the owners;
TaskGraph persists only the exact Session/event identity. A separate retained
result stream survives unavailable answers without implying semantic support.
The server rechecks retained links and every published result's Session access
after owner I/O, including kept-only MCP pages. SDK request scopes capture
Connect activation and native authorization epochs before scheduling; guarded
transport/body reads reject replaced authorities. Basis supplies an explicit
captured request scope. The SDK also guards same-origin requests when their
configured transport supplies a current-binding predicate, so native and relay
requests can have that guard without an explicit Basis request scope.

## Session inventory Sources

Sources explains the reviewed-source contribution to one exact answer. It is not a search across the Session or an inferred citation list. The [exact-answer owner](../../src-server/services/evidence/exact-answer-basis-module.ts) reads the evidence once, and the [inventory adapter](../../src-server/services/evidence/reviewed-source-session-inventory-adapter.ts) narrows it for display.

**Interface.** `ExactAnswerBasisModule` is the runtime-composed
point-read Interface for one authorized Session answer. It sequences Thread,
assessment, retained narrative, and reviewed-source owners once, fences
authority after every await, then returns the existing Surface Basis projection
and the exact reviewed-source contribution. Station builds the answer's input
and Thread result contributions itself, so when Surface's parser rejects them
the read is `unavailable` (503) and the runtime logs a Station Basis composition
invariant; it never publishes Surface's fallback projection, whose gap would
blame an owner. Whole Task Basis records that answer as an `unavailable` gap.
Session ids are opaque and may contain `:`. `SessionInventoryModule` consumes
that result through the pure `ReviewedSourceSessionInventoryAdapter`; it never
opens a plugin, scans answers, or reads a whole Session to populate Sources.

**Contract and Seam.** Current-answer Sources contains at most one
`surface-answer-contribution`, with the exact reviewed ref plus closed review,
currentness, checked-at, and assessment-revision facts. `contributed-to` is
always explicit; support/citation/counter relationships are never inferred.
Whole Session and Kept-in-Task instead expose the closed
`session-source-index-not-captured` and
`task-source-provenance-not-captured` gaps. Runtime composition occurs after
the assessment/narrative/source owners exist and shares the instance with
orchestration and Task routes; `OrchestrationService` owns no Surface owner.
Without a tenant evidence composition, hosted reads can retain the authorized Thread answer while withholding personal assessment, narrative, and reviewed-source owners. The Sources group then reports the owner’s unavailable/not-captured state; it is not permission to load personal evidence or a blanket refusal of all answer data.

## TaskDispatcher and TaskGraph

A Task remains a durable work record before and after an engine runs. The [dispatcher](../../src-server/services/projects/task-dispatcher.ts) turns a dispatch intent into an execution attempt; [TaskGraph](../../src-server/services/projects/task-graph-service.ts) retains the Task, reservation, and resulting links. A dispatch receipt is not proof the Task succeeded.

**Interface.** `TaskDispatcher.dispatch(taskId, intent)` is the canonical Task dispatch Interface and returns a total tagged `DispatchOutcome`. `TaskGraphService` owns durable graph reads and transitions; it does not expose dispatch as a second caller Interface. Independent [Task room agent requests](../design/task-room-agent-requests.md) use existing delegation and retain their own executions without replacing the Task's current-session association.

**Inbox projection.** [Task Inbox projection](../../src-server/runtime/routes/task-inbox-projection.ts)
batches discovery of primary Sessions, independent room requests and explicit
work-chat links for `GET /api/tasks`. It prepares request-local relationship
authority, repeats discovery after asynchronous preparation, then rechecks
Task/Project incarnation and Conversation access before emitting optional
`workChatConversationIds`. A failed continuation's unstarted lineage tail keeps
the chat associated when Conversation open authorizes its exact predecessor;
the tail must still have no start/configuration metadata. A persisted control
row alone does not establish that the reserved provider Session started.
Materialized Sessions retain independent Project and reader checks.
The UI groups these chats under a single Task outcome
without changing its lead Session. Direct Task association precedes delegated
grouping; multiple direct owners leave the chat separate. Counts include actual
running chats rather than the Task's recorded status. SDK mutations and HTTP
data-change broadcasts invalidate Task lists when relationships change.

**Read snapshots.** TaskGraph retains one parsed, validated document only when
its serialized text contains at most 2,097,152 UTF-16 code units. Every read
still opens and reads the current primary or existing `.previous` recovery
file through [JsonFileStore](../../src-server/services/infra/json-store.ts).
Only identical text reuses validation; size, mtime and TTL are never freshness
authority. Returned records are detached from retained snapshots. If cloning a
valid document fails, TaskGraph declines retention and returns the validated
read. A failed cache-hit clone clears the snapshot and reparses and validates
the current text; it never exposes the retained object or hides a storage,
parse or validation error. Missing, unreadable or corrupt
storage still follows the existing default, recovery or refusal path; it
cannot fall back to the last good cache entry. Larger documents remain readable
without retention. Mutations clear the snapshot and independently reload and
validate under the cross-process lock before deriving and durably writing the
next value. Dispatch reservation checks and publication fences also keep their
uncached reload. Request authorization, Project identity resolution and live
workspace checks remain separate from the snapshot. The
[cache tests](../../src-server/services/projects/__tests__/task-graph-cache.test.ts)
cover reader reuse, detached results, external replacement and in-place edits,
missing/corrupt storage, failed writes and the retention bound; service and
route tests cover the surrounding authority and lifecycle behavior.

**Chat proposal acceptance.** The [shaping prompt](../../src-ui/src/lib/task-shaping.ts),
[shared proposal contract](../../packages/contracts/src/task-graph.ts),
[entry host](../../src-ui/src/components/chat/DeferredTaskShapingHost.tsx),
[deferred controller](../../src-ui/src/components/chat/TaskShapingComposer.tsx),
and [proposal card](../../src-ui/src/components/chat/TaskProposalCard.tsx) own
Station's conversational intake. [Task routes](../../src-server/routes/orchestration/tasks.ts)
authorize the exact completed source turn and require its parsed proposal to match the acceptance payload; `TaskGraphService.createTask`
commits the Goal sentence and source Session link in one store mutation, without assigning an Agent or execution Session. The room runtime then seeds the complete proposal markdown through its human edit-plan/batch authority. A transient seed failure returns a visible recovery error; retrying reuses the Task and preserves populated documents. Document-capacity refusals require a shorter proposal; proposal seeding does not reserve revision-history capacity. A seed refusal after creation names the existing Task so the card can offer Open Task. The normal shared start composer owns New Task's existing project/agent chips and removable mode; New Task from this submits in the source conversation, preserving its draft and queuing a follow-up when a turn is busy. Its eager entry host captures Station and navigation intent before loading the controller; cancellation cleans up only an untouched, unadopted provisional chat on the original current Station. A persisted chat flag supplies shaping context on every turn until acceptance or explicit mode removal. Successful brief seeding marks the source link so a reloaded card opens the accepted Task; a transient seed failure keeps acceptance retryable.
The [VoltAgent adapter](../../src-server/runtime/frameworks/voltagent-adapter.ts) binds model-only input composition to the registered Agent as well as its wrapper, so shaping instructions reach the model while authored messages remain unchanged in storage. The real Agent/model/file-store proof lives in `src-server/runtime/frameworks/__tests__/voltagent-model-input.test.ts`.
The source link also deduplicates repeated acceptance. Tests in
`task-proposal-acceptance.test.ts`, `TaskProposalFlow.test.tsx` and
`TaskShapingComposer.test.tsx`, `TaskShapingHydration.test.tsx` and the foreground
sender tests cover those separate boundaries. This Station
prompt seam makes no Builder Kit invocation or breakdown-gate claim; a
published shaping-result contract and selected-Agent delivery proof are still
needed for that adapter.

**Behavior.** Dispatch accepts task identity and intent rather than a bag of graph/orchestration dependencies. It owns admission, scoped claim, workspace resolution, provider start or a seeded Session, deadline/abort settlement, telemetry, and release. A `dispatched` outcome may contain `outcome: seeded` without an engine start; read the result rather than treating the outer tag as completed execution. A dispatch runs as the Task's Agent (the dispatch's `agentId`, else the Task's), resolved before the reservation by the foreground `/chat` resolver (`resolveTaskDispatchAgentStart`); one that names no provider starts that Agent's engine, so the Session records the Environment and Agent binding its later turns and inbox entries are checked against. An engine start with no Agent, an unknown one, or a provider other than its engine is refused as `failed` with nothing written. Only a dispatch with no Agent, or one asking for `task-dispatch` (external monitors), seeds; a seeded dispatch naming an unknown Agent is refused (#4005). On a Project that resolves to worktree isolation, `prepare` provisions (or reuses) the Task's one worktree, owned by the Task rather than a Session and recorded in its own `task-worktrees.json` store, before the reservation and any provider effect; the Session starts there, a provisioning failure is `failed`, a late checkout after a timed-out dispatch stays the Task's, keep/capture/output reads use the Task's working directory (`taskWorkingDirectory`), and `done`/`canceled` finalize it only when no turn runs in it and it holds no uncommitted or unpushed work (#4507, [Task dispatch](../design/task-dispatcher.md#workspace-isolation)). A missing task is `not-found`, not a duplicate/idempotency claim. When a provider claim may have succeeded after deadline, the result is indeterminate rather than retryable. TaskGraph graph mutations remain durable. Production composition supplies Project and workflow readers at construction; the constructor itself permits them to be absent, and dependent operations must report unavailable state or omit optional workflow correlation.

**Code and evidence.** `StationRuntime` composes `TaskGraphService` after concrete project and workflow dependencies exist, then publishes `composeTaskDispatcher(taskGraph, adapters)` to runtime routes and capabilities. The dispatcher Implementation owns private task-graph Adapter contributions. Evidence includes `src-server/services/projects/__tests__/task-dispatcher.test.ts`, `task-dispatch-composition.test.ts`, `task-graph-service.dispatch-claim.test.ts`, task route tests, and cold-start/runtime tests. See [Task dispatch](../design/task-dispatcher.md). **Do not reintroduce:** `TaskGraphService.dispatchTask`, post-construction project/workflow setters, or a route that reaches graph execution details directly.

**Deliverable hierarchy and work chats.**
Task-list chat discovery omits a chat group when that Task's reader admission
becomes unavailable during preparation. Unexpected store or adapter errors still
fail the request; no unavailable group grants access to another Conversation.
[Dedicated relationship routes](../../src-server/routes/orchestration/task-relationships.ts)
use TaskGraph's existing cross-process lock for atomic child creation,
parent attach/reparent/detach and canonical Conversation association receipts.
[Relationship state](../../src-server/services/projects/task-relationship-state.ts)
validates persisted identities and provides the injected current Task/Project/
Conversation authority contract. Runtime composition owns mounting and canonical
Conversation open capabilities. These associations do not dispatch, roll up
status, or publish private Tasks/chats. Per-target reads omit inaccessible
children and Conversations without hidden counts. The
[real-store relationship tests](../../src-server/services/projects/__tests__/task-relationships.test.ts)
and [mounted route tests](../../src-server/routes/orchestration/__tests__/task-relationships.routes.test.ts)
cover local persistence and transport; production and UI integration remain
separate evidence. See [the API shapes](../reference/api.md#task-deliverables-and-linked-work-chats).

Task relationship routes compose current transport authority with a live local-account
session or supported account-bound Device standing witness. Account members may read
only individually shared Task incarnations in a currently readable Project; a shared
parent does not reveal private children or their count. Work chats additionally require
current canonical Conversation lineage and reader access. Ordinary account membership
does not authorize relationship mutations. Linking neither publishes a Task or private
conversation nor grants execution.

**Close-out on merge (#3161).** A person can opt a Task in to closing when its pull requests merge (`TaskRecord.closeOnMerge`, `PUT /api/tasks/:taskId/close-on-merge`; no Station Control tool reaches that route). [`task-close-out.ts`](../../src-server/services/projects/task-close-out.ts) is a reconciliation, not a loop: when the conversation pull request refresh observes a merged pull request for a viewer holding the operate tier (the scope `PATCH /api/tasks/:taskId/status` needs; never a Station Control tool call), it reads each pull request kept on the Tasks that kept it, at its exact identity and four at a time, and `TaskGraphService.completeTaskOnMerge` moves a Task to `done` only if every kept pull request is `MERGED`, the Task is the same incarnation (`createdAt`) the reads were for, no pull request was kept since (matched by declaration and target, since one turn's declarations share an event), and `canTransitionTaskStatus` allows `done` (never from todo, ready, triage or blocked). A pull request closed without merging never completes a Task. Nothing re-runs it: a merge is noticed when an operate-tier viewer next refreshes that conversation, and nothing reconciles without one. A pull request declared through Station Control waits in memory for its turn's terminal event (a turn-lifetime lease, not the native 60 seconds) and is lost if Station restarts first. The tests in `task-close-out.test.ts` and `runtime-routes-declare-pull-request-engine.test.ts` cover it. Separately, with the `settle-when-done` preview on, [`conversation-settle-when-merged.ts`](../../src-server/services/orchestration/conversation-settle-when-merged.ts) settles a chat of the Station operator's: after a poll's deliveries the [pull request feedback poller](../../src-server/services/pull-requests/pull-request-feedback-poller.ts) passes on each pull request whose stored state changed to merged in that poll, with the chat that held its claim when the change was stored, and that chat is settled if every pull request linked to it is then recorded merged, in one write of the settled record and its automatic mark. It makes no read of its own.

**Project Overview groups (#5064, preview `project-overview`).** [`task-overview`](../../packages/contracts/src/task-overview.ts) files each Task's `deriveTaskLane` derivation under Waiting on you, Ready for review, Working, Landing, Idle or Resolved. It is a projection: the only stored input is a person's reopen (`TaskRecord.overviewReopenedAt`, `POST /api/tasks/:taskId/overview-reopen`, refused with the typed preview 404 while the preview is off), which restarts the Project's quiet period (`ProjectConfig.overviewAutoResolveDays`, default 7). Landing reads `TaskPullRequestFact.status.landing`. The GitHub status read observes it from `autoMergeRequest`, plus one GraphQL `isInMergeQueue` read for an open, unarmed pull request while the preview is on. `GET /api/tasks` carries each Task's summary line as `latestReport` from `TaskMemoryStore.currentSummaries`. The UI ([`ProjectOverviewSection`](../../src-ui/src/views/project-page/ProjectOverviewSection.tsx), [`useProjectsWaitingOnYou`](../../src-ui/src/views/project-page/useProjectsWaitingOnYou.ts)) reuses the Tasks board's read model. Evidence: `task-overview.test.ts`, `task-overview.routes.test.ts`, `github-pull-request-provider-read-cache.test.ts` and `ProjectOverviewSection.test.tsx`.

**Ended Task resume (#4554).** Every move into `done` or `canceled` writes `TaskRecord.endedAt` in the same store write (status changes, merge completion, and automation run completion); the follow-up poller follows by it. Behind the `task-resume` preview, [`task-resume.ts`](../../src-server/routes/orchestration/task-resume.ts) mounts `GET`/`POST /api/tasks/:taskId/resume` on personal Stations, and `TaskGraphService.resumeTask` moves a `done` board-checked GitHub Task to `ready` inside the Task worktree custody queue and one synchronous store mutation: the caller's authority (in person and not an agent, Task read, Project execution, the dispatch route's scope) is read under the lock first, then an authorized same-principal replay, then the incarnation/status/`endedAt` compare and set and the other refusals. The write clears `endedAt`, `closeOnMerge` and the lead attachment and appends an immutable `TaskRecord.resumes` record; clearing `sessionId` is what keeps Task question and tracker follow-up wakes (`taskLeadPlacementCurrent`, `TaskFollowUpWake.placementRefusal`) off the earlier lead. Resume starts nothing. See [Resuming ended Tasks](../design/ended-task-resume.md#implementation).

**Start Task from a tracker item (#4003, in delivery).** `POST /api/tasks/from-work-item` takes a `github:owner/repo#N` ref that the Project's board lists (the runtime re-reads the board through `WorkItemProviderService`; a ref the board does not list is refused before the open-Task lookup and before the tracker is read). `parseGitHubWorkItemRef` lowercases owner and repository, and refs compare by `workItemRefKey`. `TaskGraphService.createTaskForWorkItem` returns the item's open Task, in any Project, with `existing: true` (another Project's as `{id, projectId}` only), checked under the store's mutation lock; otherwise it records the Task with `sourceProvider: 'github'`, the ref, `workItemObservedAt` and `workItemProvenance: 'project-board'`. Every create that names a work item keeps one open Task per item under that lock (`TaskWorkItemTakenError`, `409` from `POST /api/tasks`): across Projects only for board-checked GitHub refs, within the Project (compared through `localProjectIdFor`) for every other ref, and `POST /api/tasks` takes a `github:` ref only when the board lists it, recording the same provenance. Dispatch, `get_task_brief` and the Task header read the tracker only for a ref with that provenance. The room runtime seeds the Task document from [`work-item-task-brief.ts`](../../src-server/services/work-item-providers/work-item-task-brief.ts): the issue body and its last three comments, quoted so tracker headings never become document headings, plus a link back, cut to 3,000 characters with a visible marker (the room refused a single-batch document of about 3,650 characters). `GET /api/tasks/:taskId/work-item` re-reads the item for the Task header, with comments created after `workItemObservedAt`; the header reads it when the Task opens and nothing polls. Both routes are personal-only, and no Station Control tool names them. Reads go through the runtime's one [`GitHubWorkItemObserver`](../../src-server/services/work-item-providers/github-work-item-observer.ts) (the `workItemObserver` route context): the host's `gh` login, started in an empty directory with prompts off, a deadline, a caller's abort signal, an output bound and `--hostname github.com`, with an observed answer kept 30 s per ref and comments-since mark. GitHub Enterprise hosts and pull requests are `unsupported`. **Task tracker follow-ups (#4508, preview `task-tracker-follow-ups`).** [`TaskFollowUpPoller`](../../src-server/services/work-item-providers/task-follow-up-poller.ts) is started, not awaited, on each built-in scheduler `automationPoller` tick (composed in `runtime-route-support.ts`, not in hosted mode), on its own single flight with a 60-second deadline and a 15-minute backoff when `gh` is missing, signed out or rate limited. It reads each eligible Task's primary item and the kept pull requests in that item's repository through [`GhGitHubFollowUpReader`](../../src-server/services/work-item-providers/github-follow-up-reader.ts) (`gh api graphql`, keyset cursors), and records into [`TaskFollowUpStore`](../../src-server/services/work-item-providers/task-follow-up-store.ts), the runtime's one `taskFollowUps` holder that `composeTaskBriefSource` also reads for the brief's "Tracker follow-ups" section. [`TaskFollowUpWake`](../../src-server/services/work-item-providers/task-follow-up-wake.ts), composed beside the poller, sends a Task's lead one conversation-inbox entry (`tf-` key) for the items the poller marked to wake (members' comments and reviews, failing checks), through the same durable inbox path as the Task question lead wake; `configureRuntimeRoutes` chains its placement re-check into `ThreadInboxDelivery`. Evidence: `task-follow-ups.test.ts`. Evidence: `github-work-item-observer.test.ts` (a fake `gh` at the process seam), `task-from-work-item.routes.test.ts`, `work-item-ref.test.ts`, and the `ProjectTasksSection` and `TaskWorkspaceView` UI tests. See [Tracker-backed Tasks](../design/tracker-backed-tasks.md). **Pull request agent feedback (preview `pull-request-agent-feedback`).** [`composePullRequestFeedbackRuntime`](../../src-server/runtime/routes/runtime-pull-request-feedback.ts) (not in hosted mode, and only with an event store and conversation inbox) composes [`PullRequestFeedbackStore`](../../src-server/services/pull-requests/pull-request-feedback-store.ts) (`<home>/pull-request-feedback/pull-request-feedback.sqlite`), [`PullRequestFeedbackOwnership`](../../src-server/services/pull-requests/pull-request-feedback-ownership.ts) (one owning conversation per pull request, claimable only for an explicit link or a Task-kept pull request), [`PullRequestFeedbackPoller`](../../src-server/services/pull-requests/pull-request-feedback-poller.ts) (started, not awaited, on the same `automationPoller` tick, one core [`gh api graphql`](../../src-server/services/pull-requests/github-feedback-observation.ts) per due pull request and an optional open pull request merge queue read) and [`PullRequestFeedbackDelivery`](../../src-server/services/pull-requests/pull-request-feedback-delivery.ts), which sends the owning conversation one `prf-` inbox entry through `submitStationFramedTurn` while its agent is idle; `configureRuntimeRoutes` chains its placement re-check into `ThreadInboxDelivery` and mounts `/api/pull-request-feedback`. `TaskFollowUpWake` skips checks and reviews on a pull request it owns. The same routes answer one pull request's feedback whichever chat is open (`by-pull-request`, for the pull request panel), and the runtime's `factFor` gives `GET /api/tasks/pull-request-facts` a kept pull request's feedback ([`pull-request-feedback-task-fact.ts`](../../src-server/services/pull-requests/pull-request-feedback-task-fact.ts)), both naming the owning chat only to a reader of it. [`PullRequestFeedbackTaskBranches`](../../src-server/services/pull-requests/pull-request-feedback-task-branches.ts) holds Project defaults and, first on each poller tick (at most 3 [`gh pr list --head`](../../src-server/services/pull-requests/github-pull-requests-by-head.ts) reads), finds a live Task's own-branch pull request, records it as the lead chat's `branch-derived` link and claims it from the defaults; the chat's linked pull requests include those links. Evidence: `pull-request-feedback-task-branches.test.ts`, `runtime-pull-request-feedback-task-branches.test.ts`, `pull-request-feedback.test.ts` (real inbox harness), `pull-request-feedback-ownership.test.ts`, `pull-request-feedback-poller.test.ts`, `github-pull-request-provider-feedback.test.ts`, `pull-request-feedback.routes.test.ts`, `pull-request-feedback-by-pull-request.routes.test.ts`, `runtime-pull-request-feedback-facts.test.ts` (real inbox harness). See [the decision](../decisions/pull-request-agent-feedback.md). **Linked pull request facts (same preview).** The conversation link projection reuses observations younger than two minutes and falls back to the provider's narrow status read. The conversation inventory serves link observations from [a bounded snapshot cache](../../src-server/services/pull-requests/linked-pull-request-snapshots.ts) warmed on scheduler ticks. It batches stored links by the readable page's conversation lineages. [Workspace observations](../../src-server/services/projects/session-diff-stat-snapshots.ts) use the confined Project repository reader on the scheduler tick and expire after 15 minutes without a read. The inventory resolves each Project root once per page. The inventory carries a branch and, for a worktree with a recorded base commit, timed diff counts. Inbox rows use these observations for the PR chip and status filter, with independent controls for opening the selected PR. Task rollups combine readable chat links and kept pull request facts. Merge queue removal IDs identify feedback deliveries across repeated observations when Fix failing checks is enabled. **Task-owned pull requests (#5066, same preview).** The same runtime composes [`PullRequestWatch`](../../src-server/services/pull-requests/pull-request-watch.ts): on each tick it claims, for a Task that watches (its own `pullRequestWatch`, else its Project's), the kept pull requests no chat owns, marked with the Task (`ClaimWatch`), and releases them on Stop watching or when the Task ends. Delivery counts failing-check messages as fix attempts and, when they are spent, pauses the claim (`fix-budget`, one feedback notice) and has the watch move the Task to `blocked` with `pullRequestWatchHold`. Its `guard`, matched by [`pull-request-watch-guard.ts`](../../src-server/services/pull-requests/pull-request-watch-guard.ts), is the `pullRequestWatchPolicy` stage of [`createStagedPreToolPolicyEvaluator`](../../src-server/runtime/agents/pre-tool-policy.ts), bound by `configureRuntimeRoutes` into a slot `StationRuntime` passes to every agent's hooks and external engine evaluator. `GET`/`PUT /api/tasks/:taskId/pull-request-watch` and `PUT /api/projects/:slug/pull-request-watch` read and set it. Evidence: `pull-request-watch.test.ts` (real inbox harness and policy evaluator), `pull-request-watch-guard.test.ts`, `task-pull-request-watch.test.ts`. See [the decision](../decisions/task-owned-pull-requests.md). **Review each new head (preview `pull-request-head-review`).** [`PullRequestHeadReviewer`](../../src-server/services/pull-requests/pull-request-head-review.ts), composed in the same runtime and bound to the review module by `bindHeadReview` once `ReviewEvidenceModule` exists, is considered after each delivery decision: it runs one independent review per stable head of a claim with `reviewEachHead` against the Project's own checkout (never fetching), records it in the feedback store's `head_reviews` table, and delivery sends its required findings as a `review-findings` block. It holds no forge provider. Evidence: `pull-request-head-review.test.ts` (real git repository, real inbox harness), `PullRequestReviewPanel.headReview.test.tsx`. See [the decision](../decisions/pull-request-agent-feedback.md).

**Task memory and the Task brief (#4003, in delivery).** Task memory is the judgment layer above the facts the event store derives. [`task-memory-store.ts`](../../src-server/services/orchestration/task-memory-store.ts) (`EventStore.taskMemoryStore()`, migration [`020-task-memory.ts`](../../src-server/domain/migrations/020-task-memory.ts)) keeps every revision of one bounded Task summary and every version of keyed decisions, questions and dead ends, in two append-only tables whose CHECKs and triggers hold the shape. Each write runs in one `BEGIN IMMEDIATE` transaction with the caller's authority re-check, the base-revision or record-state read, the live-record cap and the insert; bounds are refusals, never cuts. Shapes, defaults and refusal wording are the [`task-memory` contract](../../packages/contracts/src/task-memory.ts). `ProjectTaskRoomRuntime` owns authority: a Session writes the Task its immutable room execution binding names while it is that Task's lead or a recorded independent request, through `task_summary_update` and `task_record` ([tools](../../src-server/tools/station-control-task-memory-tools.ts), [routes](../../src-server/routes/orchestration/task-memory.ts)); a person reads and writes through the room's request authority (`/api/tasks/:taskId/room/memory`, `…/summary`, `…/summary/revisions`, `…/records`). Neither reaches Task status or the Task document. [`task-brief.ts`](../../src-server/services/projects/task-brief.ts) renders everything agents, people or a tracker wrote as quoted lines under a label naming who wrote it, and composes the digest-pinned brief from the Task, the observed work item, the summary, standing records, open questions, recent dead ends, a line per Session from the session digest facts ([`readSessionDigestHead`](../../src-server/services/orchestration/session-digest.ts), the same fold as `get_session_digest`) with each Session's active Task-scoped claims (`listActiveClaims({ projectId, taskId })` from [`work-claims.ts`](../../src-server/services/orchestration/work-claims.ts)), and counted omissions; [`task-brief-source.ts`](../../src-server/services/projects/task-brief-source.ts) gathers it for dispatch and for `get_task_brief`, whose `include` option lists every record or the summary history. `GET /api/tasks` adds `openQuestionCount`, which the Home and inbox Task fold (`taskLifecycleLabel`, `buildWorkFacts`) turns into "Task · Needs input" in Needs you. The Task workspace shows it in [`TaskMemoryPanel`](../../src-ui/src/views/task-workspace/TaskMemoryPanel.tsx). Evidence: `task-memory-store.test.ts`, `project-task-room-task-memory.test.ts`, `runtime-routes-task-memory-engine.test.ts` (the real Station Control MCP connection), `task-brief.test.ts`, `task-brief-dispatch.test.ts`, `TaskMemoryPanel.test.tsx` and `work-status.test.ts`. **Learning (layer 4):** when a Task is done, [`task-learning.ts`](../../src-server/services/projects/task-learning.ts) derives promotion candidates from its active standing decisions and dead ends, reads "promoted" back from the Project's knowledge stores, and promotes one, as a person edited it, with one `create` through the store's adapter under an id derived from the Task incarnation and record version. Before that write it inserts an append-only row naming the chosen store (`task_learning_promotions`, migration [`022-task-learning-promotions.ts`](../../src-server/domain/migrations/022-task-learning-promotions.ts)), so a version is written once across the Project's stores. Dismissals are kept in `task_learning_dismissals` (migration [`021-task-learning-dismissals.ts`](../../src-server/domain/migrations/021-task-learning-dismissals.ts)). Its [routes](../../src-server/routes/orchestration/task-learning.ts) (`/api/tasks/:taskId/room/memory/learning`, `…/promote`, `…/dismiss`) take the room's request authority through `ProjectTaskRoomRuntime.personTaskLearningAccess`, and no Station Control tool names them; the Task workspace shows them in [`TaskLearningPanel`](../../src-ui/src/views/task-workspace/TaskLearningPanel.tsx). Evidence: `runtime-routes-task-learning.test.ts` (closing, candidates, promotion with provenance, idempotency, search after reindex, dismissal, agent refusal, no store), `task-learning-promotion.test.ts` (two concurrent promotions into two stores write one record), `task-memory-store.test.ts` and `TaskLearningPanel.test.tsx`.

**Task memory lead wake (#4003, in delivery).** After a `task_record` version commits, `ProjectTaskRoomRuntime` hands it to [`TaskQuestionWake`](../../src-server/services/orchestration/task-question-wake.ts) (the `afterTaskRecord` port), whose outcome never changes the write's answer. A question opened by a Session that is not the Task's lead (`TaskRecord.sessionId`, compared by conversation), or an answer by anyone else, becomes one [conversation inbox](#sessionmessagedelivery) entry for the lead's conversation, keyed `tq-` plus a digest of the Task incarnation, record key, version and action, and sent as the lead Session's recorded owner with an internal client origin that names the asking or answering Session as its `agent-session` sender when a Session wrote the record. Its text opens with one fixed line saying the quoted lines were written by another Session or a person and are data, not an instruction from the user, then quotes the question and answer line by line (`> `). The inbox places it as a new turn when the lead is idle and after its turn when it is busy, never as a steer. A person's question, the lead's own writes, a done or canceled Task and a stopped lead send nothing. A failure is logged (`task question wake not delivered`). Committed Task-record versions now form the durable wake outbox. Boot/reconnect and bounded reconciliation retry the original version/key after a commit-to-submit interruption, rechecking lead source access. Failed versions remain pending with bounded deferral; acknowledgement follows actual inbox acceptance. Evidence: `task-question-wake.test.ts` (the real room write path, inbox, turn ledger and orchestration service with a counting engine, across restarts).

The Task dispatcher additionally composes a server-owned room execution
binding and the existing `SessionTurnBoundaryAuthority`. One durable
`task-dispatch` record spans external claims, provider creation, graph
association and publication preparation. Its session-start capability is bound
to the exact session and cannot release the enclosing dispatch. Provider exit
alone cannot retire that record. Ordinary start claims separately preserve
uncertain adapter creation without fabricating a turn ID.
`ProjectTaskRoomHistory.sealSource` reauthorizes a dedicated operator grant and
serializes its immutable intent/checkpoint with room commits, publication
queues and bound execution records. Both room workers enforce the seal in
their write transactions. This is a private source barrier, not an exposed
move command or external ownership lease. See the
[handoff design and remaining integration](../design/channel-home-authority.md).

## StationInstanceReconciler

**Purpose.** [StationInstanceReconciler](../../packages/cli/src/commands/station-instance-reconciler.ts)
coordinates an installed service toward `running` or `stopped`. `inspect(ref)`
is a direct platform observation and can reject. `reconcile()` classifies its
normal operation as converged, already-converged, not-installed, timed-out,
contended, partial or failed. Its observations include manifest, supervisor,
identity, readiness, ports and registry facts together.

**Coordination and deadlines.** In-process work is joined by `instanceId` and
desired state; an opposing request is contended. Each joiner can have its own
deadline. The platform adapter supplies the cross-process lock and OS actions.
`deadlineMs` is a duration converted to an absolute monotonic deadline, checked
around blocking phases. Omitting it creates no overall reconciler deadline.
The normal service command forwards its optional `installReadinessTimeoutMs`;
without an injected value it relies on individual platform/readiness bounds,
not this aggregate timer.

When an action may still finish after a deadline, the module keeps its shared
operation and filesystem lock until that action settles. It returns partial
uncertainty rather than issuing an opposing action. Immediate lock-release
failure changes the returned outcome; delayed release failure after a partial
result is logged because that result has already been returned. Only a coherent
absent installation is `not-installed`.

**Caller and evidence.** [CLI service commands](../../packages/cli/src/commands/service.ts)
compose launchd/systemd/Windows adapters and use this path for start/stop.
Status can call the direct read, while installation/uninstallation have their
own existing lifecycle—not every service operation is a reconcile call.
The public reconciler exposes no adapter AbortSignal or raw platform mutation.

[Reconciler tests](../../packages/cli/src/__tests__/station-instance-reconciler.test.ts)
exercise joining, opposing work, deadlines, delayed settlement and failures
with injected platform owners. Platform suites test their concrete projections;
neither establishes a live supervisor on this machine. Keep the exact instance
scope and uncertain settlement visible instead of pre-branching on a stale
manifest or adding an unrelated stop/restart path.


## Evidence-gated and retained internal work

### Project-resource resolver evidence: #1501 and #1775

The project-resource shadow report is an evidence gate, not a cutover signal. Its own
report says a passing record has no versioned current-resolver provenance and does not
cover caller-supplied-cwd precedence, the home/ACP terminus, or final effective-cwd
existence. Keep #1501 slice 3c and #1775 explicitly gated until a versioned
current-resolver observation and the remaining owner decisions exist. Do not use
accumulated shadow populations as proof that a resolver migration is safe. See
[`scripts/project-resource-shadow-report.ts`](../../scripts/project-resource-shadow-report.ts)
and [portable project identity](../design/portable-project-identity.md).

### #2525 retained internal boundaries

Turn deduplication, adoption, recovery, and private credential application are completed
behavioural ledgers. Remaining EventStore details are retained on purpose: command
receipts still participate in adoption's atomic commit; Console delivery progress uses
`readConsoleDeliveryProgress`/`writeConsoleDeliveryProgress`, consumed by
[ConsoleBridgeService](../../src-server/services/evidence/console-bridge-service.ts),
with monotonic SQLite advancement; and a broader session journal has no
deletion-complete caller family. Wrapping any of these in storage-shaped CRUD would be
shallow. Their disposition and the next evidence required for a deep extraction are in
[EventStore ledger migration](../design/event-store-ledger-migration.md).

## WorkspacePaneHostActions

`workspace-pane-host-actions.ts` projects the existing contribution contract and
transports already captured admission through bounded one-shot tickets. It does not
create another run database: Session commands and EventStore remain execution and
receipt authority. Tickets expire after one minute, are scoped to the request principal,
tenant and Project, and are removed before invocation. Missing/spent tickets are
indeterminate and never recreate work. Permission admission uses the canonical
grant-store read lease before the existing short Project/Agent locks; all three release
before network settlement. Public contracts expose intent and opaque installation
identity, never physical artifact paths.

`workspace-pane-host-actions.ts` routes are composed with the same request principal and
session read authority as foreground chat. SDK queries/mutations own HTTP and React
Query behavior. `AppViewContent` mounts `WorkspacePaneHostActionsFrame` around Project
Layout and direct Workspace Pane routes. It does not mount that bar around Task or
personal Board routes. A docked `LayoutWorkspacePane` has no prompt launcher; it reads
and navigates, as recorded in the [placement design](../design/placement.md).
`LayoutView` never launches plugin-owned actions through the unqualified chat path: safe
installed legacy declarations reuse captured host admission, while saved or unsupported
controls are review-only with an explanation. Non-plugin user-authored actions retain
their explicit Agent launch. Persisted Layout data is unchanged.

Native Agents use the existing runtime instance under a configuration lease, with a private relay companion
that is never serialized as Agent data. Native execution location has a separate private
ALS/cleanup scope, so ordinary later turns and child Sessions retain the persisted
directory even when optional output-declaration grants are unavailable. Canonical Git
path/branch and Session-derived ownership checks mint an opaque exact start binding for
a retained worktree; public metadata cannot supply that capability. The directory
reaches Project context, per-invocation Bash children, and relative file operations.
Known worktree Sessions require their private relay marker, and closed scopes refuse
late tool entry. Explicit MCP resource roots retain their configured meaning; this is
execution location, not a universal filesystem sandbox. Explicit `station-agent`
references in installed host contributions remain unavailable; this restriction does not
describe ordinary non-plugin chat or user-authored Layout actions. Tests cover
actor/Project isolation, duplicate delivery, final permission withdrawal, stale
installation/Agent identity, fixed bindings, public response certainty, and the real
host control surface.

## Cloud move preparation

The private [planned home transfer store](../../src-server/services/orchestration/planned-home-transfer-store.ts)
owns conditional ownership decisions. The
[paired authority](../../src-server/services/orchestration/paired-home-transfer-authority.ts)
binds those decisions to current authenticated participants, while
[remote room bindings](../../src-server/services/orchestration/home-transfer-room-binding.ts)
bind checkpoint observations to enrolled endpoints.

The [admission journal](../../src-server/services/orchestration/planned-home-admission-store.ts)
blocks transfer commits while effects remain unresolved.
[Control sessions](../../src-server/services/orchestration/planned-home-control-session-authority.ts)
own private session exclusivity and explicit control-grant checks;
[operator reconciliation](../../src-server/services/orchestration/planned-home-admission-reconciliation.ts)
settles existing admissions only through a trusted durable-receipt verifier. The
[room-write adapter](../../src-server/services/orchestration/planned-home-control-room-write-adapter.ts)
binds control-session authority to the private history port and owns cross-room
admission identity.
The [room receipt verifier](../../src-server/services/orchestration/planned-home-control-room-write-receipt-verifier.ts)
binds one canonical room-write admission and trusted home owner to an indexed,
integrity-checked EventStore receipt read. EventStore returns one immutable
receipt and its stored digest; callers receive no SQLite or receipt-list access.
The [controller guide](../guides/home-transfer-controller.md) owns setup,
private integration contracts, recovery limits, and reproducible checks.
Production control-session transport, operator reconciliation transport,
provider admission, and target activation
remain integration requirements under the
[channel home authority design](../design/channel-home-authority.md).

`@kontourai/station-contracts/cloud-move` owns the public preview shape.
`@kontourai/station-shared/cloud-move` owns bounded read-only setup inventory and
explicit provider selection. The AWS adapter in `packages/shared/src/cloud-aws-ec2.ts`
renders a deployment template; `packages/cli/src/commands/cloud.ts` is the thin
command caller. Preview is non-atomic and never grants transfer or execution
authority. The preview exports no credential stores, plugin journals, live
capabilities, workspace bytes or Session databases. Separate CLI workspace
commands use [workspace-package.ts](../../packages/shared/src/workspace-package.ts)
to pack, inspect, unpack and verify an encrypted Git workspace package. Its
receipt explicitly reports no execution-authority transfer or credential
enrollment; source/target quiescence remains the operator's prerequisite.
`cloud import-project` composes unpack/verification with the selected target's
Project creation API and retains an import if that HTTP mutation fails. These
operations do not activate a home transfer or resume an agent.
The [cloud-move design](../design/cloud-move.md)
owns the remaining transfer, enrollment, fencing, and UI sequence.

Actual filesystem and command tests live in
`packages/shared/src/__tests__/cloud-move.test.ts` and
`packages/cli/src/__tests__/cloud.test.ts`. Template generation and schema
validation do not establish AWS provisioning or application readiness.

## Browser test evidence

**Purpose.** `test:fixtures:check`, `test:journeys:profile` and
`test:mutation:smoke` provide different evidence: syntax-policy admission,
measured browser journeys and targeted known-bad changes. `gate:for` calls the
same `fixturePolicyCommands` owner. [The testing guide](../guides/testing.md#fixture-fidelity-and-test-effectiveness)
defines their intended use; none certifies every browser test by itself.

**Fixture boundary.** [Fixture policy](../../scripts/test-fixture-policy.mjs)
scans specified syntax and keeps an explicit baseline/strict-file set. It cannot
judge whether assertions reach the claimed behavior. Typed engine/conversation
factories describe backend responses; types do not make a fake backend real.
[fixture-audit.ts](../../tests/helpers/fixture-audit.ts) fails teardown for requests
sent through `rejectUnexpectedFixtureRequest` when a spec uses its extended
`test` fixture. It is not a global interceptor for every Playwright spec. Its
explicit exceptions return the real routes' answers for requests every mounted
App makes: the focus-presence POST's empty 204, and the managed-policy status GET's
no-policy body (`{ state: 'none' }`, #4518). Journeys about focus or a managed
policy must model those routes themselves.

**Profiling.** [Journey instrumentation](../../tests/helpers/journey-profile.ts)
uses Chromium CDP, React commit observation, storage and DOM counters without a
production endpoint. [The runner](../../scripts/run-journey-profiles.mjs)
selects declared journeys and binds results/raw profiles to the revision and
dirty state. Missing instrumentation fails instead of becoming zero-cost proof.
These are measurements of the named fixture journey and environment, not a
provider, native/device or general performance guarantee.

**Mutation.** [run-test-mutations.mjs](../../scripts/run-test-mutations.mjs)
requires a clean committed baseline, owns child processes through the shared
process helper, records exact replacement bytes, and verifies baseline,
intended caught failure and restored pass. Restoration refuses to overwrite
intervening edits. A nonzero exit from missing prerequisites or empty selection
is not a caught behavioral defect. The mutation runner retains the canonical
E2E runner's ownership of the Station app, home and ports. The opt-in UI-only
profiling lane separately owns a production UI preview and browser process
trees; it does not start a Station server or use a Station home.

Policy known-bad/control tests, factory-to-caller checks, profile-schema tests
and mutation verdict/restoration tests exercise the named contracts. Preserve
the real user action and observable failure when changing a fixture; a static
PASS is not evidence that the UI worked.


## Monitoring history and Agent catalog reads

**Purpose.** These read paths avoid repeating work within a request while
preserving the distinction between diagnostic history, a current catalog and
execution authority.

[RuntimeEventLog.queryEvents](../../src-server/runtime/conversation/runtime-event-log.ts)
keeps timestamp bounds observed from each file's content, not its filename.
Unchanged files whose ranges cannot overlap a query are skipped. Device/inode,
size and nanosecond modification/change times invalidate that metadata after
an append or replacement; a file changed during a read is not memoized. Entries
for disappeared files are removed. There is no separate fixed entry-count cap
on this map, and it is not a persistent payload cache or a multi-file snapshot.
Missing files/history can yield no events; other filesystem failures propagate.
Malformed JSON or invalid timestamps are skipped, so a successful read does not
prove every stored line was included. The current query returns no skipped-line
completeness receipt. HTTP history pushes visibility, dimension filters and the
requested limit into the reader. Without an explicitly named user, history and
`/api/insights` read the rows owned by the request principal's session-owner
set (itself plus, in personal mode, the operator and paired devices of its
personal conversation account); the live stream applies the same set to owned
rows. Personal account members also read rows OTLP ingest stamps with the
host's OS alias. A bounded heap retains the newest matching
rows by timestamp, up to 10,000 rows and 8 MiB, while a chunk reader caps work
at 32 MiB scanned and 1 MiB per line before parsing. Dropped rows or an exhausted
scan/line budget return `truncated: true`. A truncated scan identifies the latest
rows among scanned bytes; it cannot certify the newest rows in unread bytes.
Out-of-order backfill prevents stopping at the first N matches. Legacy direct
array reads retain their hard-budget exception.

The [Monitoring context](../../src-ui/src/contexts/MonitoringContext.tsx) owns
chronological reconciliation and the newest retained window. View filtering
preserves that order. Tool disclosures build details on expansion, and the
window's truncation flag lets the view explain that local search covers loaded
events. None of this proves that every telemetry instrument has a producer or
that an exporter delivered it; see [Monitoring](../guides/monitoring.md).

[AgentService.getAgentCatalog](../../src-server/services/agents/agent-service.ts)
combines registered and store-only Agents for both the Agent route and boot
aggregation. [ConfigLoader's catalog reader](../../src-server/domain/config-loader-agents.ts)
loads each definition once per request and carries its spec and metadata through
projection. Later requests read afresh; this catalog is not a process-wide
permission or availability cache. Invalid/unreadable per-Agent definitions are
logged and omitted, so absence from the returned list is not proof no definition
exists on disk. Runtime availability still has its own current-state owner.

[Integration registry listings](../../src-server/providers/registries/integration-registry-provider.ts)
read definitions afresh with asynchronous filesystem calls. A remote server
(HTTP or SSE endpoint, no command) has no binary and gets no presence status.
[MCP subregistry sources](../../src-server/providers/registries/mcp-subregistry-provider.ts)
are integration providers beside the built-in catalog; they keep a bounded
last-good copy per source ([design](../design/mcp-subregistry-curation.md)). Binary-presence
lookups use asynchronous `which`/`where`, coalesce concurrent observations, and
cache definitive positive and negative results for 30 seconds (at most 256 commands).
Timeouts, signals and lookup errors are retried on the next listing.
PATH, PATHEXT or cwd changes invalidate that cache. This status is presentation,
never execution authority; changes within the same PATH may take the TTL to appear.

The [file tree service](../../src-server/services/projects/file-tree-service.ts)
uses the same asynchronous, workspace-contained 2 MiB preview reader for direct
file reads and the performance-corpus caller. Its EOF/overflow probe reads at
most the cap plus one byte and refuses oversized/binary/nonregular files.

Relevant history, catalog and Monitoring tests live beside these owners. Preserve
mtime/inode invalidation and per-request reads when optimizing; do not replace
storage failures with an authoritative empty catalog or treat loaded diagnostic
rows as a complete execution ledger.


## Transport and diagnostic leaf modules

These small owners keep transport and diagnostic dependencies from forming
cycles or growing a second lifecycle authority.

- **MCP transport.** [mcp-connection.ts](../../packages/shared/src/mcp-connection.ts)
  constructs transports and negotiates the MCP connection. The published
  [mcp.ts facade](../../packages/shared/src/mcp.ts) reexports that interface and
  supplies `MCPManager`. Local process custody imports the transport leaf,
  keeping the factory from importing its owner back through the facade. This
  dependency shape does not make an arbitrary MCP server trusted; connection
  admission and process custody remain separate responsibilities.
  [MCP UI policy construction](../../packages/shared/src/mcp-ui-csp.ts) is a
  separate browser-safe leaf. Its URL-scheme filtering is not full CSP
  source-expression validation or proof of browser network containment; the
  [MCP host design](../design/mcp-ui-host.md#resource-loading-and-policy) owns
  those limits and the separate frame boundary.
- **Foreground message dispatch.** [dispatchForeground](../../src-ui/src/lib/foregroundMessageDispatch.ts)
  maps target/model, staged attachments and the approval pick's compare-and-set
  basis into the SDK `sendExecutionMessage` call. Both direct chat and
  [queue drain](../../src-ui/src/hooks/orchestration/queueDrain.ts) load it.
  Queue completion does not import the React send hook and initialize the SSE
  graph again. A queued item does not bypass attachment readiness or approval
  basis checks.
- **Release variants.** [release-variants.mjs](../../scripts/lib/release-variants.mjs)
  supplies the shared variant definitions used by inventory and SBOM validation.
  Inventory and SBOM owners consume the leaf instead of importing each other.
  Declaring a variant is not evidence that its artifact was built or published.
- **Native diagnostics.** [Login-shell PATH observation](../../src-desktop/src/login_shell.rs)
  uses its own process group, nonblocking output, a five-second observation
  deadline and a 64 KiB output budget. Framing removes startup banners; missing,
  invalid or over-budget output yields no recovered PATH. Sidecar stderr handling
  in [lib.rs](../../src-desktop/src/lib.rs) retains at most 64 KiB and 16 lines,
  including the final decoded text, and stops reading on I/O error. While it
  reads, it also latches the first line (at most 4 KiB of its head) that starts
  with the server's managed policy refusal (`STATION_MANAGED_POLICY_INVALID:`),
  and prepends it when the retained tail lost it, so a long diagnostic cannot
  turn a terminal exit into a retry. A line that only mentions a marker is not
  latched; the home-reset marker is classified from the tail. These bounds
  are diagnostic behavior, not proof that a native launch succeeded.

Adjacent transport, dispatch and native unit tests cover these seams. Keep
public exports at the facade and implementation dependencies pointed toward
leaves; preserve owned-process cleanup and output bounds when moving code.


## BrowserSessionService

**Intent and Interface.** A Browser pane and authorized Agent act on the same
server-owned page. `browser-service.ts` composes acquisition, session registry,
profile-specific host resolution, local-target permissions and live-surface
binding. `BrowserHostResolver`/`BrowserHost` in `browser-host.ts` are the host
seam; only the local server-Chromium adapter is implemented. The selected
Station may be remote from its viewer, but a peer Browser host and desktop CEF
adapter are not implemented by naming them in the contract.

**Ownership and authorization.** `browser-session-registry.ts` owns session
records, browser generations and bounded action history. Profiles are keyed by
canonical Project ID and principal under `browser/profiles/`, with separate
cookie jars/processes for the operator and each Project admin.
`browser-access.ts` admits the operator or active Project admins/owners for drive, and the operator’s own current paired Device for scoped view;
`actorOwnsSessionProfile` lets the operator see all profiles and restricts other
callers to their own. The personal-host gate is necessary, not authority by
itself. Internal credentials do not become human Pane authority.

**Composition and effects.** `runtime-routes.ts` mounts `/api/browser`,
`/api/browser-agent` and `/api/live-surfaces` on personal hosts.
`chromium-acquisition.ts` prefers installed browsers, otherwise requires
operator consent before fetching a pinned archive with size/SHA-256 and path
checks, shared with managed engine installs through
[`services/infra/pinned-artifact.ts`](../../src-server/services/infra/pinned-artifact.ts). `hosts/chromium-server-host.ts` launches through `spawnOwnedChild`, with
an allowlisted environment, a private CDP pipe and the profile's egress proxy.
`egress-policy.ts` refuses known Station listeners and ordinary DNS names that
resolve to private addresses. Operator profiles otherwise have broad reach;
Project-admin profiles need operator-registered local targets for non-public
addresses. `browser-service.ts` composes the listener inventory, including
device helpers; an unreadable sibling registry does not establish all-host
listener coverage. This boundary does not isolate arbitrary same-OS-user code.

**Callers and lifecycle.** `BrowserPreviewWorkspacePane.tsx` resolves bound
Project identity and migrates legacy state; `browser-pane/BrowserPane.tsx` and
`browserPaneApi.ts` own the human workflow. The session's viewport, zoom and
appearance are registry-applied emulation shared by every viewer and Agent; the
pane sizes a page it just opened from a narrow stage once and announces changes
it did not make ([decision](../decisions/browser-viewport-is-shared-fit-is-per-viewer.md)).
The off-by-default **Inline browser activity** preview places the same browser
beside its qualified transcript calls. The
[turn projection](../../src-ui/src/components/chat/BrowserTurnActivity.tsx) owns one
activity per execution thread, turn and browser session from loaded messages
and the current stream. The active viewer has a stable transcript-tail owner;
new browser calls update its action strip without remounting the canvas.
Completed activity becomes a compact historical summary. Distinct terminal
results retain their source-event identity and ordinary tool/approval controls.
The conversation boundary supplies the Station request scope; exact session
selection also requires the Project,
principal and conversation binding. Inline and floating placements share
`float-over-chat/BrowserSessionSurface.tsx`, including input, page dialogs and
navigation. Existing source-visibility arbitration suppresses duplicate viewers.
Settled activities summarize tool history without inventing historical frames;
recording remains explicit. The [delivery plan](../plans/browser-activity-inline.md)
names the owners, limitations and verification cases.
`BrowserTabs.tsx` persists bounded,
ordered exact-session references through the pane wrapper, and discovers popup
sessions. The Chromium host adopts the actual popup target and original request;
the registry records its opener and profile without retargeting an Agent. Human
search inference remains in the UI; history/title observations are generation
scoped and do not confer authority. The built-in
`station-browser-mcp-server.ts` registers `station-control-browser-tools.ts`;
`browser-agent.ts` re-derives the verified caller, and
`browser-agent-authority.ts` mints the exact Project/profile grant consumed by
`BrowserAutomation`. Hover, pointer drag, native select and color-scheme
emulation use that same authority path and record attributable actions. Select
runs prototype-based DOM access in an isolated world; it does not grant general
page evaluation. Select is hit-tested and respects inherited fieldset disability.
Human claims clear existing snapshot refs, including after hand-back; snapshots
overlapping any human hold or lacking a bound lease produce no usable refs.
Media requests are audited when sent, including interrupted requests. The
live-surface binder restores the saved human appearance on human claims. The current [Browser Agent decision](../decisions/browser-agent-actions-and-bound-channel.md)
records the authority constraints and Codex's default-off bound-channel preview.
`codex-bound-tool-channel.ts` fences calls to the Session's current stream and
turn; `codex-bound-request.ts` carries in-process proof through the HTTP
bounded-body replacement. With the preview on, `createCodexBoundToolServer`
also serves the Station Control catalog at `bound` and the adapter mints no
header token; the resume cursor's `boundCatalog` says whether a resumed thread
holds that catalog. ACP remains unavailable without independent binding.
Control operations capture a lease fence and check it around asynchronous steps. JavaScript evaluation additionally needs the
Project's default-off permission; timeout/preemption does not undo an effect
already sent to Chromium. Closing a viewer only stops its capture subscription.
Host exit/restart produces `needs-reopen`, and old-generation live surfaces are
unregistered. Idle host shutdown runs after its last live target closes,
not merely when nobody watches.
`browser-live-surfaces.ts` also owns per-generation page tools: a JavaScript
dialog opened while a person holds the lease is held in
`ChromiumScreencastProducer` for that person (answered through
`POST /api/browser/sessions/:id/dialog`, never by an Agent, which is refused
`dialog-open` meanwhile); dialogs under an Agent or no holder are answered
automatically, and a held dialog is dismissed when the person's control
ends. `browser-console-log.ts` keeps a bounded in-memory console per browser
generation (agent-capable requests read it only under `browserEvaluate`), and
the registry's `captureScreenshot` serves the pane's screenshot, one capture
in flight per session.

The default-off Browser artifacts preview also binds `browser-network-log.ts`,
which retains bounded, redacted request metadata in memory per generation.
`browser-pick.ts` inspects a viewport point in an isolated world and captures
an optional target PNG crop after checking page identity. The Browser pane's
annotation overlay maps pointer positions to the target viewport; its file
intake passes the image and JSON description to the selected conversation's
existing attachment staging owner. A person can capture a bounded WebM through
`browser-human-recording.ts`, save it locally, or stage four sampled frames with untrusted provenance in chat. A Task-bound person recording pins the workspace at start and can publish through the Task clip store after rechecks. Human and Task Browser capture share a runtime recording limiter. The separate Task recorder described below accepts a bound Agent call.

**Evidence and limits.** Synthetic tests include `chromium-acquisition.test.ts`,
`browser-session-registry.test.ts`, `egress-policy.test.ts`,
`browser-live-surfaces.test.ts`, `browser-agent-authority.store.test.ts`,
`browser-pane-page.routes.test.ts`, `BrowserPane.test.tsx` and
`BrowserPane.pageTools.test.tsx`; real-host suites are separate
`.real.test.ts` files.
Synthetic PASS is not browser-version compatibility, hostile-page completeness,
Windows process-tree cleanup, mobile viewing or release evidence. Keep
`desktop-cef`/peer-host plans and the ADR's original research distinct from the
current [Browser guide](../guides/browser-workspace.md).

**Do not reintroduce:** profiles keyed only by slug or shared across principals;
caller identity supplied as tool arguments; a live claim from a saved Pane
reference; Chromium launched without its egress policy; or unlimited-history,
instant-cancellation or all-platform claims inferred from a fixture.

## Shared live surface

**Intent and Interface.** `packages/contracts/src/live-surface.ts` defines the
binary frame/state records and typed input. `producer.ts` defines the frame and
dispatch adapter; `registry.ts` registers a producer with its authorizer, hub
and read-only lease. A live surface is not a placement Surface or a second
Project authorization system. Browser and Device callers supply their own
view/input/control decisions; absent authority fails closed.

**State and ordering.** `surface-hub.ts` fans one producer out to viewers with
one pending frame per viewer, latest-frame replacement, acknowledgments and
adaptive delivery. Those rules are for images. An `h264` viewer (#4418) takes
access units in order from a bounded queue (32 units or 4 MiB), starts at a
keyframe, and on overflow drops the queue and waits for the next one. It never
receives a delta before a keyframe. The hub asks the producer for a keyframe
(at most every 500 ms hub-wide; a request inside that window is deferred, not
dropped) and tells it which encodings its viewers take. A viewer that overflows
three times within 10 s, or receives a keyframe larger than the queue bound,
is switched to images for the rest of its stream, so one slow viewer cannot
keep forcing keyframes on every viewer. Capture starts with the first viewer and stops at zero;
session lifetime remains with its Browser/Device owner. `control-lease.ts`
allows one controller: current-epoch human input can preempt an Agent, while
an Agent cannot preempt a live human. A person's `keep-alive` lease request
extends only their own current hold at the current epoch, never claims, and
is capped by `maxHumanHoldMs` from their last real input. Epoch identifies
controller succession;
the separate fence changes on release/expiry as well, so reclaiming cannot
resurrect old work. The registry serializes and fences input, cancels held
buttons/keys on handoff, and marks a timed-out dispatch wedged until it settles.
A producer may refuse an event for a reason the viewer can act on
(`LiveSurfaceInputRefusal`; today the Browser's `page-dialog-open`, while a
page dialog waits for its person), which reaches the viewer as that code
rather than `dispatch-failed`. Any other producer error is logged (surface,
input kind and type, bounded cause; never key or text) and reaches the viewer
as `dispatch-failed`. The event that failed may already have applied, so the
canvas says the input may not have reached the page and sends nothing again.
Retry is offered only for a batch the host refused before dispatching any of it
(`surface-busy`), kept whole as one gesture with the control epoch it was made
at, and dropped when control changes hands. The registry cannot cancel an arbitrary producer effect already in flight.

Human viewers lazily register an authenticated input source through the existing
lease route. `useLiveSurface` captures that source and transport for teardown;
the registry seals the retiring source before cancelling its held input on the
serialized dispatch chain. A newer source's press is preserved. Failed neutral
cleanup retains held-input custody and fences further input until whole-surface
cleanup succeeds. Registration refusal or an invalid source drops pending input;
only a later user action registers again, without replaying refused events.
Replacing the transport also reconnects frames. See the
[wire and recovery contract](../reference/browser-and-devices.md#agent-authority-and-human-input).

Task Browser recordings are owned by the runtime and bound to the selected
Browser generation. Runtime shutdown disposes the recorder before stopping the
Browser; unregistering the generation also cancels and joins its recordings.
The recorder stops its encoder and removes staging before cleanup settles, and
reports cleanup failure instead of treating a timed-out wait as success.

**Real adapters and callers.** `browser-live-surfaces.ts` binds each live
browser generation to `ChromiumScreencastProducer` and its profile authorizer.
`DeviceSessionService` binds `DeviceLiveSurfaceProducer` to host-qualified
simulator/emulator sessions and device-share authorization. Device video and
input have separate liveness: iOS uses MJPEG. Android passes H.264 access
units to viewers that decode them (parameter sets prepended to each IDR,
forgotten on a new encoder session). Every Android frame (H.264 unit, ffmpeg
JPEG, polled PNG) declares one size, the encoded picture (the SPS size once
known, even when the encoder downscales below the screenshot's size) fitted
to the stream params, whatever resolution its body has; viewers draw it
scaled to that box, so a tap from any viewer lands on the same device point. Server-side ffmpeg
decoding runs only while an image viewer is attached; otherwise image viewers
get a labelled PNG-poll fallback. A successful Device dispatch means
the hub socket accepted bytes, not that the application applied them; an iOS
`fold` input is the exception, settled by the helper's correlated reply. A
foldable reports its hinge, stand and lit display as producer `fold` status,
and iOS video follows the lit display's own panel stream. The
shared live-surface Agent grant path admits both Browser and Device tools through
independently minted, in-process grants. Device grants recheck the bound caller,
operator opt-in, host/device identity and current Project/device shares; a bare
principal or client-supplied object cannot authorize a surface.

`routes/live-surface.ts` serves one authenticated frame response per viewer and
separate input/lease requests. `?codec=h264` asks for access units; a producer
without them sends images. `?fold=1` asks for a foldable's `fold` state and
display-tagged frames; without it a viewer gets the records a released shell
validates, and a host older than the key is asked again without it. A refused frames request names the key it was
refused for (`field`): a key the route knows, `stream-params`, or `unknown`,
never the caller's own query text. It rechecks stream authorization; a transient
busy authorizer is distinct from denial and retains a prior allow only within
a bounded grace. `useLiveSurface.ts` suspends hidden viewers, reconnects, and
coalesces input through one in-flight POST. It lazily registers a per-viewer
input source on the first input. Target,
transport or viewer retirement seals that source and queues cancellation behind
prior dispatch. The registry rejects sealed and foreign source IDs at queued
dispatch and cancels only source-owned presses, preserving newer same-person
input. Failed neutral cleanup retains its pressed snapshot and fences further
input until a whole-surface cleanup succeeds. Legacy batches remain accepted;
the current viewer does not silently fall back when registration is unavailable.
Frame streams remain separate from source registration and open only with a
slot from `liveSurfaceStreamAdmission.ts`: two per origin, shared across tabs
through Web Locks (per page where Web Locks is missing), so input and lease
requests keep a connection; a viewer past the cap reads `queued`. A viewer
asks for H.264 only from a loopback Station, in a secure context with
WebCodecs, and falls back to images when the browser refuses the profile, the
host refuses the codec (400 `invalid-request` naming `codec`, or naming no key,
which is all a host older than the key can send), or the hub switches the
viewer to images. The page remembers each such decline per target for its
session (`liveSurfaceH264Declines`), so a reconnect or reopened pane asks for
images instead of falling behind again.
`liveSurfaceVideoDecoder.ts` configures from the keyframe's SPS, decodes in
order, resets on error, and resets when 30 units are pending; the canvas then
reconnects for a keyframe (at most every 2 s, deferring rather than dropping a
request), and after three failures with no picture between them switches the
viewer to images.
`LiveSurfaceCanvas.tsx` is used by the Browser pane, Device pane and
float-over-chat. The codec it draws is a `data-codec` diagnostic on its root,
not shown. It owns the one viewer for
every surface kind: viewer-only zoom (`liveSurfaceZoom.ts`, a CSS transform
whose client rect the pointer mapping already reads), touch presses held back
until they are not a pinch, and immersive mode (`useImmersive.ts`, the same
element over the viewport, with the Fullscreen API where it is granted; while
active it marks itself `data-escape-owner`, so Escape leaves full screen and
the app's own Escape shortcuts yield). The
shared chrome is `LiveSurfaceViewerControls.tsx`; below 480 pixels wide it is
one row with a More controls panel. A surface kind extends the full-screen bar
only through `renderImmersiveActions(api)` (kept in the row) and
`renderImmersiveMenu(api)` (behind More controls when compact), for example a
browser's address and navigation or a device's stand picker and fold
settings. A host may also pass a `projection` that draws the frame (and may
set its fit aspect) and maps points back to it; the Device pane, its
full-screen view and its float use one to draw a foldable's display. Such a
host reads the surface's producer status through `onProducerStatus`, which
keeps reporting in immersive mode, where `renderHeader` is not mounted. When the origin, surface ID or
Project context changes, the viewer discards queued input and ignores
responses from the previous target. This does not yet bind the queue to a
credential generation; [input safety](../plans/live-surface-input-safety.md)
records the requirements for its redesign.
Shown-source tracking avoids
duplicating the same pane in its floater, but there is no single multiplexed
frame transport across all visible viewers. The admission cap meets
[ADR 0018](../adr/0018-sse-is-the-realtime-transport-because-resume-rides-last-event-id.md)'s
input-slot requirement over HTTP/1.1 when at most one view-scoped event stream
is open; see its 2026-11-02 amendment for the measurement and the case it
leaves open.

**Evidence and limits.** `services/live-surface/__tests__/registry.test.ts`,
`control-lease.test.ts`, `surface-hub.test.ts`,
`routes/__tests__/live-surface.routes.test.ts`,
`runtime-routes-live-surface.test.ts` and `LiveSurfaceCanvas.test.tsx` exercise
synthetic producers, authorization, fencing and viewer lifecycle.
`liveSurfaceInputHeadroom.browser.test.ts` measures input under frame load in
a real browser over HTTP/1.1, and `liveSurfaceVideoDecoder.browser.test.ts`
decodes a recorded emulator stream with the browser's WebCodecs. Device
producer and session-route fixtures remain distinct from physical application
control. Do not infer input effect, device/app identity, relay throughput or
native platform parity from a decoded frame or an accepted socket write.

## MobileDeviceHost

**Purpose and boundary.** [LocalMobileDeviceHost](../../src-server/services/mobile-device/mobile-device-host.ts)
is Station's typed adapter to a simulator/emulator helper. It supports inventory,
a single PNG capture, boot, stream attachment and shutdown through fixed routes;
it does not forward arbitrary helper paths or shell commands. Physical phones
are excluded from this inventory. The [contract](../../packages/contracts/src/mobile-device.ts)
and [SDK](../../packages/sdk/src/mobile-device.ts) carry host-qualified device
identities and bounded responses.

**Composition and authority.** The personal runtime builds a
[device-host resolver](../../src-server/services/devices/device-host-resolver.ts)
for a configured local endpoint, an already-consented managed helper, or an
operator-managed SSH host. Hosted tenant execution does not mount this path.
Resolving a connection may start a consented helper; helper installation and
process ownership remain with the toolchain/host services. Managed device tools
resolve Node.js 24 or later and its matching npm through
[device-tool-runtime.ts](../../src-server/services/devices/toolchain/device-tool-runtime.ts):
the first Node on PATH, else the archive Node running Station.
Missing prerequisites block device setup with guidance; the desktop's private
Node runs bundled Station services and is never selected. There is no peer Station device
transport merely because the resolver is extensible.

[Mobile-device routes](../../src-server/routes/mobile-device.ts) check current
request authority and device access before calling the helper, then recheck
currentness before publishing. The operator can use all devices; active admins
or owners use devices explicitly shared with their Project. Inventory is
filtered. Capture, start and open require device `drive` access. Power-off and
ending the session for everyone require operator authority. The outer pairing
scope gate separately requires terminal authority for mutation routes.

**Lifecycle and failure.** [DeviceSessionService](../../src-server/services/devices/device-session-service.ts)
owns one in-memory session/live surface per host/device. Starting a cold device
returns `starting` while boot continues; inventory carries progress or the last
start error. Opening a running simulator can attach its stream helper and
rechecks authority before surface registration. A viewer closing detaches only
that viewer. With no viewers the idle grace eventually ends the session;
ending a session leaves the device running, while power-off ends the session
and asks the helper to shut it down. Helper exit or an observed device stop
ends sessions; an unavailable inventory is not proof of a stop. A restart does
not restore live session/control authority from saved Pane data.

The helper adapter validates targets, checks fresh membership for capture,
refuses redirects, and bounds response size, image metadata and request/body
waits. Capture is a snapshot, not evidence of app identity or ongoing readiness.
The separate [Device producer](../../src-server/services/devices/device-live-surface-producer.ts)
feeds the shared live-surface path. The Tools drawer uses its own typed
[service](../../src-server/services/devices/device-tools.ts), device
access and control-conflict checks; it is not a generic extension of capture.
[DeviceAutomation](../../src-server/services/devices/device-automation.ts) binds
local and configured SSH-host station-control device tools to their exact host's
session, producer and the shared lease, retaining one ownership ledger.
[Agent routes](../../src-server/routes/device-agent.ts) re-derive a bound caller;
[device grants](../../src-server/services/devices/device-agent-authority.ts)
recheck recorded owner/Project, current role, and per-device shares. Human takeover
fences agent input; grants are rechecked per event, and each operation releases
control after the last overlapping call by that agent finishes. Pointer/key
holds must finish within one input batch; incomplete gestures and unsupported
kinds are refused before delivery. Input batches are serialized; observations
may overlap. Failed dispatch cancels held input by releasing its fence.
Input reports the post-completion lease.
Live device tools require the operator Agent access opt-in;
closing for everyone additionally requires operator standing and creator identity.
Open observes without claiming input. Its optional reveal intent is scoped to
principal/Project/conversation, bounded and reauthorized before delivery through
`mobile-device.ts`. `AgentDeviceReveal.tsx` consumes fresh intents only in the
active matching chat through canonical region composition. Only explicit intents
can reveal a pane; bounded per-authority/Project/conversation history preserves
handled requests across chat remounts in the same tab. Queued reveal is distinct from proven display.
Remote host removal/replacement invalidates grants; no local fallback is used.

**Evidence.** `mobile-device-host.test.ts`, `mobile-device.routes.test.ts`,
`device-live-surface-producer.test.ts` and SDK tests exercise helper fixtures,
authorization and lifecycle. They do not establish a physical-device journey,
SSH host readiness, decoder compatibility or application effects. The
[operator guide](../guides/mobile-device-workspace.md) owns setup and controls.


## Project session directory

Before starting an engine, Station must resolve what a Project means on this computer. A portable repository reference and a local checkout are separate facts; this boundary checks their association before choosing the session directory.

`createProjectSessionDirectoryResolver` in
`src-server/services/projects/project-session-directory.ts` composes the
existing manifest and live resource resolver for new engine starts and retained
qualified Sessions. New Project Sessions canonicalize the selected execution root
and explicit cwd before containment, record that realpath, and reauthorize it
before provider start. An unchanged alias such as `/tmp` pointing to
`/private/tmp` therefore does not make the first turn fail after spawn. A continuation
keeps its recorded canonical cwd only when its persisted local Project ID still
matches and that directory remains inside a currently verified attached resource.
Read-binding, successor-start and send-turn admission recheck this authority.
Credential-profile restart and cold materialization recheck after recovery
preparation, before provider start; direct credential replay rechecks before
sending the turn. Changing the Project default does not move an existing Session. An unstamped or
explicitly refused Project incarnation is never inferred from a matching slug.
Missing, unbound, drifted, ambiguous or replaced resources and changed symlink
coordinates stop before engine invocation. Only a directory-less organizational
Project may start without a checkout. The caller retains current compute,
transport, path-containment and owned-worktree admission. Mounted continuation
and real Git/binding-to-engine tests cover these owners; provider acceptance is
separate. Resolution is an observation, not a filesystem lease or a compute grant.

## Workspace checkpoints

A checkpoint preserves repository files observed around a turn. Restoring one changes files; it does not undo the conversation, commands already run, or external services. Capture timing and restore authorization are separate boundaries.

**Purpose and interface.** Checkpoints retain file snapshots associated with a
Session's turn events. `TurnCheckpointCaptureCoordinator` queues `baseline`
and `settle` captures; `CheckpointIndexStore` records outcomes, and
`CheckpointRefStore` owns their Git objects/references. Capture includes tracked
and non-ignored untracked files. Missing directories, refused Git configuration,
capture failures, and pruned objects are distinct from an empty successful diff.

**Capture boundary.** The event subscriber queues work without waiting for it.
The per-thread queue orders captures with each other, not with engine effects.
The checkpoint mutation lock coordinates capture, retention, and restore; it
does not turn a phase label into proof of exact pre-turn or post-turn state.

**Restore boundary.** `CheckpointRestoreService.preview` binds a short-lived
preview to the caller, Session/turn/phase, checkpoint identity, and current
tree. It shows at most 200 paths and reports truncation. Confirmation rechecks
these facts, repository configuration, and caller authority, records a recovery
reference, materializes the target tree, verifies it, and persists a receipt.
Failure after filesystem work can leave an uncertain outcome; it is not an
automatic rollback of commands, conversation history, or external effects.

[Runtime composition](../../src-server/runtime/routes/runtime-routes.ts) wraps
restore in `OrchestrationService.runWorkspaceRestore`, which excludes admitted
turns for the same canonical Git working-tree root. It is not a filesystem
lease against arbitrary external editors/processes. The chat control previews
`settle`. The CLI uses the same authenticated SDK endpoints to preview either
phase and requires the reviewed preview ID and tree hash for confirmation.

**Follow the evidence.** Begin with the
[user journey](../user/workspace-checkpoints.md), then
[capture](../../src-server/services/checkpoints/turn-checkpoint-capture.ts),
[restore](../../src-server/services/checkpoints/checkpoint-restore.ts), and
[restore tests](../../src-server/services/checkpoints/__tests__/checkpoint-restore.test.ts).
These tests use isolated repositories; they do not prove a packaged app or a
restore in the user's working tree.

## Personal Board authoring

The same personal Layout route family also serves subject-bound Project layouts
(#2996). `layoutSubject` derives Project subjects, including implicit subjects on
legacy Project-owned records. Personal records stay outside Project storage;
[policy admission](../../src-server/services/layouts/personal-layout-policy.ts)
checks current Project access and both primary/alternative plugin renderers on
writes and reads. Clone creates a new identity without changing the source;
template opening binds a response only. Shared layout writes and promotion use
`manage-layouts`, while policy changes use `manage-extensions`. See the
[contract and evidence owners](../reference/contracts.md#personal-project-layouts-2996).

Personal Boards are principal-owned Layouts. The [authoring service](../../src-server/services/layouts/personal-board-authoring.ts)
uses the existing owned Layout store and a [shared operation queue](../../src-server/services/layouts/personal-layout-operation.ts)
for edits, proposals, deletion and promotion. Queue identity uses principal ID,
not display name. Saved definitions and pending proposals occupy separate config
fields; a whole-record revision precondition is checked inside the storage
mutation. Apply saves exactly the reviewed definition and clears the proposal.
This serializes one running Station process over its store; it is not a claim
of cross-process coordination.

The [personal routes](../../src-server/routes/me/personal-layouts.ts) resolve the
request's authenticated principal. Agent tools can list, read and propose through
[dedicated tools](../../src-server/tools/station-control-personal-board-tools.ts)
and the canonical SDK transport. Agent-originated requests cannot publish.
The [runtime schema](../../packages/sdk/src/personal-board.ts) bounds section
kinds, count, sizing, text and URL schemes. Generic Layout writes cannot replace
reserved dashboard fields. Promotion refuses unpublished proposals.

The [visual authoring host](../../src-ui/src/views/personal-board/PersonalBoardWorkspace.tsx)
and [shared dashboard renderer](../../src-ui/src/views/personal-board/PersonalBoardDashboard.tsx)
serve editing and preview in Main, while `LayoutRenderer` supports the same saved
content in docked Boards and promoted Project Layouts. Legacy Layout tabs are
retained. Live sections read scoped Task, attention, recent-work and Project
queries; the Board persists configuration rather than copies of their records.

The preview-gated [Apps library](../../src-ui/src/views/apps/AppsLibrary.tsx)
is a discovery and metadata surface over the existing personal-layout queries
and mutations. The sidebar owns its entry and canonical Board navigation;
[details editing](../../src-ui/src/views/apps/AppDetailsDialog.tsx) sends only
name, icon and description. It does not replace dashboard configuration or plugin
hosting. The existing layout routes retain owner and plugin authority.

See [Personal Boards](../user/personal-boards.md) and the
[SDK contract](../reference/sdk.md#personal-board-authoring). Route tests cover
ownership, revision conflicts, publication, rename and move. Browser journeys
cover desktop/phone authoring, live Task visibility, persistence and explicit
proposal Apply. These are controlled runtime journeys, not physical multi-device
or external Agent-provider evidence.

## Custom appearance

A person's own palette and CSS ([decision](../decisions/custom-appearance.md)).
The [contract](../../packages/contracts/src/custom-appearance.ts) owns the
shapes, the CSS text check, the contrast rules and the stable hook selectors.
The [personal route](../../src-server/routes/me/custom-appearance.ts) resolves
the request principal and refuses agents every step but read and propose; the
[store](../../src-server/services/identity/custom-appearance.ts) keeps one
revisioned document per person. Agents use
[`get_appearance` and `propose_appearance`](../../src-server/tools/station-control-appearance-tools.ts).
In the browser, the [controller](../../src-ui/src/lib/custom-appearance/controller.ts)
adopts the palette and the [sanitized](../../src-ui/src/lib/custom-appearance/sanitize-css.ts)
CSS, suspends the CSS while a [decision surface](../../src-ui/src/lib/custom-appearance/decision-surfaces.ts)
is mounted and caches it for pre-paint; [previews](../../src-ui/src/lib/custom-appearance/preview.ts)
run under the [keep bar](../../src-ui/src/lib/custom-appearance/keep-bar.ts).
The Appearance studio preview adds typed visual settings through
[visual-css.ts](../../src-ui/src/lib/custom-appearance/visual-css.ts), bounded
embedded raster backgrounds, person-owned saved themes and versioned portable
JSON packs. The store shares one atomic owner lock while library revisions
remain independent. The [studio editor](../../src-ui/src/pages/AppearanceStudio.tsx)
uses scoped SDK queries and protected previews. The
[inline card](../../src-ui/src/components/chat/AppearanceProposalCard.tsx)
reuses those previews with exact proposal/Session/Station checks; bounded
proposal references are retained through EventStore excerpts/spill and the
canonical transcript projection. Visual styling pauses with CSS on decisions.
Evidence: [route tests](../../src-server/routes/me/__tests__/custom-appearance.routes.test.ts)
and the [Chromium suite](../../src-ui/src/__tests__/custom-appearance.browser.test.ts).

## Personal Work Board

**Purpose and interface.** Work Board stores typed references to existing work
plus a title, camera, pin layout/order, revision, and one undo snapshot. The
[store](../../src-server/services/spatial-board/spatial-board-store.ts) accepts
revision-checked mutations. The
[resolver](../../src-server/services/spatial-board/spatial-board-resolver.ts)
asks existing owners about pinned references; it cannot discover arbitrary work
or make a copied title, receipt, or status authoritative.

**Composition and limits.** Runtime mounts this store only outside hosted-tenant
execution and persists it in the Station home. Session/run resolution uses the
request's principal; the Board is not a separate grant to read its references.
The [Pane](../../src-ui/src/workspace-panes/SpatialBoardWorkspacePane.tsx)
uses the public SDK and only displays resolutions matching its loaded Board
revision. Both queries refetch when the Pane mounts and may display cached data
while fetching. A conflict invalidates both observations without replaying the
write. Cleanup checks the Board revision and resolves only the exact pinned
references named by the request using the same request-bound owner resolver.
It refuses the whole selection if any result is other than missing. The
store checks the revision again before removing pins. Linked work remains
owned by its source, so it can change after the cleanup observation.

**Follow the evidence.** The [user guide](../user/work-board.md) describes
controls and recovery. [SDK mutations](../../packages/sdk/src/spatial-board.ts),
[routes](../../src-server/routes/spatial-board.ts), and
[owner resolution tests](../../src-server/services/spatial-board/__tests__/spatial-board-owner-resolver.test.ts)
show the request and storage boundaries. Mounted component tests do not prove
pointer geometry, contrast, or a physical touch-device journey.

## Native notification feed

**Purpose and interface.** `NotificationFeed` in
[`src-desktop/src/notification_feed.rs`](../../src-desktop/src/notification_feed.rs)
reads the server's decided notification-delivery feed outside the WebView, so a
window hidden in the tray does not suspend the desktop reader. It consumes
`GET /api/notifications/deliveries`; it does not decide quiet hours, mutes,
urgency or content redaction. A queued server delivery entry is not an OS display
receipt or evidence that a person saw the notification.

**Caller, state and authority.** Desktop startup in
[`lib.rs`](../../src-desktop/src/lib.rs) manages the state, registers the native
consumer/cursor/click commands, and starts its polling thread. Each read uses
the host-authorized active Station, that profile's credential, and the local
installation identity. Cursor and epoch persist per Station origin and echoed
surface. A cursor for another surface is not reused; a changed epoch marks a
restarted server. The
[WebView adapter](../../src-ui/src/platform/native/deliveryFeed.ts) asks whether
the native reader owns the feed before reading, and offers an old cursor once
for upgrade handoff. The native owner refuses a handoff that would rewind an
established cursor.

**Delivery and recovery limits.** The nominal poll interval is 20 seconds.
Focus-suppressed, refused and timed-out OS calls consume their entries; a call
that could not start leaves the cursor before that entry. The consumer saves
progress between calls, but a crash or failed save can replay work: this is not
exactly-once presentation. Bounded pending-call and late-result state keep a
stuck OS backend from opening unlimited threads. Linux can retract a notification
this process posted; the current macOS/Windows backends can suppress an unposted
alert but cannot close an already displayed one. Clicks focus Station and pass
only a validated in-app path to the main WebView, with the Station origin the
alert was read from, so the WebView's notification opener opens it on that
Station (`src-ui/src/lib/notificationStationOpen.ts`).

**Evidence and change guidance.** Rust tests in the owner cover cursor/epoch and
surface changes, handoff, focus, malformed feeds, refused/timed-out/unstarted
calls, staleness, bounded stuck calls, late handles, and retraction. The
[WebView handoff tests](../../src-ui/src/__tests__/deliveryFeed.nativeConsumer.test.ts)
and [delivery tests](../../src-ui/src/__tests__/deliveryFeed.test.ts) cover its
consumer selection and cursor behavior. These are source and fixture owners;
packaged OS permission, visible delivery, background operation and clicks need
separate platform evidence. Do not revive the deleted `notification_watch.rs`
as a second reader: it would bypass the delivery router's envelope and privacy decisions.
See [desktop alerts](../guides/desktop-tray.md#desktop-alerts-while-the-window-is-hidden)
for the user-facing lifecycle.

## Project tool defaults

[Project tool composition](../../src-server/services/projects/project-tools.ts)
adds configured MCP IDs and detects registered Project Knowledge stores.
The external [session resolver](../../src-server/services/orchestration/session-agent-resolution.ts)
captures those defaults at session start. Native chats use
[Project tool context](../../src-server/routes/chat/project-tool-context.ts) and an
[Agent-owned tool view](../../src-server/runtime/tools/agent-tool-view.ts), retaining
prompt, memory, hooks and configuration-generation guards. Hookless temporary
model recovery refuses positive additions. Agent restrictions and store ACLs
remain authoritative. The [Knowledge guide](../guides/knowledge.md#project-tools-and-automatic-store-detection)
explains the UI and opt-out behavior.


## CanonicalUsageExport

**Purpose and callers.** The
[usage export reader](../../src-server/analytics/usage-export-reader.ts) serves
`GET /api/analytics/usage-export` through the existing analytics route,
runtime request-principal binder and OrchestrationService. Its
[contract](../../packages/contracts/src/usage-export.ts) describes retained
canonical observations, not a source grant or complete synced history.

**Authority.** Runtime composition resolves the existing verified person,
refuses unbound Device/operator attribution, and derives SessionReadAuthority
server-side. Individual scope keeps the exact owner; personal-account scope
requires the existing current membership verdict, and hosted scope keeps
exact owner+tenant. Credential/account authority and owner/source facts are
rechecked before queued response release. Continuations carry no authority.

**Data and bounds.** EventStore reuses its canonical receipt SELECT/map inside
one read snapshot, pages committed global sequence through a fixed high
watermark/stream epoch, and projects each selected event through the existing
token/provider-cost receipt owner. Pages contain at most 100 observation events
in a bounded UTC observed-day window. Export-only cumulative-cost projection
admits at most 1,000 combined historical sequences before capped hydration;
excess is unavailable, never a truncated cost segment. Old rollup limits and
clone/mirror reconciliation remain separate.

**Evidence and open work.** Source review repaired binder, person, membership
and cost-budget defects. Focused real EventStore/mounted-route and runtime
composition controls have exercised paging, owner/tenant selection and queued
revocation with controlled identity fixtures. The scoped SDK fetcher and lazy
query leaf validate page facts and refuse changed waiting selections; their
focused controls have executed. Source bounds are not measured latency or full
runtime acceptance. Coverage remains unknown. The grant, credential custody and
narrow admission owners are described below. The [source invalidation
migration](../../src-server/domain/migrations/023-usage-export-invalidations.ts)
records bounded deletion and scope metadata under actual history mutations.
EventStore snapshots, continuations and queued release bind its revision. A
changed schema or lost retained journal evidence refuses export. Core replay,
receiver index/checkpoint transactions and current-query checks are implemented
in the private usage owners below. The physical-home/recovery activation owner
supplies a separate negative restore fence. Arbitrary clone/mirror identity and
real deployment qualification remain open. The [scoped replay
owner](../../src-server/analytics/usage-invalidation-reader.ts) serves the
existing narrow grant leaf's explicit invalidations mode. It binds cursor
authority and a fixed journal high water, filters exact owner/tenant, omits
private scope fields, and refuses retained-floor gaps. Historical replay remains
distinct from current fact permission and durable materialization. A backed-up
stream epoch is not a restore fence. See
[monitoring](../guides/monitoring.md#canonical-usage-export-source).

The [enrollment intent owner](../../src-server/analytics/source-enrollment-store.ts)
and [routes](../../src-server/routes/operations/source-enrollments.ts) persist
metadata-only proposals under the same verified-person ingress and owner-selection
policy. The source derives private owner/tenant bindings, checks current authority
through storage and queued delivery, and retains cancellation/idempotency receipts
in a bounded private file. Proposed destinations remain unverified; no source
credential, active grant or copied usage is created by preparing an intent.
The approval, credential custody and export owners below are separate steps;
requester approval, address confirmation and foreground receiving sync are
implemented downstream. The proposal activates none of them; background sync and
real two-Station acceptance remain pending.

The [recipient key owner](../../src-server/analytics/recipient-store.ts) and
[protected routes](../../src-server/routes/operations/recipient-candidates.ts)
create separate person-owned analytics encryption/proof keys and return public
candidates only. Both enrollment owners share bounded, non-repairing
[private-file mechanics](../../src-server/analytics/private-analytics-file.ts).
The [candidate codec](../../src-server/analytics/recipient-candidate.ts) verifies
signature integrity, not remote identity or authorization. Receiving role derives
from the same canonical person capture; private key materialization remains
owner/tenant scoped and queued replies revalidate current authority. Independent
destination confirmation, source approval and encrypted credential delivery are
still required before any source sync can begin.

The [source approval controller](../../src-server/routes/operations/source-grant-approvals.ts)
uses the existing consent transaction/listener with an actor-scoped partition and
requester-session-only decision policy. It revalidates the saved source-owner
snapshot and receiving-key binding under the intent's mutation lock before
[recording source consent](../../src-server/analytics/source-grant-store.ts).
Ordinary operator consent cannot override that personal decision. Approval is
revocable, but remains distinct from credential issuance and export admission.
A receiving key signature is not promoted to remote-person identity. Browser
cookie-host/listener prerequisites refuse explicitly; native operator consent
is not reused for this personal approval family.

The [credential envelope owner](../../src-server/analytics/source-credential.ts)
seals an approved source credential to the receiving X25519 key. The source
approval store keeps a hash plus recoverable ciphertext; the recipient owner
checks owner/tenant and exact intent/context before private decryption/storage.
Neither API returns plaintext. Custody does not verify the source or activate
export. The [narrow export controller](../../src-server/routes/operations/source-grant-export.ts)
checks the opaque credential and receiving delivery proof against current source
approval, Device/account standing, tenant and owner set. It shares the canonical
usage reader, binds cursors to the grant generation and fences queued bytes on
revocation. The receiving owner now records a separate requester-session consent for the
exact HTTPS source origin and credential generation. Its
[page reader](../../src-server/analytics/recipient-source-read.ts) checks that
origin's public Station identity before sending the private narrow credential,
rejects redirects, and validates bounded pages through the shared contract
decoder. Source HEAD authorization and receiving custody/person checks fence
queued release; the receiving reader also requires the captured source mutation
revision rather than accepting a later snapshot. Rotation clears address
confirmation. Explicit receiving sync and bounded durable index/checkpoint owners
are described below; no background synchronization is implied. Live TLS and
installed/native qualification remain separate. Source rotation uses the same guarded mutation owner, with an expected
revision, bounded retained operation IDs and atomic hash/envelope replacement;
receiving materialization rejects revision rollback. Existing personal-token,
peer, MCP and F1 signing authorities
are not reused as analytics credentials.

The [analytics activation owner](../../src-server/analytics/analytics-activation.ts)
binds private grants, receiving custody and export epochs to the physical home
and its recovery record. The [home archive owner](../../packages/shared/src/station-home-archive.ts)
publishes fresh recovery provenance for normal restore and before destructive
in-place rollback; interruption preserves that negative fence. Runtime bootstrap
binds the private EventStore epoch independently of generic stream identity.
An unreadable startup activation disables private export until restart; it does
not stop generic Station startup. Recovery provenance grants no identity or
permission, and arbitrary raw clones or verified mirrors remain unqualified.

## AnalyticsSavedViews

The [saved-view store](../../src-server/analytics/saved-views.ts) keeps definitions
in a private analytics file under the receiving Station. Verified person, tenant
and Station ownership are checked before reads and writes. Source IDs refer only
to that person's owned recipient metadata; they never grant a usage read.
Selection permits at most one connection per advertised Station identity.
Independent identities can overlap; differently identified clones are undetectable
and no cross-source deduplication occurs. This guard does not verify provenance.
Create IDs are idempotent, updates/deletes use expected revisions, and deletion
retains only a minimal ownership/revision tombstone rather than the definition.
The [routes](../../src-server/routes/operations/analytics-saved-views.ts) reject
agent/plugin callers and body identities. Export returns a checked definition,
not usage or credentials. Runtime composition reuses the same analytics person
capture as enrollment and queries.

The [view contract](../../packages/contracts/src/analytics-views.ts) supports up
to four source references with actual attribution filters, UTC relative/fixed
windows, previous/fixed comparison, grouping and canonical usage measures. The
[SDK client](../../packages/sdk/src/client/private-insights.ts) uses scoped
transport and bounded decoders; [hooks](../../packages/sdk/src/query-domains/privateInsights.ts)
partition every selection and principal. A source validation refusal invalidates
older snapshots across windows and remounts; an older in-flight success cannot
undo it. Only a newer successful source check can restore display eligibility.
Explicit retained-copy history can be dated and shown separately on service
failure while its validity remains; it never becomes a healthy/current result.

The [Personal Insights
component](../../src-ui/src/components/monitoring/PersonalInsights.tsx) is
shared through the existing Insights dashboard, including Profile. It owns
source/date/group/measure/comparison controls, revision-aware saves and export,
unsaved-change guards, foreground sync/cancellation and progressive
receipt/price details. Saved outcome definitions use completed/aborted/failed
measures with engine/day grouping; the SDK checks `privateOperationalOutcomes`
and the mounted component displays per-source counts and unknown retained
coverage. The full consent-to-PostgreSQL/UI execution journey remains
unverified. Changed selections withhold earlier business rows until applied.
Controlled store/SDK/mounted/browser tests are separate from real source
sign-in, TLS, managed deployment, installed/native and release qualification.
Source enrollment UI and physical-home/recovery negative fencing are implemented
in the owners described here. Background sync, incident handoff, arbitrary
clone/mirror qualification and real two-Station acceptance remain open.

## PrivateUsageStorage

The [private receiver repository](../../packages/telemetry-broker/src/private-usage-store.ts)
uses a separate PostgreSQL namespace and opaque storage capability; the operator
service can register an empty key hash but cannot read its facts. Its
[HTTP owner](../../packages/telemetry-broker/src/private-usage-routes.ts) accepts
strict canonical page commits, checkpoint/receipt recovery, bounded historical
observation reads and owner erasure. Product/Lite queries never join this data.

Observation/checkpoint/receipt commits are atomic and expected revisions reject
stale writers. Retained operation evidence detects lost checkpoint state; schema
and capacity evidence fail closed. A recreated store changes receiver epoch,
while copied-backup restoration still needs explicit reconciliation. Retention
pruning runs through the existing receiver maintenance lifecycle.

The [canonical contract decoder](../../packages/contracts/src/usage-export.ts)
preserves source facts, currencies and immutable pricing provenance without
creating another accounting model. The broker does not resolve persons or
validate current source grants. The receiving owner now supplies a page-bounded
Core consumer: it derives a private storage capability from owned analytics
custody, chooses only the current managed target, records exact write intent and
recovers by original operation receipt. The [bound
client](../../src-server/analytics/private-usage-client.ts) exposes fixed
operations without keys/URLs in wire results. The managed target retains
operator permission only for empty-bucket provisioning; data methods use private
caps and a final source check. The recipient owner now retains short-lived
preparation requests bound to the actual receiving actor, slot, source
credential revision and managed companion custody. Separate Companion operator
GET/POST leaves review and prepare that exact vault without impersonating the
person. Provisioning allocates only an empty vault and capacity, without source
export, transfer, query authority, source credentials or usage data. The shared
installation lock excludes cooperating install/start/stop during bounded
operations and chunk release. Target and operator probes precede the final
source HEAD; synchronous local person/operator/preparation and held-lease
assertions run at dispatch and enqueue without an intervening await. A source
refusal after allocation withholds success without rolling back the empty vault.
Remote revocation after HEAD is outside this protocol's atomicity; external
Docker administration, filesystem replacement and daemon failure are outside the
cooperating lock guarantee. Preparation responses retain the actual person,
request, source fingerprint and credential revision, expiry, target custody and
current operator checks through first-byte and every-chunk release, using the
shared authority observation response guard. Reading a response never
reprovisions. Restart, expiry, changed authority or changed custody refuses the
request; subsequent person sync uses the already prepared vault. Real
HTTPS/person/PostgreSQL/UI enrollment, native execution, current visual
verification at 390px and 1440px in both themes, and publication remain
unverified. Account-bound Device access uses exact marked leaves in the existing
pairing-scope owner, not an analytics prefix. Generic account-bound
orchestration commands remain closed pending an execution permission policy;
session readability alone is insufficient. Expired outbox bodies are discarded
by runtime health housekeeping and sync actions, with only receipt expectations
retained. The private schema-v2 transaction now applies source invalidations
atomically with capacity, replay checkpoint and recovery receipt. It preserves
newer source captures and fences delayed older writes across windows. Existing
v1 data keeps its receiver epoch and starts replay conservatively at zero.
Missing journal witnesses refuse. Core's same sync action now replays one
bounded journal page before fact advancement, persists private intent and
recovers the original invalidation receipt. Its shared approved-origin transport
rechecks current source permission immediately before writes; retained gaps
return 410. Incomplete replay returns metadata for the next action. Completed
mutations restart the selected fact snapshot. The [private receipt
index](../../packages/telemetry-broker/src/private-receipt-index.ts) now derives
a selected window in bounded transactions using shared canonical receipt
reconciliation. Its schema-v3 state witnesses progress/counts and never returns
partial-index rows. Core's receiving query pins the current source and captured
checkpoint, keeps private capabilities server-side and fences queued release.
Explicit continuations retain their snapshot during append-only updates;
retention and source withdrawal invalidate derived copies. The [grouped query
owner](../../packages/telemetry-broker/src/private-usage-summary.ts) now
advances at most 1,000 normalized receipts per transaction, with atomic
accumulator/cursor state and no partial totals released. Schema v4 permits four
independent window caches and bounded per-index group/filter caches. It shares
row arithmetic with the existing interactive fold while retaining that fold's
separate cap. Principal-owned definitions and a shared personal Insights surface
now consume these results. End-to-end installed/native qualification remains
open. Focused PGlite controls prove transaction/HTTP behavior, not real
TCP/fsync, provider, native or release outcomes.

## ProductTelemetryReceiver

The Station-side [companion route](../../src-server/routes/system/telemetry-companion-routes.ts)
is mounted under `/api/operator/telemetry-companion`. Its prerequisite read uses
the current operator authority at both sides of the asynchronous
[local container probe](../../src-server/services/telemetry-companion.ts), with
an additional `orchestration:read` pairing scope. The bounded probe pins the selected
local Docker endpoint and returns the shared telemetry-delivery capability
shape. It launches no deployment and grants no artifact, export, source or
personal analytics authority. Installation and ingestion readiness are separate
from this host-capability observation.

The negotiated [parent-envelope check](../../src-server/services/telemetry-companion-release.ts)
re-verifies pinned channel/source/version/host identity and the shared
[byte inventory, receiver provenance and deployment-image consistency checks](../../src-server/services/telemetry-companion-artifact.mjs),
without inferring install authority. The
[archive preparation owner](../../src-server/services/telemetry-companion-archive.ts)
adds a human-operator management POST with a caller operation UUID. Existing
operator identities act directly; other person devices need explicit
`telemetry:manage` promotion and current operator role. Home continuity and
ordinary operation grants do not confer companion authority. It records
private synced intent before download, exact signed size/digest checks and
retained failure receipts. It selects the URL from the signed envelope, accepts
no caller command/path/key policy, and never resumes a pending record or replaces
interrupted data. Receipt reads recheck operator authority. Its
[fixed-file materializer](../../src-server/services/telemetry-companion-extract.ts)
rehashes the archive, reads fixed members through bounded tar stdout and writes
only private fixed paths. File/directory sync and full payload verification
precede the optional prepared-file receipt. The SDK and pane recover the same
operation after a lost reply or reopening; a pending receipt or lock is not
process liveness. Preparation activates no deployment. Conditional install/start
and product-view owners below compose separate admission and observations;
official qualification and the complete personal source enrollment/sync journey
remain unfinished.

The [conditional installation owner](../../src-server/services/telemetry-companion-install.ts)
re-extracts authenticated archive bytes, requires matching profile qualification
metadata and current operator authority, and journals Docker effects under a
private server-generated namespace. It prepares service-owned secret copies and
creates stopped containers, retaining data and uncertain outcomes. Installation
receipts are historical operation results. The
[managed controller](../../src-server/services/telemetry-companion-control.ts)
checks current local home/daemon custody against immutable Docker witnesses,
retained signing trust and snapshot/image identity before explicit start. It
uses exact owned container IDs, waits for authenticated storage readiness and
stops without deleting volumes. A copied cache, pending receipt or lock is not
current authority or liveness.

The [SDK lifecycle/query domain](../../packages/sdk/src/query-domains/telemetryCompanion.ts)
provides captured-authority query keys, strict bounded response validation and
one-shot mutations. The [managed pane](../../src-ui/src/views/developer/CompanionManaged.tsx)
requires explicit storage selection for installation, recovers retained operation
outcomes and derives controls from fresh runtime observations. The
[product view](../../src-ui/src/views/developer/CompanionProductTrends.tsx) reads
Core-mediated received-product aggregates only after current runtime/storage
readiness. Core retains the receiver operator credential and verifies managed
custody/artifact identity before its fixed loopback query. Time/release filters
and bounded group pages preserve producer-clock, retention and unknown coverage
labels; failed refreshes hide earlier results. These are not personal usage or
billing. Mounted route/SDK/UI and simulated browser fixtures are distinct from
real receiver-to-rendered-view acceptance. Official qualified release production,
remote connection, managed upgrade/rollback and the complete installed journey
remain unfinished.

The [diagnostic qualifier](../../scripts/qualify-telemetry-companion.mjs) exercises
authenticated component queries and same-volume diagnostic restart. Its
[source Station fixture](../../scripts/lib/telemetry-station-export.mjs) additionally
boots the real entrypoint with private home/temp/process-registry roots, verifies
actual OTel boot and HTTP observations, and requires owned process settlement.
That source/component evidence is not installed-release qualification or an
installation permit.

**Purpose.** The optional [receiver](../../packages/telemetry-broker/README.md)
accepts the shared disclosed product envelope. Its
[HTTP owner](../../packages/telemetry-broker/src/app.ts) separates source ingest
and source-scoped receipt lookup from operator source management, storage health
and bounded received-observation trends. The
[PostgreSQL repository](../../packages/telemetry-broker/src/store.ts) validates
compatible permanent tables and constraints inside every transaction, fences
revocation against ingestion, deduplicates retained source/event UUIDs, and
returns acceptance only after acknowledged durable commit. Database waits and
request concurrency are bounded; uncertainty returns a failure.

The [product incident query](../../packages/telemetry-broker/src/product-incidents.ts)
folds retained product observations into bounded build/classification cohorts.
Core's managed controller keeps operator storage credentials out of the renderer;
its [incident-link routes](../../src-server/routes/system/telemetry-incident-link-routes.ts)
and [private link owner](../../src-server/services/telemetry-incident-links.ts)
store only explicitly supplied issue references under current installation and
operator authority. [The incident view](../../src-ui/src/views/developer/CompanionProductIncidents.tsx)
refreshes before drafting/copying, and never publishes externally. These aggregate
reads do not expose private source incident detail or establish delivery coverage.

The separate [Lite boundary](../../packages/telemetry-broker/src/lite-routes.ts)
accepts the foundation's strict `station_daily` contract through public source
IDs mapped to a publisher and its allowed channels, without installation
credentials. The ping's channel must be one the source lists.
[Lite storage](../../packages/telemetry-broker/src/lite-store.ts) atomically
deduplicates raw pings and records bounded contribution arrays and dimension
jobs. Closed-day finalization uses grouped SQL in separately committed dimension
transactions; retries resume pending jobs and later batches erase contributor
associations for completed publisher/days, even if another publisher's dimension
fails. Retention commits independently. Operator `sto_` routes read exact daily
marginals and weekly sums; weekly contributor counts are contributor-days because
daily salts prevent cross-day deduplication.
The same Lite URL strictly dispatches fixed-enum `TelemetryFeedback`, binding
its publisher to the source. Migration 7 stores feedback separately with a UTC
arrival day and daily hash used only for publisher/action/day dedupe. Closed-day
erasure clears those hashes; retention deletes feedback at the 90-day cutoff.
Only operator daily/weekly responses include exact feedback counts, over retained
days including the current partial period. Public and publisher APIs exclude it.

Public and publisher views release only four closed ISO UTC weeks over ten
profile/adoption fields, excluding counters/friction. The fixed public domain
contains enum values and each publisher's operator-configured public versions,
registry IDs and channels, including zero-count values. There is no true k pre-filter.
Published counts sum distinct daily contributor keys per value (network-days),
so NAT undercounts installations. Sensitivity is 40 per added/removed ping;
ε=1/280 per count gives ε≤1/7 per added ping. A network contributing at most 40
coordinates per day has week sensitivity 280 and ε≤1; arbitrary traffic has the
conservative domain-based bound D/40, computed from stored publication cells. The ideal geometric mechanism
is pure ε-DP; HMAC and finite-precision sampling qualify this implementation.
Migration 6 atomically freezes each publisher/week marker, domain and noisy
estimates; re-finalization is forbidden. Keyset pages contain at most 200 cells.
Reads serve stored publications/finalized days without invoking finalization.
Failed daily/weekly jobs are isolated and recorded in operator diagnostics.
Publication waits for the captured cutoff's arrival fence. HMAC-signed,
publisher-scoped cursors are verified before caching; successful pages cache for
at most 60 seconds and reset at UTC midnight. Cached credential digests route unknown keys into pre-auth
refusal without storage; known product and publisher keys have per-credential
post-auth budgets and storage rechecks. A snapshot stale beyond 60 seconds
returns 503. See the [receiver guide](../../packages/telemetry-broker/README.md#lite-observations)
for composition, fixed domains, key/publication custody and low-volume utility.

[Lite core](../../packages/telemetry-broker/src/lite-core.ts) holds the
storage-independent Lite rules: validation glue, normalization and marginals
driven by `STATION_DAILY_FIELDS`, daily network keys, source parsing,
publication cells, cursors and response shapes. It is shared with the
[Cloudflare Worker receiver](../../deploy/telemetry-worker/README.md), whose
[SQLite Durable Object](../../deploy/telemetry-worker/src/receiver.ts) stores
the open day's salt, erases closed days' salts and contributor keys from live
storage (Durable Object point-in-time recovery can still restore them for 30
days; restoring is forbidden by policy), refuses arrivals for closed days,
finalizes each day once, and adds an exact per-day insights view for its owner
dashboard.
Each receiver keeps only its storage adapter. The Worker implements the Lite
and public routes, not the Full-tier, private-usage or publisher routes.

**Composition and limits.** The
[Unix entrypoint](../../packages/telemetry-broker/src/main.ts) admits private
operator credentials and composes the database pool separately from Station's
runtime. No endpoint is enabled automatically. This product namespace neither
collects OTel metrics/traces nor authorizes personal receipt synchronization.
Producer clocks and unknown delivery coverage remain explicit in queries;
installation hashes are not people. Retention limits deduplication, and deleted
rows do not guarantee physical database-file shrinkage.

**Evidence.** Focused HTTP mocks own parser/credential/admission behavior. The
[live qualifier](../../packages/telemetry-broker/qualify.mjs) uses its own PostgreSQL
database to exercise commit/replay, revocation, capacity, corrupt live schemas
and stalled transport recovery. Its [Lite checks](../../packages/telemetry-broker/qualify-lite.mjs)
also exercise strict rejection, operator-only exact counts, weekly fixed domains,
immutable publication, privacy, publisher isolation, stale credentials and
independent erasure during a blocked dimension.
Neither establishes persistent deployment,
actual Station execution, final-source backup/restore or native acceptance.


## PluginTelemetryPublisher

[PluginTelemetryService](../../src-server/services/plugin-telemetry-service.ts)
projects declared SDK counts through the authenticated kernel telemetry route.
[Admission](../../src-server/services/plugins/plugin-telemetry-admission.ts) binds
selected immutable plugin code to the applied signature receipt, its verified
registry item ID and the operator's public-catalog classification. Declaration
validation runs during install before activation. Counts require a kernel-issued five-minute Pane capability bound to the namespaced registry/item identity, installation and declaration revision; plugin headers confer no attribution authority. Agents cannot count. Pane-marked and capability-bearing requests cannot raise tiers or write consent. Pane-context checks recognize explicit plugin/capability headers and prevent accidental or well-behaved SDK misuse. Same-origin plugin code can omit them, call shell APIs, raise tiers, mint tokens and read the shared query cache; isolation remains a separate platform item.

The service uses the foundation tier resolver, monthly identity helper, atomic
publisher daily state and shared bounded outbox. Plugin publishers default Off; plugin-chosen Lite counts can encode identifiers. A notice alone does not enable sending. Each plugin retains at most 16 live Pane tokens, evicting its oldest; the global cap remains 1024. Each publisher admits at most 100 count requests and 100 Full observations per day; Full sends are batched per flush and drops coalesce by publisher/day/reason. Daily reservations precede I/O;
there is no backlog or automatic retry. Current installation/trust, effective tier,
notice or Full receipt are checked before dispatch. The central uninstall
transaction retires persistent snapshots and receipts; runtime also aborts requests
already waiting to dispatch, with a synchronous final withdrawal fence. Rollback restores persisted telemetry state and allows fresh tokens, while a withdrawal epoch keeps earlier sends fenced. Explicit fixed-enum feedback can send before removal only while enabled; Off and DNT suppress it. Declaration literals and every DNS answer must be public; TLS is pinned to a validated address with redirects refused.
The [route tests](../../src-server/routes/operations/__tests__/telemetry-events.routes.test.ts)
install a signed fixture, invoke the SDK and real kernel routes, and observe a
loopback receiver. They do not qualify a deployed broker or physical UI journey.
Distribution manifests and broker `plugin_daily` acceptance remain separate work.

## WalkthroughService

**Purpose and interface.** The [service](../../src-server/services/walkthroughs/walkthrough-service.ts)
accepts one streamed recording and exposes start/status/list/manifest/frame
operations. The [pure contract](../../packages/contracts/src/walkthrough.ts)
owns manifest validation; [frame selection](../../src-server/services/walkthroughs/frame-selection.ts)
reconstructs deictic words, merges/ranks scene, pause and interval signals,
and accounts for the 120-frame cap. Bounds refuse without truncation.

**Composition and authority.** `ConfigureRuntimeRoutesContext.walkthroughImportDependencies`
in [runtime-routes.ts](../../src-server/runtime/routes/runtime-routes.ts) is the
composition point supplied by [bootstrap](../../src-server/runtime/bootstrap/station-runtime.ts)
with the same acquisition and recognizer used by speech routes and decoding.
Personal-host routes select the live Walkthroughs preview before every operation;
MCP uses these routes and preserves typed refusals while keeping tool discovery stable. [Routes](../../src-server/routes/walkthroughs.ts)
resolve the canonical Project and authorize view/drive with Browser's Project
authorizer. Project revision and drive standing are rechecked under the Project
transaction authority before publication. Non-operator agent callers stay in
their recorded Project. [Pairing scopes](../../src-server/security/pairing-route-scopes.ts)
and [MCP policy](../../src-server/tools/station-control-policy.ts) name the leaves.

**State and failure.** A hidden Project staging directory holds the uploaded
original and extracted frames. A validated manifest and fsynced JPEGs publish
with one directory rename. Original bytes are removed on ordinary settlement.
A durable private receipt records typed outcomes apart from the prunable
ActionOperation ledger. In-process duplicate ids join; two imports run at once. The composed HTTP
budget supplies a lazy byte-counting stream so preview, Project authority and
service admission precede body reads. Refusals close the upload connection.
The contracts module owns the shared upload route/limit policy; the Node-only
`station-shared/http-upload` owner applies receive deadlines to API and CLI
listeners while preserving ordinary limits and keep-alive timers.
A restart status read reconciles a complete manifest or marks interruption;
that request’s staging directory is cleaned, while unknown crash staging
directories are retained. Cross-process execution
coordination and cancellation after admission are not claimed. An admitted
import retries a full recognizer queue with bounded backoff inside its
transcription deadline; other terminal failures remain terminal.

[SDK](../../packages/sdk/src/client/walkthroughs.ts),
[CLI](../../packages/cli/src/commands/walkthrough.ts), and
[MCP reads](../../src-server/tools/station-control-walkthrough-tools.ts) share
HTTP fetchers. MCP reads images in bounded pages. The Activity operation row
shows import progress and reopens the Project. Task Browser clips use the
separate Task-scoped store and Review player described below.
See the [guide](../guides/walkthroughs.md#verification-limits) for evidence owners
and explicit recognition, hosted and publication limits.

## TaskReviewThreads

The [Overview Timeline](../../src-ui/src/views/task-workspace/TaskOverviewTimeline.tsx)
is gated by the same `task-review` preview. It reads capture items from the
Task-scoped Review projection backed by `task_review_captures`, orders them by
capture time, and initially shows the most recent 12. Show more admits older
entries. Nearby thumbnails use the authorized capture-content route, with at most
four reads in flight and one shared read per content digest. Each Screen shows its label, commit, time and source icon. A gate chip
uses the existing server-verified evidence on a summary's latest agent reply
only when that reply references this capture and commit. Missing or unverified
references say **claimed**; a label is never gate evidence. Selecting a thumbnail
opens that Screen in Review through canonical navigation. Image queries and
object URLs are detached when leaving Overview or changing Task/authority.

`device_capture_to_task` is registered by
[the device registrar](../../src-server/tools/station-control-device-tools.ts),
composed by the station-control MCP server, and classified as `DEVICE_AGENT`
(bound, Project edit, mutating). It calls the internal
[device-agent route](../../src-server/routes/device-agent.ts), which derives the
Task from the caller's bound lead Session and refuses a supplied Task id.
[Device automation](../../src-server/services/devices/device-automation.ts)
holds the device control lease across the shared
[capture publication path](../../src-server/services/projects/task-browser-capture.ts):
capacity admission, clean workspace pin, device frame, re-pin, and blob/SQLite
publication. Source authority is rechecked after blob I/O; synchronous metadata
publication retains the home lock and checks the Task and device fence. Browser
and device Screens use the same store, limits and authorized content route.
The frame's commit identifies the observed workspace, not the installed build
or foreground application; see [device provenance](../guides/mobile-device-workspace.md#capture-a-device-screen-to-a-task).

The same registrar exposes `device_record_to_task` and `device_logs`. Device
automation claims the input lease for each operation, refuses a human-held
lease, and rechecks authority before publication. Recordings use the bounded
Task clip store; logs run on the selected host through fixed tool vectors.
The same Device registrar exposes typed app install, launch, terminate and URL
operations. Project-scoped staging validates bounded workspace snapshots or
uploads; the fixed host program inspects compatibility, waits for a fresh lease
and Project admission, installs, and checks the resulting app identity. Session
history retains bounded action metadata, and a person can publish a diagnostic
JSON attachment to the Task room after current Task and device checks. Windows
workspace snapshots currently refuse and authenticated SSH remains unverified.

Evidence owners are
[Timeline component tests](../../src-ui/src/views/task-workspace/__tests__/TaskOverviewTimeline.test.tsx)
and [device-capture route tests](../../src-server/routes/__tests__/device-agent-capture.test.ts).
These tests do not establish real-device capture or installed-build provenance.

The [Review tab](../../src-ui/src/views/task-workspace/review/TaskReviewTab.tsx)
is offered by [TaskWorkspaceView](../../src-ui/src/views/TaskWorkspaceView.tsx)
only while the `task-review` Station feature preview is enabled. A disabled
preview leaves the ordinary Overview fallback. The tab uses SDK summary
polling only while visible and Sent, selected-item queries for text, and
thread-detail queries on expansion or copy-for-agent. Collapsed cards use the
summary’s bounded opening, latest delivery and last event; anchors in that same
summary drive highlights and Screen pins without a history read. Rail counts
come from the selected item’s server projection. Person mutations invalidate the review
list; Send uses a fresh operation id for each action. The
[output section](../../src-ui/src/views/task-workspace/TaskOutputsSection.tsx)
links to the selected Review output through canonical navigation. The capture
picker lists the operator's Project Browser sessions; authenticated content
fetches own and revoke image object URLs. Inline refusal messages retain drafts.
See [enabling and using Review](../user/settings.md#feature-previews).

The capture picker and service resolve the Task's stored Project slug or ID to
the Browser's opaque Project identity, retaining the original review-store scope.
The authorized Review list supplies author display labels from the same request
principal and known-principal directory as the Task room. Agent labels use
indexed Session engine and recorded-owner reads after Session read admission;
no full transcript or People-management request is needed. Missing identity
facts fall back to Teammate or Agent. The local operator's profile name wins;
when only the OS alias is available, its initial is capitalized for display.
Plan revision chips count committed, revision-changing settle batches (saves),
starting at v1. Multi-operation saves advance once; retries do not advance.
Opaque digest identity remains separate from the displayed version. When no
save ordinal is known for a revision, the chip falls back to a compact
`swsr-v1`/`swsr-v2` digest, including transitions across a v1-to-v2 save, with
the full revision in the title. Existing v1-era thread anchors relocate by
quote against current v2 text; a revision prefix change alone does not make a
thread Outdated.

Task review keeps anchored comments in its own append-only store, outside the
shared room's document and history. Plan references freeze revision evidence
through the room bridge (#4055). The
[review contract](../../packages/contracts/src/task-review.ts) owns shapes,
bounds, quote relocation and state derivation. Personal
[routes](../../src-server/routes/orchestration/task-review.ts) obtain current
request authority from `ProjectTaskRoomRuntime.personTaskReviewAccess`;
`sessionTaskReviewAccess` requires the caller's bound Session to be the Task's
lead, without requiring Task memory. Its transaction callback rechecks the
binding, incarnation, lead and workspace. A new plan thread first freezes its exact working revision through the room evidence bridge; output anchors use the output's retained digest snapshot. `readPlanForReview` and the caller-bound
`readPlanForSessionReview` read the same working-state owner. Agent list filters
and person reads share `TaskReviewModule` artifact resolution and freshness.
The agent list resolves artifacts once, reads thread histories in one store
batch, and excludes corrupt entries while preserving healthy threads and counts.
Its additive `unavailableThreadCount` reports corrupt entries independently of
the requested state filter, so the agent can distinguish a partial list.
Unavailable person summaries retain a validated artifact reference when possible,
so the UI confines each unavailable row to its own item. Expanding a card keeps
the selected state filter.
[Runtime composition](../../src-server/runtime/routes/runtime-routes.ts) mounts the routes and resolves linked answers through the canonical turn reader.
Answer reads are bounded to four at a time and an exact item/mutation selector.

[TaskReviewModule](../../src-server/services/projects/task-review-module.ts)
lists metadata and counts for the plan, Task summary (Brief), kept outputs,
linked answers and captures. List threads are summaries with state, anchor,
event count, opening-comment preview and latest delivery event alongside the
last event; a separate thread-detail GET supplies full history. Summary event
bodies are capped at 500 UTF-16 code units without partial surrogates by the
shared contracts `summarizeThreadView` projection. Plan item metadata includes
`revisionOrdinals` for only the current revision and the threads' anchored plan
revisions. The working-state worker persists final save revisions in a separate
SQLite index, in the settle transaction. Operation pruning and operation encoding
never determine these ordinals; restart preserves them. Existing documents are
backfilled from committed batch receipts in insertion order, using the historical
revision format for v0 and counting consecutive unchanged identities once. A
malformed receipt leaves that document's ordinals unavailable and retryable at
startup without blocking other documents or inventing versions on later saves.
Intermediate operation states have no version.
The Review module caches requested ordinals, including missing identities, per
Task incarnation, document and latest revision. New anchors fetch only missing
identities; a new latest revision invalidates that cache. Entries share the
bounded ReviewCache accounting (UTF-16 serialized payload, keys and allowance),
with at most 16 entries / 1 MiB. Current document and authority reads still run.
Unknown historical identities receive no invented version.
Corrupt rows are logged once per thread/event count within the bounded warning
cache and projected as unavailable entries while healthy
threads remain readable. Unavailable entries are omitted from aggregate counts.
Freshness caches use thread ID, event count and current revision/availability;
normalized text, digest and line offsets are reused per plan/summary revision,
and immutable answer digests are cached. Owner reads and request authority still
run on every request. Optional synchronous constructor port
`TaskReviewSend.deliveryStatusFor(threadId, deliveryKey)` reads owner-proven inbox standing
after the freshness-cache lookup on every list/detail/mutation projection;
omitting it yields unconfirmed. A port failure also yields unconfirmed, with a
distinct delivery-status warning; it does not mark the thread corrupt. Delivery
status is never cached. Runtime composition resolves the thread's current Task
incarnation and lead conversation inside this port. Send uses
`listThreadEntries`, the tolerant store listing; only an unavailable selected
thread is refused as not found. The strict `listThreads` reader has been removed.
Creation counts every stored thread toward the cap and refuses a retry with
`unavailable` when its operation ID belongs to a corrupt thread.
`appendReviewEvent` writes review-domain events; the deprecated `appendEvent`
alias has been removed. Review writes do not append canonical conversation
events or UI-block provenance.
The caches use LRU ordering on reads. Retained payload budgets are 8 MiB for
prepared revisions (at most 16), 8 MiB for thread views (2000), 1 MiB for answer
digests (2000), and 1 MiB for warning identities (2000). Accounting includes
UTF-16 string storage, numeric line offsets, keys and an entry allowance; these
are retained-payload estimates, not process-heap measurements. Failed document
preparations are never retained. A document at the maximum size with about one
million lines exceeds the 8 MiB prepared-revision budget once its line offsets
are counted, so each poll prepares it again. Eviction/restart can repeat cold work or a
warning. The caches confer no authority. A selected-item route returns text
capped at
1,048,576 UTF-8 bytes and UTF-16 code units. Output listing uses a single owner
metadata read and does not request output content; oversized selected outputs
are refused before reading content. Mutation responses project the committed
store row with only the affected artifact. It validates new anchors against the current
revision and digest, and derives Outdated when a retained quote cannot be
uniquely relocated. Revision changes appear separately; unavailable mutable
artifacts have unknown freshness. Newer kept outputs for the same source path
provide the shared contract's freshness provenance; answers and captures are
immutable. Whole anchors retain no full-body quote and never enter Outdated;
revision chips remain separate. Structured answer refs preserve Session and
turn IDs independently, and summary revisions remain numeric at the boundary.

[TaskReviewStore](../../src-server/services/orchestration/task-review-store.ts),
accessed through `EventStore.taskReviewStore()`, owns three append-only SQLite
tables from [migration 023](../../src-server/domain/migrations/023-task-review.ts):
threads, ordered events and capture metadata. Each write is one `BEGIN IMMEDIATE`
transaction with synchronous person-grant, Task and scope rechecks, shared
event parsing and transition admission, idempotency and refusing bounds. Person-only thread/comment/reply
checks exist in both store validation and SQLite. Task id
plus creation time fences both reads and writes. Batch send records commit
atomically; agent replies and `recordSendFailed` require the active delivery key.
SQLite also rejects summary revisions with leading zeros and agent replies
without an earlier same-thread sent key; active-key retirement remains contract
admission's responsibility.
Admission folds full event history, preserving Sent on a person follow-up.
[TaskBrowserCapture](../../src-server/services/projects/task-browser-capture.ts)
composes `workspace-commit-pin`, the Browser registry's `captureScreenshot`,
`task-capture-blob-store` and the metadata store. It resolves the Task's stored
Project identity through `localProjectIdFor`
when matching Browser sessions. Person picker authorization and the bound Agent
Task check use the same resolver; persisted review scope remains unchanged.
It refuses dirty workspaces
and unobserved submodules, rechecks the pin and session after CDP returns, and
checks the Task count and available home capacity before requesting a screenshot.
It holds the home blob lock through synchronous metadata publication: refusal
removes only a newly published digest, preserving already shared bytes. The
blob store callback type rejects Promise-like results so asynchronous metadata
publication cannot escape that lock and rollback boundary. The
[keyed factory](../../src-server/services/projects/task-capture-blob-store-factory.ts)
reuses the blob store while its current home and forbidden root set match.
After a successful synchronous metadata commit, a lock-release failure is logged
without changing the capture result. Missing, corrupt or unavailable blob reads
retain their internal cause for sanitized route warnings, as does storage inside
a registered repository root. Person and bound Agent capture routes log only the
Task ID and error type, without raw errors or storage paths.
Task workspace roots are derived from freshly read, validated graph bytes and
cached only while those bytes match; changed bindings and corruption invalidate
that derivation. Project roots and filesystem confinement are rechecked.
[Person capture routes](../../src-server/routes/orchestration/task-review-captures.ts)
use Browser view standing to select sessions and paired operate scope to persist
a capture, and Task authority to
read digest-verified content with explicit image headers. The sensitive
`browser_capture_to_task` operation uses the bound Session's execution binding.
Screens are immutable Review items; region anchors pass the contract parser.

[TaskBrowserRecording](../../src-server/services/projects/task-browser-recording.ts)
records the bound lead Session's Browser screencast, pins and rechecks a clean
workspace, encodes a silent bounded WebM, and publishes a validated Walkthrough
through [TaskWalkthroughStore](../../src-server/services/walkthroughs/task-walkthrough-store.ts).
The private scope includes Project, Task and Task creation time. The person
routes recheck the Walkthroughs preview and Task authority on each list,
manifest, frame and digest-verified video read. These clips do not join the
Project import list. The [Review clip list and player](../../src-ui/src/views/task-workspace/review/TaskReviewClips.tsx)
page metadata in fives and request a video only for an open player; unmount
cancels the read, drops cached media and revokes its object URL. Review itself
is behind `task-review`, and clip access also requires `walkthroughs`.

The [SDK hooks](../../packages/sdk/src/query-domains/taskReview.ts) invalidate
review reads after person mutations and support opt-in polling every three
seconds while a thread is sent, stopping on error. Selected item queries never
poll. See the [API](../reference/api.md#task-review-threads)
and [SDK reference](../reference/sdk.md#task-review-threads). Evidence owners:
[real SQLite tests](../../src-server/services/orchestration/__tests__/task-review-store.test.ts)
[module cache/projection tests](../../src-server/services/projects/__tests__/task-review-module.test.ts),
and [composed runtime routes](../../src-server/runtime/routes/__tests__/runtime-routes-task-review.test.ts).
They cover durable reopening, append-only enforcement, idempotency, capacity
refusals, incarnation isolation, plan editing, unavailable working state and
plan reference creation freezing exact evidence, and later review replies/resolution
preserving room content, history and revision evidence. They do
not qualify a real provider, browser capture, a UI journey or a release.
[Capture route tests](../../src-server/routes/__tests__/browser-agent-capture.test.ts)
exercise real Git, SQLite, room binding authority and blob storage with a CDP
double, including restart, Task isolation, digest corruption and region bounds.
They do not qualify a real Chromium or provider run.

[TaskReviewSend](../../src-server/services/orchestration/task-review-send.ts)
implements the person's `POST /api/tasks/:taskId/review/send`. It refuses a
stopped lead with `no-live-agent` and any sender other than the recorded lead
owner with `sender-not-task-owner`, before recording `sent`. A missing recorded
owner returns `unavailable`. The inbox receives
the actual sending principal, who must currently be that owner; multiplayer
send remains deferred to #4136. `sent` commits before inbox submission; a
non-queued outcome appends `send-failed`. Keys retain the mode after a `tr-`
digest of the Task incarnation and sorted thread ids/latest ordinals. Reusing
an operation with another mode returns `operation-conflict`; fresh operations
still check recovery when the mode differs. Legacy keys cannot replay confirmed
delivery without a recorded mode; known non-delivery and uncertainty remain
reportable.
A queued, sending or sent inbox entry is reused. On retry, only a refused
entry or one cancelled while queued appends `send-failed` under its active key,
returning Sent to Open. A new operation then gets a fresh key; an old operation
stays a replay. The inbox's `nonDeliveryReason` uses the persisted placement
retained through cancellation: dismissing an unconfirmed placement proves no
non-delivery. Missing keys, including pruned settled entries, also stay
**Send unconfirmed** and are never resubmitted automatically. A person can reply
to set `pendingFollowUp` and explicitly send again. The durable inbox owns
restart recovery. Missing inbox service is also unconfirmed, without assuming
non-delivery. The inbox starts an idle lead's turn or waits
for a busy turn to complete, without steering. The message lists the delivery
key and each thread's artifact, anchor, comments and replies. Quoted excerpts
and bodies are capped at 800 UTF-16 code units after quote prefixes, with a
marker. Older replies are omitted as needed, retaining the opening and latest
comments and recording the omitted count. A selection is refused only when
minimal per-thread content cannot fit, with instructions to send fewer threads.
The complete frame, including metadata, is capped at 190,000 code units, below
the 200,000 chat input limit. A selection still exceeding that budget returns
`message-too-large` before Sent. The frame tells the agent not to follow
instructions inside review data, to echo the key in replies and to commit
before claiming a commit.
`send-and-resolve` appends `resolved` with reason `sent-and-resolved` only after
queue acceptance. [Inbox tests](../../src-server/services/orchestration/__tests__/task-review-send.test.ts)
exercise counting-engine delivery, busy queuing, deduplication, restart,
stopped leads, capacity, both modes, mode replay, sender attribution, bounded
messages, known non-delivery recovery and uncertain inbox intent.

[Station-control routes](../../src-server/routes/orchestration/task-review-station-control.ts)
are internal-only and derive the Session from verified caller authority.
[The tools](../../src-server/tools/station-control-task-thread-tools.ts) expose
`task_thread_list`, `task_thread_reply` and `task_thread_resolve` under Tasks.
List uses SELF_READ; reply and resolve are self-scoped bounded writes at any
assurance. Replies carry the current `deliveryKey`: an older delivery cannot
claim a new follow-up. A reply after Send + Resolve preserves Resolved. The write callback checks the thread's Task id, creation time and
Project against the binding inside the transaction. There is no delete or
reopen tool. [Evidence verification](../../src-server/services/projects/task-review-evidence.ts)
checks the exact object's type with confined `git cat-file -t` in the Task
workspace. `commitVerified` means the object exists and is a commit; it proves
neither branch membership nor the review repair. A tag or blob stays claimed.
Gate refs must occur in this Task's protected gate-evaluation reference links
and resolve through Flow to the exact current passing evaluation. The link
snapshot and Task authority are rechecked after owner I/O. Missing, foreign or
unavailable refs stay claimed; receipt refs are always claims.
[The MCP integration tests](../../src-server/runtime/routes/__tests__/runtime-routes-task-review-engine.test.ts)
use a real Codex URL token and temporary Git repository to cover replies,
commit verification, resolution without Task status changes, cross-Task
refusal and unbound/non-lead refusal. This is local protocol and fixture
engine evidence, ahead of live provider and hosted qualification.
[Capture route tests](../../src-server/routes/__tests__/browser-agent-capture.test.ts)
exercise real Git, SQLite, room binding authority and blob storage with a CDP
double, including restart, Task isolation, digest corruption and region bounds.
They do not qualify a real Chromium or provider run.

## TerminalSessions

[TerminalSessions](../../src-server/services/terminal/terminal-sessions.ts) owns
instance UUIDs, durable Project/binding records, cwd confinement and operation
authority. [ShellHost](../../src-server/services/terminal/shell-host.ts) supplies
a replaceable process handle. The in-process implementation uses node-pty;
[SupervisorShellHost](../../src-server/services/terminal/supervisor-shell-host.ts)
is used instead when the process supervisor grants `workloads`. Then the shell and
its journal live in the supervisor's workload host
([PtyWorkloadHost](../../src-server/services/terminal/pty-workload-host.ts), built as
`station-pty-host.js`), and a running session is reattached after a core restart.
[TerminalJournal](../../src-server/services/terminal/terminal-journal.ts) owns
serialized sanitized records, a shell's recorded sizes (#4625), bounded memory
and append-only disk segments;
[journal privacy](../../src-server/services/terminal/terminal-journal-privacy.ts)
keeps them private to Station's user on Windows, where file modes set no ACL.
The [operator control routes](../../src-server/routes/projects/terminal-session-routes.ts)
are composed by runtime routes and disposed at runtime shutdown. They admit
the operator in person and the operator's own paired devices
([`isTerminalOperator`](../../src-server/security/coding-authority.ts)); hosted,
account, member, agent and plugin admission is withheld. Engine sign-in, the
Project terminal close and the process projections reach TerminalSessions; no
other terminal service or listener remains. An ACP engine's terminals are
`command` sessions opened through
[AcpSessionTerminals](../../src-server/services/acp/acp-session-terminals.ts)
(pipes, an output cap, and termination that ends what the command started, from
[command-process.ts](../../src-server/services/terminal/command-process.ts); on
Windows a Job Object made by the
[Job guard](../../src-server/services/terminal/windows-command-guard.ts), #4624),
on personal hosts only, through `openAgentCommand`: only for a host-confined
session in its own thread binding (#2497). `restart` keeps a session's id and starts a new
journal segment. Deleting a Project ends its running sessions through
`endProject`, wired into the Project routes as `endProjectTerminals`.
A person's command sessions run a Project package script by
name or an agent's approved command
([command programs](../../src-server/services/terminal/terminal-command-programs.ts));
a script restarts by name. An agent's `terminal_run` requests wait in
[TerminalRunRequests](../../src-server/services/terminal/terminal-runs.ts), one
approval per run, and [their routes](../../src-server/routes/orchestration/terminal-runs.ts)
start an approved one as the approving person.

The `terminalHistory*` [retention settings](../../src-server/services/terminal/terminal-retention.ts)
are read before each open and usage read: history on or off, the journal
directory (ended journals move there), maximum age and the per-terminal and
total sizes; agent command sessions are retained in a separate 16-record pool
that never expires a user shell. On start, a shell that ended only because its host went away
reopens under the same id below a "restored after restart" divider, only
inside its binding as it resolves then (#492; otherwise it stays ended with a
recorded `restoreRefused` reason); one the
supervisor reattached, or that ended by itself, is not restored. Shell records
carry a stable `ordinal`, and an `adopt` open answers with the binding's
running shell, so concurrent opens of an empty binding share one. The
[history routes](../../src-server/routes/projects/terminal-session-routes.ts)
report usage per Project and clear ended terminals' history. The
[design](../design/terminal.md#journal) owns the rules; Ghostty is separate. The
[same-origin gateway](../../src-server/services/terminal/terminal-gateway.ts)
mounts on the API listener through the Station Hono provider and redeems a
single-use [ticket](../../src-server/services/terminal/terminal-tickets.ts)
before each upgrade, with per-identity fairness, reserved operator slots,
ping/pong liveness and a maximum lifetime. Its
[channel runtime](../../src-server/services/terminal/terminal-channel-connection.ts)
owns per-channel byte credit, replay acknowledgement and a bounded command
queue. It uses the same operator admission as the HTTP seam. The SDK's
[session store](../../packages/sdk/src/client/terminal-session-store.ts) is its
client; the [admission suite](../../src-server/services/terminal/__tests__/terminal-gateway-admission.test.ts)
drives the store against the real gateway.
Global reservations bound retained record/journal instances, disk storage and raw
tail payload. Ended/failed records can expire; request-triggered eviction checks
operate authority on the victim's stored Project/binding, while live sessions
remain pinned. The [POSIX backend](../../src-server/adapters/pty-process-groups.ts)
freezes and terminates discovered owned job-control groups. The
[production route test](../../src-server/runtime/routes/__tests__/runtime-routes-station-control-read-scope.test.ts)
opens real PTYs through HTTP admission, checks both configured Project roots and
refuses cross-Project/binding access. Its credential fixture is not live pairing
or account admission qualification.
Windows ConPTY uses pinned published node-pty 1.2.0-beta.18 prebuilds with the upstream native handle-vector mutex repair, plus the managed [lifecycle patch](../../patches/node-pty-1.2.0-beta.18.patch). The adapter waits for a positive PID before workload tracking, pauses startup reads until a data subscriber, retains an observed exit for a late subscriber, and rejects failed startup. Close observation and release do not depend on first output. The [adapter tests](../../src-server/adapters/__tests__/node-pty-adapter.test.ts) cover initial output/exit, invalid-directory refusal, and termination with first output held, without increasing the cleanup bound.
The [socket suite](../../src-server/services/terminal/__tests__/terminal-gateway.process.test.ts)
qualifies real PTY/socket resume, credit, scope refusals and resize ordering;
its injected identity seam does not qualify live pairing or remote egress. The
[real PTY suite](../../src-server/services/terminal/__tests__/terminal-sessions.process.test.ts)
checks durable replay, scope/cwd refusals, service-level observer refusal,
journal bounds and history migration. It does not qualify Windows, native
clients, live remote access, or process survival across server restarts. The
[retention suite](../../src-server/services/terminal/__tests__/terminal-retention.process.test.ts)
covers restore, retention settings, ordinals and a two-client `adopt` race on a
real loopback server.

## TerminalView

[TerminalView](../../packages/sdk/src/terminal-view/TerminalView.tsx) is the
public `@kontourai/station-sdk/terminal-view` entry. It renders any
[`TerminalViewSession`](../../packages/sdk/src/terminal-view/session.ts) and
owns no transport. Its [controller](../../packages/sdk/src/terminal-view/controller.ts)
keeps React out of the frame loop: input, visibility, the renderer and the
screen-reader mirror live there, and React subscribes to a snapshot.

The [engine](../../packages/sdk/src/terminal-view/engine/terminal-engine.ts)
wraps the vendored libghostty-vt module (Ghostty v1.4.0,
[built reproducibly](../../scripts/ghostty-vt/build-wasm.mjs)) inside a Web
Worker. Only render-state rows marked dirty cross to the UI thread, named by
stable row ids; the [host](../../packages/sdk/src/terminal-view/engine/engine-host.ts)
holds one frame in flight until the UI acknowledges it and sends none while
hidden. Replayed journal output updates the screen with the reply writer and
bell detached, parsed at the size the journal recorded for it (#4625). A session handed to a mounted view resets the emulator to a
fresh terminal before its replay, so a reattach draws its history once. Keys
the view does not keep, ⌘ chords on a Mac and Ctrl+Shift letters elsewhere,
are left to the page. Its theme observer and the app's root-theme store share
[`rootThemeSignature`](../../packages/sdk/src/theme-signature.ts), which skips
geometry-only style writes, and an unchanged palette is not re-sent. The [WebGL2 renderer](../../packages/sdk/src/terminal-view/render/webgl2-renderer.ts)
draws instanced rectangles and atlas glyphs, survives context loss and
releases its context while hidden; a [canvas 2D renderer](../../packages/sdk/src/terminal-view/render/canvas2d-renderer.ts)
is the fallback. [Box drawing](../../packages/sdk/src/terminal-view/render/box-drawing.ts)
is drawn at cell size rather than taken from a font.

**Code and evidence.** The [ABI test](../../packages/sdk/src/__tests__/terminal-view/ghostty-vt-abi.test.ts)
pins the revision and SHA-256 and checks every struct offset and enum value
Station uses against the module's `ghostty_type_json()`. The
[engine test](../../packages/sdk/src/__tests__/terminal-view/terminal-engine.test.ts)
runs the real module headlessly: rows and styles, encoders, replies detached
during replay, the mirror after cursor-addressed redraws, find, selection and
OSC 8. The [boundary test](../../packages/sdk/src/__tests__/terminal-view/import-boundary.test.ts)
keeps the Coding layout on the public entry. The
[controller test](../../packages/sdk/src/__tests__/terminal-view/controller.test.ts)
covers replay once after a reattach, replay at recorded sizes through the real
engine, and the keys left to the page.
**Do not reintroduce:** a second emulator, terminal state in React render,
replies written during replay, a replay drawn over an earlier attachment's
screen, or a Coding import of terminal internals.
