# Context Map

Read [CONTEXT.md](./CONTEXT.md) for the main responsibilities and the
[glossary](docs/glossary.md) for vocabulary. Each context below links its owning
code and detailed guides.

## Contexts

- [Agent Runtime](./docs/contexts/agent-runtime/CONTEXT.md) — Agent identity, engines, Sessions, lifecycle, delegation, and workspace isolation.
- [Evidence Governance](./docs/contexts/evidence-governance/CONTEXT.md) — receipts, Flow runs, gates, Veritas readiness, Surface trust state, policy classes, and governance evidence.
- [Extension Ecosystem](./docs/contexts/extension-ecosystem/CONTEXT.md) — plugins, registry lifecycle, plugin providers, capabilities, integrations, MCP servers, MCP-UI, and station-control.
- [Workspace Surfaces](./docs/contexts/workspace-surfaces/CONTEXT.md) — projects, layouts, experiences, layout tabs, Workspace Panes, coding surfaces, review surfaces, trust panels, run consoles, navigation, and proposed changes.
- [Operations](./docs/contexts/operations/CONTEXT.md) — knowledge, scheduling, notifications, voice, terminals, telemetry, verification lanes, and local-first artifacts.

## Functional domains

Choose a domain by the outcome a person needs. Its link opens the relevant
[module guide](docs/architecture/module-map.md). The context column gives a
starting point for architecture questions. A domain can cross contexts and
doesn't require a new package, service or directory.

The UX IDs refer to the [whole-app journeys](docs/plans/whole-app-ux-campaign.md#ownership-map).
Each test is a place to start investigating part of the scenario. Check its
assertions, fixtures and [execution requirements](tests/e2e-manifest.mjs)
before using it as evidence.

| Domain | Starting context | Code entry point | Related journeys | Scenario to check |
| --- | --- | --- | --- | --- |
| [Work management](docs/architecture/modules/work-and-projects.md) | Workspace Surfaces | [project-lifecycle-service.ts](src-server/services/projects/project-lifecycle-service.ts) | UX-04 | Create a Project and Task, dispatch work and reopen it with the right files and status. [Test](tests/project-lifecycle.spec.ts) |
| [Agent management](docs/architecture/modules/orchestration.md) | Agent Runtime | [agent-service.ts](src-server/services/agents/agent-service.ts) | UX-01, UX-03 | Configure an Agent, change engines and recover when a provider is unavailable. [Test](tests/guided-engine-setup.spec.ts) |
| [Execution and orchestration](docs/architecture/modules/orchestration.md) | Agent Runtime | [session-lifecycle-module.ts](src-server/services/orchestration/session-lifecycle-module.ts) | UX-02, UX-04 | Delegate a turn, interrupt it and recover the correct Session after restart. [Test](tests/orchestration-recovery.spec.ts) |
| [Conversation and communication](docs/architecture/modules/orchestration.md) | Agent Runtime | [ConversationBody.tsx](src-ui/src/components/conversation/ConversationBody.tsx) | UX-02, UX-09 | Recover a pending message once and keep the transcript on the right Station. [Test](tests/message-delivery-recovery.spec.ts) |
| [Evidence and governance](docs/architecture/modules/verification-and-evidence.md) | Evidence Governance | [review-receipt-store.ts](src-server/services/evidence/review-receipt-store.ts) | UX-02, UX-06 | Distinguish action approval, review, missing evidence and a gate verdict. [Test](tests/flow-gate-verdicts.spec.ts) |
| [Knowledge and learning](docs/architecture/modules/knowledge.md) | Operations | [knowledge-service.ts](src-server/services/knowledge/knowledge-service.ts) | UX-09 | Import a source, inspect provenance and check access after removal. [Test](tests/knowledge-library.spec.ts) |
| [Workspace composition](docs/architecture/modules/workspace-surfaces.md) | Workspace Surfaces | [destination-registry.ts](src-ui/src/app-shell/destination-registry.ts) | UX-01, UX-05, UX-13 | Navigate, rearrange panes and restore selection with keyboard and touch. [Test](tests/workspace-pane-host-actions.spec.ts) |
| [Development environments](docs/architecture/modules/workspace-surfaces.md) | Workspace Surfaces | [coding-git-actions.ts](src-server/services/projects/coding-git-actions.ts) | UX-06, UX-11 | Inspect a checkout, review a diff and return to the same Task. [Test](tests/task-code-review.spec.ts) |
| [Collaboration and sharing](docs/architecture/modules/collaboration.md) | Workspace Surfaces | [shared-working-state.ts](src-server/domain/shared-working-state.ts) | UX-04, UX-10 | Edit a shared Task, reconnect and verify what a revoked participant can still see. [Test](tests/project-task-room-collaboration.spec.ts) |
| [Automation and scheduling](docs/architecture/modules/background-services.md) | Operations | [scheduler-service.ts](src-server/services/scheduling/scheduler-service.ts) | UX-08 | Schedule a run, follow its output and check history after cancellation. [Test](tests/schedule-runs.spec.ts) |
| [Notifications and attention](docs/architecture/modules/background-services.md) | Operations | [notification-service.ts](src-server/services/notifications/notification-service.ts) | UX-12 | Open an Inbox request, reply and return without a duplicate action. [Test](tests/notification-deep-link-opening.spec.ts) |
| [Identity, access and security](docs/architecture/modules/identity-and-access.md) | Operations | [principal-resolver.ts](src-server/services/identity/principal-resolver.ts) | UX-03, UX-10, UX-13 | Sign in, change access and confirm the new scope on a second request. [Test](tests/operator-sessions.spec.ts) |
| [Connectivity and distributed execution](docs/architecture/modules/identity-and-access.md) | Operations | [ssh-environment-service.ts](src-server/services/ssh/ssh-environment-service.ts) | UX-03, UX-14 | Select a remote computer, reconnect and verify where a Task ran. [Test](tests/ssh-environments-ui.spec.ts) |
| [Extensions and integrations](docs/architecture/modules/plugins.md) | Extension Ecosystem | [plugin-installation-service.ts](src-server/services/plugins/plugin-installation-service.ts) | UX-07 | Inspect permissions, install, update and remove a plugin and its pane. [Test](tests/plugin-update.spec.ts) |
| [Platform operations](docs/architecture/modules/runtime-and-infra.md) | Operations | [station-home-recovery-preflight.ts](packages/shared/src/station-home-recovery-preflight.ts) | UX-12, UX-13, UX-14 | Recover startup, verify saved state and inspect diagnostics without exposing secrets. [Test](tests/shell-safe-mode.spec.ts) |

### Changes that cross domains

Choose one owner for each observable outcome. For example, when a delegated
Task stops, Execution records the Session outcome, Work management shows the
Task status, and Attention takes the user back to the right work. A configured
Flow run evaluates its gates separately. Check the handoffs together on the
integrated revision.

For a change, follow the user action through authorization, execution,
storage and the visible result. Check failure and recovery on that same path.
Reuse the existing owner before adding a second implementation. Keep shared
controls in the shell or their shared component, and test the behavior in the
consuming domain. When an entry point moves, update this route, its module
guide and the relevant user documentation together.

Use the [journey record](docs/plans/whole-app-ux-campaign.md#journey-record-and-proof)
and [cross-workflow checks](docs/plans/whole-app-ux-campaign.md#cross-workflow-acceptance)
for release work. Record the revision, environment, observed outcome, evidence
and remaining gaps in the relevant GitHub issue or PR. A domain review alone
cannot establish release readiness.

## Relationships

- **Agent Runtime -> Evidence Governance**: Sessions emit execution events. A Session bound to an eligible Flow definition has its run evaluate the relevant evidence, but the public start command does not accept a definition today. A definition's presence in the workspace does not create that binding, and Session completion alone is not a gate verdict.
- **Agent Runtime -> Workspace Surfaces**: Sessions, turns, runs, approvals, and terminal state are rendered inside project layouts and session-context surfaces.
- **Extension Ecosystem -> Agent Runtime**: Plugins contribute Agents, engine connections, skills, integrations, and supported providers. Delivery depends on engine capabilities and grants.
- **Extension Ecosystem -> Workspace Surfaces**: Plugins can contribute layouts, layout tabs, Workspace Panes, built-in-compatible components, and MCP-UI panels.
- **Extension Ecosystem -> Evidence Governance**: station-control and MCP-UI tool calls can become governed platform mutations or command evidence.
- **Operations -> Agent Runtime**: Scheduled jobs, voice sessions, terminals, knowledge namespaces, and workspace isolation all create or shape agent work.
- **Operations -> Evidence Governance**: Verification lanes, telemetry, and generated artifacts supply evidence and governance readiness.
- **Workspace Surfaces -> Evidence Governance**: Trust panels, readiness panels, Flow run consoles, and proposed-change decisions make receipts visible where work happens.
