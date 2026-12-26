# Domain map

Station is made of 15 functional domains. Start here to find who owns an
outcome, where its code begins and which test shows it today. The
[glossary](docs/glossary.md) defines the words, the
[system overview](docs/architecture.md) shows how the parts connect, and the
[module map](docs/architecture/module-map.md) leads to the ten module guides
with the detailed rules.

## Functional domains

Choose a domain by the outcome a person needs. A domain isn't a package,
service or folder, and one change often touches several.

| Domain | Owns | Not here |
| --- | --- | --- |
| Work management | Projects and Tasks: creating them, their folder, plan, status and dispatch | Talking about a Task: Collaboration. The run itself: Execution. The Project's Library: Knowledge |
| Agent management | Agents, their engine, provider and model, engine accounts, usage and allowances, first setup, and which skills and tools an Agent uses | The catalogue of skills and tools: Extensions. People signing in: Identity |
| Execution and orchestration | Sessions and turns: start, delegate, stop, recover. An approval request and its answer. Houston, the chat a person keeps as their personal agent, and Orbit | Who may answer: Identity. How a person learns of the request: Notifications |
| Conversation and communication | Chats: composer, attachments, drafts, history, voice and speech | Rooms with several people: Collaboration. Messages from Discord: Extensions |
| Evidence and governance | Receipts, reviews, Flow runs, gates with their exceptions, and readiness | Permission to run a tool: Execution |
| Knowledge and learning | Notes, memory, sources, knowledge stores, the search index and the Project's Library | Search across the app: Workspace composition. Files in a checkout: Development environments |
| Workspace composition | Navigation, regions, panes and layouts, search across the app, Settings, Appearance and shortcuts | What a pane shows: the domain it belongs to |
| Development environments | Checkouts, Files, Changes, Terminal, Browser, simulators and phones under test, computer access, recordings and walkthroughs | Which folder a Project uses: Work management. Running on another Station: Connectivity |
| Collaboration and sharing | Project and Task rooms, shared notes, presence, sharing a Task and sharing an answer | Who a person is and what they may do: Identity |
| Automation and scheduling | Automations, check-backs, run history, GitHub rules and webhooks that start work | The chat a run lands in: Conversation |
| Notifications and attention | The Inbox, alerts, sounds and push, and the way back to the right work | The decision itself: the domain that asked |
| Identity, access and security | People, devices with access, sign-in, roles, passkeys and secrets | The path to a Station: Connectivity |
| Connectivity and distributed execution | Reaching a Station, paired Stations, and work that runs on another one | Whether it is allowed: Identity |
| Extensions and integrations | Apps and plugins, the skill catalogue, tool servers, sources and Discord | Which Agent uses them: Agent management |
| Platform operations | Installing, starting and updating Station, stored data, backup, diagnostics, telemetry and releases | Usage and allowances: Agent management |

Orbit gives an agent its own chat, notes and routines. It is a Feature Preview
that is off by default, and its future isn't settled.

### Where to start

The journeys are described in the
[whole-app journeys](docs/plans/whole-app-ux-campaign.md#ownership-map). The
last column names the best test that exists and says what it leaves open. Check
its assertions, fixtures and [execution requirements](tests/e2e-manifest.mjs)
before you use it as evidence.

| Domain | Guide | Code entry point | Journeys | Best test today |
| --- | --- | --- | --- | --- |
| Work management | [Work and projects](docs/architecture/modules/work-and-projects.md) | [project-lifecycle-service.ts](src-server/services/projects/project-lifecycle-service.ts) | UX-04 | [Create a Project and return to its settings and files](tests/project-lifecycle.spec.ts) |
| Agent management | [Agents](docs/guides/agent-configuration.md) | [agent-service.ts](src-server/services/agents/agent-service.ts) | UX-01, UX-03 | [Set up an engine, and recover from a failed installer](tests/guided-engine-setup.spec.ts) |
| Execution and orchestration | [Follow one execution](docs/architecture/modules/orchestration.md#follow-one-execution) | [session-lifecycle-module.ts](src-server/services/orchestration/session-lifecycle-module.ts) | UX-02, UX-04 | [A delegated chat and a restart](tests/native-conversation-restart.spec.ts). Open: stopping a delegated turn |
| Conversation and communication | [Conversation lineage](docs/architecture/modules/orchestration.md#conversationsessionlineage) | [ConversationBody.tsx](src-ui/src/components/conversation/ConversationBody.tsx) | UX-02, UX-09 | [Recover a pending message once](tests/message-delivery-recovery.spec.ts). Open: voice |
| Evidence and governance | [Verification and evidence](docs/architecture/modules/verification-and-evidence.md) | [review-receipt-store.ts](src-server/services/evidence/review-receipt-store.ts) | UX-02, UX-06 | [Gate verdicts in a chat](tests/flow-gate-verdicts.spec.ts) |
| Knowledge and learning | [Knowledge](docs/architecture/modules/knowledge.md) | [knowledge-service.ts](src-server/services/knowledge/knowledge-service.ts) | UX-09 | [Create and connect a store](tests/knowledge-onboarding.spec.ts), with mocked answers. Open: importing a source, and access after its removal |
| Workspace composition | [Workspace surfaces](docs/architecture/modules/workspace-surfaces.md) | [destination-registry.ts](src-ui/src/app-shell/destination-registry.ts) | UX-01, UX-05, UX-13 | [Pane actions by keyboard at several widths](tests/workspace-pane-host-actions.spec.ts) |
| Development environments | [Files and Changes](docs/architecture/modules/workspace-surfaces.md#coding-file-preview-and-changes), [Browser](docs/guides/browser-workspace.md), [devices](docs/guides/mobile-device-workspace.md), [Terminal](docs/architecture/modules/orchestration.md#terminalsessions) | [coding-git-actions.ts](src-server/services/projects/coding-git-actions.ts) | UX-06, UX-11 | [Review a Task's checkout and return to it](tests/task-code-review.spec.ts); [Browser](tests/browser-pane-standalone.spec.ts) and [Device](tests/device-pane.spec.ts) have their own |
| Collaboration and sharing | [Project rooms](docs/architecture/modules/workspace-surfaces.md#projectroom), [Task rooms](docs/architecture/modules/workspace-surfaces.md#projecttaskroom), [shared state](docs/architecture/modules/collaboration.md) | [project-room-service.ts](src-server/services/projects/project-room-service.ts) | UX-04, UX-10 | [A live Project room](tests/project-room-live.spec.ts) and [a shared Task with a revoked participant](tests/project-task-room-collaboration.spec.ts) |
| Automation and scheduling | [Background services](docs/architecture/modules/background-services.md) | [scheduler-service.ts](src-server/services/scheduling/scheduler-service.ts) | UX-08 | [Run history and output](tests/schedule-runs.spec.ts) |
| Notifications and attention | [Background services](docs/architecture/modules/background-services.md) | [notification-service.ts](src-server/services/notifications/notification-service.ts) | UX-12 | [Open a notification in the right chat](tests/notification-deep-link-opening.spec.ts) |
| Identity, access and security | [Identity and access](docs/architecture/modules/identity-and-access.md) | [principal-resolver.ts](src-server/services/identity/principal-resolver.ts) | UX-03, UX-10, UX-13 | [Sign in and change access with a passkey](tests/operator-sessions.spec.ts) |
| Connectivity and distributed execution | [Computer relationships](docs/guides/machine-relationships.md) | [remote-station-forwarder.ts](src-server/services/remote-stations/remote-station-forwarder.ts) | UX-03, UX-14 | [Chat, follow up and stop across two real Stations](tests/station-connection-chat.spec.ts) |
| Extensions and integrations | [Plugins](docs/architecture/modules/plugins.md) | [plugin-installation-service.ts](src-server/services/plugins/plugin-installation-service.ts) | UX-07 | [Install, update and remove a plugin](tests/plugin-update.spec.ts) |
| Platform operations | [Runtime and infrastructure](docs/architecture/modules/runtime-and-infra.md) | [station-home-recovery-preflight.ts](packages/shared/src/station-home-recovery-preflight.ts) | UX-12, UX-13, UX-14 | [Safe mode](tests/shell-safe-mode.spec.ts) and [backup and restore of a home](packages/shared/src/__tests__/station-home-archive.test.ts). Open: one journey from a failed start to saved work |

## Changes that cross domains

Choose one owner for each observable outcome. When a delegated Task stops,
Execution records how the Session ended, Work management shows the Task's
status, and Notifications takes the person back to the right work. A
configured Flow run evaluates its gates separately. Check the handoffs together
on the integrated revision.

These handoffs exist today:

- **Execution to Evidence:** a Session bound to an eligible Flow definition has
  its run evaluate the evidence. The public start command doesn't accept a
  definition today, so no chat or Task can start with one. A definition in the
  workspace doesn't bind anything by itself, and a finished Session is not a
  gate verdict.
- **Evidence to Notifications:** a Flow run that is out of attempts waits in the
  Inbox for a person who may accept the exception.
- **Extensions to Agents and Execution:** plugins contribute Agents, engine
  connections, skills and tools. What arrives depends on the engine's
  capabilities and the grants.
- **Extensions to Workspace composition:** plugins contribute layouts, panes
  and MCP-UI panels.
- **Extensions to Evidence:** Station Control and MCP-UI tool calls can become
  governed changes or command evidence.
- **Automation, Knowledge and Terminal to Execution:** scheduled jobs, voice,
  knowledge and workspace isolation all start or shape agent work.
- **Platform operations to Evidence:** verification lanes, telemetry and
  generated artifacts can supply evidence.
- **Evidence to Workspace composition:** trust and readiness panels and the
  Flow run console show receipts where the work happens.

For a change, follow the person's action through authorization, execution,
storage and the visible result, and check failure and recovery on the same
path. Reuse the existing owner before you add a second implementation. Keep
shared controls in the shell or their shared component, and test the behavior
in the domain that uses it. When an entry point moves, update this map, its
module guide and the user page together.

For release work, use the
[journey record](docs/plans/whole-app-ux-campaign.md#journey-record-and-proof)
and the [cross-workflow checks](docs/plans/whole-app-ux-campaign.md#cross-workflow-acceptance).
Record the revision, environment, observed outcome, evidence and remaining gaps
in the GitHub issue or PR. Reviewing one domain can't show that a release is
ready.
