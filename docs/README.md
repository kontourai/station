# Station Documentation

Station documentation is organized by audience and authority. Start with the
row that matches the job you are doing.

| Audience | Start here | Publication |
| --- | --- | --- |
| Product evaluators and end users | [../README.md](../README.md), [user/getting-started.md](user/getting-started.md), [user/concepts.md](user/concepts.md) | Public |
| Company and project integrators | [guides/integrating-station.md](guides/integrating-station.md) | Public repository guide; hosted target distinguished from supported behavior |
| Operators | [guides/deployment.md](guides/deployment.md), [guides/managed-policy.md](guides/managed-policy.md), [guides/machine-relationships.md](guides/machine-relationships.md), [guides/operator-passkeys.md](guides/operator-passkeys.md), [reference/config.md](reference/config.md) | Repository only unless explicitly listed in the public manifest |
| Release operators | [guides/releasing.md](guides/releasing.md), [guides/ecosystem-packaging.md](guides/ecosystem-packaging.md), [guides/store-entry.md](guides/store-entry.md), [guides/store-listing.md](guides/store-listing.md) | Owner-gated Homebrew, public installer plumbing, and store consoles |
| Agent application authors | [guides/agent-development.md](guides/agent-development.md), [reference/sdk.md](reference/sdk.md#agent-development-entry) | Repository only |
| Plugin authors | [guides/plugins.md](guides/plugins.md), [guides/build-your-first-plugin.md](guides/build-your-first-plugin.md), [reference/sdk.md](reference/sdk.md), [guides/authoring-skill-experiences.md](guides/authoring-skill-experiences.md) | Repository only |
| Contributors | [../CONTRIBUTING.md](../CONTRIBUTING.md), [architecture/module-map.md](architecture/module-map.md), [guides/development.md](guides/development.md), [guides/testing.md](guides/testing.md), [guides/ui-copy.md](guides/ui-copy.md) | Repository only |
| Maintainers and agents | [../AGENTS.md](../AGENTS.md), [strategy/README.md](strategy/README.md), [glossary.md](glossary.md) | Repository only |
| API and CLI consumers | [reference/api.md](reference/api.md), [reference/cli.md](reference/cli.md), [reference/contracts.md](reference/contracts.md) | Repository only |

## User guides

- **Get started** with [setup](user/getting-started.md), [Station concepts](user/concepts.md), [supported engines](user/engines.md) and [Houston](user/houston.md).
- **Personalize Station** with [settings](user/settings.md), [appearance](user/appearance.md) and [keyboard shortcuts](guides/keyboard-shortcuts.md).
- **Work with Agents** using [skills](user/skills.md), [automations](user/automations.md), [Task handoffs](user/away.md), [requirement checks](user/task-acceptance.md), [visual replies](user/html-replies.md) and [shared answers](user/sharing-answers.md).
- **Organize and review work** with the [Work Board](user/work-board.md), [personal views](user/personal-boards.md), [pull request guides](user/pull-request-guides.md) and [workspace checkpoints](user/workspace-checkpoints.md).
- **Maintain your installation** with [native recovery](user/native-recovery.md) and [What’s new](user/whats-new.md). See [Contributing](user/contributing.md) for help and feedback.

## Choose a path

### Learn the whole application

Use [Learn Station](learn/README.md) for a guided reading path and a local
interactive concept tree. It connects high-level responsibilities to module
interfaces, canonical documents, source, evidence, and architecture questions.
The searchable library includes all tracked Markdown, with historical material
kept distinct from current implementation claims.
The [visual walkthroughs](learn/walkthroughs.md) show selected application
scenarios, with capture provenance and links into the implementation.

### Product and marketing

Start with the [project README](../README.md), then use [Getting started](user/getting-started.md)
and [Station concepts](user/concepts.md) to understand the product, its
local-first data boundary, and its work vocabulary. These pages describe
outcomes and user-visible behavior without depending on a particular external
engine.

### Developer and operator

Use the [development guide](guides/development.md), [plugin authoring guide](guides/build-your-first-plugin.md),
[SDK reference](reference/sdk.md), [API reference](reference/api.md), and [CLI
reference](reference/cli.md) for implementation, extension, and integration
work. These documents may name a specific protocol or supported integration
when that detail is required to configure or test the interface.
The [example catalog](../examples/README.md) groups runnable fixtures by
contract and states which live-provider paths remain unverified.

## Authority

For a high-level-to-code reading path, start with the
[system overview](architecture.md#reading-path), then choose a subsystem in the
[module map](architecture/module-map.md). Follow its implementation and evidence
links before treating a behavioral claim as verified. The
[documentation guide](guides/documentation.md) explains how to maintain those
links, diagrams, READMEs, and code comments. The
[documentation audit plan](plans/documentation-code-audit.md) records the
repository-wide review scope and its remaining work.

- [glossary.md](glossary.md) owns canonical Station vocabulary.
- The [domain map](../CONTEXT-MAP.md#functional-domains) says which domain owns
  an outcome, and connects user journeys to guides, implementation entry points
  and representative tests.
- [architecture/module-map.md](architecture/module-map.md) routes contributor
  implementation work.
- GitHub issues and pull requests own live work state. Strategy and phase
  records do not replace a live issue query.
- Source and tests own runtime truth. Historical plans, audits, and receipts
  explain prior decisions but do not become current contracts by being linked.

When two documents conflict, use the more local authority above and fix or
clearly mark the stale document.

## Repository Documentation

- **[Walkthroughs](guides/walkthroughs.md)** — Project imports, Task Browser and Device clips, authorized reads, limits and media dependencies.
- **[Guides](guides/)** — task-oriented operator, plugin, and contributor docs.
- **[Confined native model-channel lab](guides/native-model-channel-lab.md)** — opt-in kernel/channel prerequisite, owned cleanup and explicit authority limits.
- **[Feature previews](guides/feature-previews.md)** — ship unfinished capabilities off by default, gate every entry point, and keep the offered-preview user table in sync.
- **[Compare Station defaults](guides/qualifying-station-defaults.md)** — reproduce a Skill transfer and run a same-build comparison with an independent recipient.
- **[Starter Work](guides/starter-work.md)** — how first-use actions bind to real Tasks, Sessions, approvals, and Scheduler receipts, including recovery.
- **[Local speech and media tools](guides/local-speech.md)** — consented tool downloads, local transcription, limits and platform evidence.
- **[Ask about a screen](guides/visual-assistance.md)** — review a picture, get a pointer or prepare a chat draft.
- **[Browser workspace](guides/browser-workspace.md)** — server-owned browser sessions, profile and target boundaries, Agent permissions, live viewing and artifact previews.
- **[Computer access](guides/computer-access.md)** — let one Agent session see and use one window you approve on your computer, through a user-installed Cua Driver.
- **[Mobile device workspace](guides/mobile-device-workspace.md)** — managed or SSH device hosts, shared live viewing/control, and the separate single-frame API.
- **[Browser, device and Walkthrough reference](reference/browser-and-devices.md)** — authority rules, limits, timeouts, refusal codes, storage and evidence behind the three guides above.
- **[Outside-agent OAuth](reference/outside-agent-oauth.md)** — inert R3 protocol contract and exposure limits; R6 owns enablement.
- **[Reference](reference/)** — API, CLI, config, SDK, and contract details.
- **[Monitoring](guides/monitoring.md)** — recording paths, Profile usage and paired people, retention, companion host prerequisites, dashboard limits, and the generated [metric declarations](reference/metrics.md).
- **[Canonical usage export](guides/monitoring.md#canonical-usage-export-source)** — verified-person source consent, committed-order receipts and invalidations, bounded durable sync/indexing, saved Personal views and restore activation; deployed, clone/mirror and native acceptance remain separate.
- **[Product telemetry](reference/usage-telemetry.md)** — disclosed observations, saved destinations, exact instance key grants, current-process health and connection checks; the [standalone receiver](../packages/telemetry-broker/README.md) owns durable product ingestion. Collector delivery and personal receipt analytics retain separate contracts.
- **[Cedar policy foundation](reference/cedar-policy.md)** — server-local evaluator contract, bounds and packaged probe.
- **[Idle weight and request overhead](reference/station-weight.md)** — the per-PR check of Station's memory, CPU and launch time at rest, what it adds to an engine's first model request, its baseline and budgets.
- **[Backlog disposition policy](reference/backlog-disposition-policy.md)** — how every open issue is classified and which labels the backlog audit accepts.
- **[Settings deep links](reference/settings-deep-links.md)** — the `?view=&highlight=` URL shape, the registry endpoint that enumerates every control, and the rule for answering with one.
- **[Architecture](architecture/)** — current module boundaries and ownership.
- **[Station connections](design/station-connection.md)** — dock connection and relay contract, retained delivery state, shared surface migrations and evidence limits.
- **[Unified multi-Station workspace](design/multi-station-workspace.md)** — proposal for keeping work on other Stations available when one goes offline (#6551).
- **[Cloud move](design/cloud-move.md)** — setup preview, AWS preparation, and
  the staged path to verified execution handoff.
- **[Personal transfer controller](guides/home-transfer-controller.md)** — pair personal Stations, [mirror a Project room](guides/home-transfer-controller.md#mirror-a-project-room) or copy sealed Task history.
- **[Workspace packages](guides/workspace-packages.md)** — encrypted Git checkout copies between hosts, supported content, and recovery.
- **[Private cloud environment](design/private-cloud-environment.md)** — single-VM
  deployment design; provisioning, workload sizing and recovery drills remain unqualified.
- **[Design records](design/README.md)** — proposals, accepted decisions, and
  superseded designs. A design file is not current merely because it remains
  in the repository; read its status and follow its named successor.
- **[Strategy](strategy/)** — durable identity, decisions, historical phase
  records, and maintainer execution context. Repository contents are public;
  exclusion from Pages is not a privacy boundary.
- **[Plans](plans/)** — implementation plans and staged initiatives; lifecycle
  and current work status must be checked against the owning GitHub issue.
- **[Migration records](migration/)** — cutover-era identifier maps retained for
  historical lookup; GitHub issues and pull requests remain the authority for
  live work.
- **[Patterns](patterns/)** — frontend and backend implementation conventions.
- **[Decisions](decisions/index.md)** — one living record per decision subject,
  checked by Corpus; new decisions go here.
- **[ADRs](adr/)** — numbered architecture decision records, frozen as history;
  supersession is recorded inside the record or by a named successor.
- **[Conformance](conformance/)** — external-contract conformance notes.
- **[Security](security/)** — security design notes; disclosure policy lives
  in [../SECURITY.md](../SECURITY.md).
- **[Local collaboration lab](guides/local-collaboration-lab.md)** — free,
  isolated transport/enrollment checks and explicit remaining collaboration acceptance.
- **[Self-hosted routing broker](guides/self-hosted-broker.md)** — loopback-only,
  metadata-only routing control plane and its current qualification boundary.
- **[Testing](testing/)** — supplementary testing records, such as the
  [PR browser smoke contract](testing/browser-smoke.md); the canonical guide
  is [guides/testing.md](guides/testing.md), and the
  [E2E coverage matrix](guides/e2e-coverage-matrix.md) maps app surfaces to
  their Playwright evidence.
- **[UI review evidence](reviews/workspace-map-20261015/README.md)** — workspace
  map screenshots, review results, capture revisions, and verification limits.
- **[Third-party](third-party/)** — vendored/external integration notes.
- **[UI](ui/)** — ratchet and exception baselines consumed by `scripts/*-ratchet.mjs`
  (data files, not prose).
- **[Pages](pages/)** — the public-site source boundary (see below).

Root-level records: [glossary.md](glossary.md) (vocabulary authority),
[architecture.md](architecture.md) (defers to the module map), and
[privacy-policy.md](privacy-policy.md). The historical
[ACP chat proposal](design/acp-chat-architecture.md) and
[Strands migration assessment](design/strands-migration.md) now live with the
design records. The pre-public repository audit,
`docs/repo-audit-2026-06-26.md`, stays in the maintainers' archive repository
(`kontourai/station-archive`, referenced as `archive#N`).

## More guides by task

| Task | Guides |
| --- | --- |
| Connect an engine or configure an Agent | [Connections](guides/connections.md), [Agent Client Protocol](guides/acp.md), [Agent configuration](guides/agent-configuration.md), [Self-configuring Agents](guides/self-configuring-agent.md), [Delegation attempt claims](guides/delegation-attempt-claims.md) |
| Extend the workspace | [Slash commands](guides/commands.md), [Workspace panes](guides/workspace-pane-authoring.md), [Work Board security](guides/work-board-security.md), [Responsive UI](guides/responsive-ui.md), [Theming](guides/theming.md) |
| Index and explore sources | [Knowledge](guides/knowledge.md), [Repository graph](guides/repository-knowledge-graph.md) |
| Configure services | [Deployment authentication](guides/deployment-authentication.md), [Discord gateway](guides/discord-gateway.md), [Inbound webhooks](guides/inbound-webhooks.md), [Web Push](guides/web-push-notifications.md) |
| Build native apps | [Desktop build](guides/desktop-build.md), [Desktop tray](guides/desktop-tray.md), [Android build](guides/android-build.md), [Native shell verification](guides/native-shell-verification.md) |
| Prepare a release | [Distribution profiles](guides/distribution-profiles.md), [Nightly](guides/nightly.md), [Channel ports](guides/release-channel-ports.md), [Signed release rings](guides/release-rings.md), [Native releases](guides/native-releases.md), [Mobile distribution](guides/mobile-release.md) |
| Contribute and verify changes | [Contributor commands](guides/contributing.md), [Code quality and push workflow](guides/code-quality.md), [Code hygiene](guides/code-hygiene.md), [Dependency security](guides/dependency-security.md), [Product laws](guides/product-law-authoring.md), [Private runners](guides/private-runner-partition.md), [Documentation review ledger](guides/documentation-review-ledger.md) |

## Public Site

For file placement, naming, source authority, and retiring old material, use
[Maintaining documentation](guides/documentation.md). For code and tooling
placement, use [Repository layout](guides/repository-layout.md).

The public site is an intentionally small product and end-user projection. Its
source boundary is:

- `docs/pages/index.html` and `docs/pages/styles.css` for the marketing home.
- `docs/pages/public-docs.json` for the exact Markdown allowlist.
- the screenshot-gallery baseline screens the builder publishes under
  `media/` for the home page's product images (see [Pages](pages/README.md)).
- the root `corpus.json`, which mirrors that allowlist for the
  `docs-bundle.json` the shared Kontour docs hub and docs MCP read, and adds
  the agent-facing [shipped manual](reference/station-docs.md) to the bundle
  only.

The generator does not recursively publish `docs/`. Strategy, architecture,
plans, audits, and historical receipts remain available in the repository but
are not presented as end-user marketing.

Run:

```bash
npm run docs:pages:build
```

The build writes disposable output to `dist-pages/` and checks every emitted
HTML file. Do not edit generated output by hand.

`npm run docs:links:check` validates relative links in every tracked Markdown
and MDX file, including examples and historical records. `npm run
docs:index:check` proves the generated file indexes in `design/README.md` and
`plans/README.md` match their tracked files (regenerate with `npm run
docs:index`), and `npm run docs:hygiene:repo` sweeps every tracked markdown and `.jsonl` record
under `docs/` for machine-specific detail that belongs outside documentation; its
allowlist in `scripts/docs-hygiene-grandfather.json` is staleness-checked in
both directions, and adding to it is reserved for historical records whose
text cannot change without falsifying them. All three run
inside `docs:truth:gate`. `npm run
examples:conformance -- --build` validates every example manifest and README
command contract, then builds every example that declares a build script.

For focused Task context, reviewed learning and model-use limits, see
[Bounded agent work](guides/agent-efficiency.md).
