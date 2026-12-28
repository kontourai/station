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

## Codebase design and verification

Before changing a caller family, find its owning interface and composition
point in the [index](#index). Keep sequencing,
storage, provider details, and authorization inside the owner that can enforce
them. File size alone does not justify another abstraction; the
[abstraction review](abstraction-review.md) records concrete
questions and evidence.

The [constitution](../strategy/constitution.md) records product principles,
not a certification that every feature already meets them. Keep core
vendor-neutral, use published Kontour contracts, and propose missing primitive
capabilities upstream. [ADR 0005](../adr/0005-require-a-second-consumer-before-extraction.md)
sets two tiers. A subsystem may become a publishable package in Station's
workspace with Station as its only consumer. It must import no Station source
and no `@kontourai/station-*` package, enforced by a lint rule or an automated
check that fails CI. It must also have its own conformance suite and
experimental versioning, and Station must use only its public entry point.
Extraction into a standalone product or repository requires, at minimum, the
ADR's real non-Station consumer that exists or is concretely asking. It also
requires a public contract, verification the new product owns, and a
measurable reduction in Station-owned code. These are design constraints, not
permission to extract or remove a working subsystem during documentation
cleanup.

Use the [testing guide](../guides/testing.md) and `npm run gate:for -- <paths>`
for current verification routes. Source inspection, a focused test, a live
provider/device journey, and a release receipt establish different things.
Neither a passing scan nor a generated document proves all its prose.

Historical strategy, ADRs, and experiment reports explain earlier decisions.
They do not establish current release availability. GitHub owns live work and
delivery state. [Maintaining documentation](../guides/documentation.md)
defines the code review and editorial pass required when these explanations
change.

## Index

The optional [Durable Station Agent](#durable-station-agent) owner sits above the engine-neutral kernel.

- [Work and projects](modules/work-and-projects.md)
  - [SetupBundleService](modules/work-and-projects.md#setupbundleservice)
- [Orchestration and providers](modules/orchestration.md)
- [Workspace surfaces](modules/workspace-surfaces.md)
- [Identity, access and remote connections](modules/identity-and-access.md)
- [Collaboration and shared state](modules/collaboration.md)
- [Knowledge](modules/knowledge.md)
- [Plugins and extensions](modules/plugins.md)
- [Background services and telemetry](modules/background-services.md)
- [Runtime and infrastructure](modules/runtime-and-infra.md)
- [Verification and evidence](modules/verification-and-evidence.md)

### Existing section links

- <a id="projectfiletransactions"></a>[ProjectFileTransactions](modules/work-and-projects.md#projectfiletransactions)
- <a id="projectidentity"></a>[ProjectIdentity](modules/work-and-projects.md#projectidentity)
- <a id="project-library"></a>[Project Library](modules/work-and-projects.md#project-library)
- <a id="project-working-configuration"></a>[Project working configuration](modules/work-and-projects.md#project-working-configuration)
- <a id="starterworkregistry"></a>[StarterWorkRegistry](modules/work-and-projects.md#starterworkregistry)
- <a id="whole-task-basis-collection"></a>[Whole Task Basis collection](modules/work-and-projects.md#whole-task-basis-collection)
- <a id="taskdispatcher-and-taskgraph"></a>[TaskDispatcher and TaskGraph](modules/work-and-projects.md#taskdispatcher-and-taskgraph)
- <a id="project-session-directory"></a>[Project session directory](modules/work-and-projects.md#project-session-directory)
- <a id="project-tool-defaults"></a>[Project tool defaults](modules/work-and-projects.md#project-tool-defaults)
- <a id="taskreviewthreads"></a>[TaskReviewThreads](modules/work-and-projects.md#taskreviewthreads)
- <a id="durable-station-agent"></a>[Durable Station Agent](modules/orchestration.md#durable-station-agent)
- <a id="stationorchestrationinstructions"></a>[StationOrchestrationInstructions](modules/orchestration.md#stationorchestrationinstructions)
- <a id="skillexperienceruntime"></a>[SkillExperienceRuntime](modules/orchestration.md#skillexperienceruntime)
- <a id="sessiongoalmodule"></a>[SessionGoalModule](modules/orchestration.md#sessiongoalmodule)
- <a id="sessionquerymodule"></a>[SessionQueryModule](modules/orchestration.md#sessionquerymodule)
- <a id="sessionmessagedelivery"></a>[SessionMessageDelivery](modules/orchestration.md#sessionmessagedelivery)
- <a id="sessiondigest"></a>[SessionDigest](modules/orchestration.md#sessiondigest)
- <a id="milestonefeed"></a>[MilestoneFeed](modules/orchestration.md#milestonefeed)
- <a id="coordinatorwakedelivery"></a>[CoordinatorWakeDelivery](modules/orchestration.md#coordinatorwakedelivery)
- <a id="workclaimstore"></a>[WorkClaimStore](modules/orchestration.md#workclaimstore)
- <a id="taskleadbinding"></a>[TaskLeadBinding](modules/orchestration.md#taskleadbinding)
- <a id="conversationsessionlineage"></a>[ConversationSessionLineage](modules/orchestration.md#conversationsessionlineage)
- <a id="sessioncommandmodule"></a>[SessionCommandModule](modules/orchestration.md#sessioncommandmodule)
- <a id="sessionlifecyclemodule"></a>[SessionLifecycleModule](modules/orchestration.md#sessionlifecyclemodule)
- <a id="sessionturnboundaryauthority"></a>[SessionTurnBoundaryAuthority](modules/orchestration.md#sessionturnboundaryauthority)
- <a id="turndeduplicator"></a>[TurnDeduplicator](modules/orchestration.md#turndeduplicator)
- <a id="adoptionledger"></a>[AdoptionLedger](modules/orchestration.md#adoptionledger)
- <a id="recoveryledger-and-private-credentialapplicationfactoryhandle"></a>[RecoveryLedger and private CredentialApplicationFactory/Handle](modules/orchestration.md#recoveryledger-and-private-credentialapplicationfactoryhandle)
- <a id="credentialrecoverymodule"></a>[CredentialRecoveryModule](modules/orchestration.md#credentialrecoverymodule)
- <a id="nativemodelstdiochannel"></a>[NativeModelStdioChannel](modules/orchestration.md#nativemodelstdiochannel)
- <a id="musecodeadapter"></a>[MuseCodeAdapter](modules/orchestration.md#musecodeadapter)
- <a id="context-compaction-and-project-supervision"></a>[Context compaction and Project supervision](modules/orchestration.md#context-compaction-and-project-supervision)
- <a id="outbounddispatchmodule"></a>[OutboundDispatchModule](modules/orchestration.md#outbounddispatchmodule)
- <a id="session-inventory-sources"></a>[Session inventory Sources](modules/orchestration.md#session-inventory-sources)
- <a id="workspace-checkpoints"></a>[Workspace checkpoints](modules/orchestration.md#workspace-checkpoints)
- <a id="terminalsessions"></a>[TerminalSessions](modules/orchestration.md#terminalsessions)
- <a id="local-speech-and-media-tools"></a>[Local speech and media tools](modules/workspace-surfaces.md#local-speech-and-media-tools)
- <a id="destinationregistry"></a>[DestinationRegistry](modules/workspace-surfaces.md#destinationregistry)
- <a id="keyboard-shortcuts"></a>[Keyboard shortcuts](modules/workspace-surfaces.md#keyboard-shortcuts)
- <a id="colorthemes"></a>[ColorThemes](modules/workspace-surfaces.md#colorthemes)
- <a id="unifiedsearchservice"></a>[UnifiedSearchService](modules/workspace-surfaces.md#unifiedsearchservice)
- <a id="workspacepanehostcontributions"></a>[WorkspacePaneHostContributions](modules/workspace-surfaces.md#workspacepanehostcontributions)
- <a id="workspacepanehostadmission"></a>[WorkspacePaneHostAdmission](modules/workspace-surfaces.md#workspacepanehostadmission)
- <a id="projectroom"></a>[ProjectRoom](modules/workspace-surfaces.md#projectroom)
- <a id="projecttaskroom"></a>[ProjectTaskRoom](modules/workspace-surfaces.md#projecttaskroom)
- <a id="workspacepanehostactions"></a>[WorkspacePaneHostActions](modules/workspace-surfaces.md#workspacepanehostactions)
- <a id="browsersessionservice"></a>[BrowserSessionService](modules/workspace-surfaces.md#browsersessionservice)
- <a id="shared-live-surface"></a>[Shared live surface](modules/workspace-surfaces.md#shared-live-surface)
- <a id="mobiledevicehost"></a>[MobileDeviceHost](modules/workspace-surfaces.md#mobiledevicehost)
- <a id="computeraccessservice"></a>[ComputerAccessService](modules/workspace-surfaces.md#computeraccessservice)
- <a id="personal-board-authoring"></a>[Personal Board authoring](modules/workspace-surfaces.md#personal-board-authoring)
- <a id="custom-appearance"></a>[Custom appearance](modules/workspace-surfaces.md#custom-appearance)
- <a id="personal-work-board"></a>[Personal Work Board](modules/workspace-surfaces.md#personal-work-board)
- <a id="terminalview"></a>[TerminalView](modules/workspace-surfaces.md#terminalview)
- <a id="accountpreferences"></a>[AccountPreferences](modules/identity-and-access.md#accountpreferences)
- <a id="deploymentauthentication"></a>[DeploymentAuthentication](modules/identity-and-access.md#deploymentauthentication)
- <a id="virtualapplicationingress"></a>[VirtualApplicationIngress](modules/identity-and-access.md#virtualapplicationingress)
- <a id="nativeapplicationsignaling"></a>[NativeApplicationSignaling](modules/identity-and-access.md#nativeapplicationsignaling)
- <a id="native-relay-enrollment"></a>[Native relay enrollment](modules/identity-and-access.md#native-relay-enrollment)
- <a id="native-relay-link-intake"></a>[Native relay link intake](modules/identity-and-access.md#native-relay-link-intake)
- <a id="native-relay-account-and-requests"></a>[Native relay account and requests](modules/identity-and-access.md#native-relay-account-and-requests)
- <a id="nativerelaygrantrenewalsupervisor"></a>[NativeRelayGrantRenewalSupervisor](modules/identity-and-access.md#nativerelaygrantrenewalsupervisor)
- <a id="pendingpairingcompletion"></a>[PendingPairingCompletion](modules/identity-and-access.md#pendingpairingcompletion)
- <a id="stationcontroldispatchscope"></a>[StationControlDispatchScope](modules/identity-and-access.md#stationcontroldispatchscope)
- <a id="connectioninspector"></a>[ConnectionInspector](modules/identity-and-access.md#connectioninspector)
- <a id="secretbindingadministration-and-integrationsecretresolver"></a>[SecretBindingAdministration and IntegrationSecretResolver](modules/identity-and-access.md#secretbindingadministration-and-integrationsecretresolver)
- <a id="sharedworkingstate"></a>[SharedWorkingState](modules/collaboration.md#sharedworkingstate)
- <a id="liveworksession"></a>[LiveWorkSession](modules/collaboration.md#liveworksession)
- <a id="sharedworkingstateeditingcapability"></a>[SharedWorkingStateEditingCapability](modules/collaboration.md#sharedworkingstateeditingcapability)
- <a id="evidence-gated-and-retained-internal-work"></a>[Evidence-gated and retained internal work](modules/collaboration.md#evidence-gated-and-retained-internal-work)
- <a id="cloud-move-preparation"></a>[Cloud move preparation](modules/collaboration.md#cloud-move-preparation)
- <a id="stationknowledgemcpserver"></a>[StationKnowledgeMcpServer](modules/knowledge.md#stationknowledgemcpserver)
- <a id="knowledgestoreprovider"></a>[KnowledgeStoreProvider](modules/knowledge.md#knowledgestoreprovider)
- <a id="sqlitevecindexprovider"></a>[SqliteVecIndexProvider](modules/knowledge.md#sqlitevecindexprovider)
- <a id="knowledgefiletransactions"></a>[KnowledgeFileTransactions](modules/knowledge.md#knowledgefiletransactions)
- <a id="knowledgesourceobservation"></a>[KnowledgeSourceObservation](modules/knowledge.md#knowledgesourceobservation)
- <a id="learningreviewprojection"></a>[LearningReviewProjection](modules/knowledge.md#learningreviewprojection)
- <a id="walkthroughservice"></a>[WalkthroughService](modules/knowledge.md#walkthroughservice)
- <a id="registrysourcemanager"></a>[RegistrySourceManager](modules/plugins.md#registrysourcemanager)
- <a id="registry-trust-policy-decisions"></a>[Registry trust policy decisions](modules/plugins.md#registry-trust-policy-decisions)
- <a id="agentpluginloader"></a>[AgentPluginLoader](modules/plugins.md#agentpluginloader)
- <a id="packagemcpadmissionjournal"></a>[PackageMcpAdmissionJournal](modules/plugins.md#packagemcpadmissionjournal)
- <a id="installedplugininventory"></a>[InstalledPluginInventory](modules/plugins.md#installedplugininventory)
- <a id="localskillmutationauthority-and-setupimporteffectjournal"></a>[LocalSkillMutationAuthority and SetupImportEffectJournal](modules/plugins.md#localskillmutationauthority-and-setupimporteffectjournal)
- <a id="plugincompositionmodule"></a>[PluginCompositionModule](modules/plugins.md#plugincompositionmodule)
- <a id="plugingrantreconciliation"></a>[PluginGrantReconciliation](modules/plugins.md#plugingrantreconciliation)
- <a id="plugincommandeffects"></a>[PluginCommandEffects](modules/plugins.md#plugincommandeffects)
- <a id="registrysupplychainpolicy"></a>[RegistrySupplyChainPolicy](modules/plugins.md#registrysupplychainpolicy)
- <a id="extensionnotificationbindings"></a>[ExtensionNotificationBindings](modules/background-services.md#extensionnotificationbindings)
- <a id="operationaleventoutbox"></a>[OperationalEventOutbox](modules/background-services.md#operationaleventoutbox)
- <a id="operationaleventdelivery"></a>[OperationalEventDelivery](modules/background-services.md#operationaleventdelivery)
- <a id="operationaleventsubscriptions"></a>[OperationalEventSubscriptions](modules/background-services.md#operationaleventsubscriptions)
- <a id="nativeinvocationruns"></a>[NativeInvocationRuns](modules/background-services.md#nativeinvocationruns)
- <a id="keepawake"></a>[KeepAwake](modules/background-services.md#keepawake)
- <a id="schedulerledger-and-builtinscheduler"></a>[SchedulerLedger and BuiltinScheduler](modules/background-services.md#schedulerledger-and-builtinscheduler)
- <a id="isolatedrepaircontroller"></a>[IsolatedRepairController](modules/background-services.md#isolatedrepaircontroller)
- <a id="monitoring-history-and-agent-catalog-reads"></a>[Monitoring history and Agent catalog reads](modules/background-services.md#monitoring-history-and-agent-catalog-reads)
- <a id="native-notification-feed"></a>[Native notification feed](modules/background-services.md#native-notification-feed)
- <a id="canonicalusageexport"></a>[CanonicalUsageExport](modules/background-services.md#canonicalusageexport)
- <a id="analyticssavedviews"></a>[AnalyticsSavedViews](modules/background-services.md#analyticssavedviews)
- <a id="privateusagestorage"></a>[PrivateUsageStorage](modules/background-services.md#privateusagestorage)
- <a id="producttelemetryreceiver"></a>[ProductTelemetryReceiver](modules/background-services.md#producttelemetryreceiver)
- <a id="plugintelemetrypublisher"></a>[PluginTelemetryPublisher](modules/background-services.md#plugintelemetrypublisher)
- <a id="voiceturnruns-and-correlated-s2s-v1"></a>[voiceturnruns-and-correlated-s2s-v1](modules/background-services.md#voiceturnruns-and-correlated-s2s-v1)
- <a id="desktopstartupreadiness"></a>[DesktopStartupReadiness](modules/runtime-and-infra.md#desktopstartupreadiness)
- <a id="jsonfilemutationauthority"></a>[JsonFileMutationAuthority](modules/runtime-and-infra.md#jsonfilemutationauthority)
- <a id="stationhomearchive"></a>[StationHomeArchive](modules/runtime-and-infra.md#stationhomearchive)
- <a id="stationhomerecoverypreflight"></a>[StationHomeRecoveryPreflight](modules/runtime-and-infra.md#stationhomerecoverypreflight)
- <a id="runtimeresourceposturecontroller"></a>[RuntimeResourcePostureController](modules/runtime-and-infra.md#runtimeresourceposturecontroller)
- <a id="stationinstancereconciler"></a>[StationInstanceReconciler](modules/runtime-and-infra.md#stationinstancereconciler)
- <a id="transport-and-diagnostic-leaf-modules"></a>[Transport and diagnostic leaf modules](modules/runtime-and-infra.md#transport-and-diagnostic-leaf-modules)
- <a id="revisionevidencemodule"></a>[RevisionEvidenceModule](modules/verification-and-evidence.md#revisionevidencemodule)
- <a id="actionoperationmodule"></a>[ActionOperationModule](modules/verification-and-evidence.md#actionoperationmodule)
- <a id="reviewevidencemodule"></a>[ReviewEvidenceModule](modules/verification-and-evidence.md#reviewevidencemodule)
- <a id="verificationcoordinator"></a>[VerificationCoordinator](modules/verification-and-evidence.md#verificationcoordinator)
- <a id="browser-test-evidence"></a>[Browser test evidence](modules/verification-and-evidence.md#browser-test-evidence)

### Directories without a module entry

These directories have no module entry yet. Each row says what the code owns
and where to start reading; it is a pointer, not a reviewed interface contract.

| Directory | What it owns | Read next |
| --- | --- | --- |
| `src-server/services/access/` | Station groups, personal access tokens, and the principal a paired device is tied to (#3557) | [Principals](../design/principals.md) |
| `src-server/services/automation/` | Default-off GitHub intake, bounded native Tasks, isolated repair execution and separately granted draft publication (#3439) | [Automations proposal](../design/automations.md) |
| `src-server/services/board/` | The Board store for one Task or Session (tabs and ordinal widgets; contract in `packages/contracts/src/board.ts`), behind `src-server/routes/board.ts`, which authorizes the owning reference before any store read | Source |
| `src-server/services/chat-apps/` | Messaging bindings, identity links, kill switches and delivery receipts in the orchestration database. Discord imports its legacy authority once. Live Discord validation remains outstanding. The core can also deliver through a kernel-registered adapter using a current channel binding. | [Messaging core](../../src-server/services/chat-apps/chat-app-core.ts) |
| `src-server/services/config/` | The idempotent log-level edit with retained terminal receipts | [Logging configuration](../reference/config.md#logging) |
| `src-server/services/discord/` | Discord transport and ordered, bounded reply chunks with separate receipts and linked busy refusals; the private token stays in `<home>/security/discord-gateway.json`, whose live policy remains an additional authority ceiling | [Gateway service](../../src-server/services/discord/discord-gateway-service.ts) |
| `src-server/services/feature-previews/` | The registry of feature previews this build can run, persisted per Station and shown under Settings → Advanced; served by `src-server/routes/system/feature-previews.ts`. [Contributor workflow](../guides/feature-previews.md) | Source |
| `src-server/services/kits/` | Installed-Kit observability lifecycle and persistence for the host | Source |
| `src-server/services/orchestration/standing-agents-service.ts` | Standing Agent ownership, home chat, routine bindings and Discord consent. Routine placement checks the current chat policy and the scheduler claim. | [Standing Agents](../user/settings.md#feature-previews) |
| `src-server/services/presence/` | Process-local, non-durable focus presence per paired device or client session (#2585) | Source |
| `src-server/services/read-markers/` | Server-kept read state per person and conversation: agent conversations by content version (the event store's maintained `orchestration_thread_content` projection), Project rooms (every channel, `#general` included) and Task rooms by record sequence, all in `read-markers.json`; monotonic, never past the current version, batched summary, one-time upgrade from the time-based format (#3075) | [Read marker contracts](../reference/contracts.md#read-marker-contracts) |
| `src-server/services/relay/` | Durable relay and native-relay enrollment journals; they hold references and proofs, never credentials | [Native relay enrollment](#native-relay-enrollment) |
| `src-server/services/session-summary/` | Session summary records and the server-observed intent source they are derived from | Source |
| `src-server/services/share/` | Answer share permalinks: token-hashed records, projection and revocation | [Answer share permalinks](../design/answer-share-permalinks.md) |
| `src-server/services/tailscale/` | This Station's public tailnet origin, asked of Tailscale rather than taken from a request. The Tailscale executable list and the Serve-status readers it shares with `station environment offer --tailscale` live in `@kontourai/station-shared/tailscale` | [Remote access threat model](../security/remote-access-threat-model.md) |
| `src-server/services/webhooks/` | Station's bindings for the Telltale `webhook` source that verifies `POST /api/webhooks/inbound` (credential lookup, durable replay ledger, audit store), plus the start-grant check; configured in `<home>/security/inbound-webhooks.json` | [Route](../../src-server/routes/webhooks/inbound-webhooks.ts) |
| `src-server/services/work-item-providers/` | Local and flow-agents work-item provider backends behind one provider seam; GitHub tracker reads and Task follow-up polling (#4508) | [TaskDispatcher and TaskGraph](#taskdispatcher-and-taskgraph) |
| `src-server/openapi/` | Builds the checked-in [OpenAPI subset](../reference/openapi.json) from route schemas and publishes only reviewed method and path pairs mounted on the running server | [Endpoint authorities](../reference/endpoints.md) |
| `packages/basis-pane/` | First-party Basis Workspace Pane, answer-basis affordance and session inventory views | [Whole Task Basis collection](#whole-task-basis-collection), [README](../../packages/basis-pane/README.md) |
| `packages/board-pane/` | The Console Board as an in-process Workspace Pane over published contracts | [README](../../packages/board-pane/README.md) |
