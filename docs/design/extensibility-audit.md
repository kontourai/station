# Station extensibility audit

**Status:** Source audit for [#6046](https://github.com/kontourai/station/issues/6046).
The original matrix used baseline `b0f55356c`. The operational contribution and
Knowledge rows include the Wave 2 follow-up. The unit of classification is a capability a plugin author can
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
- **Preview seam** means a contribution is available behind a Feature Preview
  with its host and consent requirements.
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
| Standing Agent enrollment from a plugin starter kit | Planned seam | The operator catalog exposes consented template metadata. [#6043](https://github.com/kontourai/station/issues/6043) tracks Standing Agents. |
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
| Knowledge root registration and adapter authority | Kernel-only by design | The [Knowledge provider](../../src-server/knowledge-store/knowledge-store-provider.ts) and [root routes](../../src-server/routes/knowledge/knowledge-store-routes.ts) own these operations. Plugin support is limited to declared namespaces. A future [read-only root projection](plugin-knowledge-store-contributions.md) requires a zero-write reader, opaque binding, and generation fencing. |
| Scheduled jobs and Automation rule, source, delivery, and episode clients | Supported in SDK | [Scheduler](../../packages/sdk/src/client/scheduler.ts) and [Automation client](../../packages/sdk/src/client/automations.ts) expose host operations and current capability checks. |
| Durable operational-event subscriptions | Supported in SDK | [Observer contract](../../packages/contracts/src/plugin.ts) and [operational delivery owner](../architecture/modules/background-services.md#operationaleventsubscriptions) expose scoped at-least-once observations to trusted server modules. |
| Intake credentials, event publication, Automation deduplication, replay, routing, and execution | Kernel-only by design | [Automation intake](../../src-server/services/automation/automation-intake.ts), [scheduler ledger](../architecture/modules/background-services.md#schedulerledger-and-builtinscheduler), and [webhook route](../../src-server/routes/webhooks/inbound-webhooks.ts) hold execution authority. |
| Consented trigger and template discovery, and host-configured Chat-App transport activation | Preview seam | The [operational contribution service](../../src-server/services/plugins/plugin-operational-contributions.ts) reads current installed declarations and consent. The operator catalog and registered transports are available behind a Feature Preview. |
| Plugin Automation event admission | Planned seam | Discovery supplies a source declaration. Intake would need a verified source, bounded events, replay protection, and operator-owned rules and targets. |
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

The [export map](../../packages/sdk/package.json) lists 100 source entry points
including the root. Exported means the package resolver can load a path. The
[SDK reference](../reference/sdk.md) governs which APIs an author can rely on.
[The build allowlist](../../packages/shared/src/build.ts) governs which exact
imports Station supplies to a bundle. It does not externalize every subpath.
The following inventory groups every existing export. Keep existing paths
resolvable while the first-party consumers migrate.

| Role | Export paths |
| --- | --- |
| Core plugin authoring | `.`, `./workspace-pane`, `./agent`, `./client`, `./voice`, `./testing`, `./error-state`, `./action-control`, `./action-control.css`, `./choice-tile.css` |
| Composable workspace and Project clients | `./terminal-view`, `./workspace-browser-preview`, `./workspace-file-preview`, `./mobile-device`, `./tool-library`, `./project-library`, `./personal-board`, `./spatial-board`, `./project-rooms`, `./project-task-rooms`, `./project-room-coordinator`, `./project-shared-tasks`, `./client/project-working-configuration`, `./project-identity`, `./project-task-connections`, `./project-access`, `./project-access-client`, `./project-worktrees`, `./track-changes` |
| Scoped chat, Task, and work data | `./conversation-open`, `./session-goals`, `./client/session-goals`, `./client/session-engine-mode`, `./session-outputs`, `./session-inventory`, `./session-digest`, `./session-output-actions`, `./task-outputs`, `./task-resume`, `./task-basis`, `./task-user-input-references`, `./task-tool-results`, `./task-relationships`, `./client/task-relationships`, `./answer-support`, `./answer-basis`, `./answer-assessment-events`, `./answer-narrative-events`, `./quote-source`, `./flow-gate-evaluations`, `./client/flow-gate-evaluations`, `./client/checkpoint-restore`, `./client/plugin-command-effects`, `./input-reply`, `./live-activity`, `./action-operations`, `./runtime-event-content`, `./notification-read`, `./worktree-settlement` |
| Review and learning clients | `./shared-answer-review`, `./pull-request-review`, `./conversation-pull-request-links`, `./pull-request-feedback`, `./pull-request-watch`, `./client/learning-review`, `./learning-review-query` |
| Host administration and platform clients | `./relay-management`, `./engine-setup`, `./engine-accounts`, `./engine-sign-in`, `./setup-imports`, `./setup-imports-query`, `./external-session-history-query`, `./external-session-history-settings-query`, `./linked-conversation-history-query`, `./plugin-local-sources-query`, `./secret-bindings`, `./secret-bindings-query`, `./client-origin`, `./app-config`, `./account-authentication`, `./local-accounts`, `./authority-observation`, `./application-session`, `./relay-enrollment`, `./native-device-proof`, `./application-session-native`, `./device-code-login`, `./core-update-restart-status` |
| Scoped monitoring and host diagnostics clients | `./mobile-devices-query`, `./station-usage-query`, `./usage-rollup-query`, `./usage-export-query`, `./private-insights-query`, `./release-notes-query`, `./resource-posture`, `./storage-report` |
| First-party query compatibility | `./coding-file-mentions-query`, `./developer-runtime`, `./folder-reads` |

The existing root entry also exports [work lanes and Standing Agent inventory](../reference/sdk.md#work-lanes-and-standing-agents)
for scoped, read-only work data. The host binds work lanes through
`SDKProvider` and loads the reader on the first subscription.

The two first-party query paths illustrate why package resolution and the
plugin contract need separate review.

- `./coding-file-mentions-query` points to the entire
  [chatRuntimeCoding domain](../../packages/sdk/src/query-domains/chatRuntimeCoding.ts).
  [MentionAutocomplete](../../src-ui/src/components/chat/MentionAutocomplete.tsx)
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

The [author guide](../guides/plugins.md#operational-source-declarations) defines
the three manifest fields, corresponding consent and operator catalog. The
[catalog route](../../src-server/routes/plugins/plugin-operational-contribution-routes.ts)
projects current digest-bound declarations for triggers and templates. It
never loads plugin code. A template must reference a loadable Agent installed
by the selected plugin. Enrollment, scope, credentials, triggers, and delivery
require their own Station authority.

Operational contributions require a grant bound to the reviewed package digest.
The install UI can display legacy grants as unverified. Operators must renew
that consent before discovery or delivery because the older record cannot
identify the package bytes they approved.

[Runtime composition](../../src-server/runtime/bootstrap/station-runtime.ts)
accepts trusted host transports with a namespaced adapter ID and reviewed
package digest. [ChatAppCore](../../src-server/services/chat-apps/chat-app-core.ts)
verifies the installed package before opening a write transaction to add a
binding or identity link or to send a message. It rechecks the selected
installation and consent before committing those writes or dispatching a message.
Delivery also checks the kill switch and bound Project or conversation and
appends receipts. An authorized caller can revoke an existing link for a
configured adapter even while admission is blocked. A send already handed to a
transport can complete and retain its receipt after withdrawal.

The preview needs provider-level delivery evidence before promotion. The
[route and composition tests](../../src-server/routes/plugins/__tests__/plugin-operational-contribution-routes.test.ts)
cover operator authorization, installed Agent validation, transport registration,
legacy grants and digest changes, consent withdrawal, preview and recovery
disable, global safe mode, identity revocation while admission is blocked,
kill switches, target matching, receipts, and retirement with a retained package
tree.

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
