---
status: current
subject: Station keeps work accessible when someone removes a distribution's defaults
decided: 2026-12-30
evidence:
  - kind: issue
    ref: https://github.com/kontourai/station/issues/7154
  - kind: issue
    ref: https://github.com/kontourai/station/issues/7153
  - kind: adr
    ref: docs/adr/0004-keep-core-foundational-and-make-verticals-plugins.md
  - kind: adr
    ref: docs/adr/0016-merge-playbooks-into-skills-behind-a-boot-flag.md
  - kind: doc
    ref: docs/design/extensibility-audit.md
  - kind: doc
    ref: src-server/routes/agents/templates.ts
  - kind: doc
    ref: src-server/routes/agents/__tests__/templates.routes.test.ts
---

# Removable Station defaults

A person can change how a team reviews work without giving the author of
that review authority over a Project. Station must keep work accessible
when a package disappears. Kontour can choose which packages to include
locally and which examples to recommend. An included contribution must
pass the same checks and use the same public interfaces as an independent
one.

This decision sets the boundary for [#7153](https://github.com/kontourai/station/issues/7153).
The first change retires the three Agent form presets. The remaining rows
describe delivery decisions and outstanding tests. They do not establish
that the integrations are available.

## The first contract to test

Ask “What can I unblock?” A release reviewer looks for a blocked change
that holds up several others. A researcher looks for the missing source
holding up the most conclusions. Both can use the same operations.

1. **Read** under the current person's access and intended audience.
   Return authorized references, observed state and wait reason where
   available, evidence links, observation time, source revision and an
   indication of incomplete results. Filter before counting dependencies.
   Never reveal excluded counts. Recheck access on opening an item.
2. **Suggest** an order over those references. Include the selected rule
   and revision, reasons supported by evidence, and explicit unknown,
   deferred and empty outcomes. Treat missing dependency facts as unknown.
   Offer oldest first as a separate choice. A preview must not dispatch a
   Task. Ask before incurring a model charge.
3. **Present** the same result in chat or an optional saved view. Switching
   the presentation costs no new model turn. Keep live results private.
   Recheck access and freshness when a saved view opens. An unavailable
   renderer leaves an ordinary route to the work.
4. **Act separately** only when a person requests a supported effect.
   Revalidate the principal, audience, target revision, budget, approval
   and delivery identity at the existing execution owner. The first
   example only opens existing work.

For #7157, [work lanes](../../packages/sdk/src/work-lanes.ts) describe
threads and can include last-known observations. The [coordinator](../../src-server/services/projects/project-room-coordinator.ts)
uses a limited frame and preparing a reply can send a turn. Its separate
[Project work read](../reference/api.md#read-project-work-facts) shares
the owner's Work map projection. Shared readers get only current Task
publications. [Supervision](../../src-server/services/orchestration/project-supervision.ts)
records the reason it held a wake when it makes that decision. Both review
scenarios need these facts, so the public reads expose them without a
second work store. Task dependency impact remains unknown.

## What moves between installations

| Object | Owner and lifetime |
| --- | --- |
| Versioned instructions and selected defaults | An author can package a Markdown Skill and references to supported roles, preferences and views. Preserve publisher, package, contribution and revision identity on a copy. #7156 tests this through [Agent Plugins](../../packages/contracts/src/agent-plugin.ts) and #591. |
| Installed contribution | The recipient reviews dependencies and requested access. Keep installation, enablement and revocation distinct. #7161 uses the existing lifecycle. A local copy records its origin and changes. An update must disclose conflicts and new permissions. |
| Local choice | Two Projects can bind the same role to different Agents. Local accounts, scope, credentials, grants, schedules, destinations, notes and live records stay with the recipient. #1362 and #3280 own profile and activation choices. #3281 owns Project starters. |
| Distribution | #3004 can select ordinary packages and suggested defaults. A distribution preference neither installs code by itself nor authorizes it. Keep local overrides through reinstall. #7163 tests the useful default against a clean host. |

[Setup transfer](../../packages/contracts/src/setup-bundle.ts) in #5981
can copy selected setup. A copy alone cannot follow an upstream revision
or revoke a package. A Flow Kit has a separate portable workflow and
activation lifecycle and can run outside Station. Reserve #104 for that
job. The [writing example](../../examples/portable-author-kit/plugin.json)
uses an Agent Plugin even though its name includes “Kit”. A reviewer
doesn't need a Kit, a second prompt store or a new installer.
[ADR 0016](../adr/0016-merge-playbooks-into-skills-behind-a-boot-flag.md)
records why instructions already belong in Skills.

## Disposition of existing choices

| Current behavior and evidence | Decision, migration and remaining proof |
| --- | --- |
| [Template list](../../src-server/routes/agents/templates.ts) used to substitute Coding Assistant, Research Agent and Chat forms when asked for Agents. Stored detail reads used a separate source. | **Retire** the presets in #7154. Filter saved records by exact type. Remove the preset SDK type and hook together. [SDK migration](../reference/sdk.md#agent-development-entry) covers the field change. No stored Agent or chat migration. Reconsider role suggestions through #4699 only if they improve a first task. |
| [Skill discovery](../../src-server/services/flow/flow-agents-skills-source.ts) accepts an explicit operator root. [Agent selection](../../src-server/services/agents/skill-service.ts) checks saved sources before disclosure and activation. | **Extract** automatic package and Kit discovery in #7167. Keep local Skills and reviewed installations. #7166 records which sources an Agent can use. Review the [inventory and recovery steps](../design/skill-package-inventory.md) before rebinding. Verify activation on each supported engine. Defer Visual Skills #3128 until an interaction needs them. |
| [Default catalog](../../examples/registry/default.json) includes six example plugins and six tool suggestions at the review baseline. The [minimal profile](../../packages/contracts/src/distribution.ts) affects layout visibility separately. | **Separate** author examples from everyday suggestions. Distinguish system capability, included package, publisher, local copy and override in discovery. #7170 verifies actual startup and recovery. An empty catalog alone proves neither. |
| [Orbit setup](../../packages/contracts/src/standing-agents.ts) builds a draft from the person’s instructions and chosen Agent. The [contribution catalog](../../src-server/services/plugins/plugin-operational-contributions.ts) checks plugin Agent ownership. | **Retire** the Dependency keeper, PR watcher and Morning brief presets. Try an [editable draft](../../examples/unblock-review/README.md#try-an-editable-orbit-draft) with a local Agent. #6043 tracks package contributions. Preserve notes, chats, schedules and host choice. Keep suggested routines inactive until someone opts in. |
| [Task briefs](../../src-server/services/projects/task-brief.ts) supplied tracker instructions and posting rules. [Profile text](../../packages/contracts/src/user-profile.ts) only reaches eligible Station-engine turns. | **Extract** editorial choices. #7168 tests an optional private draft and keeps disclosure and write restrictions. #7163 should test communication styles before recommending them. Preserve local preferences and show actual engine reach. |
| The [coordinator](../../src-server/services/projects/project-room-coordinator.ts) takes priority and grouping preferences from the request and Project brief. Station validates routing. [Review guides](../../src-server/services/pull-requests/pull-request-review-guide.ts) bind a reading tour to changes. | **Expose** authorized facts in #7157. #7158 lets a reader [compare two orders](../reference/contracts.md#compare-two-review-orders) against one observation. Keep role, sequence, emphasis and escalation editable. #3414, #5063 and #7089 retain routing, concurrency, wake limits and evidence validation. Comparison makes no dispatch or state change. |
| [Automation proposals](agent-proposed-automations.md) require confirmation. The [stepped model path](../../src-server/services/automation/stepped-engine.ts) does not provide arbitrary tools or reviewer Skills. | **Keep** scheduling, replay prevention and execution with #4832, #5600 and #5869. #7158 can suggest triggers and cadence. Reject unsupported combinations and show paid steps before activation. |
| [Workflow contracts](../../packages/contracts/src/workflow.ts) refer to process definitions. [Learning review](../../src-server/services/learning-review/learning-review-service.ts) uses the Knowledge lifecycle. [Open Factory](../../src-server/services/open-factory/open-factory-agent-host.ts) limits eligible local Agents. | **Keep** mandatory gates, verdicts and lesson promotion with their owners. #1364 and #7158 can test optional reflection. Defer plugin-owned Factory Agents. Require an explicit execution path in #7158 and check cross-engine enforcement against #202. |
| [Task apps](../../src-ui/src/views/task-workspace/TaskApps.tsx) open installed panes for the selected Task behind the **Plugin apps** preview. [Layout ownership](../../packages/contracts/src/layout.ts) differs from the Project being viewed. | #7169 retired the Deliver, Learn and Operate placeholders. Retire the separate editor and [preserve saved views](../user/personal-boards.md) through #7155 and #7162. Preserve Direct inspection, private ownership and valued content. #7159 and #2780 test an independent destination and missing renderer on desktop and phone. |
| [Required slots](../../packages/contracts/src/required-slots.ts) protect Home and Chat. Coding has a special repository composition. [Attention links](../../src-server/services/projects/attention-projection.ts) target Review. | **Keep** basic navigation, inspection, decisions and recovery in #3003. **Defer** extraction of richer layouts until #2993, #3007, #3009, #3010 and #3011 demonstrate equivalent reach when absent. Preserve the Task board, Console Board and pins separately. |
| [Assistant tools](../../packages/contracts/src/agent.ts) include Control, Knowledge and Docs identities and a separate bounded chat set. [Compatibility tools](../../src-server/runtime/tools/vended-tool-compat.ts) offer Bash, File Editor, HTTP Request, Notebook and Render Component. [Filesystem](../../src-server/providers/llm/defaults.ts) suggests a home root. | **Keep** native first chat, access checks, truthful engine capabilities, safe rendering and recovery. #7170 tests the baseline. #7163 should test duplicate engine coverage, explicit folder choice and reduced tool selections before featuring them. Preserve existing bindings. |
| [Engine catalog](../../src-server/providers/llm/builtin-acp-engines.ts) includes setup commands. [Channel admission](../../src-server/services/chat-apps/chat-channel-adapter-registry.ts) and [Task approvals](../../packages/contracts/src/task-approval.ts) treat Slack and Discord specially. | **Defer** provider extraction until #2780 can demonstrate setup, inbound identity, revocation, approvals and delivery receipts beyond #6046's adapter support. Keep existing channels usable. Distribution choices cannot provide executable commands or account credentials. |

## Evidence and reasons to reconsider

At `069c863a561` the [package loader](../../src-server/services/plugins/agent-plugin-loader.ts)
and [manifest reader](../../src-server/services/plugins/plugin-manifest-loader.ts)
accepted three Markdown Skills and two select settings in two temporary
homes. An invented binding field disabled the Station extension. Manual
configuration works for a single role. It leaves recipients to recreate
the relationships. A coded app can implement new rendering but requires
code to change the ordering if the rule lives in the renderer. Try
declarative composition first and retain an ordinary Skill if the extra
binding buys nothing.

For a repeatable comparison, give Project A two blocked items waiting six
and three days with one and two known dependents. Give Project B one
waiting two days with four dependents. Add one active item. Use release
changes, then research claims. With access to both Projects, oldest first
selects the six-day item and impact selects the two-day item. With access
to A alone, impact selects the three-day item. Keep that order in chat
and list views with a chart present or absent. A local fixture passed all
32 combinations of job, audience, ordering, presentation and chart
availability. It used handwritten ranking and a simulated display.
It establishes no permission, installation or model behavior.

#7160 and #7161 must demonstrate actual editing, selective transfer,
conflict handling and removal. #7164 compares the same tasks on plain
Station, the included version and an independent remix. Record accuracy,
time to a useful answer, corrections, setup and model turns. Recommend
consistent everyday gains, keep specialist gains optional and remove
duplicates. Lost work, expanded access or unintended execution blocks
inclusion regardless of speed.
