# Station extensibility audit

**Status:** Source audit for [#6046](https://github.com/kontourai/station/issues/6046).
Baseline `b0f55356c` plus the channel and manifest contract changes in this
record's PR. The unit of classification is a capability a plugin author can
use or contribute. The table covers the capability families in the
[module map](../architecture/module-map.md) and
[shell plan](shell-plugins-distributions.md). A family can expose a scoped
read and reserve execution to the kernel, so those boundaries have separate
rows. This audit establishes source and focused contract evidence. It makes
no release, live provider, or device qualification claim.

## Capability matrix

- **Supported in SDK** means a documented, importable plugin or client
  contract exists. Calls still depend on host binding, platform, server
  version, entitlement, and caller authority.
- **In progress (#2993)** means part of the shell extraction is present and
  the named contribution or migration still depends on the
  [shell epic](https://github.com/kontourai/station/issues/2993).
- **Kernel-only by design** means Station owns the operation or authority.
  Client projections can coexist with these kernel responsibilities.
- **Planned seam** means an extension needs a new or ratified contract.
  A server implementation point or inert manifest field can precede
  a public authoring path.

| Capability | Classification | Source evidence and boundary |
| --- | --- | --- |
| Workspace Pane descriptors, modes, placement, composition, related panes, and host actions | Supported in SDK | The opt-in [workspace-pane entry](../../packages/sdk/src/workspace-pane.ts) exports catalog/descriptor and related-pane APIs. [Server admission](../../src-server/services/plugins/workspace-pane-host-admission.ts) resolves installed contribution and caller before an action runs. |
| Project, personal, and template layouts with stack, primary Chat, and drill-ins | Supported in SDK | [Layout contract](../../packages/contracts/src/layout.ts) validates these fields. [ProjectLayoutRenderer](../../src-ui/src/app-shell/ProjectLayoutRenderer.tsx) builds the stack. Primary Chat needs `layout.primaryChat`. Agent Plugins 1.0 authors declare panes. Legacy layout manifests have a separate path. |
| Device facts, dialogs, clipboard, external links, shortcuts, navigation, and toast | Supported in SDK | [SDK host contexts](../../packages/sdk/src/host-contexts.ts) and [author guide](../guides/plugins.md#sdk-integration) show the scoped host calls. A frame has [its own pane-host contract](../guides/plugins.md#the-pane-host-contract-from-a-frame). |
| Required Home, Chat, and approval surfaces | In progress (#2993) | [Required slots](../../packages/contracts/src/required-slots.ts) and [Home-role authoring](../guides/plugins.md#required-home-and-inboxchat-slots) permit bounded preferences and Home assignment. The [Chat extraction](https://github.com/kontourai/station/issues/3011) owns the remaining handoff. |
| Required-slot fallback, safe mode, shell navigation, and Settings authority | Kernel-only by design | The host owns the minimal recovery surface and grants. See [kernel and contributions](shell-plugins-distributions.md#kernel-and-contributions) and [safe mode](shell-plugins-distributions.md#safe-mode) for the intended ownership, and the [current recovery path](../guides/plugins.md#extension-loading-and-recovery-in-the-client). |
| Plugin install, update, discovery, visibility, and settings clients | Supported in SDK | [Plugin query domain](../../packages/sdk/src/query-domains/plugins.ts) and [package lifecycle results](../reference/sdk.md#package-lifecycle-results) expose supervised requests and lifecycle results. |
| Package materialization, provenance, grant custody, trust tiers, and renderer admission | Kernel-only by design | [Install transaction](../../src-server/services/plugins/plugin-install-transaction.ts) and [effective grants](../../src-server/services/plugins/plugin-permissions.ts) own reviewed bytes, operator consent, and activation. |
| Signed default set, external reference packages, and distribution manifests | In progress (#2993) | The existing [profile service](../../src-server/services/plugins/distribution-profile-service.ts) projects catalog policy. [Distribution manifests](shell-plugins-distributions.md#distribution-manifests), [offline defaults](https://github.com/kontourai/station/issues/3995), and the [plugin repository](https://github.com/kontourai/station/issues/3006) have separate acceptance. |
| Desktop draft plugin preview | In progress (#2993) | The author workflow distinguishes hosted-web draft preview from desktop installed bundles. [Development workflow](../guides/plugins.md#development-workflow), [#4165](https://github.com/kontourai/station/issues/4165). |
| Agent definitions, portable Skills, Skill experiences, commands, and prompt contributions | Supported in SDK | [Manifest contract](../../packages/contracts/src/plugin.ts), [portable loader](../../src-server/services/plugins/plugin-manifest-loader.ts), and [Skill experience host](../../packages/sdk/src/skill-experience-pane.ts). Station admits palette effects separately. |
| Integration catalog, MCP tools and MCP Apps, providers, and trusted server modules | Supported in SDK | [Plugin guide](../guides/plugins.md#mcp-tool-access-from-plugin-ui), [provider interfaces](../guides/plugins.md#provider-interfaces), and [server modules](../guides/plugins.md#request-scoped-server-modules) describe the distinct gates for each contribution. |
| Chat launch, streaming, conversation/session queries, summaries, goals, and outcomes | Supported in SDK | [React root](../../packages/sdk/src/index.ts), [React-free client](../../packages/sdk/src/client/index.ts), and [session inventory](../../packages/sdk/src/session-inventory.ts). Keep scope captured for sends and delayed requests. |
| Default Chat composer, transcript, Inbox lanes, Home and Coding extraction | In progress (#2993) | [Coding capability map](shell-plugins-distributions.md#coding-capability-map-condensed) separates public hooks from product components. The [SDK work-lane read](../reference/sdk.md#work-lanes-and-standing-agents) projects the host's [canonical status](../../src-ui/src/views/home/work-status.ts) and lane partition. |
| Turn execution, engine adapters, approval arbitration, session credentials, containment and recovery | Kernel-only by design | [Orchestration module map](../architecture/modules/orchestration.md), [approval contract](../../packages/contracts/src/task-approval.ts), and [runtime request security](../../src-server/security/runtime-request-security.ts) own attribution and execution. SDK clients can initiate authorized work and render results. |
| Headless Agent authoring, local/remote engine and device status | Supported in SDK | [Agent entry](../../packages/sdk/src/agent/index.ts), [engine account entry](../../packages/sdk/src/engine-accounts.ts), and [mobile Device entry](../../packages/sdk/src/mobile-device.ts) provide distinct agent/client contracts. The device and engine owner still approve privileged operations. |
| Standing Agent inventory | Supported in SDK | [The display projection](../reference/sdk.md#work-lanes-and-standing-agents) uses the caller's scoped Standing Agents read from [#6043](https://github.com/kontourai/station/issues/6043). |
| Standing Agent starter kits and operator enrollment contributions | Planned seam | `agents` in the [manifest](../../packages/contracts/src/plugin.ts) declares installable Agent configurations. See the proposed template contract below. |
| Projects, repositories, Git, file browsing/preview, environment selection, and Project Library | Supported in SDK | The [SDK root](../../packages/sdk/src/index.ts), [file preview](../../packages/sdk/src/workspace-file-preview.ts), [Project Library](../../packages/sdk/src/project-library.ts), and [Git reference](../reference/sdk.md#query-hooks) expose authorized reads and selected mutations. Binding and filesystem checks remain on the host. |
| Default Coding file, diff, review, and evidence chrome | In progress (#2993) | SDK queries and pane intents supply parts of the journey. The [Coding map](shell-plugins-distributions.md#coding-capability-map-condensed) identifies the UI extraction and missing grants. |
| Tasks, Task graph, work items, review, outputs, Basis, answer evidence, and checkpoints | Supported in SDK | [SDK root](../../packages/sdk/src/index.ts), [Task relationships](../../packages/sdk/src/query-domains/taskRelationships.ts), [Task outputs](../../packages/sdk/src/task-outputs.ts), [answer Basis](../../packages/sdk/src/answer-basis.ts), and [checkpoint client](../../packages/sdk/src/client/checkpoint-restore.ts) expose caller-scoped reads and actions. |
| GitHub PR review, conversations, watches, and feedback | Supported in SDK | [PR client](../../packages/sdk/src/client/pull-request-review.ts), [watch client](../../packages/sdk/src/client/pull-request-watch.ts), and [feedback client](../../packages/sdk/src/client/pull-request-feedback.ts). Publication still goes through server admission. |
| Project rooms, Task rooms, shared state, access and collaboration | Supported in SDK | [Project rooms](../../packages/sdk/src/query-domains/projectRooms.ts), [Task rooms](../../packages/sdk/src/query-domains/projectTaskRooms.ts), [Project access](../../packages/sdk/src/project-access.ts), and [collaboration module map](../architecture/modules/collaboration.md) describe observable reads and requests. |
| Personal Boards, spatial work Boards, and related pane placement | Supported in SDK | [Personal Board entry](../../packages/sdk/src/personal-board.ts), [spatial board entry](../../packages/sdk/src/spatial-board.ts), and the [Board Pane package](../../packages/board-pane/README.md) expose data and composition. |
| Board distribution and migration into installable default packages | In progress (#2993) | [Board extraction](https://github.com/kontourai/station/issues/3007) tracks installable packaging and migration. A first-party package alone proves neither. |
| Terminal views and sessions; Browser, Device, and file preview clients | Supported in SDK | [Terminal view](../../packages/sdk/src/terminal-view/index.ts), [Browser preview](../../packages/sdk/src/workspace-browser-preview.ts), [file preview](../../packages/sdk/src/workspace-file-preview.ts), and [mobile Device](../../packages/sdk/src/mobile-device.ts) offer documented opt-ins. Use the host's approved target descriptors for embedded panes. |
| Embedded Browser/Device control leases, PTY execution, native pairing and device operations | Kernel-only by design | [Shared live surface](../architecture/modules/workspace-surfaces.md#shared-live-surface), [TerminalSessions](../architecture/modules/orchestration.md#terminalsessions), and [identity and access](../architecture/modules/identity-and-access.md) own control and credential boundaries. |
| Interactive Artifacts as extensible in-workspace experiences | Planned seam | Existing outputs, file preview, Skill experiences and MCP Apps provide scoped content delivery. [#6044](https://github.com/kontourai/station/issues/6044) tracks the broader experience. |
| Project Knowledge namespace contributions, searches, documents, and reviewed learning | Supported in SDK | [Manifest](../../packages/contracts/src/plugin.ts), [Knowledge consumers](../reference/sdk.md#knowledge-api-functions), and [learning review](../../packages/sdk/src/client/learning-review.ts) cover namespaces, caller-scoped operations, and review. |
| Plugin-owned Knowledge roots and executable adapters | Planned seam | [Root routes](../../src-server/routes/knowledge/knowledge-store-routes.ts) are an operator surface. The [unratified proposal](plugin-knowledge-store-contributions.md) needs a zero-write reader, opaque binding, and generation fencing before first activation. |
| Scheduled jobs and Automation rule, source, delivery, and episode clients | Supported in SDK | [Scheduler](../../packages/sdk/src/client/scheduler.ts) and [Automation client](../../packages/sdk/src/client/automations.ts) expose host operations and current capability checks. |
| Durable operational-event subscriptions | Supported in SDK | [Observer contract](../../packages/contracts/src/plugin.ts) and [operational delivery owner](../architecture/modules/background-services.md#operationaleventsubscriptions) expose scoped at-least-once observations to trusted server modules. |
| Intake credentials, event publication, Automation deduplication, replay, routing, and execution | Kernel-only by design | [Automation intake](../../src-server/services/automation/automation-intake.ts), [scheduler ledger](../architecture/modules/background-services.md#schedulerledger-and-builtinscheduler), and [webhook route](../../src-server/routes/webhooks/inbound-webhooks.ts) hold execution authority. |
| Third-party Automation source activation and Chat-App adapter activation | Planned seam | The [manifest](../../packages/contracts/src/plugin.ts) accepts inert declarations. [ChatAppCore](../../src-server/services/chat-apps/chat-app-core.ts) supports a host-configured adapter registry. Installed package activation and Automation event admission still require lifecycle wiring. |
| Chat-App identity links, channel bindings, kill switches, and receipts | Kernel-only by design | [ChatAppCore](../../src-server/services/chat-apps/chat-app-core.ts) owns durable state and delivery. [Discord gateway](../guides/discord-gateway.md) adds legacy authorization. Slack identifier parsing remains supported independently of a live transport. |
| Notifications, read marks, attention, snoozing, and person notification settings | Supported in SDK | The [SDK root](../../packages/sdk/src/index.ts), [notification read entry](../../packages/sdk/src/notification-read.ts), and [notifications reference](../reference/sdk.md#notifications-api) support caller-scoped projection and preferences. |
| Voice session adapters, context integrations, and notifications from extension bindings | Supported in SDK | [Voice runtime](../../packages/sdk/src/voice/session.ts), [SDK registries](../reference/sdk.md#context-registry), and [extension notification bindings](../architecture/modules/background-services.md#extensionnotificationbindings). |
| Auth and signed-in profile display, account preferences, themes, and app configuration reads | Supported in SDK | [SDK root](../../packages/sdk/src/index.ts), [app config](../../packages/sdk/src/app-config.ts), and [account preferences](../reference/sdk.md#account-preferences) expose client context. They do not provision a new authority. |
| Identity, access policy, accounts, device proofs, secrets, native transport, and Station Control authority | Kernel-only by design | [Identity and access module map](../architecture/modules/identity-and-access.md) covers the credential owners. SDK auth/enrollment clients implement selected protocols under those owners. |
| Monitoring, usage, Insights, release notes, plugin publisher analytics, and update/repair diagnostics | Supported in SDK | [Usage](../../packages/sdk/src/query-domains/stationUsage.ts), [Insights](../../packages/sdk/src/query-domains/privateInsights.ts), [release notes](../../packages/sdk/src/release-notes-query.ts), and [publisher metrics](../guides/plugins.md#publisher-analytics). Administrative diagnostics have first-party clients and scoped authority. |
| Fleet status composed across Stations | Planned seam | [Relay management](../../packages/sdk/src/relay-management.ts) and [live activity](../../packages/sdk/src/live-activity.ts) have narrower contracts. [#6045](https://github.com/kontourai/station/issues/6045) tracks the fleet projection. |
| Release distribution, host lifecycle, backup/restore, database and filesystem integrity, budgets, telemetry custody, audit retention, and verification gates | Kernel-only by design | [Runtime and infrastructure](../architecture/modules/runtime-and-infra.md), [background services](../architecture/modules/background-services.md), and [verification and evidence](../architecture/modules/verification-and-evidence.md) describe the owners. Client-visible receipts/status remain separately scoped. |
| Full shell-left rail contribution and canonical live-lane projection | Planned seam | [Home lane model](../../src-ui/src/views/home/home-lane-model.ts) and [workStatus](../../src-ui/src/views/home/work-status.ts) still compose the shell's truth. Pane placement alone does not authorize a new shell slot. |

## SDK export audit

The [export map](../../packages/sdk/package.json) lists 89 source entry points
including the root. Exported means the package resolver can load a path. The
[SDK reference](../reference/sdk.md) governs which APIs an author can rely on.
[The build allowlist](../../packages/shared/src/build.ts) governs which exact
imports Station supplies to a bundle. It does not externalize every subpath.
The following inventory groups every existing export. Keep existing paths
resolvable while the first-party consumers migrate.

| Role | Export paths |
| --- | --- |
| Core plugin authoring | `.`, `./workspace-pane`, `./agent`, `./client`, `./voice`, `./testing`, `./error-state`, `./action-control`, `./action-control.css` |
| Composable workspace and Project clients | `./terminal-view`, `./workspace-browser-preview`, `./workspace-file-preview`, `./mobile-device`, `./tool-library`, `./project-library`, `./personal-board`, `./spatial-board`, `./project-rooms`, `./project-task-rooms`, `./project-room-coordinator`, `./project-shared-tasks`, `./client/project-working-configuration`, `./project-identity`, `./project-access`, `./project-access-client` |
| Scoped chat, Task, and work data | `./conversation-open`, `./session-goals`, `./client/session-goals`, `./session-outputs`, `./session-inventory`, `./session-output-actions`, `./task-outputs`, `./task-resume`, `./task-basis`, `./task-user-input-references`, `./task-tool-results`, `./task-relationships`, `./client/task-relationships`, `./answer-support`, `./answer-basis`, `./answer-assessment-events`, `./answer-narrative-events`, `./quote-source`, `./flow-gate-evaluations`, `./client/flow-gate-evaluations`, `./client/checkpoint-restore`, `./client/plugin-command-effects`, `./input-reply`, `./live-activity`, `./action-operations`, `./runtime-event-content`, `./notification-read` |
| Review and learning clients | `./pull-request-review`, `./conversation-pull-request-links`, `./pull-request-feedback`, `./pull-request-watch`, `./client/learning-review`, `./learning-review-query` |
| Host administration and platform clients | `./relay-management`, `./engine-setup`, `./engine-accounts`, `./engine-sign-in`, `./setup-imports`, `./setup-imports-query`, `./external-session-history-query`, `./plugin-local-sources-query`, `./secret-bindings`, `./secret-bindings-query`, `./client-origin`, `./app-config`, `./account-authentication`, `./local-accounts`, `./authority-observation`, `./application-session`, `./relay-enrollment`, `./native-device-proof`, `./application-session-native`, `./device-code-login`, `./core-update-restart-status` |
| Scoped monitoring and host diagnostics clients | `./mobile-devices-query`, `./station-usage-query`, `./usage-rollup-query`, `./usage-export-query`, `./private-insights-query`, `./release-notes-query`, `./resource-posture`, `./storage-report` |
| First-party query compatibility | `./coding-file-mentions-query`, `./developer-runtime` |

The two first-party query paths illustrate why package resolution and the
plugin contract need separate review.

- `./coding-file-mentions-query` points to the entire
  [chatRuntimeCoding domain](../../packages/sdk/src/query-domains/chatRuntimeCoding.ts).
  [FileMentionAutocomplete](../../src-ui/src/components/chat/FileMentionAutocomplete.tsx)
  consumes the mention query. The root explicitly exports the mention
  candidate type, query, and fetcher, alongside existing Coding file and
  command helpers exported through the chat runtime. Use the curated root
  symbols for mentions and the documented workspace-file or Git contract
  for broader work.
- `./developer-runtime` backs the app's
  [Developer logs](../../src-ui/src/views/developer/LogsTab.tsx) and
  [system status](../../src-ui/src/views/developer/SystemTab.tsx). It exposes
  [operator diagnostics](../../packages/sdk/src/query-domains/developerRuntime.ts)
  and stays off the plugin root. A package subpath does not grant log access.
- Other documented `*-query` exports have distinct scoped APIs or lazy
  first-party consumers. Assess them individually. Do not use the physical
  `src/query-domains` directory as an authoring API.

Keep the export map intact in this slice. Future pruning should first give each
shared query a named public API, migrate app consumers that depend on a broad
backing module, then deprecate old paths according to the package's release
policy. The [package contract test](../../packages/sdk/src/__tests__/plugin-authoring-exports.test.ts)
exercises public imports and compatibility paths and checks that package
resolution refuses a private source path.

## Operational contributions and consent

[The author guide](../guides/plugins.md#operational-source-declarations) owns
the two validated manifest fields and their trusted permissions. Current
package admission records reviewed bytes and the trust request. A registered
channel transport comes from host composition. Station uses its registry,
stored channel binding and kill switch before calling the transport and
records its provider receipt. A retained link or binding cannot register a
transport. [ChatAppCore](../../src-server/services/chat-apps/chat-app-core.ts)
and the [adapter registry](../../src-server/services/chat-apps/chat-channel-adapter-registry.ts)
are server implementation points.

Future package activation should qualify each local id with the verified
installed plugin identity and match the installed declaration and adapter
version. Require current digest-bound consent before mounting the contribution,
withdraw it on grant loss or generation replacement, and fence in-flight
effects before dispatch. For Automation sources, Station must verify the
source identity, impose event size and rate bounds, assign a replay key, and
apply an operator-owned rule and target under the target's normal approval
posture. Requesting `automations.triggers.register` does not authorize any
of those operations.

### Standing Agent templates

A future `standingAgentTemplates` field could carry a local `id`, a contract
version, a display title, and a reference to an Agent contributed by the same
installation. Suggested triggers and delivery should be references to other
declared ids. The manifest must leave principal, Project or conversation
binding, credentials, activation mode, and execution budget to Station and
the operator. Installing a template should only make it available for
selection. The proposed install-time `standing-agents.templates.register`
permission would cover catalog visibility. Enrollment would require a
separate operator decision bound to the selected template revision, Agent,
scope, trigger, and delivery target. The host would show the plan before
enabling it and retain a decision receipt. Treat any future server execution
as its own trusted approval and recheck effective authority at dispatch.
No field or permission with this name exists in the current manifest.
Track enrollment and live behavior in [#6043](https://github.com/kontourai/station/issues/6043).

## Ops Cockpit implementation order

1. Scaffold a portable Workspace Pane using the
   [public author build](../reference/agent-plugins.md#public-author-builds).
   Keep the reference package independently buildable from its declared SDK
   and contracts dependencies. Ship behind a Feature Preview, demonstrate
   installation with reviewed bytes, and move to the reference plugin
   repository once [#3006](https://github.com/kontourai/station/issues/3006)
   has a landing path.
2. Start inside the pane with scoped session and work-item projections. Add
   a documented SDK work-lane projection derived by the same owner as
   `workStatus`, including Needs you, Running, Idle, Snoozed, and Settled.
   Carry repo, execution Station, diff stats, and engine identity as scoped,
   optional data from their owning projections. Preserve unavailable and
   last-known state. Add a read-only Standing Agent inventory when #6043
   provides one. Import no Home view model, host store, or app query alias.
3. Reuse `primary: "chat"`, `presentation: "stack"` and `drillIns` where
   the host can compose the chosen pane descriptors with the layout
   ([#2995](https://github.com/kontourai/station/issues/2995)). Prove centered
   transcript ownership with the active grant, plus Browser, Device,
   Details, and Board targeting the current session or Task. The layout
   contract supplies stack navigation. A persistent shell rail and concurrent
   adjacent surfaces may require explicit region and required-slot handoff
   contracts under [#2993](https://github.com/kontourai/station/issues/2993)
   and [#3011](https://github.com/kontourai/station/issues/3011).
4. Demonstrate a desktop-wide arrangement, a narrow navigation stack, and an
   unavailable target without losing Chat or approval access. Test host
   switch, stale work observations, revoked grants, and missing plugin
   recovery. Capture draft preview evidence on hosted web and installed
   bundle evidence on desktop while [#4165](https://github.com/kontourai/station/issues/4165)
   is outstanding. Record missing public contracts against
   [#6047](https://github.com/kontourai/station/issues/6047) before extending
   the prototype.

### Ops Cockpit reference slice

The [reference package](../../examples/ops-cockpit/README.md) builds a Work
lanes drill-in with the public SDK. The host starts a shared reader when a pane
subscribes to work lanes. The reader uses `workStatus` and
`partitionHomeWorkItems`. Work lane updates have a dedicated SDK context.
The SDK groups the host-classified threads, binds
the Standing Agent read to the selected authority and preserves last-known
observations. The reference Work lanes pane checks the **Ops Cockpit** preview
before showing either inventory. The host exposes work lanes and scoped reads
as general read-only SDK APIs. Standing Agents requires its own preview and
Station access checks. The package
uses the legacy layout manifest for its grant-bound Chat centre and wide or
narrow stack. Agent Plugins 1.0 pane declarations and legacy layout
declarations currently require separate authoring paths.

The legacy [install parser](../../src-server/services/layouts/layout-presentation-declaration.ts)
accepts only the layout's own pane occurrences in `drillIns`. The generic
stack can place Work lanes beside Chat or push it as a narrow page. A
persistent rail and binding built-in Browser preview, Device, Details and
Board to the active session or Task remain shell work. The related-pane SDK
likewise accepts the caller's own descriptors. Track composition in
[#2993](https://github.com/kontourai/station/issues/2993) and
[#2995](https://github.com/kontourai/station/issues/2995), required Chat and
approval handoff in [#3011](https://github.com/kontourai/station/issues/3011),
desktop draft loading in [#4165](https://github.com/kontourai/station/issues/4165),
and external reference packaging in [#3006](https://github.com/kontourai/station/issues/3006).
